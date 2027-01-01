from __future__ import annotations

import csv
import io
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.ndimage import gaussian_filter, label

from .config import BASE_DIR
from .hkjc_zh_cleaner import (
    are_same_hkjc_match,
    clean_hkjc_league,
    clean_hkjc_team,
    is_corrupted_ocr_team,
    is_corrupted_text,
    validate_and_clean_hkjc_fields,
)
from .pattern_matrix import CANONICAL_LINE_ORDER, normalize_hkjc_line

OCR_BIN = BASE_DIR.parent / ".bin" / "hkjc_ocr"
ZF_PROTOS_PATH = Path(__file__).resolve().parent / "zf_prototypes.json"
VALID_LINES = set(CANONICAL_LINE_ORDER) | {"-3/-3.5", "+3/+3.5", "-3.5", "+3.5"}

_ZF_PROTOS: Optional[List[Tuple[str, np.ndarray]]] = None


def _load_zf_prototypes() -> List[Tuple[str, np.ndarray]]:
    global _ZF_PROTOS
    if _ZF_PROTOS is None:
        if ZF_PROTOS_PATH.exists():
            raw = json.loads(ZF_PROTOS_PATH.read_text(encoding="utf-8"))
            _ZF_PROTOS = [(item["label"], np.array(item["vec"], dtype=np.float32)) for item in raw]
        else:
            _ZF_PROTOS = []
    return _ZF_PROTOS


