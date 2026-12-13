from __future__ import annotations

import base64
import csv
import io
import json
import os
import re
from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

import httpx
from scipy.stats import binomtest

from .database import db_session

# Canonical display order matching HKJC Asian Handicap lines
CANONICAL_LINE_ORDER: List[str] = [
    "0",
    "0/-0.5",
    "0/+0.5",
    "-0.5",
    "+0.5",
    "-0.5/-1",
    "+0.5/+1",
    "-1",
    "+1",
    "-1/-1.5",
    "+1/+1.5",
    "-1.5",
    "+1.5",
    "-1.5/-2",
    "+1.5/+2",
    "-2",
    "+2",
    "-2/-2.5",
    "+2/+2.5",
    "-2.5",
    "+2.5",
    "-2.5/-3",
    "+2.5/+3",
    "-3",
    "+3",
]

LINE_RANK: Dict[str, int] = {line: idx for idx, line in enumerate(CANONICAL_LINE_ORDER)}


def normalize_hkjc_line(raw: str) -> str:
    """Normalize HKJC line strings like '[0/+0.5]' or ' 0 / -0.5 ' -> '0/+0.5'."""
    s = str(raw or "").strip().replace("[", "").replace("]", "").replace(" ", "")
    s = s.replace("−", "-").replace("－", "-").replace("＋", "+")
    # Common numeric conversions if someone passes -0.25 etc.
    numeric_map = {
        "0.0": "0",
        "0.00": "0",
        "-0.25": "0/-0.5",
        "+0.25": "0/+0.5",
        "0.25": "0/+0.5",
        "-0.50": "-0.5",
        "+0.50": "+0.5",
        "0.5": "+0.5",
        "-0.75": "-0.5/-1",
        "+0.75": "+0.5/+1",
        "0.75": "+0.5/+1",
        "-1.0": "-1",
        "+1.0": "+1",
        "1": "+1",
        "-1.25": "-1/-1.5",
        "+1.25": "+1/+1.5",
        "1.25": "+1/+1.5",
        "-1.50": "-1.5",
        "+1.50": "+1.5",
        "1.5": "+1.5",
        "-1.75": "-1.5/-2",
        "+1.75": "+1.5/+2",
        "1.75": "+1.5/+2",
        "-2.0": "-2",
        "+2.0": "+2",
        "2": "+2",
        "-2.25": "-2/-2.5",
        "+2.25": "+2/+2.5",
        "2.25": "+2/+2.5",
        "-2.50": "-2.5",
        "+2.50": "+2.5",
        "2.5": "+2.5",
        "-2.75": "-2.5/-3",
        "+2.75": "+2.5/+3",
        "2.75": "+2.5/+3",
        "-3.0": "-3",
        "+3.0": "+3",
        "3": "+3",
    }
    return numeric_map.get(s, s)