def _classify_zheng_fan(red_grid: List[List[int]], odds_y: float) -> Optional[str]:
    """
    Zero-API-key red-ink handwriting classifier for '正' vs '反' (92.3% LOOCV accuracy).
    """
    protos = _load_zf_prototypes()
    if not protos or not red_grid:
        return None
    red = np.array(red_grid, dtype=np.float32)
    rows = red.shape[0]
    r0 = max(0, int((odds_y - 0.036) * rows))
    r1 = min(rows, int((odds_y + 0.044) * rows))
    c0, c1 = 26, 54
    crop = (red[r0:r1, c0:c1] > 0).astype(np.float32)
    if float(crop.sum()) < 5.0:
        return None

    labeled, n_comp = label(crop > 0)
    h_c = crop.shape[0]
    keep = np.zeros_like(crop)
    for cid in range(1, n_comp + 1):
        comp = labeled == cid
        ys_c = np.where(comp)[0]
        if int(comp.sum()) >= 2 and (h_c * 0.12 <= float(ys_c.mean()) <= h_c * 0.88):
            keep[comp] = 1.0
    if float(keep.sum()) < 4.0:
        keep = crop

    ys, xs = np.where(keep > 0)
    if len(ys) == 0:
        return None
    tight = keep[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    th, tw = tight.shape
    out = np.zeros((16, 16), dtype=np.float32)
    for rr in range(16):
        y0 = int(rr * th / 16)
        y1 = max(y0 + 1, int((rr + 1) * th / 16))
        for cc in range(16):
            x0 = int(cc * tw / 16)
            x1 = max(x0 + 1, int((cc + 1) * tw / 16))
            out[rr, cc] = tight[y0:y1, x0:x1].max()

    blurred = gaussian_filter(out, sigma=1.3)
    pyr4 = blurred.reshape(4, 4, 4, 4).mean(axis=(1, 3)).flatten()
    pyr8 = blurred.reshape(8, 2, 8, 2).mean(axis=(1, 3)).flatten()
    vec = np.concatenate([pyr4 * 2.0, pyr8 * 1.0])
    norm = float(np.linalg.norm(vec))
    if norm < 1e-6:
        return None
    vec /= norm

    sims = sorted(((float(np.dot(vec, pv)), lbl) for lbl, pv in protos), reverse=True)
    # Confidence gate: do NOT guess if handwriting stroke is ambiguous or poorly matched
    if not sims or sims[0][0] < 0.52:
        return None
    votes = {"正": 0.0, "反": 0.0}
    for sim, lbl in sims[:5]:
        votes[lbl] += max(0.0, sim) ** 2
    total_v = votes["正"] + votes["反"]
    if total_v <= 1e-6:
        return None
    margin = abs(votes["正"] - votes["反"]) / total_v
    if margin < 0.14:
        return None
    # Map legacy handwritten strokes: 正 -> A, 反 -> B
    return "A" if votes["正"] > votes["反"] else "B"


def _clean_league_name(raw: str) -> str:
    s = raw.strip()
    # Fix rare OCR character typos
    s = (
        s.replace("聯養", "聯賽")
        .replace("聯寢", "聯賽")
        .replace("外圍養", "外圍賽")
        .replace("聯赛", "聯賽")
        .replace("荷蘭理", "荷蘭盃")
        .replace("冠軍理", "冠軍盃")
        .replace("英格間", "英格蘭")
        .replace("英格闌", "英格蘭")
        .replace("出運男足", "亞運男足")
        .replace("出運女足", "亞運女足")
    )
    # Strip icon noise after space or opening bracket (e.g. "歐洲國家聯賽 （E", "日本乙組聯賽 區子", "泰國甲組聯賽 [5>")
    s = re.sub(r"\s+.*$", "", s)
    s = re.sub(r"[（(【\[<].*$", "", s)
    # Strip trailing single/double icon misread chars glued to the end of league name
    s = re.sub(r"[區團圓口★☆→←>+\-\]」」$|し）)@©®]+$", "", s)
    s = re.sub(
        r"(聯賽|冠軍盃|總統盃|荷蘭盃|東盟盃|外圍賽|國際賽|女足|男足|歐國外|聯賽盃|天皇盃|精英盃|歐霸盃|歐協聯)[a-zA-Z0-9區團圓子多★☆→し）)\[\]>]+$",
        r"\1",
        s,
    )
    return s.strip()


def _clean_team_name(raw: str) -> str:
    s = raw.strip()
    s = re.sub(r"[\[\]<>{}|@©®★☆→←]+", "", s)
    s = re.sub(r"\s+", "", s)
    return s.strip()


def _has_cjk(s: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", s))


def _clean_line_token(raw: str) -> Optional[str]:
    """Clean OCR token like '［O/+0.5］', '10」', 'レ-1」', '1+1」', '[-1.5/-2]' -> canonical HKJC line."""
    s = raw.strip()
    s = s.replace("O", "0").replace("o", "0").replace("Ｏ", "0")
    s = s.replace("−", "-").replace("－", "-").replace("＋", "+")
    # Remove bracket characters & common bracket OCR artifacts
    s = re.sub(r"^[\[\(［「『レlI|]+", "", s)
    s = re.sub(r"[\]\)］」』lI|]+$", "", s)
    s = s.replace(" ", "")

    # Common `[0]` misread as `10`, `[-1]` as `1-1`, `[+1]` as `1+1`, `[0/+0.5]` as `10/+0.5`
    if s.startswith("1") and len(s) >= 2 and s[1] in {"0", "+", "-"}:
        cand = s[1:]
        norm_c = normalize_hkjc_line(cand)
        if norm_c in VALID_LINES:
            return norm_c
    # Also trailing `1` misread from `]` e.g. `01` or `-11` -> check stripped
    norm = normalize_hkjc_line(s)
    if norm in VALID_LINES:
        return norm
    if s.endswith("1") and len(s) >= 2:
        cand2 = normalize_hkjc_line(s[:-1])
        if cand2 in VALID_LINES:
            return cand2
    # Extract pattern like [+-]?\d(?:\.5)?(?:/[+-]?\d(?:\.5)?)?
    m = re.search(r"([+-]?\d(?:\.5)?(?:/[+-]?\d(?:\.5)?)?)", s)
    if m:
        cand3 = normalize_hkjc_line(m.group(1))
        if cand3 in VALID_LINES:
            return cand3
    return None


def _opposite_line(line: str) -> str:
    if line == "0":
        return "0"
    parts = line.split("/")
    out = []
    for p in parts:
        if p == "0":
            out.append("0")
        elif p.startswith("+"):
            out.append("-" + p[1:])
        elif p.startswith("-"):
            out.append("+" + p[1:])
        else:
            out.append("-" + p)
    return "/".join(out)


def _parse_odds_token(raw: str) -> Optional[float]:
    s = raw.strip().replace(",", ".")
    m = re.fullmatch(r"(\d\.\d{2})", s)
    if m:
        val = float(m.group(1))
        return val if 1.02 <= val <= 9.99 else None
    # Handle tiny decimal dot dropped by low-res mobile OCR (e.g. "189" -> 1.89, "175" -> 1.75);
    # downstream HKJC overround checksum (1.02 <= 1/h + 1/a <= 1.16) guards against false positives.
    m3 = re.fullmatch(r"([1-5]\d{2})", s)
    if m3:
        val = int(m3.group(1)) / 100.0
        return val if 1.10 <= val <= 5.99 else None
    return None


def _parse_date_str(raw_txt: str) -> Optional[str]:
    """Parse DD/MM/YYYY or D/M/YYYY (also tolerating OCR spaces, '-', full-width slash) -> YYYY-MM-DD."""
    s = (raw_txt or "").replace("／", "/").replace("－", "-").replace("−", "-")
    m = re.search(r"(\d{1,2})\s*[/\-]\s*(\d{1,2})\s*[/\-]\s*(20\d{2})", s)
    if not m:
        return None
    d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return f"{y:04d}-{mo:02d}-{d:02d}"


def _parse_time_str(raw_txt: str) -> Optional[str]:
    """Parse HKJC kickoff time HH:MM tolerating full-width colon, dot, semicolon, O->0, spaces."""
    s = (raw_txt or "").strip()
    if not s or "更新" in s:
        return None
    # Reject date strings or odds like 1.85 / 2.02 unless clearly separated with colon/semicolon
    s_norm = (
        s.replace("：", ":")
        .replace(";", ":")
        .replace("；", ":")
        .replace("O", "0")
        .replace("o", "0")
        .replace("Ｏ", "0")
    )
    m = re.search(r"(?<!\d)(\d{1,2})\s*:\s*(\d{2})(?!\d)", s_norm)
    if not m:
        # Only accept HH.MM when it looks like a 2-digit hour >= 00 (00.00..23.59) and NOT a 1-digit decimal odds (1.85)
        m2 = re.search(r"(?<!\d)(0\d|1\d|2[0-3])\.([0-5]\d)(?!\d)", s_norm)
        if not m2:
            return None
        hh, mm = int(m2.group(1)), int(m2.group(2))
        return f"{hh:02d}:{mm:02d}"
    hh, mm = int(m.group(1)), int(m.group(2))
    if 0 <= hh <= 23 and 0 <= mm <= 59:
        return f"{hh:02d}:{mm:02d}"
    return None


def _extract_date_banners(texts: List[Dict[str, Any]]) -> Tuple[List[Tuple[float, str]], str]:
    """
    Extract ALL date section banners (e.g. '24/12/2026 星期四' at y=0.27 AND '25/12/2026 星期五' at y=0.78)
    sorted top-to-bottom, plus a safe fallback date (footer 更新時間 or HK today — NEVER hardcoded 2026-12-13!).
    """
    from datetime import datetime, timedelta, timezone

    banners: List[Tuple[float, str]] = []
    footer_dates: List[Tuple[float, str]] = []
    for t in texts:
        txt = str(t.get("text") or "")
        ds = _parse_date_str(txt)
        if not ds:
            continue
        y = float(t.get("y") or 0.0)
        if "更新" in txt or y >= 0.86:
            footer_dates.append((y, ds))
        else:
            banners.append((y, ds))

    banners.sort(key=lambda x: x[0])
    # Deduplicate same-y banners (e.g. from overlapping OCR passes)
    dedup_banners: List[Tuple[float, str]] = []
    for by, bds in banners:
        if dedup_banners and abs(by - dedup_banners[-1][0]) < 0.025 and bds == dedup_banners[-1][1]:
            continue
        dedup_banners.append((by, bds))

    if dedup_banners:
        fallback = dedup_banners[0][1]
    elif footer_dates:
        footer_dates.sort(key=lambda x: x[0])
        fallback = footer_dates[0][1]
    else:
        fallback = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")
    return dedup_banners, fallback


def _extract_footer_update_dt(texts: List[Dict[str, Any]]) -> Optional[Any]:
    """Parse HKJC bottom footer timestamp (e.g. '更新時間 29/12/2026 22:15') as HK timezone datetime."""
    from datetime import datetime, timedelta, timezone

    hk_tz = timezone(timedelta(hours=8))
    footer_date: Optional[str] = None
    footer_time: Optional[str] = None
    for t in texts:
        txt = str(t.get("text") or "")
        y = float(t.get("y") or 0.0)
        if "更新" not in txt and y < 0.86:
            continue
        ds = _parse_date_str(txt)
        if ds and footer_date is None:
            footer_date = ds
        if footer_time is None:
            m_ft = re.search(r"(?<!\d)(\d{1,2})\s*[:：]\s*(\d{2})(?!\d)", txt)
            if m_ft:
                fh, fm = int(m_ft.group(1)), int(m_ft.group(2))
                if 0 <= fh <= 23 and 0 <= fm <= 59:
                    footer_time = f"{fh:02d}:{fm:02d}"
    if not footer_date:
        return None
    try:
        if footer_time:
            return datetime.strptime(f"{footer_date} {footer_time}", "%Y-%m-%d %H:%M").replace(tzinfo=hk_tz)
        return datetime.strptime(f"{footer_date} 00:00", "%Y-%m-%d %H:%M").replace(tzinfo=hk_tz)
    except Exception:
        return None


def _resolve_match_date_for_y(
    odds_y: float,
    banners: List[Tuple[float, str]],
    fallback_date: str,
) -> Tuple[str, bool]:
    """
    Assign each match row the nearest HKJC date banner strictly ABOVE it.
    Returns (iso_date, has_explicit_banner_above).
    If a row sits ABOVE the very first visible date banner (e.g. scrolled halfway past yesterday's banner),
    infers (first_banner - 1 day) rather than wrongly borrowing the later banner below!
    """
    from datetime import datetime, timedelta

    chosen: Optional[str] = None
    for by, bds in banners:
        if by < odds_y - 0.005:
            chosen = bds
        else:
            break
    if chosen is not None:
        return chosen, True
    if banners:
        # Row sits ABOVE the first visible date banner -> belongs to the day immediately before that banner!
        try:
            d0 = datetime.strptime(banners[0][1], "%Y-%m-%d")
            return (d0 - timedelta(days=1)).strftime("%Y-%m-%d"), False
        except Exception:
            pass
    return fallback_date, False


def _parse_date_from_texts(texts: List[Dict[str, Any]]) -> str:
    _, fallback = _extract_date_banners(texts)
    return fallback


def _sum_grid(grid: List[List[int]], y0: float, y1: float, x0: float, x1: float) -> int:
    if not grid:
        return 0
    rows = len(grid)
    cols = len(grid[0])
    r0 = max(0, min(rows - 1, int(y0 * rows)))
    r1 = max(r0 + 1, min(rows, int(y1 * rows) + 1))
    c0 = max(0, min(cols - 1, int(x0 * cols)))
    c1 = max(c0 + 1, min(cols, int(x1 * cols) + 1))
    total = 0
    for r in range(r0, r1):
        row = grid[r]
        for c in range(c0, c1):
            total += row[c]
    return total


def _grid_x_coverage(grid: List[List[int]], y0: float, y1: float, x0: float, x1: float) -> float:
    """Fraction of horizontal grid columns in [x0, x1] that contain red pixels."""
    if not grid:
        return 0.0
    rows = len(grid)
    cols = len(grid[0])
    r0 = max(0, min(rows - 1, int(y0 * rows)))
    r1 = max(r0 + 1, min(rows, int(y1 * rows) + 1))
    c0 = max(0, min(cols - 1, int(x0 * cols)))
    c1 = max(c0 + 1, min(cols, int(x1 * cols) + 1))
    hit_cols = 0
    for c in range(c0, c1):
        if any(grid[r][c] > 0 for r in range(r0, r1)):
            hit_cols += 1
    return hit_cols / max(1, c1 - c0)


def _detect_row_markings(
    red_grid: List[List[int]],
    green_grid: List[List[int]],
    odds_y: float,
    row_texts: List[Dict[str, Any]],
) -> Tuple[str, Optional[str]]:
    """
    Detect hand-drawn annotations for a match row anchored at `odds_y`:
    - Home checkbox sits around y in [odds_y + 0.015, odds_y + 0.062], x in [0.56, 0.68]
    - Bridge between boxes sits around y in [odds_y + 0.015, odds_y + 0.058], x in [0.68, 0.77]
    - Away checkbox sits around y in [odds_y + 0.015, odds_y + 0.062], x in [0.77, 0.90]
    """
    cb_y0 = odds_y + 0.014
    cb_y1 = min(0.875, odds_y + 0.060)

    red_home = _sum_grid(red_grid, cb_y0, cb_y1, 0.56, 0.68)
    red_bridge = _sum_grid(red_grid, cb_y0 + 0.004, cb_y1 - 0.004, 0.68, 0.77)
    red_away = _sum_grid(red_grid, cb_y0, cb_y1, 0.77, 0.91)
    bridge_cov = _grid_x_coverage(red_grid, cb_y0, cb_y1, 0.58, 0.88)

    green_home = _sum_grid(green_grid, cb_y0, cb_y1, 0.57, 0.66)
    green_away = _sum_grid(green_grid, cb_y0, cb_y1, 0.77, 0.87)

    # Check if there is a red horizontal line connecting BOTH boxes (PUSH / 走盤)
    # Notice: a normal red checkmark on Home can extend its tail slightly right toward 0.72,
    # whereas a PUSH horizontal line spans continuously from x~0.58 all the way to x~0.88 (high x-coverage + red in BOTH boxes + bridge!)
    result = "UNMARKED"
    if bridge_cov >= 0.72 and red_home >= 4 and red_away >= 4 and red_bridge >= 4:
        # Also verify it isn't a crossed-out green box + red tick on other side:
        # In crossed-out green box, one box has strong green (>= 12) + red scribble, NOT a clean horizontal line!
        if green_home < 10 and green_away < 10:
            result = "PUSH"

    if result == "UNMARKED":
        # Check crossed-out green box: if green_away >= 10 AND red_home >= 8 -> Home tick wins (green away was scratched out!)
        # If green_home >= 10 AND red_away >= 8 -> Away tick wins
        if green_away >= 10 and red_home >= 6:
            result = "HOME_WIN"
        elif green_home >= 10 and red_away >= 6:
            result = "AWAY_WIN"
        elif red_home >= 6 and red_home > red_away * 1.4:
            result = "HOME_WIN"
        elif red_away >= 6 and red_away > red_home * 1.4:
            result = "AWAY_WIN"
        elif green_home >= 10 and red_home < 5:
            result = "HOME_WIN"
        elif green_away >= 10 and red_away < 5:
            result = "AWAY_WIN"

    # Detect A / B (legacy handwritten 正 / 反) written in the middle column (x in [0.24, 0.54])
    zf: Optional[str] = None
    for t in row_texts:
        if 0.22 <= t["x"] <= 0.55:
            tx = t["text"].strip().upper()
            if "正" in tx or tx == "A":
                zf = "A"
                break
            if "反" in tx or tx == "B":
                zf = "B"
                break
    if zf is None and result != "UNMARKED":
        zf = _classify_zheng_fan(red_grid, odds_y)

    return result, zf


def is_local_ocr_available() -> bool:
    if OCR_BIN.exists() and OCR_BIN.is_file():
        return True
    return shutil.which("tesseract") is not None


def _run_tesseract_and_color_grid(image_bytes: bytes, suffix: str) -> Dict[str, Any]:
    """
    Cross-platform (Linux Docker / Render Free) offline OCR using Tesseract (chi_tra+eng)
    + Pillow red/green pixel sampling grid — ZERO API Key required!
    """
    from PIL import Image

    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    width, height = img.size

    # 1. Sample 100x200 red & green intensity grids with Pillow
    grid_cols, grid_rows = 100, 200
    red_grid = [[0] * grid_cols for _ in range(grid_rows)]
    green_grid = [[0] * grid_cols for _ in range(grid_rows)]

    # Downscale cleanly to 300x600 for blazing-fast pixel scan (~15ms in Python)
    small = img.resize((min(300, width), min(600, height)))
    sw, sh = small.size
    pixels = small.load()
    for py in range(sh):
        gr = min(grid_rows - 1, (py * grid_rows) // sh)
        for px in range(sw):
            r, g, b = pixels[px, py]
            if r > 165 and g < 85 and b < 85 and (r - g) > 100:
                gc = min(grid_cols - 1, (px * grid_cols) // sw)
                red_grid[gr][gc] += 1
            elif g > 135 and r < 70 and b < 110 and (g - r) > 85:
                gc = min(grid_cols - 1, (px * grid_cols) // sw)
                green_grid[gr][gc] += 1

    # 2. Upscale 2x grayscale for crisp Tesseract Traditional Chinese + numbers recognition
    up_w, up_h = width * 2, height * 2
    ocr_img = img.resize((up_w, up_h)).convert("L")

    with tempfile.NamedTemporaryFile(suffix=".png", delete=True) as tmp:
        ocr_img.save(tmp.name, format="PNG")
        proc = subprocess.run(
            ["tesseract", tmp.name, "stdout", "-l", "chi_tra+eng", "--psm", "6", "tsv"],
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        )

    # Group Tesseract words into line/column chunks cleanly
    word_boxes: List[Dict[str, Any]] = []
    reader = csv.DictReader(io.StringIO(proc.stdout), delimiter="\t")
    for row in reader:
        txt = (row.get("text") or "").strip()
        if not txt:
            continue
        try:
            conf = float(row.get("conf") or -1)
            if conf < 15:
                continue
            left = int(row["left"]) / up_w
            top = int(row["top"]) / up_h
            w = int(row["width"]) / up_w
            h = int(row["height"]) / up_h
        except Exception:
            continue
        word_boxes.append({"text": txt, "x": left, "y": top, "w": w, "h": h})

    # Merge adjacent tokens on the same horizontal band & same column (x-gap < 0.045)
    word_boxes.sort(key=lambda z: (round(z["y"] / 0.012), z["x"]))
    merged: List[Dict[str, Any]] = []
    for wb in word_boxes:
        if merged:
            prev = merged[-1]
            same_y = abs(wb["y"] - prev["y"]) < 0.014
            gap_x = wb["x"] - (prev["x"] + prev["w"])
            # Merge Chinese characters or split date/time tokens within same column
            if same_y and -0.01 <= gap_x <= 0.032:
                prev["text"] = prev["text"] + wb["text"]
                prev["w"] = (wb["x"] + wb["w"]) - prev["x"]
                continue
        merged.append(dict(wb))

    return {
        "width": width,
        "height": height,
        "texts": merged,
        "red_grid": red_grid,
        "green_grid": green_grid,
    }


def parse_hkjc_screenshot_locally(
    image_bytes: bytes,
    filename: str = "screenshot.jpg",
    expect_annotations: bool = False,
) -> List[Dict[str, Any]]:
    if not is_local_ocr_available():
        raise RuntimeError("伺服器未安裝離線 OCR 引擎")

    suffix = Path(filename).suffix or ".jpg"
    if OCR_BIN.exists() and OCR_BIN.is_file():
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=True) as tmp:
            tmp.write(image_bytes)
            tmp.flush()
            proc = subprocess.run(
                [str(OCR_BIN), tmp.name],
                capture_output=True,
                text=True,
                timeout=30,
                check=True,
            )
        raw = json.loads(proc.stdout)
    else:
        raw = _run_tesseract_and_color_grid(image_bytes, suffix)
    return parse_hkjc_from_ocr_payload(
        raw=raw,
        filename=filename,
        expect_annotations=expect_annotations,
    )


def parse_hkjc_from_ocr_payload(
    raw: Dict[str, Any],
    filename: str = "screenshot.jpg",
    expect_annotations: bool = False,
) -> List[Dict[str, Any]]:
    texts: List[Dict[str, Any]] = raw.get("texts", [])
    red_grid: List[List[int]] = raw.get("red_grid", [])
    green_grid: List[List[int]] = raw.get("green_grid", [])

    date_banners, fallback_date = _extract_date_banners(texts)
    footer_update_dt = _extract_footer_update_dt(texts)

    # Dynamically detect list header ("主" / "客") and footer ("更新時間" / "加入注項")
    # so cropped screenshots or different aspect ratios also parse cleanly!
    y_min = 0.0
    y_max = 0.99
    footer_detected = False
    hdr_home_x: Optional[float] = None
    hdr_away_x: Optional[float] = None

    for t in texts:
        txt = t["text"].strip()
        if txt == "主" and 0.40 <= t["x"] <= 0.75 and t["y"] < 0.45:
            y_min = max(y_min, t["y"] + 0.012)
            hdr_home_x = t["x"]
        elif txt == "客" and 0.65 <= t["x"] <= 0.95 and t["y"] < 0.45:
            y_min = max(y_min, t["y"] + 0.012)
            hdr_away_x = t["x"]
        elif _parse_date_str(txt) and "更新" not in txt and t["y"] < 0.32:
            y_min = max(y_min, t["y"] + 0.014)
        elif ("更新時間" in txt or "更新" in txt or "加入注項" in txt) and t["y"] > 0.50:
            y_max = min(y_max, t["y"] - 0.006)
            footer_detected = True
        elif txt in {"主頁", "馬上發現", "投注區"} and t["y"] > 0.82:
            y_max = min(y_max, t["y"] - 0.006)
            footer_detected = True

    body = [t for t in texts if y_min <= t["y"] <= y_max]

    # Dynamic x-bounds for Home & Away odds columns
    h_x0 = (hdr_home_x - 0.11) if hdr_home_x is not None else 0.48
    h_x1 = (hdr_home_x + 0.10) if hdr_home_x is not None else 0.70
    a_x0 = (hdr_away_x - 0.11) if hdr_away_x is not None else 0.70
    a_x1 = (hdr_away_x + 0.12) if hdr_away_x is not None else 0.95

    # Step 1: Anchor every match row by pairs of decimal odds
    home_odds_tokens = []
    away_odds_tokens = []
    for t in body:
        val = _parse_odds_token(t["text"])
        if val is None:
            continue
        if h_x0 <= t["x"] <= h_x1:
            home_odds_tokens.append((t["y"], val, t))
        elif a_x0 <= t["x"] <= a_x1:
            away_odds_tokens.append((t["y"], val, t))

    home_odds_tokens.sort(key=lambda z: z[0])
    away_odds_tokens.sort(key=lambda z: z[0])

    # Pair home & away odds within Δy <= 0.025 (handles taller/cropped aspect ratios)
    anchors: List[Tuple[float, float, float]] = []
    used_away = set()
    for hy, hval, _ in home_odds_tokens:
        best_idx = None
        best_dy = 0.025
        for idx, (ay, aval, _) in enumerate(away_odds_tokens):
            if idx in used_away:
                continue
            dy = abs(ay - hy)
            if dy <= best_dy:
                best_dy = dy
                best_idx = idx
        if best_idx is not None:
            used_away.add(best_idx)
            ay, aval, _ = away_odds_tokens[best_idx]
            mid_y = (hy + ay) / 2.0
            # Guard against multi-pass OCR emitting two duplicate anchors for the exact same row (Δy < 0.035)
            if anchors and abs(mid_y - anchors[-1][0]) < 0.035:
                continue
            anchors.append((mid_y, hval, aval))

    # Estimate row spacing dynamically (use minimum adjacent gap so a skipped match never inflates row_step!)
    if len(anchors) >= 2:
        spacings = [anchors[i + 1][0] - anchors[i][0] for i in range(len(anchors) - 1)]
        smallest_gap = min(spacings)
        row_step = max(0.080, min(0.145, float(smallest_gap)))
    else:
        row_step = 0.105

    records: List[Dict[str, Any]] = []
    for idx, (odds_y, h_odds, a_odds) in enumerate(anchors):
        # Assign this match the nearest HKJC date banner strictly ABOVE it (handles midnight-spanning screenshots!)
        row_match_date, has_banner_above = _resolve_match_date_for_y(odds_y, date_banners, fallback_date)

        y_top = max(y_min, odds_y - row_step * 0.48)
        # Reach cleanly to kickoff time ("23:35" / "02:00") without bleeding into next match row's top!
        y_bot = min(y_max, odds_y + row_step * 0.64)
        if idx > 0:
            prev_y = anchors[idx - 1][0]
            y_top = max(y_top, (prev_y + odds_y) / 2.0 + 0.003)
        if idx + 1 < len(anchors):
            next_y = anchors[idx + 1][0]
            y_bot = min(y_bot, (odds_y + next_y) / 2.0 + 0.002)
        # Also clamp y_top below any mid-page date banner above this row, and y_bot above any date banner below this row
        for by, _ in date_banners:
            if y_top < by < odds_y:
                y_top = max(y_top, by + 0.010)
            elif odds_y < by < y_bot:
                y_bot = min(y_bot, by - 0.004)

        row_texts = [t for t in body if y_top <= t["y"] <= y_bot]

        # Extract Home & Away lines just above odds_y (track whether sign was explicitly observed)
        h_line: Optional[str] = None
        a_line: Optional[str] = None
        h_raw_line: str = ""
        a_raw_line: str = ""
        for t in row_texts:
            if not (odds_y - row_step * 0.40 <= t["y"] <= odds_y - 0.004):
                continue
            if (h_x0 - 0.04) <= t["x"] <= (h_x1 + 0.02) and h_line is None:
                cand = _clean_line_token(t["text"])
                if cand:
                    h_line = cand
                    h_raw_line = t["text"]
            elif (a_x0 - 0.04) <= t["x"] <= (a_x1 + 0.04) and a_line is None:
                cand = _clean_line_token(t["text"])
                if cand:
                    a_line = cand
                    a_raw_line = t["text"]

        # Cross-fill & cross-validate opposite lines (HKJC home & away lines are ALWAYS mathematical opposites!)
        if h_line and not a_line:
            a_line = _opposite_line(h_line)
        elif a_line and not h_line:
            h_line = _opposite_line(a_line)
        elif h_line and a_line and a_line != _opposite_line(h_line):
            h_has_sign = any(ch in h_raw_line for ch in ("+", "-", "＋", "－", "−"))
            a_has_sign = any(ch in a_raw_line for ch in ("+", "-", "＋", "－", "−"))
            # Trust explicit sign first (e.g. home="1]" missing '-', away="+1]" has explicit '+')
            if a_has_sign and not h_has_sign:
                h_line = _opposite_line(a_line)
            elif h_has_sign and not a_has_sign:
                a_line = _opposite_line(h_line)
            elif "/" in h_line and "/" not in a_line:
                a_line = _opposite_line(h_line)
            elif "/" in a_line and "/" not in h_line:
                h_line = _opposite_line(a_line)
            elif len(h_line) >= len(a_line):
                a_line = _opposite_line(h_line)
            else:
                h_line = _opposite_line(a_line)

        if not h_line or not a_line:
            # Top/bottom cropped incomplete match row -> skip cleanly
            continue

        # Extract left-column texts (x < 0.28): ordered top-to-bottom -> [League, HomeTeam, AwayTeam, KickoffTime]
        left_items = sorted(
            [t for t in row_texts if t["x"] < 0.28],
            key=lambda z: z["y"],
        )

        kickoff: Optional[str] = None
        kickoff_from_eng = False
        non_time_left: List[Dict[str, Any]] = []
        for it in left_items:
            raw_txt = it["text"].strip()
            parsed_t = _parse_time_str(raw_txt)
            if parsed_t:
                # NEVER allow kickoff times (e.g. "02:00", "23:35 C", "04：00") into league/team slots!
                # Require kickoff timestamp to sit strictly below the away team line (y > odds_y + 0.14 * row_step)
                # and prefer crisp engWorker rescued times (marked src='eng_time') over fuzzy chi_tra times.
                if it["y"] > odds_y + row_step * 0.14:
                    is_eng_t = it.get("src") == "eng_time"
                    if kickoff is None or (is_eng_t and not kickoff_from_eng):
                        kickoff = parsed_t
                        kickoff_from_eng = is_eng_t
                continue
            if _parse_date_str(raw_txt) or re.search(r"星期[一二三四五六日天]", raw_txt):
                # NEVER allow mid-page date headers (e.g. "25/12/2026 星期五") into league/team slots!
                continue
            if is_corrupted_text(raw_txt):
                # Skip icon noise ("$→", "1$", "sb"), Japanese katakana, and ad watermarks
                continue
            if float(it.get("h") or 0.02) > 0 and float(it.get("h") or 0.02) < 0.0075:
                # Physically sliced sliver right at top/bottom screen crop edge
                continue
            non_time_left.append(it)

        # Guard against half-cropped bottom match sliced by the 更新時間 footer bar:
        # When odds sit right above the footer (< 0.44 * row_step room) AND kickoff_time was clipped off,
        # the away team is almost always sliced in half -> skip cleanly (next scroll screenshot has it in full!)
        if footer_detected and kickoff is None and (y_max - odds_y) < row_step * 0.44:
            continue

        if len(non_time_left) >= 3:
            if is_corrupted_ocr_team(non_time_left[1]["text"]) or is_corrupted_ocr_team(non_time_left[2]["text"]):
                continue
            cleaned = validate_and_clean_hkjc_fields(
                non_time_left[0]["text"],
                non_time_left[1]["text"],
                non_time_left[2]["text"],
            )
            if not cleaned:
                continue
            league, home_team, away_team = cleaned
        elif (
            not expect_annotations
            and len(non_time_left) == 2
            and abs(non_time_left[0]["y"] - odds_y) <= row_step * 0.32
            and abs(non_time_left[1]["y"] - odds_y) <= row_step * 0.32
            and non_time_left[1]["y"] >= odds_y - 0.005
        ):
            # Pre-match Ask-Image fallback when faint grey league header dropped out on compressed screenshot.
            # Guard: away team MUST sit at/below odds_y (otherwise [league, home] with away cropped off!),
            # and neither slot may look like a league header.
            if is_corrupted_ocr_team(non_time_left[0]["text"]) or is_corrupted_ocr_team(non_time_left[1]["text"]):
                continue
            league = records[-1]["league"] if records else "未知聯賽"
            home_team = clean_hkjc_team(non_time_left[0]["text"])
            away_team = clean_hkjc_team(non_time_left[1]["text"])
            if (
                is_corrupted_ocr_team(home_team)
                or is_corrupted_ocr_team(away_team)
                or home_team == away_team
                or any(tok in home_team or tok in away_team for tok in ("聯賽", "冠軍盃", "超級盃", "錦標", "外圍賽", "歐國外"))
            ):
                continue
        else:
            # Cropped top/bottom row missing league or team
            continue

        # HKJC Asian Handicap mathematical checksum (overround must be realistic 2%..16%)
        inv_sum = (1.0 / h_odds) + (1.0 / a_odds)
        if not (1.02 <= inv_sum <= 1.16) or h_odds < 1.10 or a_odds < 1.10 or h_odds > 6.50 or a_odds > 6.50:
            continue

        result = "PENDING"
        zf: Optional[str] = None
        if expect_annotations:
            result, zf = _detect_row_markings(red_grid, green_grid, odds_y, row_texts)
            # Do NOT count unrecognized / unmarked OR draw/push (-) rows into database!
            if result not in {"HOME_WIN", "AWAY_WIN"}:
                continue

        # Upcoming pre-match screenshot guard: when NO explicit date banner sat above this match
        # (so it fell back to the bottom '更新時間' date, e.g. 29/12 22:15), an upcoming match whose
        # kickoff_time (e.g. 20:55) is already >45 min BEFORE that screenshot timestamp must be next day (30/12)!
        if not expect_annotations and not has_banner_above and kickoff and not date_banners:
            from datetime import datetime as _dt_g, timedelta as _td_g, timezone as _tz_g

            hk_tz_g = _tz_g(_td_g(hours=8))
            ref_dt_g = footer_update_dt or _dt_g.now(hk_tz_g)
            try:
                ko_dt_g = _dt_g.strptime(f"{row_match_date} {kickoff}", "%Y-%m-%d %H:%M").replace(tzinfo=hk_tz_g)
                if ko_dt_g < ref_dt_g - _td_g(minutes=45):
                    row_match_date = (ko_dt_g + _td_g(days=1)).strftime("%Y-%m-%d")
            except Exception:
                pass

        records.append(
            {
                "source_image": filename,
                "match_date": row_match_date,
                "kickoff_time": kickoff,
                "league": league,
                "home_team": home_team,
                "away_team": away_team,
                "home_line": h_line,
                "home_odds": h_odds,
                "away_line": a_line,
                "away_odds": a_odds,
                "result": result,
                "zheng_fan": zf,
            }
        )

    # Chronological midnight-rollover safety net (HKJC lists fixtures strictly in time order):
    # If a screenshot crosses midnight (e.g. 23:35 -> 02:00) and the 2nd date banner was missed by OCR,
    # automatically roll the date forward +1 day so "02:00" matches never get stuck on the previous day!
    if len(records) >= 2:
        from datetime import datetime as _dt, timedelta as _td

        rolled_offset_days = 0
        prev_raw_date = records[0]["match_date"]
        prev_min: Optional[int] = None
        if records[0].get("kickoff_time"):
            try:
                ph, pm = records[0]["kickoff_time"].split(":")
                prev_min = int(ph) * 60 + int(pm)
            except Exception:
                prev_min = None

        for rec in records[1:]:
            cur_raw_date = rec["match_date"]
            cur_min: Optional[int] = None
            if rec.get("kickoff_time"):
                try:
                    ch, cm = rec["kickoff_time"].split(":")
                    cur_min = int(ch) * 60 + int(cm)
                except Exception:
                    cur_min = None

            if cur_raw_date != prev_raw_date:
                # Explicit new date banner already advanced the date -> reset inferred offset
                rolled_offset_days = 0
                prev_raw_date = cur_raw_date
            elif (
                prev_min is not None
                and cur_min is not None
                and cur_min < prev_min - 90
            ):
                # HKJC lists fixtures strictly chronologically: any jump backwards > 90 mins on the same
                # banner date (e.g. 23:45->00:00, 19:00->02:45, 16:00->01:00, 23:00->10:00) is next day (+1d)!
                rolled_offset_days += 1

            if rolled_offset_days > 0:
                try:
                    base_d = _dt.strptime(cur_raw_date, "%Y-%m-%d")
                    rec["match_date"] = (base_d + _td(days=rolled_offset_days)).strftime("%Y-%m-%d")
                except Exception:
                    pass

            if cur_min is not None:
                prev_min = cur_min

    # Final within-image dedupe safety net (prevents duplicate rows if OCR double-emits the same match)
    deduped: List[Dict[str, Any]] = []
    for rec in records:
        dup_idx: Optional[int] = None
        for i, prev in enumerate(deduped):
            if are_same_hkjc_match(prev, rec):
                dup_idx = i
                break
        if dup_idx is None:
            deduped.append(rec)
        else:
            prev = deduped[dup_idx]
            if not prev.get("kickoff_time") and rec.get("kickoff_time"):
                prev["kickoff_time"] = rec["kickoff_time"]
                prev["match_date"] = rec["match_date"]
            if (not prev.get("league") or prev.get("league") == "未知聯賽") and rec.get("league") and rec.get("league") != "未知聯賽":
                prev["league"] = rec["league"]

    return deduped