def upsert_pattern_records(records: List[Dict[str, Any]]) -> Dict[str, int]:
    inserted = 0
    updated = 0
    skipped = 0

    with db_session() as conn:
        for r in records:
            try:
                match_date = str(r.get("match_date", "")).strip()
                league = str(r.get("league", "")).strip()
                home_team = str(r.get("home_team", "")).strip()
                away_team = str(r.get("away_team", "")).strip()
                home_line = normalize_hkjc_line(str(r.get("home_line", "")))
                away_line = normalize_hkjc_line(str(r.get("away_line", "")))
                home_odds = float(r["home_odds"])
                away_odds = float(r["away_odds"])
                result = str(r.get("result", "UNMARKED")).strip().upper()
                if result not in {"HOME_WIN", "AWAY_WIN", "PUSH", "UNMARKED"}:
                    result = "UNMARKED"
                zf = r.get("zheng_fan")
                if zf is not None:
                    zf = str(zf).strip()
                    if zf not in {"正", "反"}:
                        zf = None
                kickoff = str(r.get("kickoff_time") or "").strip() or None
                src_img = str(r.get("source_image") or "").strip() or None

                if not match_date or not league or not home_team or not away_team or not home_line or not away_line:
                    skipped += 1
                    continue
                if home_odds <= 1.0 or away_odds <= 1.0:
                    skipped += 1
                    continue

                ex = conn.execute(
                    """
                    SELECT id FROM hkjc_pattern_records
                    WHERE match_date = ? AND home_team = ? AND away_team = ? AND home_line = ?
                    """,
                    (match_date, home_team, away_team, home_line),
                ).fetchone()

                if ex:
                    conn.execute(
                        """
                        UPDATE hkjc_pattern_records
                        SET league = ?, kickoff_time = COALESCE(?, kickoff_time),
                            home_odds = ?, away_line = ?, away_odds = ?,
                            result = ?, zheng_fan = COALESCE(?, zheng_fan),
                            source_image = COALESCE(?, source_image)
                        WHERE id = ?
                        """,
                        (league, kickoff, home_odds, away_line, away_odds, result, zf, src_img, ex["id"]),
                    )
                    updated += 1
                else:
                    conn.execute(
                        """
                        INSERT INTO hkjc_pattern_records (
                            source_image, match_date, kickoff_time, league,
                            home_team, away_team, home_line, home_odds,
                            away_line, away_odds, result, zheng_fan
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            src_img,
                            match_date,
                            kickoff,
                            league,
                            home_team,
                            away_team,
                            home_line,
                            home_odds,
                            away_line,
                            away_odds,
                            result,
                            zf,
                        ),
                    )
                    inserted += 1
            except Exception:
                skipped += 1

    return {"inserted": inserted, "updated": updated, "skipped": skipped}


def compute_pattern_matrix(
    league_filter: Optional[str] = None,
    zheng_fan_filter: Optional[str] = None,
    line_filter: Optional[str] = None,
    side_filter: str = "ALL",  # ALL | HOME | AWAY
    min_count: int = 1,
) -> Dict[str, Any]:
    sql = "SELECT * FROM hkjc_pattern_records WHERE result != 'UNMARKED'"
    params: List[Any] = []
    if league_filter and league_filter != "ALL":
        sql += " AND league = ?"
        params.append(league_filter)
    if zheng_fan_filter and zheng_fan_filter != "ALL":
        sql += " AND zheng_fan = ?"
        params.append(zheng_fan_filter)
    sql += " ORDER BY match_date DESC, id DESC"

    with db_session() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        all_leagues = [
            r["league"]
            for r in conn.execute(
                "SELECT DISTINCT league FROM hkjc_pattern_records ORDER BY league ASC"
            ).fetchall()
        ]
        total_raw_matches = conn.execute(
            "SELECT COUNT(*) FROM hkjc_pattern_records WHERE result != 'UNMARKED'"
        ).fetchone()[0]
        total_images = conn.execute(
            "SELECT COUNT(DISTINCT source_image) FROM hkjc_pattern_records WHERE source_image IS NOT NULL"
        ).fetchone()[0]

    # Expand every match into Home side + Away side entries
    # Structure: by_line[line][odds_str] -> stats
    by_line: Dict[str, Dict[str, Dict[str, Any]]] = defaultdict(dict)
    line_totals: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"pass": 0, "fail": 0, "push": 0, "zheng": 0, "fan": 0}
    )
    league_summary: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"matches": 0, "zheng": 0, "fan": 0, "home_win": 0, "away_win": 0, "push": 0}
    )
    zf_summary: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"matches": 0, "home_win": 0, "away_win": 0, "push": 0}
    )

    for r in rows:
        lg = r["league"]
        res = r["result"]
        zf = r.get("zheng_fan") or "未標"

        league_summary[lg]["matches"] += 1
        if zf == "正":
            league_summary[lg]["zheng"] += 1
        elif zf == "反":
            league_summary[lg]["fan"] += 1
        if res == "HOME_WIN":
            league_summary[lg]["home_win"] += 1
            zf_summary[zf]["home_win"] += 1
        elif res == "AWAY_WIN":
            league_summary[lg]["away_win"] += 1
            zf_summary[zf]["away_win"] += 1
        elif res == "PUSH":
            league_summary[lg]["push"] += 1
            zf_summary[zf]["push"] += 1
        zf_summary[zf]["matches"] += 1

        sides_to_process: List[Tuple[str, str, float, str, str, str]] = []
        if side_filter in ("ALL", "HOME"):
            h_out = "PASS" if res == "HOME_WIN" else ("PUSH" if res == "PUSH" else "FAIL")
            sides_to_process.append(("主", r["home_line"], float(r["home_odds"]), h_out, r["home_team"], r["away_team"]))
        if side_filter in ("ALL", "AWAY"):
            a_out = "PASS" if res == "AWAY_WIN" else ("PUSH" if res == "PUSH" else "FAIL")
            sides_to_process.append(("客", r["away_line"], float(r["away_odds"]), a_out, r["away_team"], r["home_team"]))

        for side_zh, line_str, odds_val, outcome, team_name, opp_name in sides_to_process:
            if line_filter and line_filter != "ALL" and line_str != line_filter:
                continue
            odds_key = f"{odds_val:.2f}"
            if odds_key not in by_line[line_str]:
                by_line[line_str][odds_key] = {
                    "line": line_str,
                    "odds": round(odds_val, 2),
                    "odds_str": odds_key,
                    "pass_count": 0,
                    "fail_count": 0,
                    "push_count": 0,
                    "pass_leagues": defaultdict(int),
                    "fail_leagues": defaultdict(int),
                    "push_leagues": defaultdict(int),
                    "pass_matches": [],
                    "fail_matches": [],
                    "push_matches": [],
                    "zheng_pass": 0,
                    "zheng_fail": 0,
                    "fan_pass": 0,
                    "fan_fail": 0,
                }
            cell = by_line[line_str][odds_key]
            match_item = {
                "date": r["match_date"],
                "league": lg,
                "side": side_zh,
                "team": team_name,
                "opponent": opp_name,
                "zheng_fan": r.get("zheng_fan"),
            }
            if outcome == "PASS":
                cell["pass_count"] += 1
                cell["pass_leagues"][lg] += 1
                cell["pass_matches"].append(match_item)
                line_totals[line_str]["pass"] += 1
                if zf == "正":
                    cell["zheng_pass"] += 1
                elif zf == "反":
                    cell["fan_pass"] += 1
            elif outcome == "FAIL":
                cell["fail_count"] += 1
                cell["fail_leagues"][lg] += 1
                cell["fail_matches"].append(match_item)
                line_totals[line_str]["fail"] += 1
                if zf == "正":
                    cell["zheng_fail"] += 1
                elif zf == "反":
                    cell["fan_fail"] += 1
            else:
                cell["push_count"] += 1
                cell["push_leagues"][lg] += 1
                cell["push_matches"].append(match_item)
                line_totals[line_str]["push"] += 1

            if zf == "正":
                line_totals[line_str]["zheng"] += 1
            elif zf == "反":
                line_totals[line_str]["fan"] += 1

    # Format grouped output sorted canonically by line, then by odds ascending
    sorted_lines = sorted(
        by_line.keys(),
        key=lambda x: (LINE_RANK.get(x, 999), x),
    )

    line_groups = []
    flat_combinations = 0
    for ln in sorted_lines:
        odds_entries = []
        for odds_k in sorted(by_line[ln].keys(), key=lambda x: float(x)):
            c = by_line[ln][odds_k]
            total = c["pass_count"] + c["fail_count"] + c["push_count"]
            if total < min_count:
                continue
            flat_combinations += 1
            decided = c["pass_count"] + c["fail_count"]
            pass_rate = round(c["pass_count"] / decided * 100.0, 1) if decided > 0 else 0.0
            # Exact flat-stake ROI% (assuming full win on ✓, full loss on fail, 0 on push)
            net_units = c["pass_count"] * (c["odds"] - 1.0) - c["fail_count"]
            roi_pct = round(net_units / total * 100.0, 2) if total > 0 else 0.0

            # Statistical significance vs break-even win probability (1 / odds)
            p_val = None
            if decided >= 5:
                be_prob = min(0.99, max(0.01, 1.0 / c["odds"]))
                p_val = round(float(binomtest(c["pass_count"], decided, be_prob).pvalue), 4)

            odds_entries.append(
                {
                    "line": ln,
                    "odds": c["odds"],
                    "odds_str": odds_k,
                    "pass_count": c["pass_count"],
                    "fail_count": c["fail_count"],
                    "push_count": c["push_count"],
                    "total_count": total,
                    "pass_rate_pct": pass_rate,
                    "roi_pct": roi_pct,
                    "p_value": p_val,
                    "significant": bool(p_val is not None and p_val < 0.05 and decided >= 10),
                    "pass_leagues": sorted(
                        [{"league": k, "count": v} for k, v in c["pass_leagues"].items()],
                        key=lambda x: x["count"],
                        reverse=True,
                    ),
                    "fail_leagues": sorted(
                        [{"league": k, "count": v} for k, v in c["fail_leagues"].items()],
                        key=lambda x: x["count"],
                        reverse=True,
                    ),
                    "push_leagues": sorted(
                        [{"league": k, "count": v} for k, v in c["push_leagues"].items()],
                        key=lambda x: x["count"],
                        reverse=True,
                    ),
                    "pass_matches": c["pass_matches"],
                    "fail_matches": c["fail_matches"],
                    "push_matches": c["push_matches"],
                    "zheng_pass": c["zheng_pass"],
                    "zheng_fail": c["zheng_fail"],
                    "fan_pass": c["fan_pass"],
                    "fan_fail": c["fan_fail"],
                }
            )

        if odds_entries:
            lt = line_totals[ln]
            dec = lt["pass"] + lt["fail"]
            line_groups.append(
                {
                    "line": ln,
                    "pass_total": lt["pass"],
                    "fail_total": lt["fail"],
                    "push_total": lt["push"],
                    "pass_rate_pct": round(lt["pass"] / dec * 100.0, 1) if dec > 0 else 0.0,
                    "odds_count": len(odds_entries),
                    "entries": odds_entries,
                }
            )

    leagues_out = sorted(
        [{"league": k, **v} for k, v in league_summary.items()],
        key=lambda x: x["matches"],
        reverse=True,
    )
    zf_out = [{"label": k, **v} for k, v in zf_summary.items()]

    return {
        "summary": {
            "total_matches": total_raw_matches,
            "filtered_matches": len(rows),
            "total_images": total_images,
            "leagues_count": len(all_leagues),
            "unique_line_odds": flat_combinations,
        },
        "available_leagues": all_leagues,
        "available_lines": sorted_lines,
        "zheng_fan_summary": zf_out,
        "league_summary": leagues_out,
        "line_groups": line_groups,
        "raw_records": rows[:300],
    }


def lookup_line_odds(
    line: str,
    odds: float,
    league: Optional[str] = None,
    tolerance: float = 0.03,
) -> Dict[str, Any]:
    norm_line = normalize_hkjc_line(line)
    matrix = compute_pattern_matrix(
        league_filter=league if league and league != "ALL" else None,
        line_filter=norm_line,
        min_count=1,
    )
    exact = None
    nearby: List[Dict[str, Any]] = []
    near_pass = near_fail = near_push = 0
    near_net = 0.0

    for grp in matrix["line_groups"]:
        for e in grp["entries"]:
            if abs(e["odds"] - odds) < 0.005:
                exact = e
            if abs(e["odds"] - odds) <= tolerance + 1e-6:
                nearby.append(e)
                near_pass += e["pass_count"]
                near_fail += e["fail_count"]
                near_push += e["push_count"]
                near_net += e["pass_count"] * (e["odds"] - 1.0) - e["fail_count"]

    near_total = near_pass + near_fail + near_push
    near_decided = near_pass + near_fail
    return {
        "query": {"line": norm_line, "odds": round(odds, 2), "league": league or "ALL", "tolerance": tolerance},
        "exact": exact,
        "nearby_summary": {
            "pass_count": near_pass,
            "fail_count": near_fail,
            "push_count": near_push,
            "total_count": near_total,
            "pass_rate_pct": round(near_pass / near_decided * 100.0, 1) if near_decided else 0.0,
            "roi_pct": round(near_net / near_total * 100.0, 2) if near_total else 0.0,
        },
        "nearby_entries": nearby,
    }


def export_pattern_matrix_csv() -> str:
    data = compute_pattern_matrix(min_count=1)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "讓球盤口",
            "精確賠率",
            "剔(能過關)次數",
            "剔-聯賽及球隊明細",
            "冇剔/劃走(不能過關)次數",
            "冇剔-聯賽及球隊明細",
            "紅橫線(走盤)次數",
            "走盤-聯賽及球隊明細",
            "總出現次數",
            "過關率%",
            "實戰ROI%",
            "p-value",
            "正(過/輸)",
            "反(過/輸)",
        ]
    )
    for grp in data["line_groups"]:
        for e in grp["entries"]:
            p_lg = "；".join(
                f"{m['league']} {m['side']}{m['team']}(vs{m['opponent']})" for m in e["pass_matches"]
            )
            f_lg = "；".join(
                f"{m['league']} {m['side']}{m['team']}(vs{m['opponent']})" for m in e["fail_matches"]
            )
            u_lg = "；".join(
                f"{m['league']} {m['side']}{m['team']}(vs{m['opponent']})" for m in e["push_matches"]
            )
            writer.writerow(
                [
                    e["line"],
                    e["odds_str"],
                    e["pass_count"],
                    p_lg,
                    e["fail_count"],
                    f_lg,
                    e["push_count"],
                    u_lg,
                    e["total_count"],
                    f"{e['pass_rate_pct']}%",
                    f"{e['roi_pct']}%",
                    e["p_value"] if e["p_value"] is not None else "",
                    f"{e['zheng_pass']}/{e['zheng_fail']}",
                    f"{e['fan_pass']}/{e['fan_fail']}",
                ]
            )
    return "\ufeff" + buf.getvalue()


VISION_PROMPT = """你係專門解析香港馬會「足智彩 — 讓球」手機 App 截圖嘅高精準 OCR 分析器。
請仔細閱讀截圖中每一個**完整顯示**嘅賽事行（頂部或底部被裁切、缺少隊名或缺少讓球盤口線嘅殘缺行請略過）。

每場賽事通常包含：
- 頂部日期列：例如 `02/10/2026 星期五`（轉換成 `YYYY-MM-DD`，例如 `2026-10-02`）
- 聯賽名稱（繁體中文，例如 `英格蘭超級聯賽`、`日本乙組聯賽`、`歐洲國家聯賽`）
- 主隊名稱（第一行粗體）同 客隊名稱（第二行粗體）
- 開波時間（例如 `21:00`）
- 主隊讓球盤口 `[...]` 同賠率（例如 `[0/+0.5]`、`1.91`）
- 客隊讓球盤口 `[...]` 同賠率（例如 `[0/-0.5]`、`1.85`）
- 用戶手寫嘅紅色／綠色標記：
  1. `result`：
     - 如果**主隊**方格有**紅剔 ✓**（或未劃走嘅綠剔 ✓） -> `"HOME_WIN"`
     - 如果**客隊**方格有**紅剔 ✓**（或未劃走嘅綠剔 ✓） -> `"AWAY_WIN"`
     - 注意：如果某邊原本係綠色剔但被紅筆塗掉／劃走，而另一邊畫咗紅剔，以紅剔嗰邊為準！
     - 如果一條**紅色橫線**同時穿過／連接主客兩個方格 -> `"PUSH"`（走盤）
     - 如果主客兩邊都完全冇任何剔或橫線標記 -> `"UNMARKED"`
  2. `zheng_fan`：
     - 賽事中間手寫紅字係「正」 -> `"正"`
     - 賽事中間手寫紅字係「反」 -> `"反"`
     - 冇寫字 -> `null`

請只輸出純 JSON 陣列（唔好加任何解釋文字或 markdown 以外文字），格式如下：
[
  {
    "match_date": "2026-09-20",
    "kickoff_time": "21:00",
    "league": "英格蘭超級聯賽",
    "home_team": "曼城",
    "away_team": "新特蘭",
    "home_line": "-1.5/-2",
    "home_odds": 2.06,
    "away_line": "+1.5/+2",
    "away_odds": 1.73,
    "result": "HOME_WIN",
    "zheng_fan": "正"
  }
]"""


async def parse_hkjc_screenshot_with_gemini(
    image_bytes: bytes,
    mime_type: str,
    filename: str,
    api_key: Optional[str] = None,
) -> List[Dict[str, Any]]:
    key = (api_key or os.getenv("GEMINI_API_KEY", "")).strip()
    if not key:
        raise ValueError("請提供 Gemini API Key（可於 Google AI Studio 免費申請，或設定環境變數 GEMINI_API_KEY）")

    b64_img = base64.b64encode(image_bytes).decode("ascii")
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": VISION_PROMPT},
                    {"inline_data": {"mime_type": mime_type or "image/jpeg", "data": b64_img}},
                ]
            }
        ],
        "generationConfig": {
            "temperature": 0.0,
            "responseMimeType": "application/json",
        },
    }

    models_to_try = ["gemini-2.5-flash", "gemini-2.0-flash"]
    last_err = None
    async with httpx.AsyncClient(timeout=45.0) as client:
        for model in models_to_try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={key}"
            resp = await client.post(url, json=payload)
            if resp.status_code == 200:
                data = resp.json()
                text = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "[]")
                )
                # Strip markdown code fences if present
                cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.IGNORECASE)
                parsed = json.loads(cleaned)
                if not isinstance(parsed, list):
                    return []
                for item in parsed:
                    if isinstance(item, dict):
                        item["source_image"] = filename
                return parsed
            last_err = f"HTTP {resp.status_code}: {resp.text[:240]}"
            if resp.status_code in (400, 401, 403):
                break

    raise RuntimeError(f"Gemini Vision 解析失敗 ({filename}): {last_err}")


def seed_initial_7_screenshots() -> Dict[str, int]:
    """
    Pre-verified 40 complete annotated matches extracted from the user's first 7 HKJC screenshots.
    Safe to run multiple times (idempotent upsert).
    """
    sample_records: List[Dict[str, Any]] = [
        # Image 1: 02/10/2026
        {"source_image": "sample_01.jpg", "match_date": "2026-10-02", "kickoff_time": "10:00", "league": "中北美國家聯賽", "home_team": "尼加拉瓜", "away_team": "哥斯達黎加", "home_line": "+1.5/+2", "home_odds": 1.93, "away_line": "-1.5/-2", "away_odds": 1.83, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_01.jpg", "match_date": "2026-10-02", "kickoff_time": "14:00", "league": "亞運女足", "home_team": "中國女足", "away_team": "南韓女足", "home_line": "0/+0.5", "home_odds": 1.86, "away_line": "0/-0.5", "away_odds": 1.90, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_01.jpg", "match_date": "2026-10-02", "kickoff_time": "17:00", "league": "東盟盃", "home_team": "泰國", "away_team": "菲律賓", "home_line": "-0.5/-1", "home_odds": 1.77, "away_line": "+0.5/+1", "away_odds": 1.95, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_01.jpg", "match_date": "2026-10-02", "kickoff_time": "17:00", "league": "東盟盃", "home_team": "越南", "away_team": "巴基斯坦", "home_line": "-2/-2.5", "home_odds": 1.80, "away_line": "+2/+2.5", "away_odds": 1.92, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_01.jpg", "match_date": "2026-10-02", "kickoff_time": "18:30", "league": "亞運女足", "home_team": "日本女足", "away_team": "北韓女足", "home_line": "0/-0.5", "home_odds": 1.85, "away_line": "0/+0.5", "away_odds": 1.91, "result": "AWAY_WIN", "zheng_fan": "反"},
        # Image 2: 02/10/2026
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "02:45", "league": "歐洲國家聯賽", "home_team": "德國", "away_team": "塞爾維亞", "home_line": "-2", "home_odds": 1.90, "away_line": "+2", "away_odds": 1.86, "result": "PUSH", "zheng_fan": "正"},
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "02:45", "league": "歐洲國家聯賽", "home_team": "希臘", "away_team": "荷蘭", "home_line": "0/+0.5", "home_odds": 2.00, "away_line": "0/-0.5", "away_odds": 1.77, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "02:45", "league": "歐洲國家聯賽", "home_team": "丹麥", "away_team": "葡萄牙", "home_line": "0/+0.5", "home_odds": 2.03, "away_line": "0/-0.5", "away_odds": 1.75, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "02:45", "league": "歐洲國家聯賽", "home_team": "威爾斯", "away_team": "挪威", "home_line": "+1/+1.5", "home_odds": 1.86, "away_line": "-1/-1.5", "away_odds": 1.90, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "03:00", "league": "女子歐洲聯賽冠軍盃", "home_team": "曼城女足", "away_team": "皇家馬德里女足", "home_line": "-0.5/-1", "home_odds": 1.80, "away_line": "+0.5/+1", "away_odds": 1.90, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_02.jpg", "match_date": "2026-10-02", "kickoff_time": "06:00", "league": "中北美國家聯賽", "home_team": "庫拉索", "away_team": "千里達", "home_line": "-1", "home_odds": 1.98, "away_line": "+1", "away_odds": 1.79, "result": "PUSH", "zheng_fan": "正"},
        # Image 3: 29/09/2026
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "20:00", "league": "非國盃外圍賽", "home_team": "科摩羅", "away_team": "納米比亞", "home_line": "0/-0.5", "home_odds": 1.71, "away_line": "0/+0.5", "away_odds": 2.05, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "20:30", "league": "東盟盃", "home_team": "泰國", "away_team": "越南", "home_line": "0/-0.5", "home_odds": 1.86, "away_line": "0/+0.5", "away_odds": 1.90, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "21:00", "league": "非國盃外圍賽", "home_team": "埃塞俄比亞", "away_team": "塞內加爾", "home_line": "+1.5/+2", "home_odds": 1.65, "away_line": "-1.5/-2", "away_odds": 2.17, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "21:00", "league": "非國盃外圍賽", "home_team": "萊索托", "away_team": "摩洛哥", "home_line": "+3", "home_odds": 1.90, "away_line": "-3", "away_odds": 1.83, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "22:00", "league": "U21歐國外", "home_team": "斯洛文尼亞U21", "away_team": "以色列U21", "home_line": "0/-0.5", "home_odds": 1.82, "away_line": "0/+0.5", "away_odds": 1.95, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_03.jpg", "match_date": "2026-09-29", "kickoff_time": "22:35", "league": "阿聯酋總統盃", "home_team": "富吉拉FC", "away_team": "艾查捷拉艾哈姆拉", "home_line": "-1/-1.5", "home_odds": 1.85, "away_line": "+1/+1.5", "away_odds": 1.91, "result": "HOME_WIN", "zheng_fan": "反"},
        # Image 4: 27/09/2026
        {"source_image": "sample_04.jpg", "match_date": "2026-09-27", "kickoff_time": "04:30", "league": "國際賽", "home_team": "美國", "away_team": "秘魯", "home_line": "-1/-1.5", "home_odds": 1.88, "away_line": "+1/+1.5", "away_odds": 1.88, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_04.jpg", "match_date": "2026-09-27", "kickoff_time": "05:28", "league": "巴西乙組聯賽", "home_team": "戈亞斯", "away_team": "戈亞尼恩斯", "home_line": "0", "home_odds": 1.79, "away_line": "0", "away_odds": 1.98, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_04.jpg", "match_date": "2026-09-27", "kickoff_time": "06:00", "league": "墨西哥甲組聯賽", "home_team": "特拉斯卡拉", "away_team": "坎昆FC", "home_line": "0/-0.5", "home_odds": 2.05, "away_line": "0/+0.5", "away_odds": 1.74, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_04.jpg", "match_date": "2026-09-27", "kickoff_time": "06:50", "league": "墨西哥超級聯賽", "home_team": "藍十字", "away_team": "托盧卡", "home_line": "0", "home_odds": 1.88, "away_line": "0", "away_odds": 1.88, "result": "PUSH", "zheng_fan": "正"},
        {"source_image": "sample_04.jpg", "match_date": "2026-09-27", "kickoff_time": "07:00", "league": "國際賽", "home_team": "加拿大", "away_team": "智利", "home_line": "-0.5/-1", "home_odds": 1.79, "away_line": "+0.5/+1", "away_odds": 1.98, "result": "HOME_WIN", "zheng_fan": "正"},
        # Image 5: 26/09/2026
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "14:00", "league": "亞運男足", "home_team": "中國男亞足", "away_team": "泰國男亞足", "home_line": "0/-0.5", "home_odds": 1.90, "away_line": "0/+0.5", "away_odds": 1.86, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "16:00", "league": "日本乙組聯賽", "home_team": "秋田藍閃電", "away_team": "新潟天鵝", "home_line": "0/-0.5", "home_odds": 2.00, "away_line": "0/+0.5", "away_odds": 1.77, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "16:00", "league": "日本乙組聯賽", "home_team": "磐城FC", "away_team": "仙台維加泰", "home_line": "0/+0.5", "home_odds": 2.03, "away_line": "0/-0.5", "away_odds": 1.75, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "16:00", "league": "日本乙組聯賽", "home_team": "磐田山葉", "away_team": "八戶雲羅里", "home_line": "-1", "home_odds": 1.80, "away_line": "+1", "away_odds": 1.97, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "16:00", "league": "日本乙組聯賽", "home_team": "RB大宮松鼠", "away_team": "甲府風林", "home_line": "-0.5/-1", "home_odds": 1.74, "away_line": "+0.5/+1", "away_odds": 2.05, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_05.jpg", "match_date": "2026-09-26", "kickoff_time": "16:00", "league": "日本乙組聯賽", "home_team": "德島漩渦", "away_team": "櫪木城", "home_line": "0", "home_odds": 1.76, "away_line": "0", "away_odds": 2.02, "result": "HOME_WIN", "zheng_fan": "正"},
        # Image 6: 20/09/2026
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "18:30", "league": "意大利甲組聯賽", "home_team": "費倫天拿", "away_team": "拿玻里", "home_line": "0/+0.5", "home_odds": 1.91, "away_line": "0/-0.5", "away_odds": 1.85, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "19:00", "league": "蘇格蘭超級聯賽", "home_team": "些路迪", "away_team": "格拉斯哥流浪", "home_line": "0/-0.5", "home_odds": 1.89, "away_line": "0/+0.5", "away_odds": 1.87, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "19:00", "league": "英格蘭冠軍聯賽", "home_team": "狼隊", "away_team": "西布朗", "home_line": "-0.5/-1", "home_odds": 2.02, "away_line": "+0.5/+1", "away_odds": 1.76, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "19:30", "league": "德國乙組聯賽", "home_team": "漢諾威", "away_team": "波琴", "home_line": "-0.5/-1", "home_odds": 2.00, "away_line": "+0.5/+1", "away_odds": 1.77, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "19:30", "league": "德國乙組聯賽", "home_team": "比勒費爾德", "away_team": "海登咸", "home_line": "0/-0.5", "home_odds": 1.86, "away_line": "0/+0.5", "away_odds": 1.90, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_06.jpg", "match_date": "2026-09-20", "kickoff_time": "19:30", "league": "德國乙組聯賽", "home_team": "科特布斯", "away_team": "聖保利", "home_line": "0/+0.5", "home_odds": 1.98, "away_line": "0/-0.5", "away_odds": 1.79, "result": "HOME_WIN", "zheng_fan": "正"},
        # Image 7: 20/09/2026
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "20:00", "league": "西班牙甲組聯賽", "home_team": "基達菲", "away_team": "馬拉加", "home_line": "0/-0.5", "home_odds": 1.80, "away_line": "0/+0.5", "away_odds": 1.97, "result": "HOME_WIN", "zheng_fan": "反"},
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "20:00", "league": "丹麥超級聯賽", "home_team": "邦比", "away_team": "哥本哈根", "home_line": "0/+0.5", "home_odds": 1.90, "away_line": "0/-0.5", "away_odds": 1.86, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "20:00", "league": "瑞典超級聯賽", "home_team": "佐加頓斯", "away_team": "艾夫斯堡", "home_line": "-1", "home_odds": 1.88, "away_line": "+1", "away_odds": 1.88, "result": "AWAY_WIN", "zheng_fan": "反"},
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "20:30", "league": "荷蘭甲組聯賽", "home_team": "川迪", "away_team": "燕豪芬", "home_line": "0/+0.5", "home_odds": 1.84, "away_line": "0/-0.5", "away_odds": 1.92, "result": "HOME_WIN", "zheng_fan": "正"},
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "20:30", "league": "英格蘭冠軍聯賽", "home_team": "諾域治", "away_team": "保頓", "home_line": "-1", "home_odds": 1.83, "away_line": "+1", "away_odds": 1.93, "result": "AWAY_WIN", "zheng_fan": "正"},
        {"source_image": "sample_07.jpg", "match_date": "2026-09-20", "kickoff_time": "21:00", "league": "英格蘭超級聯賽", "home_team": "曼城", "away_team": "新特蘭", "home_line": "-1.5/-2", "home_odds": 2.06, "away_line": "+1.5/+2", "away_odds": 1.73, "result": "HOME_WIN", "zheng_fan": "正"},
    ]
    return upsert_pattern_records(sample_records)


def delete_pattern_record(record_id: int) -> None:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM hkjc_pattern_records WHERE id = ?", (record_id,))
        if cur.rowcount == 0:
            raise ValueError("Record not found")
