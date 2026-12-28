from __future__ import annotations

import math
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from scipy.optimize import minimize

from .database import query_matches
from .models.analytics import get_fitted_models
from .models.dixon_coles import DixonColesModel, asian_handicap_outcome
from .team_zh import LEAGUE_ZH_TO_CODE, to_en_team


def normalize_ab_code(val: Optional[str]) -> Optional[str]:
    if val is None:
        return None
    s = str(val).strip().upper()
    if s in {"A", "正"}:
        return "A"
    if s in {"B", "反"}:
        return "B"
    return None


def hkjc_line_to_float(line_str: str) -> Optional[float]:
    s = str(line_str or "").strip().replace("[", "").replace("]", "").replace(" ", "")
    s = s.replace("−", "-").replace("－", "-").replace("＋", "+")
    if not s:
        return None
    if "/" in s:
        parts = s.split("/")
        try:
            return round((float(parts[0]) + float(parts[1])) / 2.0, 2)
        except ValueError:
            return None
    try:
        return round(float(s), 2)
    except ValueError:
        return None


def classify_league_category(league: str) -> str:
    """Group 112 HKJC leagues into clean League Types (聯賽種類) for hierarchical pooling & UI."""
    lg = (league or "").strip()
    if lg in {"英格蘭超級聯賽", "西班牙甲組聯賽", "意大利甲組聯賽", "德國甲組聯賽", "法國甲組聯賽"}:
        return "歐洲五大聯賽"
    if "女子" in lg or "女足" in lg:
        return "女子賽事"
    if any(k in lg for k in ("歐聯", "歐洲聯賽冠軍盃", "歐霸", "歐洲協會", "歐洲國家聯賽", "歐國外", "世盃", "國際賽", "非國盃", "東盟盃", "東南亞", "海灣盃", "亞運", "中北美國家", "中北美洲冠軍", "亞冠", "南美自由盃", "南美球會盃", "北美聯賽盃")):
        return "洲際盃賽 / 國際賽"
    if any(k in lg for k in ("日本", "日職", "日乙", "南韓", "澳洲", "泰國", "沙特", "阿聯酋", "卡塔爾")):
        return "亞洲 / 澳職聯賽"
    if any(k in lg for k in ("美國", "墨西哥", "巴西", "阿根廷", "智利", "烏拉圭")):
        return "美洲聯賽"
    if any(k in lg for k in ("英格蘭", "西班牙", "意大利", "德國", "法國", "荷蘭", "葡萄牙", "比利時", "蘇格蘭", "瑞士", "奧地利", "丹麥", "挪威", "瑞典", "芬蘭", "俄羅斯", "土耳其", "希臘", "波蘭")):
        return "歐洲各級聯賽 / 盃賽"
    return "其他聯賽 / 盃賽"


def classify_odds_band(odds: float) -> str:
    if odds < 1.75:
        return "超低水 (<1.75)"
    if odds < 1.84:
        return "低水 (1.75-1.83)"
    if odds < 1.91:
        return "中水 (1.84-1.90)"
    if odds < 2.00:
        return "中高水 (1.91-1.99)"
    return "高水 (2.00+)"


ODDS_BAND_ORDER = [
    "超低水 (<1.75)",
    "低水 (1.75-1.83)",
    "中水 (1.84-1.90)",
    "中高水 (1.91-1.99)",
    "高水 (2.00+)",
]


def _parse_date_ord(date_str: str) -> Optional[int]:
    s = str(date_str or "").strip()[:10]
    if len(s) < 10:
        return None
    try:
        return datetime.strptime(s, "%Y-%m-%d").toordinal()
    except ValueError:
        return None


def _sigmoid(z: float) -> float:
    if z >= 0:
        ez = math.exp(-min(z, 35.0))
        return 1.0 / (1.0 + ez)
    ez = math.exp(max(z, -35.0))
    return ez / (1.0 + ez)


def _logit(p: float) -> float:
    p_c = min(0.995, max(0.005, p))
    return math.log(p_c / (1.0 - p_c))


def _describe_line_shift(prev_line: Optional[str], curr_line: Optional[str]) -> str:
    pf = hkjc_line_to_float(prev_line or "")
    cf = hkjc_line_to_float(curr_line or "")
    if pf is None or cf is None:
        return "盤口參考"
    diff = round(cf - pf, 2)
    if abs(diff) < 0.01:
        return "與上輪同盤口"
    if diff < 0:
        return f"讓球加深 {abs(diff):g} 球"
    return f"讓球變淺/受讓 +{diff:g} 球"


def classify_side_ab_4col(
    a_pass: int,
    a_fail: int,
    b_pass: int,
    b_fail: int,
) -> Dict[str, Any]:
    """
    Step 1 of the A/B Closed-Loop System:
    Strictly classify a [line]@odds using all 4 counts (A過 / A唔過 | B過 / B唔過).
    100% symmetric between A and B.
    """
    a_tot = a_pass + a_fail
    b_tot = b_pass + b_fail
    a_rate = (a_pass / a_tot) if a_tot > 0 else None
    b_rate = (b_pass / b_tot) if b_tot > 0 else None
    a_fail_rate = (a_fail / a_tot) if a_tot > 0 else None
    b_fail_rate = (b_fail / b_tot) if b_tot > 0 else None

    if a_tot >= 2 and b_tot >= 2 and a_rate is not None and b_rate is not None and a_rate >= 0.65 and b_rate >= 0.65:
        ab_class = "UNIVERSAL"
        ab_class_label = "★ 通殺倍率（A/B皆過 · 勿反買）"
    elif a_tot >= 2 and b_tot >= 2 and a_rate is not None and b_rate is not None and a_rate <= 0.35 and b_rate <= 0.35:
        ab_class = "COLD"
        ab_class_label = "❄️ 雙冷倍率（A/B常唔過）"
    elif (
        (a_tot >= 2 and b_tot >= 2 and a_rate is not None and b_rate is not None and a_rate >= 0.65 and b_rate <= 0.35 and (a_rate - b_rate) >= 0.35)
        or (a_tot >= 3 and a_rate is not None and a_rate >= 0.75 and (b_tot == 0 or (b_rate is not None and b_rate <= 0.35)))
        or (b_tot >= 3 and b_fail_rate is not None and b_fail_rate >= 0.80 and (a_tot == 0 or (a_rate is not None and a_rate >= 0.65)))
    ):
        ab_class = "A_BELONG"
        ab_class_label = "🅰️ 屬 A 盤（A過 · B唔過）"
    elif (
        (a_tot >= 2 and b_tot >= 2 and a_rate is not None and b_rate is not None and b_rate >= 0.65 and a_rate <= 0.35 and (b_rate - a_rate) >= 0.35)
        or (b_tot >= 3 and b_rate is not None and b_rate >= 0.75 and (a_tot == 0 or (a_rate is not None and a_rate <= 0.35)))
        or (a_tot >= 3 and a_fail_rate is not None and a_fail_rate >= 0.80 and (b_tot == 0 or (b_rate is not None and b_rate >= 0.65)))
    ):
        ab_class = "B_BELONG"
        ab_class_label = "🅱️ 屬 B 盤（B過 · A唔過）"
    else:
        ab_class = "MIXED"
        ab_class_label = "⏳ 待累積／混合"

    return {
        "a_pass": a_pass,
        "a_fail": a_fail,
        "a_total": a_tot,
        "a_win_pct": round(a_rate * 100.0, 1) if a_rate is not None else None,
        "a_fail_pct": round(a_fail_rate * 100.0, 1) if a_fail_rate is not None else None,
        "b_pass": b_pass,
        "b_fail": b_fail,
        "b_total": b_tot,
        "b_win_pct": round(b_rate * 100.0, 1) if b_rate is not None else None,
        "b_fail_pct": round(b_fail_rate * 100.0, 1) if b_fail_rate is not None else None,
        "ab_class": ab_class,
        "ab_class_label": ab_class_label,
    }


def _infer_code_from_dictionaries(
    home_line: str,
    home_odds: float,
    away_line: str,
    away_odds: float,
    result: str,
    side_exact_all: Dict[Tuple[str, str], Dict[str, Any]],
    pair_index: Dict[Tuple[str, str, str, str], Dict[str, Any]],
    allow_tier2: bool = False,
) -> Tuple[Optional[str], str, Optional[str]]:
    """
    Dictionary-based Step-3 inference (100% side-invariant):
    - Tier-1 (EXACT_PAIR / PROVEN_4COL, ~87% pure): safe to permanently auto-save to DB `zheng_fan`.
    - Tier-2 (allow_tier2=True, standard 4-col A_BELONG/B_BELONG, ~84% pure): used for live league
      cycle tracking & brand-new 1-match leagues without polluting permanent dictionary counts.
    Returns (inferred_code, method, reason_text).
    """
    if result not in ("HOME_WIN", "AWAY_WIN"):
        return None, "NONE", None
    hl, al = str(home_line).strip(), str(away_line).strip()
    ho_s, ao_s = f"{round(float(home_odds), 2):.2f}", f"{round(float(away_odds), 2):.2f}"
    home_won = (result == "HOME_WIN")

    # 1. Exact 0.00 Pair polarity check (including mirrored home/away pair!)
    p_dir = pair_index.get((hl, ho_s, al, ao_s))
    p_mir = pair_index.get((al, ao_s, hl, ho_s))
    pa_hw = (p_dir["a_home_wins"] if p_dir else 0) + (p_mir["a_away_wins"] if p_mir else 0)
    pa_aw = (p_dir["a_away_wins"] if p_dir else 0) + (p_mir["a_home_wins"] if p_mir else 0)
    pb_hw = (p_dir["b_home_wins"] if p_dir else 0) + (p_mir["b_away_wins"] if p_mir else 0)
    pb_aw = (p_dir["b_away_wins"] if p_dir else 0) + (p_mir["b_home_wins"] if p_mir else 0)
    pa_tot = pa_hw + pa_aw
    pb_tot = pb_hw + pb_aw

    # Skip universal golden pairs (both A & B win same side -> cannot tell A from B!)
    if pa_tot >= 2 and pb_tot >= 2:
        pa_hr = pa_hw / pa_tot
        pb_hr = pb_hw / pb_tot
        if (pa_hr >= 0.65 and pb_hr >= 0.65) or (pa_hr <= 0.35 and pb_hr <= 0.35):
            return None, "UNIVERSAL", "此組 0.00 配對屬 A/B 通殺盤，兩盤皆過同一邊，不強制判定 A/B"
        if abs(pa_hr - pb_hr) >= 0.45 and ((pa_hw > pa_aw and pb_aw > pb_hw) or (pa_aw > pa_hw and pb_hw > pb_aw)):
            a_wins_home = pa_hw > pa_aw
            inferred = "A" if (home_won == a_wins_home) else "B"
            win_tag = f"[{hl}]@{ho_s}" if home_won else f"[{al}]@{ao_s}"
            return (
                inferred,
                "EXACT_PAIR",
                f"0.00 開關反轉配對命中：贏盤 {win_tag} 符合 {inferred} 盤過關方向",
            )

    # 2. High-purity Tier-1 4-Column single-side proof (strictly requires BOTH A>=2 and B>=2!)
    def _strict_proven(rec: Dict[str, Any]) -> str:
        at = rec["a_pass"] + rec["a_fail"]
        bt = rec["b_pass"] + rec["b_fail"]
        if at >= 2 and bt >= 2:
            ar = rec["a_pass"] / at
            br = rec["b_pass"] / bt
            if ar >= 0.65 and br >= 0.65:
                return "UNIVERSAL"
            if ar >= 0.70 and br <= 0.30 and (ar - br) >= 0.50:
                return "A_PROVEN"
            if br >= 0.70 and ar <= 0.30 and (br - ar) >= 0.50:
                return "B_PROVEN"
        return "NONE"

    win_key = (hl, ho_s) if home_won else (al, ao_s)
    lose_key = (al, ao_s) if home_won else (hl, ho_s)
    w_rec = side_exact_all.get(win_key, {"a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    l_rec = side_exact_all.get(lose_key, {"a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    w_cls = _strict_proven(w_rec)
    l_cls = _strict_proven(l_rec)

    w_tag = f"[{win_key[0]}]@{win_key[1]}"
    l_tag = f"[{lose_key[0]}]@{lose_key[1]}"
    if w_cls == "UNIVERSAL":
        return None, "UNIVERSAL", f"贏盤 {w_tag} 屬 A/B 通殺倍率，不強制改判 A/B"

    if w_cls == "A_PROVEN" and l_cls != "A_PROVEN":
        return (
            "A",
            "PROVEN_4COL",
            f"贏盤 {w_tag} 屬高純度 A 盤倍率（A {w_rec['a_pass']}過/{w_rec['a_fail']}唔過 · B {w_rec['b_pass']}過/{w_rec['b_fail']}唔過）",
        )
    if w_cls == "B_PROVEN" and l_cls != "B_PROVEN":
        return (
            "B",
            "PROVEN_4COL",
            f"贏盤 {w_tag} 屬高純度 B 盤倍率（B {w_rec['b_pass']}過/{w_rec['b_fail']}唔過 · A {w_rec['a_pass']}過/{w_rec['a_fail']}唔過）",
        )

    # 3. Tier-2 standard 4-column classification (for live league cycle tracking & new 1-match leagues!)
    if allow_tier2:
        w_4c = classify_side_ab_4col(w_rec["a_pass"], w_rec["a_fail"], w_rec["b_pass"], w_rec["b_fail"])
        l_4c = classify_side_ab_4col(l_rec["a_pass"], l_rec["a_fail"], l_rec["b_pass"], l_rec["b_fail"])
        if w_4c["ab_class"] == "UNIVERSAL":
            return None, "UNIVERSAL", f"贏盤 {w_tag} 屬 A/B 通殺倍率，不強制改判 A/B"
        if w_4c["ab_class"] == "A_BELONG" and l_4c["ab_class"] != "A_BELONG":
            return (
                "A",
                "TIER2_4COL",
                f"贏盤 {w_tag} 屬 A 盤倍率（A {w_4c['a_pass']}過/{w_4c['a_fail']}唔過 · B {w_4c['b_pass']}過/{w_4c['b_fail']}唔過）",
            )
        if w_4c["ab_class"] == "B_BELONG" and l_4c["ab_class"] != "B_BELONG":
            return (
                "B",
                "TIER2_4COL",
                f"贏盤 {w_tag} 屬 B 盤倍率（B {w_4c['b_pass']}過/{w_4c['b_fail']}唔過 · A {w_4c['a_pass']}過/{w_4c['a_fail']}唔過）",
            )
        if l_4c["ab_class"] == "B_BELONG" and w_4c["ab_class"] not in ("B_BELONG", "UNIVERSAL"):
            return (
                "A",
                "TIER2_OPP_FAIL",
                f"對面 {l_tag}（B 盤倍率）未能過關 → 判定此場屬 A 盤",
            )
        if l_4c["ab_class"] == "A_BELONG" and w_4c["ab_class"] not in ("A_BELONG", "UNIVERSAL"):
            return (
                "B",
                "TIER2_OPP_FAIL",
                f"對面 {l_tag}（A 盤倍率）未能過關 → 判定此場屬 B 盤",
            )

    return None, "NONE", None


def _quick_step2_pick(
    hl: str,
    ho_s: str,
    al: str,
    ao_s: str,
    code_tag: str,
    side_exact_all: Dict[Tuple[str, str], Dict[str, Any]],
    pair_index: Dict[Tuple[str, str, str, str], Dict[str, Any]],
) -> Optional[str]:
    """
    Lightweight, side-invariant Step-2 P1/P2 pick evaluator for chronological Step-3
    stay/switch tracking inside `_build_league_cycle_states`.
    """
    p_dir = pair_index.get((hl, ho_s, al, ao_s))
    p_mir = pair_index.get((al, ao_s, hl, ho_s))
    pa_hw = (p_dir["a_home_wins"] if p_dir else 0) + (p_mir["a_away_wins"] if p_mir else 0)
    pa_aw = (p_dir["a_away_wins"] if p_dir else 0) + (p_mir["a_home_wins"] if p_mir else 0)
    pb_hw = (p_dir["b_home_wins"] if p_dir else 0) + (p_mir["b_away_wins"] if p_mir else 0)
    pb_aw = (p_dir["b_away_wins"] if p_dir else 0) + (p_mir["b_home_wins"] if p_mir else 0)
    pa_tot = pa_hw + pa_aw
    pb_tot = pb_hw + pb_aw
    tot_all = pa_tot + pb_tot

    # Exclude universal golden pairs (cannot distinguish A vs B)
    if tot_all >= 3 and pa_tot >= 2 and pb_tot >= 2:
        all_hw = pa_hw + pb_hw
        all_aw = pa_aw + pb_aw
        if (max(all_hw, all_aw) / tot_all) >= 0.75 and (
            (pa_hw > pa_aw and pb_hw > pb_aw) or (pa_aw > pa_hw and pb_aw > pb_hw)
        ):
            return None

    c_hw, c_aw = (pa_hw, pa_aw) if code_tag == "A" else (pb_hw, pb_aw)
    c_p_tot = c_hw + c_aw
    if c_p_tot >= 2:
        if c_hw / c_p_tot >= 0.75:
            return "HOME"
        if c_aw / c_p_tot >= 0.75:
            return "AWAY"

    h_rec = side_exact_all.get((hl, ho_s), {"a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    a_rec = side_exact_all.get((al, ao_s), {"a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    h_4c = classify_side_ab_4col(h_rec["a_pass"], h_rec["a_fail"], h_rec["b_pass"], h_rec["b_fail"])
    a_4c = classify_side_ab_4col(a_rec["a_pass"], a_rec["a_fail"], a_rec["b_pass"], a_rec["b_fail"])
    c_k = "a" if code_tag == "A" else "b"
    o_k = "b" if code_tag == "A" else "a"

    # P1 single-side pass
    h_ct, h_cp = h_4c[f"{c_k}_total"], h_4c[f"{c_k}_pass"]
    a_ct, a_cp = a_4c[f"{c_k}_total"], a_4c[f"{c_k}_pass"]
    h_p1 = h_ct >= 3 and (h_cp / h_ct) >= 0.70 and not (c_p_tot >= 2 and c_aw > c_hw)
    a_p1 = a_ct >= 3 and (a_cp / a_ct) >= 0.70 and not (c_p_tot >= 2 and c_hw > c_aw)
    if h_p1 and not a_p1:
        return "HOME"
    if a_p1 and not h_p1:
        return "AWAY"

    # P2 opposite-code fail
    h_ot, h_of = h_4c[f"{o_k}_total"], h_4c[f"{o_k}_fail"]
    a_ot, a_of = a_4c[f"{o_k}_total"], a_4c[f"{o_k}_fail"]
    h_p2 = h_ot >= 3 and (h_of / h_ot) >= 0.70 and h_4c["ab_class"] != "COLD" and a_4c["ab_class"] != "UNIVERSAL"
    a_p2 = a_ot >= 3 and (a_of / a_ot) >= 0.70 and a_4c["ab_class"] != "COLD" and h_4c["ab_class"] != "UNIVERSAL"
    if h_p2 and not a_p2:
        return "HOME"
    if a_p2 and not h_p2:
        return "AWAY"
    return None


def _build_league_cycle_states(
    ordered: List[Dict[str, Any]],
    side_exact_all: Dict[Tuple[str, str], Dict[str, Any]],
    pair_index: Dict[Tuple[str, str, str, str], Dict[str, Any]],
) -> Dict[str, Dict[str, Any]]:
    """
    Build per-league live A/B Cycle States chronologically (Step 2 & Step 3 tracker).
    1. Uses explicit A/B labels first.
    2. For unlabeled matches (including brand-new 1-match leagues!), uses 4-column dictionary (Tier 1+2).
    3. For remaining unlabeled matches in an active league, runs Step 3 stay/switch check
       (if Step-2 P1/P2 pick passed -> STAY; if failed -> SWITCH to opposite code!).
    """
    by_league: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in ordered:
        lg = str(r.get("league", "")).strip()
        if lg:
            by_league[lg].append(r)

    states: Dict[str, Dict[str, Any]] = {}
    for lg, lg_rows in by_league.items():
        events: List[Dict[str, Any]] = []
        a_cnt = 0
        b_cnt = 0
        for r in lg_rows:
            res = r.get("result")
            if res not in ("HOME_WIN", "AWAY_WIN"):
                continue
            hl, al = str(r.get("home_line", "")).strip(), str(r.get("away_line", "")).strip()
            ho_s, ao_s = f"{round(float(r['home_odds']), 2):.2f}", f"{round(float(r['away_odds']), 2):.2f}"
            code = normalize_ab_code(r.get("zheng_fan"))
            source = "RECORDED"
            reason = None
            prev_c = events[-1]["code"] if events else None

            if code not in ("A", "B"):
                code, method, reason = _infer_code_from_dictionaries(
                    hl,
                    float(r["home_odds"]),
                    al,
                    float(r["away_odds"]),
                    res,
                    side_exact_all,
                    pair_index,
                    allow_tier2=True,
                )
                source = "AUTO" if code in ("A", "B") else "NONE"
                # Step 3 persistent Stay / Switch check when league already has an active code!
                if code not in ("A", "B") and prev_c in ("A", "B") and method != "UNIVERSAL":
                    step2_side = _quick_step2_pick(hl, ho_s, al, ao_s, prev_c, side_exact_all, pair_index)
                    if step2_side in ("HOME", "AWAY"):
                        win_side = "HOME" if res == "HOME_WIN" else "AWAY"
                        if win_side == step2_side:
                            code = prev_c
                            source = "CYCLE_PASS"
                            reason = f"按 {prev_c} 盤方向成功過關 → 維持 {prev_c} 盤"
                        else:
                            code = "B" if prev_c == "A" else "A"
                            source = "CYCLE_SWITCH"
                            reason = f"按 {prev_c} 盤方向未過 → 偵測轉為 {code} 盤"

            if code not in ("A", "B"):
                continue
            if code == "A":
                a_cnt += 1
            else:
                b_cnt += 1
            home_won = (res == "HOME_WIN")
            events.append(
                {
                    "date": str(r.get("match_date", "")),
                    "home_team": str(r.get("home_team", "")),
                    "away_team": str(r.get("away_team", "")),
                    "win_team": str(r.get("home_team", "")) if home_won else str(r.get("away_team", "")),
                    "win_side": "主" if home_won else "客",
                    "win_line": str(r.get("home_line", "")) if home_won else str(r.get("away_line", "")),
                    "win_odds": f"{round(float(r['home_odds'] if home_won else r['away_odds']), 2):.2f}",
                    "code": code,
                    "source": source,
                    "switched": bool(prev_c is not None and prev_c != code),
                    "reason": reason,
                }
            )
        if not events:
            continue
        latest = events[-1]
        cur_c = latest["code"]
        prev_c = events[-2]["code"] if len(events) >= 2 else None
        streak = 0
        for ev in reversed(events):
            if ev["code"] == cur_c:
                streak += 1
            else:
                break
        tot = a_cnt + b_cnt
        dom_code = "A" if a_cnt >= b_cnt else "B"
        dom_pct = round(max(a_cnt, b_cnt) / max(1, tot) * 100.0, 1)

        # Chronological (oldest -> newest) trail up to 12 matches + last-3 majority + stay rate + single-glitch detector
        trail_chrono = [ev["code"] for ev in events[-12:]]
        last3 = [ev["code"] for ev in events[-3:]]
        l3_a = last3.count("A")
        l3_b = last3.count("B")
        recent_3_code = "A" if l3_a > l3_b else ("B" if l3_b > l3_a else cur_c)
        if l3_a > 0 and l3_b > 0:
            recent_3_summary = f"{l3_a}A{l3_b}B" if l3_a >= l3_b else f"{l3_b}B{l3_a}A"
        else:
            recent_3_summary = f"{len(last3)}{recent_3_code}"

        stay_rate_pct: Optional[float] = None
        if len(events) >= 4:
            same_tr = sum(1 for i in range(1, len(events)) if events[i]["code"] == events[i - 1]["code"])
            stay_rate_pct = round(same_tr / (len(events) - 1) * 100.0, 1)

        if tot >= 6 and dom_pct >= 75.0:
            league_regime_tag = f"長期定死 {dom_code}"
        elif tot >= 5 and dom_pct >= 62.0:
            league_regime_tag = f"偏好 {dom_code}"
        else:
            league_regime_tag = "波段／交替"

        is_single_glitch = bool(tot >= 6 and dom_pct >= 75.0 and cur_c != dom_code and streak == 1)

        states[lg] = {
            "league": lg,
            "current_code": cur_c,
            "prev_code": prev_c,
            "just_switched": bool(prev_c is not None and prev_c != cur_c),
            "streak": streak,
            "total_matches": tot,
            "a_count": a_cnt,
            "b_count": b_cnt,
            "dominant_code": dom_code,
            "dominant_pct": dom_pct,
            "latest_date": latest["date"],
            "last_match": latest,
            "recent_codes": [ev["code"] for ev in reversed(events[-6:])],
            "trail_codes_chrono": trail_chrono,
            "recent_3_code": recent_3_code,
            "recent_3_summary": recent_3_summary,
            "stay_rate_pct": stay_rate_pct,
            "league_regime_tag": league_regime_tag,
            "is_single_glitch": is_single_glitch,
            "recent_trail": list(reversed(events[-6:])),
        }
    return states


def hmm_predict_next_a(seq: List[str], global_stay: float = 0.65) -> Tuple[float, float]:
    """2-state Bayesian HMM forward filter predicting P(next match is A | league A/B sequence)."""
    n = len(seq)
    if n == 0:
        return 0.50, global_stay
    a_cnt = seq.count("A")
    base_a = (a_cnt + 2.0) / (n + 4.0)
    lg_stay_n = max(0, n - 1)
    lg_stay_hits = sum(1 for i in range(1, n) if seq[i] == seq[i - 1])
    p_stay = min(0.90, max(0.45, (lg_stay_hits + 4.0 * global_stay) / (lg_stay_n + 4.0)))
    p_aa = min(0.94, max(0.35, 0.55 * p_stay + 0.45 * base_a + 0.12))
    p_bb = min(0.94, max(0.35, 0.55 * p_stay + 0.45 * (1.0 - base_a) + 0.12))
    emit_match = 0.86
    emit_glitch = 0.14
    belief_a = base_a
    for obs in seq:
        pred_a = belief_a * p_aa + (1.0 - belief_a) * (1.0 - p_bb)
        pred_b = 1.0 - pred_a
        if obs == "A":
            la, lb = pred_a * emit_match, pred_b * emit_glitch
        else:
            la, lb = pred_a * emit_glitch, pred_b * emit_match
        belief_a = la / (la + lb)
    next_a = belief_a * p_aa + (1.0 - belief_a) * (1.0 - p_bb)
    return float(next_a), float(p_stay)


def _compute_hmm_and_self_learn(
    ordered: List[Dict[str, Any]],
) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, Any]]:
    """
    Bayesian 2-State Hidden Markov Model (HMM) + Regularized Online Self-Learning Blend Weight.
    1. Learns global transition stickiness & per-league A/B base/stay probabilities from chronological history.
    2. Forward-filters each league's A/B sequence (robust to 1-match glitches!) to compute next-match P(A) & P(B).
    3. Runs an O(N) strictly chronological out-of-sample sweep over recent matches to self-learn optimal
       `w_strict` in [0.45, 0.85] (shrunk gently toward 0.60 to prevent overfitting).
    """
    by_lg: Dict[str, List[str]] = defaultdict(list)
    trans_stay = 0
    trans_tot = 0
    for r in ordered:
        c = normalize_ab_code(r.get("zheng_fan"))
        if c not in ("A", "B"):
            continue
        lg = str(r.get("league") or "").strip()
        if by_lg[lg]:
            trans_tot += 1
            if by_lg[lg][-1] == c:
                trans_stay += 1
        by_lg[lg].append(c)

    global_stay = (trans_stay + 6.0) / (trans_tot + 10.0)

    hmm_league_probs: Dict[str, Dict[str, Any]] = {}
    for lg, seq in by_lg.items():
        next_a, p_stay = hmm_predict_next_a(seq, global_stay=global_stay)
        hmm_league_probs[lg] = {
            "prob_a": round(next_a, 4),
            "prob_b": round(1.0 - next_a, 4),
            "n": len(seq),
            "p_stay": round(p_stay, 3),
        }

    # Fast O(N) online self-learning of blend weight `w_strict` on strictly chronological recent matches
    w_strict = 0.60
    eval_start = max(250, len(ordered) - 450)
    if len(ordered) >= 320:
        inc_pair_dir: Dict[Tuple[str, str, str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        inc_side_dir: Dict[Tuple[str, str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        inc_side_all: Dict[Tuple[str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        inc_lg_seq: Dict[str, List[str]] = defaultdict(list)

        oos_y: List[float] = []
        oos_ps: List[float] = []
        oos_pl: List[float] = []
        n_ord = len(ordered)
        i = 0
        while i < n_ord:
            dt = str(ordered[i].get("match_date") or "")
            j = i
            while j < n_ord and str(ordered[j].get("match_date") or "") == dt:
                j += 1

            # Score all matches on date `dt` strictly using data from dates < `dt`
            if i >= eval_start:
                for k in range(i, j):
                    r = ordered[k]
                    res = r.get("result")
                    if res not in ("HOME_WIN", "AWAY_WIN"):
                        continue
                    lg = str(r.get("league") or "").strip()
                    p_a, _ = hmm_predict_next_a(inc_lg_seq.get(lg, []), global_stay=global_stay)
                    p_b = 1.0 - p_a
                    hl = str(r.get("home_line") or "").strip()
                    al = str(r.get("away_line") or "").strip()
                    ho_s = f"{round(float(r['home_odds']), 2):.2f}"
                    ao_s = f"{round(float(r['away_odds']), 2):.2f}"

                    def _cond_home_p(code_k: str, strict: bool) -> float:
                        if strict:
                            p_c = inc_pair_dir[(hl, ho_s, al, ao_s)][code_k]
                            hs_c = inc_side_dir[("H", hl, ho_s)][code_k]
                            as_c = inc_side_dir[("A", al, ao_s)][code_k]
                            eh = 3.0 * p_c[0] + 1.0 * max(0, hs_c[0] - p_c[0]) + 1.0 * max(0, as_c[1] - p_c[0])
                            ea = 3.0 * p_c[1] + 1.0 * max(0, hs_c[1] - p_c[1]) + 1.0 * max(0, as_c[0] - p_c[1])
                        else:
                            p_d = inc_pair_dir[(hl, ho_s, al, ao_s)][code_k]
                            p_m = inc_pair_dir[(al, ao_s, hl, ho_s)][code_k]
                            phw = p_d[0] + p_m[1]
                            paw = p_d[1] + p_m[0]
                            hs_c = inc_side_all[(hl, ho_s)][code_k]
                            as_c = inc_side_all[(al, ao_s)][code_k]
                            eh = 3.0 * phw + 1.0 * max(0, hs_c[0] - phw) + 1.0 * max(0, as_c[1] - phw)
                            ea = 3.0 * paw + 1.0 * max(0, hs_c[1] - paw) + 1.0 * max(0, as_c[0] - paw)
                        return (eh + 2.5) / (eh + ea + 5.0)

                    ps = p_a * _cond_home_p("A", True) + p_b * _cond_home_p("B", True)
                    pl = p_a * _cond_home_p("A", False) + p_b * _cond_home_p("B", False)
                    if abs(ps - 0.5) >= 0.03 or abs(pl - 0.5) >= 0.03:
                        oos_y.append(1.0 if res == "HOME_WIN" else 0.0)
                        oos_ps.append(ps)
                        oos_pl.append(pl)

            # Update incremental tables AFTER scoring date `dt`
            for k in range(i, j):
                r = ordered[k]
                res = r.get("result")
                c = normalize_ab_code(r.get("zheng_fan"))
                if res not in ("HOME_WIN", "AWAY_WIN") or c not in ("A", "B"):
                    continue
                lg = str(r.get("league") or "").strip()
                if lg:
                    inc_lg_seq[lg].append(c)
                hl = str(r.get("home_line") or "").strip()
                al = str(r.get("away_line") or "").strip()
                ho_s = f"{round(float(r['home_odds']), 2):.2f}"
                ao_s = f"{round(float(r['away_odds']), 2):.2f}"
                hw = res == "HOME_WIN"
                inc_pair_dir[(hl, ho_s, al, ao_s)][c][0 if hw else 1] += 1
                inc_side_dir[("H", hl, ho_s)][c][0 if hw else 1] += 1
                inc_side_dir[("A", al, ao_s)][c][1 if hw else 0] += 1
                inc_side_all[(hl, ho_s)][c][0 if hw else 1] += 1
                inc_side_all[(al, ao_s)][c][1 if hw else 0] += 1
            i = j

        if len(oos_y) >= 60:
            ys_arr = np.array(oos_y, dtype=float)
            ps_arr = np.array(oos_ps, dtype=float)
            pl_arr = np.array(oos_pl, dtype=float)
            best_loss = 1e9
            best_w = 0.60
            for cand_w in np.linspace(0.45, 0.85, 17):
                p_mix = np.clip(cand_w * ps_arr + (1.0 - cand_w) * pl_arr, 0.03, 0.97)
                nll = float(-np.mean(ys_arr * np.log(p_mix) + (1.0 - ys_arr) * np.log(1.0 - p_mix)))
                reg = 0.008 * ((float(cand_w) - 0.60) ** 2)
                if nll + reg < best_loss:
                    best_loss = nll + reg
                    best_w = float(cand_w)
            w_strict = round(best_w, 3)

    ai_meta = {
        "w_strict": w_strict,
        "w_legacy": round(1.0 - w_strict, 3),
        "trained_matches": len(ordered),
        "global_stay_pct": round(global_stay * 100.0, 1),
    }
    return hmm_league_probs, ai_meta


def fit_ab_intelligence_context(settled_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Hierarchical Empirical Bayes + Markov + L2-Logistic A/B & Opening-Odds Intelligence Engine.
    Explicitly models A vs B across 3 dimensions requested by user:
      1. League & League Category (聯賽種類: e.g. 日職 93% B, 英超 81% A, 美職 A盤客勝 76%)
      2. Team A/B Affinity & Conditional Win Rate (隊伍: e.g. 車路士 7/7 A, 大阪櫻花 5/5 B)
      3. Exact Opening Odds & Odds Band x A/B (賠率: exact 4-tuple, single-side, & odds-band)
    """
    ordered = sorted(
        [r for r in settled_rows if r.get("result") in ("HOME_WIN", "AWAY_WIN")],
        key=lambda x: (str(x.get("match_date", "")), int(x.get("id", 0) or 0)),
    )

    n_a_total = 0
    n_b_total = 0
    stay_aa = switch_ab = 0
    stay_bb = switch_ba = 0

    team_history: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    team_ab_stats: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"A": 0, "B": 0, "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0}
    )
    league_ab: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"A": 0, "B": 0, "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0}
    )
    league_cat_ab: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"A": 0, "B": 0, "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0}
    )
    league_line_ab: Dict[Tuple[str, str], Dict[str, int]] = defaultdict(
        lambda: {"A": 0, "B": 0, "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0}
    )
    odds_band_ab: Dict[str, Dict[str, int]] = defaultdict(
        lambda: {"A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0}
    )
    pair_index: Dict[Tuple[str, str, str, str], Dict[str, Any]] = defaultdict(
        lambda: {
            "home_wins": 0,
            "away_wins": 0,
            "code_a": 0,
            "code_b": 0,
            "a_home_wins": 0,
            "a_away_wins": 0,
            "b_home_wins": 0,
            "b_away_wins": 0,
            "matches": [],
        }
    )
    side_exact_all: Dict[Tuple[str, str], Dict[str, Any]] = defaultdict(
        lambda: {
            "pass": 0,
            "fail": 0,
            "code_a": 0,
            "code_b": 0,
            "a_pass": 0,
            "a_fail": 0,
            "b_pass": 0,
            "b_fail": 0,
            "matches": [],
        }
    )
    side_exact_dir: Dict[Tuple[str, str, str], Dict[str, Any]] = defaultdict(
        lambda: {
            "pass": 0,
            "fail": 0,
            "code_a": 0,
            "code_b": 0,
            "a_pass": 0,
            "a_fail": 0,
            "b_pass": 0,
            "b_fail": 0,
            "matches": [],
        }
    )
    side_exact_league: Dict[Tuple[str, str, str], Dict[str, Any]] = defaultdict(
        lambda: {
            "pass": 0,
            "fail": 0,
            "code_a": 0,
            "code_b": 0,
            "a_pass": 0,
            "a_fail": 0,
            "b_pass": 0,
            "b_fail": 0,
        }
    )

    X_rows: List[List[float]] = []
    y_rows: List[float] = []
    labeled_timeline: List[Tuple[int, str, str, str, str, str]] = []
    max_date_ord = 0

    for row_idx, r in enumerate(ordered, 1):
        mid = int(r.get("id") or row_idx)
        lg = str(r.get("league", "")).strip()
        lg_cat = classify_league_category(lg)
        ht = str(r.get("home_team", "")).strip()
        at = str(r.get("away_team", "")).strip()
        hl = str(r.get("home_line", "")).strip()
        al = str(r.get("away_line", "")).strip()
        ho = round(float(r["home_odds"]), 2)
        ao = round(float(r["away_odds"]), 2)
        ho_s = f"{ho:.2f}"
        ao_s = f"{ao:.2f}"
        res = r["result"]
        code = normalize_ab_code(r.get("zheng_fan"))

        h_prev = team_history[ht]
        a_prev = team_history[at]

        if code in ("A", "B"):
            d_ord = _parse_date_ord(str(r.get("match_date", "")))
            if d_ord is not None:
                if d_ord > max_date_ord:
                    max_date_ord = d_ord
                labeled_timeline.append((d_ord, lg, lg_cat, ht, at, code))
            prev_h_codes = [m["code"] for m in h_prev if m["code"] in ("A", "B")]
            prev_a_codes = [m["code"] for m in a_prev if m["code"] in ("A", "B")]
            prev_h_last = prev_h_codes[-1] if prev_h_codes else None
            prev_a_last = prev_a_codes[-1] if prev_a_codes else None

            for pc in (prev_h_last, prev_a_last):
                if pc == "A":
                    if code == "A":
                        stay_aa += 1
                    else:
                        switch_ab += 1
                elif pc == "B":
                    if code == "B":
                        stay_bb += 1
                    else:
                        switch_ba += 1

            # Leak-free hierarchical features using strictly prior statistics
            lf = hkjc_line_to_float(hl) or 0.0
            overround = (1.0 / max(ho, 1.01)) + (1.0 / max(ao, 1.01)) - 1.0
            ph_val = 1.0 if prev_h_last == "A" else (-1.0 if prev_h_last == "B" else 0.0)
            pa_val = 1.0 if prev_a_last == "A" else (-1.0 if prev_a_last == "B" else 0.0)
            # Full prior team A-rate (shrinkage k=3)
            ht_st = team_ab_stats[ht]
            at_st = team_ab_stats[at]
            h_team_a_rate = ((ht_st["A"] + 1.5) / (ht_st["A"] + ht_st["B"] + 3.0)) - 0.5
            a_team_a_rate = ((at_st["A"] + 1.5) / (at_st["A"] + at_st["B"] + 3.0)) - 0.5
            # League & League-Category prior A-rate
            lg_a_cnt = league_ab[lg]["A"]
            lg_b_cnt = league_ab[lg]["B"]
            lg_prior = ((lg_a_cnt + 2.0) / (lg_a_cnt + lg_b_cnt + 4.0)) - 0.5
            cat_a_cnt = league_cat_ab[lg_cat]["A"]
            cat_b_cnt = league_cat_ab[lg_cat]["B"]
            cat_prior = ((cat_a_cnt + 3.0) / (cat_a_cnt + cat_b_cnt + 6.0)) - 0.5

            X_rows.append(
                [lf, ho, ao, ho - ao, overround, ph_val, pa_val, h_team_a_rate, a_team_a_rate, lg_prior, cat_prior]
            )
            y_rows.append(1.0 if code == "A" else 0.0)

            # Update hierarchical A/B counters AFTER extracting leak-free features
            if code == "A":
                n_a_total += 1
            else:
                n_b_total += 1
            win_key = f"{code}_h" if res == "HOME_WIN" else f"{code}_a"
            league_ab[lg][code] += 1
            league_ab[lg][win_key] += 1
            league_cat_ab[lg_cat][code] += 1
            league_cat_ab[lg_cat][win_key] += 1
            league_line_ab[(lg, hl)][code] += 1
            league_line_ab[(lg, hl)][win_key] += 1

            team_ab_stats[ht][code] += 1
            team_ab_stats[ht][f"{code}_{'w' if res == 'HOME_WIN' else 'l'}"] += 1
            team_ab_stats[at][code] += 1
            team_ab_stats[at][f"{code}_{'w' if res == 'AWAY_WIN' else 'l'}"] += 1

            odds_band_ab[classify_odds_band(ho)][f"{code}_{'w' if res == 'HOME_WIN' else 'l'}"] += 1
            odds_band_ab[classify_odds_band(ao)][f"{code}_{'w' if res == 'AWAY_WIN' else 'l'}"] += 1

        # Update 4-tuple exact pair index
        pk = (hl, ho_s, al, ao_s)
        pi = pair_index[pk]
        if res == "HOME_WIN":
            pi["home_wins"] += 1
        else:
            pi["away_wins"] += 1
        if code == "A":
            pi["code_a"] += 1
            if res == "HOME_WIN":
                pi["a_home_wins"] += 1
            else:
                pi["a_away_wins"] += 1
        elif code == "B":
            pi["code_b"] += 1
            if res == "HOME_WIN":
                pi["b_home_wins"] += 1
            else:
                pi["b_away_wins"] += 1
        pi["matches"].append(
            {
                "id": mid,
                "date": str(r.get("match_date", "")),
                "league": lg,
                "home_team": ht,
                "away_team": at,
                "home_line": hl,
                "home_odds": ho,
                "away_line": al,
                "away_odds": ao,
                "result": res,
                "code": code,
            }
        )

        # Update exact single-side indices (store lightweight match refs in side_exact_all & side_exact_dir for strict deduplication)
        for side_zh, side_key, ln_s, od_s, won in (
            ("主", "H", hl, ho_s, res == "HOME_WIN"),
            ("客", "A", al, ao_s, res == "AWAY_WIN"),
        ):
            match_ref = {
                "id": mid,
                "date": str(r.get("match_date", "")),
                "league": lg,
                "home_team": ht,
                "away_team": at,
                "home_line": hl,
                "home_odds": ho,
                "away_line": al,
                "away_odds": ao,
                "result": res,
                "code": code,
                "matched_as": side_zh,
                "matched_side_won": bool(won),
            }
            all_b = side_exact_all[(ln_s, od_s)]
            dir_b = side_exact_dir[(side_key, ln_s, od_s)]
            all_b["matches"].append(match_ref)
            dir_b["matches"].append(match_ref)
            for bucket in (all_b, dir_b, side_exact_league[(lg, ln_s, od_s)]):
                if won:
                    bucket["pass"] += 1
                else:
                    bucket["fail"] += 1
                if code == "A":
                    bucket["code_a"] += 1
                    if won:
                        bucket["a_pass"] += 1
                    else:
                        bucket["a_fail"] += 1
                elif code == "B":
                    bucket["code_b"] += 1
                    if won:
                        bucket["b_pass"] += 1
                    else:
                        bucket["b_fail"] += 1

        # Append to team chronological history
        team_history[ht].append(
            {
                "date": str(r.get("match_date", "")),
                "league": lg,
                "side": "主",
                "team": ht,
                "opponent": at,
                "team_line": hl,
                "team_odds": ho,
                "opp_line": al,
                "opp_odds": ao,
                "won": res == "HOME_WIN",
                "code": code,
            }
        )
        team_history[at].append(
            {
                "date": str(r.get("match_date", "")),
                "league": lg,
                "side": "客",
                "team": at,
                "opponent": ht,
                "team_line": al,
                "team_odds": ao,
                "opp_line": hl,
                "opp_odds": ho,
                "won": res == "AWAY_WIN",
                "code": code,
            }
        )

    # Fit L2-regularized Logistic Regression for P(A | league + team + odds geometry)
    logreg_weights = None
    logreg_mean = None
    logreg_std = None
    if len(X_rows) >= 30 and 0 < sum(y_rows) < len(y_rows):
        X = np.array(X_rows, dtype=np.float64)
        y = np.array(y_rows, dtype=np.float64)
        mu = X.mean(axis=0)
        sd = X.std(axis=0)
        sd[sd < 1e-6] = 1.0
        Xs = np.clip((X - mu) / sd, -5.0, 5.0)
        Xb = np.hstack([np.ones((Xs.shape[0], 1)), Xs])
        lam = 4.5

        def loss_and_grad(w: np.ndarray) -> Tuple[float, np.ndarray]:
            z = np.clip(np.dot(Xb, w), -25.0, 25.0)
            p = 1.0 / (1.0 + np.exp(-z))
            nll = -np.mean(y * np.log(p + 1e-12) + (1.0 - y) * np.log(1.0 - p + 1e-12))
            reg = 0.5 * (lam / len(y)) * float(np.sum(w[1:] ** 2))
            grad = np.dot(Xb.T, (p - y)) / len(y)
            grad[1:] += (lam / len(y)) * w[1:]
            return float(nll + reg), grad

        res_opt = minimize(loss_and_grad, np.zeros(Xb.shape[1]), jac=True, method="L-BFGS-B", options={"maxiter": 60})
        if res_opt.success or res_opt.x is not None:
            logreg_weights = res_opt.x
            logreg_mean = mu
            logreg_std = sd

    p_stay_a = (stay_aa + 5.5) / (stay_aa + switch_ab + 10.0)
    p_stay_b = (stay_bb + 5.5) / (stay_bb + switch_ba + 10.0)
    total_trans = stay_aa + switch_ab + stay_bb + switch_ba
    stay_all_pct = round((stay_aa + stay_bb) / max(1, total_trans) * 100.0, 1)
    p_a_global = (n_a_total + 5.0) / (n_a_total + n_b_total + 10.0)

    league_cycle_states = _build_league_cycle_states(ordered, side_exact_all, pair_index)
    hmm_league_probs, ai_self_learn = _compute_hmm_and_self_learn(ordered)

    return {
        "ordered_rows": ordered,
        "total_decided": len(ordered),
        "n_a_total": n_a_total,
        "n_b_total": n_b_total,
        "p_a_global": p_a_global,
        "p_stay_a": p_stay_a,
        "p_stay_b": p_stay_b,
        "markov_stay_rate_pct": stay_all_pct,
        "markov_aa_pct": round(stay_aa / max(1, stay_aa + switch_ab) * 100.0, 1),
        "markov_bb_pct": round(stay_bb / max(1, stay_bb + switch_ba) * 100.0, 1),
        "markov_samples": total_trans,
        "team_history": team_history,
        "team_ab_stats": team_ab_stats,
        "league_ab": league_ab,
        "league_cat_ab": league_cat_ab,
        "league_line_ab": league_line_ab,
        "odds_band_ab": odds_band_ab,
        "pair_index": pair_index,
        "side_exact_all": side_exact_all,
        "side_exact_dir": side_exact_dir,
        "side_exact_league": side_exact_league,
        "league_cycle_states": league_cycle_states,
        "hmm_league_probs": hmm_league_probs,
        "ai_self_learn": ai_self_learn,
        "logreg_weights": logreg_weights,
        "logreg_mean": logreg_mean,
        "logreg_std": logreg_std,
        "labeled_timeline": labeled_timeline,
        "max_date_ord": max_date_ord,
    }


def _get_team_prior_snapshot(
    team: str,
    curr_date: str,
    curr_line: str,
    curr_odds: float,
    team_history: Dict[str, List[Dict[str, Any]]],
    team_ab_stats: Dict[str, Dict[str, int]],
) -> Optional[Dict[str, Any]]:
    hist = team_history.get(team, [])
    if not hist:
        return None
    prior = [m for m in hist if not curr_date or m["date"] < curr_date]
    if not prior:
        return None
    latest = prior[-1]
    recent_5 = list(reversed(prior[-5:]))
    recent_codes = [m["code"] for m in recent_5 if m["code"] in ("A", "B")]
    odds_diff = round(curr_odds - float(latest["team_odds"]), 2)
    tab = team_ab_stats.get(team, {"A": 0, "B": 0, "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
    ab_tot = tab["A"] + tab["B"]
    return {
        "team": team,
        "prev_date": latest["date"],
        "prev_league": latest["league"],
        "prev_side": latest["side"],
        "prev_opponent": latest["opponent"],
        "prev_line": latest["team_line"],
        "prev_odds": latest["team_odds"],
        "prev_opp_line": latest["opp_line"],
        "prev_opp_odds": latest["opp_odds"],
        "prev_won": bool(latest["won"]),
        "prev_code": latest["code"],
        "line_shift": _describe_line_shift(latest["team_line"], curr_line),
        "odds_diff": odds_diff,
        "odds_diff_label": f"{'+' if odds_diff > 0 else ''}{odds_diff:.2f}" if abs(odds_diff) >= 0.005 else "同水位",
        "recent_codes": recent_codes,
        "total_prev_matches": len(prior),
        "prev_win_rate_pct": round(sum(1 for m in prior if m["won"]) / len(prior) * 100.0, 1),
        "team_a_count": tab["A"],
        "team_b_count": tab["B"],
        "team_a_pct": round(tab["A"] / ab_tot * 100.0, 1) if ab_tot > 0 else None,
        "team_a_win": tab["A_w"],
        "team_b_win": tab["B_w"],
        "recent_history": recent_5[:4],
    }


def predict_fixture_with_ab_engine(
    fx: Dict[str, Any],
    ctx: Dict[str, Any],
    include_league_model: bool = False,
) -> Dict[str, Any]:
    league = str(fx.get("league", "")).strip()
    league_cat = classify_league_category(league)
    match_date = str(fx.get("match_date", "")).strip()
    home_team = str(fx.get("home_team", "")).strip()
    away_team = str(fx.get("away_team", "")).strip()
    home_line = str(fx.get("home_line", "")).strip()
    away_line = str(fx.get("away_line", "")).strip()
    home_odds = round(float(fx["home_odds"]), 2)
    away_odds = round(float(fx["away_odds"]), 2)
    ho_s = f"{home_odds:.2f}"
    ao_s = f"{away_odds:.2f}"

    # 1. Previous Match Opening Odds & Team Full A/B Profile
    home_prev = _get_team_prior_snapshot(home_team, match_date, home_line, home_odds, ctx["team_history"], ctx["team_ab_stats"])
    away_prev = _get_team_prior_snapshot(away_team, match_date, away_line, away_odds, ctx["team_history"], ctx["team_ab_stats"])

    # 2. Exact 4-tuple opening odds pair lookup (direct + mirror, strictly excluding self-match)
    def _is_self_match(m: Dict[str, Any]) -> bool:
        return (
            bool(match_date)
            and str(m.get("date", "")) == match_date
            and str(m.get("home_team", "")) == home_team
            and str(m.get("away_team", "")) == away_team
        )

    same_both_sides = (home_line, ho_s) == (away_line, ao_s)
    direct_pair = ctx["pair_index"].get((home_line, ho_s, away_line, ao_s))
    mirror_pair = (
        ctx["pair_index"].get((away_line, ao_s, home_line, ho_s))
        if not same_both_sides
        else None
    )

    pair_h_wins = pair_a_wins = 0
    pair_code_a = pair_code_b = 0
    pair_a_hw = pair_a_aw = pair_b_hw = pair_b_aw = 0
    pair_match_ids: set[int] = set()
    all_pair_matches: List[Dict[str, Any]] = []

    if direct_pair:
        for m in direct_pair["matches"]:
            if _is_self_match(m):
                continue
            mid = int(m.get("id", 0))
            pair_match_ids.add(mid)
            is_h_win = m["result"] == "HOME_WIN"
            if is_h_win:
                pair_h_wins += 1
            else:
                pair_a_wins += 1
            mc = m.get("code")
            if mc == "A":
                pair_code_a += 1
                if is_h_win:
                    pair_a_hw += 1
                else:
                    pair_a_aw += 1
            elif mc == "B":
                pair_code_b += 1
                if is_h_win:
                    pair_b_hw += 1
                else:
                    pair_b_aw += 1
            all_pair_matches.append(
                {**m, "match_type": "完全同邊", "mapped_side_won": "主" if is_h_win else "客"}
            )
    if mirror_pair:
        for m in mirror_pair["matches"]:
            if _is_self_match(m):
                continue
            mid = int(m.get("id", 0))
            pair_match_ids.add(mid)
            # Mirrored: historical AWAY_WIN corresponds to our HOME winning!
            is_h_win = m["result"] == "AWAY_WIN"
            if is_h_win:
                pair_h_wins += 1
            else:
                pair_a_wins += 1
            mc = m.get("code")
            if mc == "A":
                pair_code_a += 1
                if is_h_win:
                    pair_a_hw += 1
                else:
                    pair_a_aw += 1
            elif mc == "B":
                pair_code_b += 1
                if is_h_win:
                    pair_b_hw += 1
                else:
                    pair_b_aw += 1
            all_pair_matches.append(
                {**m, "match_type": "鏡像對調", "mapped_side_won": "主" if is_h_win else "客"}
            )

    all_pair_matches.sort(key=lambda x: (str(x.get("date", "")), int(x.get("id", 0))), reverse=True)
    pair_matches = all_pair_matches[:25]

    # 3. Exact single-side odds lookup (full counts for polarity + STRICTLY DEDUPLICATED non-pair matches for scoring!)
    zero_side = {
        "pass": 0,
        "fail": 0,
        "code_a": 0,
        "code_b": 0,
        "a_pass": 0,
        "a_fail": 0,
        "b_pass": 0,
        "b_fail": 0,
        "matches": [],
    }
    h_ex_all = ctx["side_exact_all"].get((home_line, ho_s), zero_side)
    a_ex_all = ctx["side_exact_all"].get((away_line, ao_s), zero_side)

    extra_home_raw = [
        m for m in h_ex_all.get("matches", [])
        if int(m.get("id", 0)) not in pair_match_ids and not _is_self_match(m)
    ]
    extra_away_raw = [
        m for m in a_ex_all.get("matches", [])
        if int(m.get("id", 0)) not in pair_match_ids and not _is_self_match(m)
    ]
    extra_home_sorted = sorted(
        extra_home_raw, key=lambda x: (str(x.get("date", "")), int(x.get("id", 0))), reverse=True
    )
    extra_away_sorted = sorted(
        extra_away_raw, key=lambda x: (str(x.get("date", "")), int(x.get("id", 0))), reverse=True
    )

    # ==================== PART A: 30-DAY TIME-DECAYED A/B REGIME + SPARSE-SAMPLE CALIBRATION ====================
    p_a_global = ctx["p_a_global"]
    ab_signals: List[str] = []

    lg_ab = ctx["league_ab"].get(league, {"A": 0, "B": 0, "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0})
    lg_ab_n = lg_ab["A"] + lg_ab["B"]
    cat_ab = ctx["league_cat_ab"].get(league_cat, {"A": 0, "B": 0, "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0})
    cat_ab_n = cat_ab["A"] + cat_ab["B"]

    # Step 1a: Strictly prior-day exponential time decay (half-life ~30 days for market/league, ~55 days for teams)
    target_ord = _parse_date_ord(match_date)
    if target_ord is None:
        target_ord = (ctx.get("max_date_ord") or 0) + 1

    ga = gb = ca = cb = la = lb = 0.0
    ta_h = tb_h = ta_a = tb_a = 0.0
    lg_recent_cnt = 0
    for d_ord, r_lg, r_cat, r_ht, r_at, r_code in ctx.get("labeled_timeline", []):
        if d_ord >= target_ord:
            continue
        age_d = max(1, target_ord - d_ord)
        w30 = math.exp(-age_d / 30.0)
        if r_code == "A":
            ga += w30
        else:
            gb += w30
        if r_cat == league_cat:
            if r_code == "A":
                ca += w30
            else:
                cb += w30
        if r_lg == league:
            if age_d <= 60:
                lg_recent_cnt += 1
            if r_code == "A":
                la += w30
            else:
                lb += w30
        if r_ht == home_team or r_at == home_team:
            w_tm = math.exp(-age_d / 55.0)
            if r_code == "A":
                ta_h += w_tm
            else:
                tb_h += w_tm
        if r_ht == away_team or r_at == away_team:
            w_tm = math.exp(-age_d / 55.0)
            if r_code == "A":
                ta_a += w_tm
            else:
                tb_a += w_tm

    # Hierarchical Empirical Bayes over 30-day decayed regime
    p_g_rec = (ga + 2.0 * p_a_global) / (ga + gb + 2.0)
    p_c_rec = (ca + 3.0 * p_g_rec) / (ca + cb + 3.0)
    p_l_rec = (la + 2.5 * p_c_rec) / (la + lb + 2.5)
    p_th_rec = (ta_h + 2.0 * p_l_rec) / (ta_h + tb_h + 2.0)
    p_ta_rec = (ta_a + 2.0 * p_l_rec) / (ta_a + tb_a + 2.0)

    # Core recency-decayed probability (market wave 25% + league recent 45% + home/away teams recent 30%)
    prob_a_recency = 0.25 * p_g_rec + 0.45 * p_l_rec + 0.15 * p_th_rec + 0.15 * p_ta_rec

    # Recency-weighted Markov nudge ONLY if previous match was within recent ~90 days (never 10 months ago!)
    p_stay_a = ctx["p_stay_a"]
    p_stay_b = ctx["p_stay_b"]
    markov_delta = 0.0
    for prev_obj in (home_prev, away_prev):
        if prev_obj and prev_obj["prev_code"] in ("A", "B"):
            p_ord = _parse_date_ord(prev_obj["prev_date"])
            age_prev = max(1, target_ord - p_ord) if p_ord is not None else 90
            if age_prev <= 90:
                rec_w = math.exp(-age_prev / 45.0)
                if prev_obj["prev_code"] == "A":
                    markov_delta += 0.055 * rec_w * (p_stay_a - 0.5) / 0.10
                else:
                    markov_delta -= 0.055 * rec_w * (p_stay_b - 0.5) / 0.10
    prob_a_recency = min(0.92, max(0.08, prob_a_recency + markov_delta))

    # Mild static long-term anchor (15%) ONLY when league has solid history
    p_cat_static = (cat_ab["A"] + 6.0 * p_a_global) / (cat_ab_n + 6.0)
    p_lg_static = (lg_ab["A"] + 4.0 * p_cat_static) / (lg_ab_n + 4.0)
    pair_ab_n = pair_code_a + pair_code_b
    if pair_ab_n >= 4:
        p_pair_a = (pair_code_a + 2.5 * p_lg_static) / (pair_ab_n + 2.5)
        prob_a_static = 0.70 * p_lg_static + 0.30 * p_pair_a
    else:
        prob_a_static = p_lg_static

    prob_a_raw = 0.85 * prob_a_recency + 0.15 * prob_a_static

    # Step 1b: Sparse-Sample Confidence Guard (prevent 1 old match -> fake 71%+ "強" confidence!)
    local_recent_ev = (la + lb) + 1.5 * (ta_h + tb_h + ta_a + tb_a)
    market_ev = ga + gb
    # When direct league/team recent evidence is sparse (< 2.5 effective matches), damp deviation from 50%
    if local_recent_ev < 0.8:
        conf_scale = 0.48 if market_ev >= 6.0 else 0.32
    elif local_recent_ev < 2.5:
        conf_scale = 0.52 + 0.48 * ((local_recent_ev - 0.8) / 1.7)
    else:
        conf_scale = 1.0
    prob_a = 0.5 + (prob_a_raw - 0.5) * conf_scale
    prob_a = min(0.92, max(0.08, prob_a))

    prob_a_pct = round(prob_a * 100.0, 1)
    prob_b_pct = round(100.0 - prob_a_pct, 1)
    pred_code = "A" if prob_a_pct >= 50.0 else "B"
    code_conf = max(prob_a_pct, prob_b_pct)

    # Calibrated confidence tier strictly requiring real recent local evidence
    if local_recent_ev < 0.8:
        code_tier = "樣本偏少"
    elif code_conf >= 75.0 and local_recent_ev >= 3.0:
        code_tier = "極強"
    elif code_conf >= 64.0 and local_recent_ev >= 1.5:
        code_tier = "強"
    elif code_conf >= 56.0:
        code_tier = "中"
    else:
        code_tier = "偏弱"

    # Build transparent Cantonese A/B signals
    if market_ev >= 4.0:
        m_dom = "A" if p_g_rec >= 0.5 else "B"
        m_pct = round(max(p_g_rec, 1.0 - p_g_rec) * 100.0)
        ab_signals.append(f"近 30 日大市週期：整體 {m_pct}% 偏向 {m_dom} 潮")
    if (la + lb) >= 1.0:
        l_dom = "A" if p_l_rec >= 0.5 else "B"
        l_pct = round(max(p_l_rec, 1.0 - p_l_rec) * 100.0)
        ab_signals.append(
            f"聯賽近況（{league}）：近 60 日 {lg_recent_cnt} 場 · 衰減後 {l_pct}% 偏向 {l_dom}（歷史總計 A {lg_ab['A']} vs B {lg_ab['B']}）"
        )
    elif lg_ab_n >= 4:
        dom_lg = "A" if lg_ab["A"] >= lg_ab["B"] else "B"
        dom_pct = round(max(lg_ab["A"], lg_ab["B"]) / lg_ab_n * 100.0)
        ab_signals.append(f"聯賽歷史傾向（{league}）：A {lg_ab['A']} 場 vs B {lg_ab['B']} 場（{dom_pct}% 偏向 {dom_lg}）")

    for label_side, tm_name, t_a_w, t_b_w in (("主隊", home_team, ta_h, tb_h), ("客隊", away_team, ta_a, tb_a)):
        tab = ctx["team_ab_stats"].get(tm_name, {"A": 0, "B": 0, "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
        t_n = tab["A"] + tab["B"]
        if t_n >= 2 or (t_a_w + t_b_w) >= 0.6:
            dom_t = "A" if (t_a_w >= t_b_w if (t_a_w + t_b_w) >= 0.4 else tab["A"] >= tab["B"]) else "B"
            ab_signals.append(
                f"{label_side}「{tm_name}」隊伍檔案：歷史 A {tab['A']} 場 vs B {tab['B']} 場（近期偏 {dom_t}，A勝{tab['A_w']}/{tab['A']}·B勝{tab['B_w']}/{tab['B']}）"
            )
    if pair_ab_n >= 2:
        dom = "A" if pair_code_a >= pair_code_b else "B"
        ab_signals.append(f"精確雙邊原始盤指紋：歷史 A {pair_code_a} 次 vs B {pair_code_b} 次（偏向 {dom}）")
    if local_recent_ev < 0.8:
        ab_signals.append("⚠️ 此聯賽與雙方球隊近 60 日樣本偏少，A/B 判定信心已自動收緊防誤判")
    if not ab_signals:
        ab_signals.append(f"根據 {league_cat} 近 30 日週期推估（{pred_code} {code_conf}%）")

    # ==================== PART B: HIERARCHICAL WINNER PREDICTION (LEAGUE x ODDS x TEAM x A/B) ====================
    inv_h = 1.0 / max(home_odds, 1.01)
    inv_a = 1.0 / max(away_odds, 1.01)
    prior_h = inv_h / (inv_h + inv_a)

    # Odds-band conditional A/B win rate prior
    h_band = classify_odds_band(home_odds)
    a_band = classify_odds_band(away_odds)
    hb_stats = ctx["odds_band_ab"].get(h_band, {"A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
    ab_stats_away = ctx["odds_band_ab"].get(a_band, {"A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})

    ht_ab = ctx["team_ab_stats"].get(home_team, {"A": 0, "B": 0, "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
    at_ab = ctx["team_ab_stats"].get(away_team, {"A": 0, "B": 0, "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})

    # ==================== PART B: 100% PURE HKJC SCREENSHOT DB (DEDUPLICATED & SIDE-INVARIANT) ====================
    # Every real historical match is counted AT MOST ONCE (never triple-counted across pair + home_side + away_side!).
    W_PAIR_BASE = 1.5
    W_PAIR_SAME_LG = 1.8
    W_EXTRA_BASE = 0.8
    W_EXTRA_SAME_LG = 1.1
    PRIOR_K_MAIN = 5.5
    PRIOR_K_AB = 4.5

    # Pass 1: Gather direct deduplicated A & B stats cleanly (separating exact 0.00 pairs vs extra single-side!)
    W_AB_PAIR_BASE = 1.6
    W_AB_PAIR_SAME_LG = 1.9
    W_AB_EXTRA_BASE = 0.25
    W_AB_EXTRA_SAME_LG = 0.35
    AB_EXTRA_CAP = 1.2

    raw_ab: Dict[str, Dict[str, Any]] = {}
    for code_tag in ("A", "B"):
        p_eff_h = 0.0
        p_eff_a = 0.0
        ex_eff_h = 0.0
        ex_eff_a = 0.0
        p_hw_c = p_aw_c = 0
        ex_hw_c = ex_aw_c = 0
        eh_pass = eh_fail = 0
        ea_pass = ea_fail = 0
        lg_hw_c = lg_aw_c = 0
        code_unique_ids: set[int] = set()

        for m in all_pair_matches:
            if m.get("code") != code_tag:
                continue
            code_unique_ids.add(int(m.get("id", 0)))
            same_lg = m["league"] == league
            w = W_AB_PAIR_SAME_LG if same_lg else W_AB_PAIR_BASE
            if m["mapped_side_won"] == "主":
                p_hw_c += 1
                p_eff_h += w
                if same_lg:
                    lg_hw_c += 1
            else:
                p_aw_c += 1
                p_eff_a += w
                if same_lg:
                    lg_aw_c += 1

        for m in extra_home_raw:
            if m.get("code") != code_tag:
                continue
            code_unique_ids.add(int(m.get("id", 0)))
            same_lg = m["league"] == league
            w = W_AB_EXTRA_SAME_LG if same_lg else W_AB_EXTRA_BASE
            if m["matched_side_won"]:
                eh_pass += 1
                ex_hw_c += 1
                ex_eff_h += w
                if same_lg:
                    lg_hw_c += 1
            else:
                eh_fail += 1
                ex_aw_c += 1
                ex_eff_a += w
                if same_lg:
                    lg_aw_c += 1

        for m in extra_away_raw:
            if m.get("code") != code_tag:
                continue
            code_unique_ids.add(int(m.get("id", 0)))
            same_lg = m["league"] == league
            w = W_AB_EXTRA_SAME_LG if same_lg else W_AB_EXTRA_BASE
            if m["matched_side_won"]:
                ea_pass += 1
                ex_aw_c += 1
                ex_eff_a += w
                if same_lg:
                    lg_aw_c += 1
            else:
                ea_fail += 1
                ex_hw_c += 1
                ex_eff_h += w
                if same_lg:
                    lg_hw_c += 1

        raw_ab[code_tag] = {
            "p_eff_h": p_eff_h,
            "p_eff_a": p_eff_a,
            "ex_eff_h": min(AB_EXTRA_CAP, ex_eff_h),
            "ex_eff_a": min(AB_EXTRA_CAP, ex_eff_a),
            "eff_h": p_eff_h + min(AB_EXTRA_CAP, ex_eff_h),
            "eff_a": p_eff_a + min(AB_EXTRA_CAP, ex_eff_a),
            "p_hw": p_hw_c,
            "p_aw": p_aw_c,
            "ex_hw": ex_hw_c,
            "ex_aw": ex_aw_c,
            "eh_pass": eh_pass,
            "eh_fail": eh_fail,
            "ea_pass": ea_pass,
            "ea_fail": ea_fail,
            "lg_hw": lg_hw_c,
            "lg_aw": lg_aw_c,
            "unique_n": len(code_unique_ids),
        }

    # Classify exact pair's A/B nature: UNIVERSAL (never flip!) vs FLIP (opposite sides!) vs ONE_SIDE (can flip!)
    pa_tot_p = pair_a_hw + pair_a_aw
    pb_tot_p = pair_b_hw + pair_b_aw
    tot_pair_all = pair_h_wins + pair_a_wins

    is_universal_golden = bool(
        tot_pair_all >= 3
        and (max(pair_h_wins, pair_a_wins) / tot_pair_all) >= 0.75
        and pa_tot_p >= 2
        and pb_tot_p >= 2
        and ((pair_a_hw > pair_a_aw and pair_b_hw > pair_b_aw) or (pair_a_aw > pair_a_hw and pair_b_aw > pair_b_hw))
    )
    pair_opposite_sides = bool(
        pa_tot_p >= 2
        and pb_tot_p >= 2
        and ((pair_a_hw > pair_a_aw and pair_b_aw > pair_b_hw) or (pair_a_aw > pair_a_hw and pair_b_hw > pair_b_aw))
        and abs((pair_a_hw / pa_tot_p) - (pair_b_hw / pb_tot_p)) >= 0.45
    )
    if is_universal_golden:
        pair_ab_nature = "UNIVERSAL"
        pair_ab_nature_label = "★ 黃金通殺盤（A/B 皆過同一邊 · 切勿反買）"
    elif pair_opposite_sides:
        pair_ab_nature = "FLIP"
        pair_ab_nature_label = "🔄 A/B 開關反轉盤（A 盤同 B 盤買對面）"
    elif (pa_tot_p >= 3 and max(pair_a_hw, pair_a_aw) / pa_tot_p >= 0.75) or (
        pb_tot_p >= 3 and max(pair_b_hw, pair_b_aw) / pb_tot_p >= 0.75
    ):
        pair_ab_nature = "ONE_SIDE"
        pair_ab_nature_label = "📌 單盤強勢（異盤可自動反買對面推算）"
    else:
        pair_ab_nature = "NEUTRAL"
        pair_ab_nature_label = None

    # Pass 2: Build Pair-First A/B conditional predictions with Single-Side Conflict Guard & Opposite-Code Flip
    ab_conditional: Dict[str, Any] = {}
    cond_prob_h: Dict[str, float] = {}
    for code_tag in ("A", "B"):
        opp_tag = "B" if code_tag == "A" else "A"
        cur = raw_ab[code_tag]
        opp = raw_ab[opp_tag]

        eh_tot = cur["eh_pass"] + cur["eh_fail"]
        ea_tot = cur["ea_pass"] + cur["ea_fail"]
        eh_rate = (cur["eh_pass"] / eh_tot) if eh_tot > 0 else None
        ea_rate = (cur["ea_pass"] / ea_tot) if ea_tot > 0 else None

        # Detect single-side conflict (e.g. BOTH sides win >=65% under the same code -> e.g. 1.92 vs 1.88 under B!)
        single_side_conflict = bool(
            eh_tot >= 2
            and ea_tot >= 2
            and eh_rate is not None
            and ea_rate is not None
            and ((eh_rate >= 0.65 and ea_rate >= 0.65) or (eh_rate <= 0.35 and ea_rate <= 0.35))
        )
        both_single_agree = bool(
            eh_tot >= 2
            and ea_tot >= 2
            and eh_rate is not None
            and ea_rate is not None
            and ((eh_rate >= 0.65 and ea_rate <= 0.35) or (ea_rate >= 0.65 and eh_rate <= 0.35))
        )

        # Pair-First scoring: Exact 0.00 pair is authoritative; extra single-side is capped & muted on conflict!
        eff_h_c = cur["p_eff_h"] + (0.0 if single_side_conflict else cur["ex_eff_h"])
        eff_a_c = cur["p_eff_a"] + (0.0 if single_side_conflict else cur["ex_eff_a"])

        used_opposite_flip = False
        flip_note: Optional[str] = None
        ab_guard_note: Optional[str] = None

        cur_p_tot = cur["p_hw"] + cur["p_aw"]
        opp_p_tot = opp["p_hw"] + opp["p_aw"]
        opp_p_dom = (max(opp["p_hw"], opp["p_aw"]) / opp_p_tot) if opp_p_tot > 0 else 0.5

        # Friend's Opposite-Code Flip Law (STRICTLY from opposite exact 0.00 pair — never noisy non-pair single sides!)
        pair_flip_trigger = bool(cur_p_tot < 3 and opp_p_tot >= 3 and opp_p_dom >= 0.75)

        if pair_ab_nature != "UNIVERSAL" and pair_flip_trigger:
            W_FLIP_PAIR = 0.90
            eff_h_c += opp["p_aw"] * W_FLIP_PAIR
            eff_a_c += opp["p_hw"] * W_FLIP_PAIR
            used_opposite_flip = True
            opp_won_home = opp["p_hw"] >= opp["p_aw"]
            opp_stat = f"配對 {max(opp['p_hw'], opp['p_aw'])}/{opp_p_tot}"
            opp_side_txt = f"[{home_line}]@{home_odds:.2f}" if opp_won_home else f"[{away_line}]@{away_odds:.2f}"
            buy_side_txt = f"[{away_line}]@{away_odds:.2f}" if opp_won_home else f"[{home_line}]@{home_odds:.2f}"
            flip_note = f"🔄 異盤反買推算：{opp_tag} 盤強過 {opp_side_txt}（{opp_stat}）→ 鎖定 {code_tag} 盤傾向反買對面 {buy_side_txt}"

        lg_code_h = lg_ab[f"{code_tag}_h"]
        lg_code_a = lg_ab[f"{code_tag}_a"]
        tm_n = (ht_ab[f"{code_tag}_w"] + ht_ab[f"{code_tag}_l"]) + (at_ab[f"{code_tag}_w"] + at_ab[f"{code_tag}_l"])

        # Pure neutral 50/50 prior — ZERO bookmaker low-odds bias, ZERO double-counting, 100% side-invariant!
        eff_tot_c = eff_h_c + eff_a_c
        p_h_c = (eff_h_c + PRIOR_K_AB * 0.50) / (eff_tot_c + PRIOR_K_AB)
        cond_prob_h[code_tag] = p_h_c
        hp_c = round(p_h_c * 100.0, 1)
        ap_c = round(100.0 - hp_c, 1)

        has_pair_support = (cur_p_tot >= 1) or used_opposite_flip
        if single_side_conflict:
            ab_guard_note = (
                f"⚠️ 單邊衝突保護：{code_tag} 盤主單邊 ({cur['eh_pass']}/{eh_tot}) 與客單邊 ({cur['ea_pass']}/{ea_tot}) 互相衝突，已自動屏蔽非配對單邊干擾"
            )

        if not has_pair_support and not both_single_agree:
            rec_c = "NEUTRAL"
            lbl_c = "無雙邊配對（建議觀望）"
            if not ab_guard_note:
                ab_guard_note = f"⚠️ 此盤口於 {code_tag} 盤暫無 0.00 雙邊配對（純單邊硬推準度偏低），建議觀望"
        elif hp_c >= 55.0:
            rec_c, lbl_c = "HOME", f"買主 {home_team} [{home_line}]"
        elif ap_c >= 55.0:
            rec_c, lbl_c = "AWAY", f"買客 {away_team} [{away_line}]"
        else:
            rec_c, lbl_c = "NEUTRAL", "五五波"

        ab_conditional[code_tag] = {
            "exact_pair_home": cur["p_hw"],
            "exact_pair_away": cur["p_aw"],
            "exact_home_wins": cur["ex_hw"],
            "exact_away_wins": cur["ex_aw"],
            "same_league_home": cur["lg_hw"],
            "same_league_away": cur["lg_aw"],
            "league_code_home": lg_code_h,
            "league_code_away": lg_code_a,
            "team_code_samples": tm_n,
            "unique_matches": cur["unique_n"],
            "used_opposite_flip": used_opposite_flip,
            "single_side_conflict": single_side_conflict,
            "has_pair_support": has_pair_support,
            "flip_note": flip_note,
            "ab_guard_note": ab_guard_note,
            "home_prob_pct": hp_c,
            "away_prob_pct": ap_c,
            "recommendation": rec_c,
            "rec_label": lbl_c,
        }

    # Direct 0.00-error exact opening odds evidence (100% PURE HKJC Screenshot DB, DEDUPLICATED, neutral 50/50 prior, side-invariant!)
    eff_u_h = 0.0
    eff_u_a = 0.0
    same_lg_ev_ids: set[int] = set()

    for m in all_pair_matches:
        same_lg = m["league"] == league
        if same_lg:
            same_lg_ev_ids.add(int(m.get("id", 0)))
        w = W_PAIR_SAME_LG if same_lg else W_PAIR_BASE
        if m["mapped_side_won"] == "主":
            eff_u_h += w
        else:
            eff_u_a += w

    extra_h_pass = extra_h_fail = 0
    for m in extra_home_raw:
        same_lg = m["league"] == league
        if same_lg:
            same_lg_ev_ids.add(int(m.get("id", 0)))
        w = W_EXTRA_SAME_LG if same_lg else W_EXTRA_BASE
        if m["matched_side_won"]:
            extra_h_pass += 1
            eff_u_h += w
        else:
            extra_h_fail += 1
            eff_u_a += w

    extra_a_pass = extra_a_fail = 0
    for m in extra_away_raw:
        same_lg = m["league"] == league
        if same_lg:
            same_lg_ev_ids.add(int(m.get("id", 0)))
        w = W_EXTRA_SAME_LG if same_lg else W_EXTRA_BASE
        if m["matched_side_won"]:
            extra_a_pass += 1
            eff_u_a += w
        else:
            extra_a_fail += 1
            eff_u_h += w

    unique_ev_ids: set[int] = (
        set(pair_match_ids)
        | {int(m.get("id", 0)) for m in extra_home_raw}
        | {int(m.get("id", 0)) for m in extra_away_raw}
    )
    unique_match_count = len(unique_ev_ids)
    exact_pair_tot = pair_h_wins + pair_a_wins
    eff_u_n = eff_u_h + eff_u_a
    direct_prob_h = (eff_u_h + PRIOR_K_MAIN * 0.50) / (eff_u_n + PRIOR_K_MAIN)

    # Pure HKJC Screenshot DB only — NEVER use outside football-data / 30-league Dixon-Coles models!
    model_ref = None
    hist_line_ref = None
    model_disagree = False
    final_h = direct_prob_h

    home_pct = round(min(94.0, max(6.0, final_h * 100.0)), 1)
    away_pct = round(100.0 - home_pct, 1)
    win_prob_pct = max(home_pct, away_pct)

    is_golden_pair = bool(
        exact_pair_tot >= 3 and (max(pair_h_wins, pair_a_wins) / exact_pair_tot) >= 0.75
    )

    same_dir_hw = sum(
        1 for m in all_pair_matches if m.get("match_type") == "完全同邊" and m.get("mapped_side_won") == "主"
    )
    same_dir_aw = sum(
        1 for m in all_pair_matches if m.get("match_type") == "完全同邊" and m.get("mapped_side_won") == "客"
    )
    pick_same_w, pick_same_l = (same_dir_hw, same_dir_aw) if home_pct >= away_pct else (same_dir_aw, same_dir_hw)
    is_same_dir_golden = bool(is_golden_pair and pick_same_w >= 2 and pick_same_l == 0)
    is_super_golden = bool(is_golden_pair and win_prob_pct >= 70.0)

    if unique_match_count < 2:
        recommendation = "NEUTRAL"
        rec_label = f"樣本不足（僅 {unique_match_count} 場）" if unique_match_count == 1 else "暫無足夠截圖樣本"
    elif home_pct >= 58.0:
        recommendation = "HOME"
        rec_label = f"買主：{home_team} [{home_line}]"
    elif away_pct >= 58.0:
        recommendation = "AWAY"
        rec_label = f"買客：{away_team} [{away_line}]"
    elif win_prob_pct >= 54.0:
        recommendation = "NEUTRAL"
        rec_label = "微傾向觀望（未達 58% 門檻）"
    else:
        recommendation = "NEUTRAL"
        rec_label = "五五波（截圖紀錄接近）"

    conf_tier = (
        "高"
        if (is_golden_pair or (win_prob_pct >= 65.0 and unique_match_count >= 8))
        else ("中" if (win_prob_pct >= 58.0 and unique_match_count >= 4) else "低")
    )

    ab_flip_alert = (
        ab_conditional["A"]["recommendation"] in ("HOME", "AWAY")
        and ab_conditional["B"]["recommendation"] in ("HOME", "AWAY")
        and ab_conditional["A"]["recommendation"] != ab_conditional["B"]["recommendation"]
    )

    # Full total single-side stats (excluding self-match for transparent display)
    h_side_clean = [m for m in h_ex_all.get("matches", []) if not _is_self_match(m)]
    a_side_clean = [m for m in a_ex_all.get("matches", []) if not _is_self_match(m)]
    h_tot_pass = sum(1 for m in h_side_clean if m["matched_side_won"])
    h_tot_fail = len(h_side_clean) - h_tot_pass
    a_tot_pass = sum(1 for m in a_side_clean if m["matched_side_won"])
    a_tot_fail = len(a_side_clean) - a_tot_pass

    direct_odds_summary = {
        "exact_pair_home": pair_h_wins,
        "exact_pair_away": pair_a_wins,
        "exact_pair_total": exact_pair_tot,
        "exact_pair_home_pct": round(pair_h_wins / exact_pair_tot * 100.0, 1) if exact_pair_tot > 0 else None,
        "home_exact_pass": h_tot_pass,
        "home_exact_fail": h_tot_fail,
        "away_exact_pass": a_tot_pass,
        "away_exact_fail": a_tot_fail,
        "unique_match_count": unique_match_count,
        "is_sparse_sample": bool(unique_match_count <= 2),
        "is_golden_pair": is_golden_pair,
        "is_same_dir_golden": is_same_dir_golden,
        "is_super_golden": is_super_golden,
        "same_dir_home_wins": same_dir_hw,
        "same_dir_away_wins": same_dir_aw,
        "model_disagree": model_disagree,
    }

    extra_away_disp = [] if same_both_sides else extra_away_sorted[:15]
    extra_away_cnt_disp = 0 if same_both_sides else len(extra_away_raw)
    formula_summary = (
        f"共 {unique_match_count} 場不重複原場紀錄："
        f"0.00 雙邊配對 主{pair_h_wins}:客{pair_a_wins}（{exact_pair_tot} 場）"
        f" ＋ 額外單邊 主盤 {len(extra_home_raw)} 場({extra_h_pass}過/{extra_h_fail}未過)"
        f" · 客盤 {extra_away_cnt_disp} 場({0 if same_both_sides else extra_a_pass}過/{0 if same_both_sides else extra_a_fail}未過)"
        f" → 去重權重 主 {eff_u_h:.2f} vs 客 {eff_u_a:.2f}（中性先驗 {PRIOR_K_MAIN:.1f}）"
    )

    raw_evidence = {
        "unique_match_count": unique_match_count,
        "is_sparse_sample": bool(unique_match_count <= 2),
        "pair_total": exact_pair_tot,
        "pair_home_wins": pair_h_wins,
        "pair_away_wins": pair_a_wins,
        "extra_home_total": len(extra_home_raw),
        "extra_home_pass": extra_h_pass,
        "extra_home_fail": extra_h_fail,
        "extra_away_total": extra_away_cnt_disp,
        "extra_away_pass": 0 if same_both_sides else extra_a_pass,
        "extra_away_fail": 0 if same_both_sides else extra_a_fail,
        "same_league_count": len(same_lg_ev_ids),
        "eff_home_weight": round(eff_u_h, 2),
        "eff_away_weight": round(eff_u_a, 2),
        "prior_weight": PRIOR_K_MAIN,
        "formula_summary": formula_summary,
        "pair_matches": all_pair_matches[:25],
        "extra_home_matches": extra_home_sorted[:15],
        "extra_away_matches": extra_away_disp,
    }

    reasons: List[str] = []
    if is_golden_pair:
        dom_side_lbl = f"主邊 ({pair_h_wins}/{exact_pair_tot})" if pair_h_wins >= pair_a_wins else f"客邊 ({pair_a_wins}/{exact_pair_tot})"
        reasons.append(f"★ 黃金 0.00 精確雙邊配對：歷史共 {exact_pair_tot} 場，{dom_side_lbl} 一面倒過關")
    elif exact_pair_tot > 0:
        reasons.append(
            f"精確雙邊原始盤配對（0.00 誤差）：共 {exact_pair_tot} 場，主邊勝出 {pair_h_wins} 次 vs 客邊勝出 {pair_a_wins} 次"
        )
    if len(extra_home_raw) > 0:
        hp_r = round(extra_h_pass / len(extra_home_raw) * 100.0)
        reasons.append(
            f"額外單邊主盤 [{home_line}]@{home_odds:.2f}（已扣配對去重）：{len(extra_home_raw)} 場，過關 {extra_h_pass} 次 / 未過 {extra_h_fail} 次（{hp_r}%）"
        )
    if extra_away_cnt_disp > 0:
        ap_r = round(extra_a_pass / extra_away_cnt_disp * 100.0)
        reasons.append(
            f"額外單邊客盤 [{away_line}]@{away_odds:.2f}（已扣配對去重）：{extra_away_cnt_disp} 場，過關 {extra_a_pass} 次 / 未過 {extra_a_fail} 次（{ap_r}%）"
        )
    if unique_match_count <= 2 and unique_match_count > 0:
        reasons.append(f"⚠️ 樣本偏少：全庫僅搵到 {unique_match_count} 場不重複原場紀錄，建議先觀望或等儲多啲截圖")
    if not reasons:
        reasons.append("此精確盤口賠率喺資料庫暫未有足夠歷史樣本（建議先觀望）")

    # Build explicit exact-odds A/B Polarity readout (e.g. "0/-0.5@1.90 過關屬 B 盤 (63.6%) · 0/+0.5@1.86 過關屬 A 盤 (75.0%)")
    def _build_side_polarity(side_zh: str, ln_s: str, od_s: str, ex_rec: Dict[str, Any]) -> Dict[str, Any]:
        an = ex_rec["a_pass"] + ex_rec["a_fail"]
        bn = ex_rec["b_pass"] + ex_rec["b_fail"]
        ap = round(ex_rec["a_pass"] / an * 100.0, 1) if an > 0 else None
        bp = round(ex_rec["b_pass"] / bn * 100.0, 1) if bn > 0 else None
        dom_code: Optional[str] = None
        dom_pct: Optional[float] = None
        gap = 0.0
        if ap is not None and bp is not None:
            gap = round(abs(ap - bp), 1)
            if gap >= 12.0:
                dom_code = "A" if ap > bp else "B"
                dom_pct = ap if dom_code == "A" else bp
        elif ap is not None and an >= 2 and ap >= 60.0:
            dom_code, dom_pct = "A", ap
        elif bp is not None and bn >= 2 and bp >= 60.0:
            dom_code, dom_pct = "B", bp
        text = None
        if dom_code and dom_pct is not None:
            text = f"{side_zh} [{ln_s}]@{od_s} 過關屬 {dom_code} 盤 ({dom_pct}%)"
        return {
            "line": ln_s,
            "odds_str": od_s,
            "a_win": ex_rec["a_pass"],
            "a_total": an,
            "a_win_pct": ap,
            "b_win": ex_rec["b_pass"],
            "b_total": bn,
            "b_win_pct": bp,
            "dominant_code": dom_code,
            "dominant_win_pct": dom_pct,
            "gap_pct": gap,
            "label": text,
        }

    h_pol = _build_side_polarity("主", home_line, ho_s, h_ex_all)
    a_pol = _build_side_polarity("客", away_line, ao_s, a_ex_all)
    max_pol_gap = max(h_pol["gap_pct"], a_pol["gap_pct"])
    pol_parts = [p for p in (h_pol["label"], a_pol["label"]) if p]
    odds_polarity = {
        "home": h_pol,
        "away": a_pol,
        "max_gap_pct": max_pol_gap,
        "is_strong": bool(max_pol_gap >= 30.0),
        "summary": " · ".join(pol_parts) if pol_parts else None,
    }

    # Silent Dual-Core Edge #2: League A/B Bias (>=6 matches & >=68%) x Strong Polarity Gap (>=40%)
    # Out-of-sample verified: 49/81 (60.5%, +14.0% ROI); Combined with Golden Pair: 98/165 (59.4%, +11.8% ROI, z=+2.41)!
    lg_dom_code = "A" if lg_ab["A"] >= lg_ab["B"] else "B"
    lg_dom_pct = round(max(lg_ab["A"], lg_ab["B"]) / lg_ab_n * 100.0, 1) if lg_ab_n > 0 else 50.0
    lg_cond_rec = ab_conditional[lg_dom_code]["recommendation"]
    lp_triggered = bool(
        lg_ab_n >= 6
        and lg_dom_pct >= 68.0
        and max_pol_gap >= 40.0
        and lg_cond_rec in ("HOME", "AWAY")
    )
    is_dual_core = bool(lp_triggered and is_golden_pair and recommendation == lg_cond_rec)
    league_polarity_signal = {
        "triggered": lp_triggered,
        "side": lg_cond_rec if lp_triggered else None,
        "side_label": (
            f"買主：{home_team} [{home_line}]"
            if lg_cond_rec == "HOME"
            else (f"買客：{away_team} [{away_line}]" if lg_cond_rec == "AWAY" else None)
        )
        if lp_triggered
        else None,
        "league": league,
        "league_code": lg_dom_code,
        "league_code_pct": lg_dom_pct,
        "league_samples": lg_ab_n,
        "polarity_gap_pct": max_pol_gap,
        "cond_win_prob_pct": max(
            ab_conditional[lg_dom_code]["home_prob_pct"],
            ab_conditional[lg_dom_code]["away_prob_pct"],
        )
        if lp_triggered
        else None,
        "is_dual_core": is_dual_core,
        "summary": (
            f"{league} {round(lg_dom_pct)}%偏{lg_dom_code} ({lg_ab_n}場) × 盤口極性差 {round(max_pol_gap)}% → 指向{'主' if lg_cond_rec == 'HOME' else '客'}"
            if lp_triggered
            else None
        ),
    }

    # Step 2 Closed-Loop Priority Tiers (① 優先買同盤過關倍率 → ② 次選買異盤常唔過倍率；嚴格剔除通殺盤＆雙冷盤)
    h_4c = classify_side_ab_4col(h_ex_all["a_pass"], h_ex_all["a_fail"], h_ex_all["b_pass"], h_ex_all["b_fail"])
    a_4c = classify_side_ab_4col(a_ex_all["a_pass"], a_ex_all["a_fail"], a_ex_all["b_pass"], a_ex_all["b_fail"])

    loop_tiers: Dict[str, Any] = {}
    for code_tag in ("A", "B"):
        opp_tag = "B" if code_tag == "A" else "A"
        cur_p = raw_ab[code_tag]
        opp_p = raw_ab[opp_tag]
        c_p_tot = cur_p["p_hw"] + cur_p["p_aw"]
        o_p_tot = opp_p["p_hw"] + opp_p["p_aw"]

        c_k = "a" if code_tag == "A" else "b"
        o_k = "b" if code_tag == "A" else "a"

        h_ct, h_cp, h_cf = h_4c[f"{c_k}_total"], h_4c[f"{c_k}_pass"], h_4c[f"{c_k}_fail"]
        a_ct, a_cp, a_cf = a_4c[f"{c_k}_total"], a_4c[f"{c_k}_pass"], a_4c[f"{c_k}_fail"]
        h_ot, h_op, h_of = h_4c[f"{o_k}_total"], h_4c[f"{o_k}_pass"], h_4c[f"{o_k}_fail"]
        a_ot, a_op, a_of = a_4c[f"{o_k}_total"], a_4c[f"{o_k}_pass"], a_4c[f"{o_k}_fail"]

        h_c_rate = (h_cp / h_ct) if h_ct > 0 else None
        a_c_rate = (a_cp / a_ct) if a_ct > 0 else None
        h_o_fail_rate = (h_of / h_ot) if h_ot > 0 else None
        a_o_fail_rate = (a_of / a_ot) if a_ot > 0 else None

        tier = "NONE"
        tier_side: Optional[str] = None
        tier_label = "觀望（暫無明確盤口屬性）"
        tier_reason: Optional[str] = None
        target_odds_tag: Optional[str] = None

        if pair_ab_nature == "UNIVERSAL":
            u_side = "HOME" if pair_h_wins >= pair_a_wins else "AWAY"
            tier = "UNIVERSAL"
            tier_side = u_side
            tier_label = "★ 通殺倍率（A/B皆過 · 正買勿反）"
            target_odds_tag = f"[{home_line}]@{ho_s}" if u_side == "HOME" else f"[{away_line}]@{ao_s}"
            tier_reason = f"0.00 雙邊配對 A/B 兩盤皆過 {target_odds_tag}（總計 {max(pair_h_wins, pair_a_wins)}/{tot_pair_all}）"
        else:
            # ① Priority 1: Target code PASSES (exact 0.00 pair first, then clean 4-column single-side!)
            p1_pair_side: Optional[str] = None
            if c_p_tot >= 2:
                if cur_p["p_hw"] / c_p_tot >= 0.75:
                    p1_pair_side = "HOME"
                elif cur_p["p_aw"] / c_p_tot >= 0.75:
                    p1_pair_side = "AWAY"

            if p1_pair_side is not None:
                tier = "P1"
                tier_side = p1_pair_side
                tier_label = f"① 優先：{code_tag}盤過關配對"
                target_odds_tag = f"[{home_line}]@{ho_s}" if p1_pair_side == "HOME" else f"[{away_line}]@{ao_s}"
                pw = cur_p["p_hw"] if p1_pair_side == "HOME" else cur_p["p_aw"]
                tier_reason = f"{code_tag} 盤 0.00 雙邊配對過 {target_odds_tag} {pw}/{c_p_tot} ({round(pw/c_p_tot*100)}%)"
            else:
                h_p1_ok = bool(h_ct >= 3 and h_c_rate is not None and h_c_rate >= 0.70 and not (c_p_tot >= 2 and cur_p["p_aw"] > cur_p["p_hw"]))
                a_p1_ok = bool(a_ct >= 3 and a_c_rate is not None and a_c_rate >= 0.70 and not (c_p_tot >= 2 and cur_p["p_hw"] > cur_p["p_aw"]))
                if h_p1_ok and not a_p1_ok:
                    tier = "P1"
                    tier_side = "HOME"
                    tier_label = f"① 優先：{code_tag}盤成功倍率"
                    target_odds_tag = f"[{home_line}]@{ho_s}"
                    tier_reason = f"主 {target_odds_tag} 在 {code_tag} 盤 {h_cp}過/{h_cf}唔過 ({round(h_c_rate*100)}%) · {opp_tag} 盤 {h_op}過/{h_of}唔過"
                elif a_p1_ok and not h_p1_ok:
                    tier = "P1"
                    tier_side = "AWAY"
                    tier_label = f"① 優先：{code_tag}盤成功倍率"
                    target_odds_tag = f"[{away_line}]@{ao_s}"
                    tier_reason = f"客 {target_odds_tag} 在 {code_tag} 盤 {a_cp}過/{a_cf}唔過 ({round(a_c_rate*100)}%) · {opp_tag} 盤 {a_op}過/{a_of}唔過"

            # ② Priority 2: Opposite code FAILS (only when P1 didn't fire, strictly excluding UNIVERSAL & COLD!)
            if tier == "NONE":
                h_p2_ok = bool(
                    h_ot >= 3
                    and h_o_fail_rate is not None
                    and h_o_fail_rate >= 0.70
                    and h_4c["ab_class"] != "COLD"
                    and a_4c["ab_class"] != "UNIVERSAL"
                    and not (c_p_tot >= 2 and cur_p["p_aw"] > cur_p["p_hw"])
                )
                a_p2_ok = bool(
                    a_ot >= 3
                    and a_o_fail_rate is not None
                    and a_o_fail_rate >= 0.70
                    and a_4c["ab_class"] != "COLD"
                    and h_4c["ab_class"] != "UNIVERSAL"
                    and not (c_p_tot >= 2 and cur_p["p_hw"] > cur_p["p_aw"])
                )
                if h_p2_ok and not a_p2_ok:
                    tier = "P2"
                    tier_side = "HOME"
                    tier_label = f"② 次選：{opp_tag}盤常唔過反推"
                    target_odds_tag = f"[{home_line}]@{ho_s}"
                    tier_reason = f"主 {target_odds_tag} 在 {opp_tag} 盤常唔過（{h_op}過/{h_of}唔過 · 唔過率 {round(h_o_fail_rate*100)}%）→ {code_tag} 盤高機率過關"
                elif a_p2_ok and not h_p2_ok:
                    tier = "P2"
                    tier_side = "AWAY"
                    tier_label = f"② 次選：{opp_tag}盤常唔過反推"
                    target_odds_tag = f"[{away_line}]@{ao_s}"
                    tier_reason = f"客 {target_odds_tag} 在 {opp_tag} 盤常唔過（{a_op}過/{a_of}唔過 · 唔過率 {round(a_o_fail_rate*100)}%）→ {code_tag} 盤高機率過關"
                elif pair_ab_nature in ("FLIP", "ONE_SIDE") and c_p_tot < 2 and o_p_tot >= 3:
                    opp_dom = max(opp_p["p_hw"], opp_p["p_aw"]) / o_p_tot
                    if opp_dom >= 0.75:
                        opp_won_h = opp_p["p_hw"] >= opp_p["p_aw"]
                        cand_side = "AWAY" if opp_won_h else "HOME"
                        cand_4c = a_4c if cand_side == "AWAY" else h_4c
                        other_4c = h_4c if cand_side == "AWAY" else a_4c
                        if cand_4c["ab_class"] != "COLD" and other_4c["ab_class"] != "UNIVERSAL":
                            tier = "P2"
                            tier_side = cand_side
                            tier_label = f"② 次選：{opp_tag}盤配對唔過反推"
                            target_odds_tag = f"[{home_line}]@{ho_s}" if cand_side == "HOME" else f"[{away_line}]@{ao_s}"
                            opp_fail_w = opp_p["p_aw"] if cand_side == "HOME" else opp_p["p_hw"]
                            tier_reason = f"{opp_tag} 盤 0.00 配對此邊唔過 {opp_fail_w}/{o_p_tot} → {code_tag} 盤傾向過 {target_odds_tag}"

        side_lbl = None
        if tier_side == "HOME":
            side_lbl = f"買主：{home_team} [{home_line}]"
        elif tier_side == "AWAY":
            side_lbl = f"買客：{away_team} [{away_line}]"

        loop_tiers[code_tag] = {
            "code": code_tag,
            "tier": tier,
            "tier_label": tier_label,
            "side": tier_side,
            "side_label": side_lbl,
            "target_odds_tag": target_odds_tag,
            "reason": tier_reason,
            "home_4col": h_4c,
            "away_4col": a_4c,
        }

    league_cycle_state = ctx.get("league_cycle_states", {}).get(league)

    # ==================== NEW VIEW: STRICT HOME/AWAY + 0.00 ZERO-ERROR (NO MIRROR) ====================
    dir_pair_matches = [m for m in all_pair_matches if m.get("match_type") == "完全同邊"]
    dir_pair_ids: set[int] = {int(m.get("id", 0)) for m in dir_pair_matches}
    dir_p_hw = sum(1 for m in dir_pair_matches if m.get("mapped_side_won") == "主")
    dir_p_aw = len(dir_pair_matches) - dir_p_hw
    dir_p_tot = len(dir_pair_matches)

    dir_pair_ab: Dict[str, Dict[str, int]] = {"A": {"hw": 0, "aw": 0}, "B": {"hw": 0, "aw": 0}}
    for m in dir_pair_matches:
        mc = m.get("code")
        if mc in ("A", "B"):
            if m.get("mapped_side_won") == "主":
                dir_pair_ab[mc]["hw"] += 1
            else:
                dir_pair_ab[mc]["aw"] += 1

    dir_side_map = ctx.get("side_exact_dir") or {}
    h_dir_rec = dir_side_map.get(("H", home_line, ho_s), zero_side)
    a_dir_rec = dir_side_map.get(("A", away_line, ao_s), zero_side)
    h_dir_clean = [m for m in h_dir_rec.get("matches", []) if not _is_self_match(m)]
    a_dir_clean = [m for m in a_dir_rec.get("matches", []) if not _is_self_match(m)]

    def _count_4col_from_matches(ms: List[Dict[str, Any]]) -> Dict[str, Any]:
        ap = af = bp = bf = 0
        for m in ms:
            mc = m.get("code")
            won = bool(m.get("matched_side_won"))
            if mc == "A":
                if won:
                    ap += 1
                else:
                    af += 1
            elif mc == "B":
                if won:
                    bp += 1
                else:
                    bf += 1
        return classify_side_ab_4col(ap, af, bp, bf)

    h_dir_4c = _count_4col_from_matches(h_dir_clean)
    a_dir_4c = _count_4col_from_matches(a_dir_clean)

    dir_extra_home = sorted(
        [m for m in h_dir_clean if int(m.get("id", 0)) not in dir_pair_ids],
        key=lambda x: (str(x.get("date", "")), int(x.get("id", 0))),
        reverse=True,
    )
    dir_extra_away = sorted(
        [m for m in a_dir_clean if int(m.get("id", 0)) not in dir_pair_ids],
        key=lambda x: (str(x.get("date", "")), int(x.get("id", 0))),
        reverse=True,
    )

    dir_eff_h = 0.0
    dir_eff_a = 0.0
    dir_same_lg_ids: set[int] = set()
    for m in dir_pair_matches:
        same_lg = m["league"] == league
        if same_lg:
            dir_same_lg_ids.add(int(m.get("id", 0)))
        w = W_PAIR_SAME_LG if same_lg else W_PAIR_BASE
        if m["mapped_side_won"] == "主":
            dir_eff_h += w
        else:
            dir_eff_a += w

    dir_ex_h_pass = dir_ex_h_fail = 0
    for m in dir_extra_home:
        same_lg = m["league"] == league
        if same_lg:
            dir_same_lg_ids.add(int(m.get("id", 0)))
        w = W_EXTRA_SAME_LG if same_lg else W_EXTRA_BASE
        if m["matched_side_won"]:
            dir_ex_h_pass += 1
            dir_eff_h += w
        else:
            dir_ex_h_fail += 1
            dir_eff_a += w

    dir_ex_a_pass = dir_ex_a_fail = 0
    for m in dir_extra_away:
        same_lg = m["league"] == league
        if same_lg:
            dir_same_lg_ids.add(int(m.get("id", 0)))
        w = W_EXTRA_SAME_LG if same_lg else W_EXTRA_BASE
        if m["matched_side_won"]:
            dir_ex_a_pass += 1
            dir_eff_a += w
        else:
            dir_ex_a_fail += 1
            dir_eff_h += w

    dir_unique_ids = (
        set(dir_pair_ids)
        | {int(m.get("id", 0)) for m in dir_extra_home}
        | {int(m.get("id", 0)) for m in dir_extra_away}
    )
    dir_unique_n = len(dir_unique_ids)
    dir_prob_h = (dir_eff_h + PRIOR_K_MAIN * 0.50) / (dir_eff_h + dir_eff_a + PRIOR_K_MAIN)
    dir_home_pct = round(min(94.0, max(6.0, dir_prob_h * 100.0)), 1)
    dir_away_pct = round(100.0 - dir_home_pct, 1)
    dir_win_pct = max(dir_home_pct, dir_away_pct)
    dir_is_golden = bool(dir_p_tot >= 3 and (max(dir_p_hw, dir_p_aw) / dir_p_tot) >= 0.75)

    if dir_unique_n < 2:
        dir_direct_rec = "NEUTRAL"
        dir_direct_label = f"同方向樣本不足（僅 {dir_unique_n} 場）" if dir_unique_n == 1 else "同主客方向暫無樣本"
    elif dir_home_pct >= 58.0:
        dir_direct_rec = "HOME"
        dir_direct_label = f"買主：{home_team} [{home_line}]"
    elif dir_away_pct >= 58.0:
        dir_direct_rec = "AWAY"
        dir_direct_label = f"買客：{away_team} [{away_line}]"
    else:
        dir_direct_rec = "NEUTRAL"
        dir_direct_label = "觀望（同方向未達門檻）"

    dir_pa_tot = dir_pair_ab["A"]["hw"] + dir_pair_ab["A"]["aw"]
    dir_pb_tot = dir_pair_ab["B"]["hw"] + dir_pair_ab["B"]["aw"]
    dir_pair_nature = "NEUTRAL"
    if dir_pa_tot >= 2 and dir_pb_tot >= 2:
        d_ahr = dir_pair_ab["A"]["hw"] / dir_pa_tot
        d_bhr = dir_pair_ab["B"]["hw"] / dir_pb_tot
        if (d_ahr >= 0.65 and d_bhr >= 0.65) or (d_ahr <= 0.35 and d_bhr <= 0.35):
            dir_pair_nature = "UNIVERSAL"
        elif (d_ahr >= 0.65 and d_bhr <= 0.35) or (d_ahr <= 0.35 and d_bhr >= 0.65):
            dir_pair_nature = "FLIP"
    elif dir_pa_tot >= 2 or dir_pb_tot >= 2:
        dir_pair_nature = "ONE_SIDE"

    dir_loop_tiers: Dict[str, Any] = {}
    dir_ab_cond: Dict[str, Any] = {}
    for code_tag in ("A", "B"):
        opp_tag = "B" if code_tag == "A" else "A"
        c_k = "a" if code_tag == "A" else "b"
        o_k = "b" if code_tag == "A" else "a"

        cp_hw = dir_pair_ab[code_tag]["hw"]
        cp_aw = dir_pair_ab[code_tag]["aw"]
        cp_tot = cp_hw + cp_aw

        h_ct, h_cp, h_cf = h_dir_4c[f"{c_k}_total"], h_dir_4c[f"{c_k}_pass"], h_dir_4c[f"{c_k}_fail"]
        a_ct, a_cp, a_cf = a_dir_4c[f"{c_k}_total"], a_dir_4c[f"{c_k}_pass"], a_dir_4c[f"{c_k}_fail"]
        h_ot, h_op, h_of = h_dir_4c[f"{o_k}_total"], h_dir_4c[f"{o_k}_pass"], h_dir_4c[f"{o_k}_fail"]
        a_ot, a_op, a_of = a_dir_4c[f"{o_k}_total"], a_dir_4c[f"{o_k}_pass"], a_dir_4c[f"{o_k}_fail"]

        h_c_rate = (h_cp / h_ct) if h_ct > 0 else None
        a_c_rate = (a_cp / a_ct) if a_ct > 0 else None
        h_o_fail_rate = (h_of / h_ot) if h_ot > 0 else None
        a_o_fail_rate = (a_of / a_ot) if a_ot > 0 else None

        d_tier = "NONE"
        d_side: Optional[str] = None
        d_tier_label = "觀望（同主客方向樣本不足）"
        d_reason: Optional[str] = None
        d_odds_tag: Optional[str] = None

        if dir_pair_nature == "UNIVERSAL":
            u_side = "HOME" if dir_p_hw >= dir_p_aw else "AWAY"
            d_tier = "UNIVERSAL"
            d_side = u_side
            d_tier_label = "★ 同向通殺（主客同邊 A/B 皆過）"
            d_odds_tag = f"主[{home_line}]@{ho_s}" if u_side == "HOME" else f"客[{away_line}]@{ao_s}"
            d_reason = f"完全同主客方向 0.00 配對 A/B 皆過 {d_odds_tag}（{max(dir_p_hw, dir_p_aw)}/{dir_p_tot}）"
        else:
            p1_pair_side: Optional[str] = None
            if cp_tot >= 2:
                if cp_hw / cp_tot >= 0.75:
                    p1_pair_side = "HOME"
                elif cp_aw / cp_tot >= 0.75:
                    p1_pair_side = "AWAY"

            if p1_pair_side is not None:
                d_tier = "P1"
                d_side = p1_pair_side
                d_tier_label = f"① 優先：同向 {code_tag} 盤精準配對"
                d_odds_tag = f"主[{home_line}]@{ho_s}" if p1_pair_side == "HOME" else f"客[{away_line}]@{ao_s}"
                pw = cp_hw if p1_pair_side == "HOME" else cp_aw
                d_reason = f"同主客方向 {code_tag} 盤 0.00 配對過 {d_odds_tag} {pw}/{cp_tot} ({round(pw/cp_tot*100)}%)"
            else:
                h_p1_ok = bool(h_ct >= 3 and h_c_rate is not None and h_c_rate >= 0.70 and not (cp_tot >= 2 and cp_aw > cp_hw))
                a_p1_ok = bool(a_ct >= 3 and a_c_rate is not None and a_c_rate >= 0.70 and not (cp_tot >= 2 and cp_hw > cp_aw))
                if h_p1_ok and not a_p1_ok:
                    d_tier = "P1"
                    d_side = "HOME"
                    d_tier_label = f"① 優先：同向 {code_tag} 盤主單邊"
                    d_odds_tag = f"主[{home_line}]@{ho_s}"
                    d_reason = f"{d_odds_tag} 在 {code_tag} 盤 {h_cp}過/{h_cf}唔過 ({round(h_c_rate*100)}%) · {opp_tag} 盤 {h_op}過/{h_of}唔過"
                elif a_p1_ok and not h_p1_ok:
                    d_tier = "P1"
                    d_side = "AWAY"
                    d_tier_label = f"① 優先：同向 {code_tag} 盤客單邊"
                    d_odds_tag = f"客[{away_line}]@{ao_s}"
                    d_reason = f"{d_odds_tag} 在 {code_tag} 盤 {a_cp}過/{a_cf}唔過 ({round(a_c_rate*100)}%) · {opp_tag} 盤 {a_op}過/{a_of}唔過"

            if d_tier == "NONE":
                h_p2_ok = bool(
                    h_ot >= 3
                    and h_o_fail_rate is not None
                    and h_o_fail_rate >= 0.70
                    and h_dir_4c["ab_class"] != "COLD"
                    and a_dir_4c["ab_class"] != "UNIVERSAL"
                    and not (cp_tot >= 2 and cp_aw > cp_hw)
                )
                a_p2_ok = bool(
                    a_ot >= 3
                    and a_o_fail_rate is not None
                    and a_o_fail_rate >= 0.70
                    and a_dir_4c["ab_class"] != "COLD"
                    and h_dir_4c["ab_class"] != "UNIVERSAL"
                    and not (cp_tot >= 2 and cp_hw > cp_aw)
                )
                if h_p2_ok and not a_p2_ok:
                    d_tier = "P2"
                    d_side = "HOME"
                    d_tier_label = f"② 次選：同向 {opp_tag} 盤主常唔過反推"
                    d_odds_tag = f"主[{home_line}]@{ho_s}"
                    d_reason = f"{d_odds_tag} 在 {opp_tag} 盤 {h_op}過/{h_of}唔過（唔過率 {round(h_o_fail_rate*100)}%）→ {code_tag} 盤傾向過關"
                elif a_p2_ok and not h_p2_ok:
                    d_tier = "P2"
                    d_side = "AWAY"
                    d_tier_label = f"② 次選：同向 {opp_tag} 盤客常唔過反推"
                    d_odds_tag = f"客[{away_line}]@{ao_s}"
                    d_reason = f"{d_odds_tag} 在 {opp_tag} 盤 {a_op}過/{a_of}唔過（唔過率 {round(a_o_fail_rate*100)}%）→ {code_tag} 盤傾向過關"

        # Same-direction conditional probability for code_tag
        eh_c_p = sum(1 for m in dir_extra_home if m.get("code") == code_tag and m.get("matched_side_won"))
        eh_c_f = sum(1 for m in dir_extra_home if m.get("code") == code_tag and not m.get("matched_side_won"))
        ea_c_p = sum(1 for m in dir_extra_away if m.get("code") == code_tag and m.get("matched_side_won"))
        ea_c_f = sum(1 for m in dir_extra_away if m.get("code") == code_tag and not m.get("matched_side_won"))

        dc_h = cp_hw * 1.15 + eh_c_p * 0.75 + ea_c_f * 0.75
        dc_a = cp_aw * 1.15 + ea_c_p * 0.75 + eh_c_f * 0.75
        if d_tier == "P2":
            if d_side == "HOME":
                dc_h += h_of * 0.65
                dc_a += h_op * 0.65
            elif d_side == "AWAY":
                dc_a += a_of * 0.65
                dc_h += a_op * 0.65
        elif d_tier == "UNIVERSAL":
            dc_h = dir_p_hw * 1.15
            dc_a = dir_p_aw * 1.15

        dc_k = 2.8
        dc_prob_h = (dc_h + dc_k * 0.50) / (dc_h + dc_a + dc_k)
        dc_hp = round(min(92.0, max(8.0, dc_prob_h * 100.0)), 1)
        dc_ap = round(100.0 - dc_hp, 1)

        d_side_lbl = None
        if d_side == "HOME":
            d_side_lbl = f"買主：{home_team} [{home_line}]"
        elif d_side == "AWAY":
            d_side_lbl = f"買客：{away_team} [{away_line}]"

        dir_loop_tiers[code_tag] = {
            "code": code_tag,
            "tier": d_tier,
            "tier_label": d_tier_label,
            "side": d_side,
            "side_label": d_side_lbl,
            "target_odds_tag": d_odds_tag,
            "reason": d_reason,
            "home_4col": h_dir_4c,
            "away_4col": a_dir_4c,
        }
        dir_ab_cond[code_tag] = {
            "exact_pair_home": cp_hw,
            "exact_pair_away": cp_aw,
            "exact_home_wins": h_cp,
            "exact_away_wins": a_cp,
            "same_league_home": 0,
            "same_league_away": 0,
            "league_code_home": 0,
            "league_code_away": 0,
            "team_code_samples": 0,
            "unique_matches": cp_tot + eh_c_p + eh_c_f + ea_c_p + ea_c_f,
            "used_opposite_flip": d_tier == "P2",
            "single_side_conflict": False,
            "has_pair_support": cp_tot >= 2 or d_tier != "NONE",
            "flip_note": None,
            "ab_guard_note": None if d_tier != "NONE" else f"⏸️ 主客分家 0.00：此場喺 {code_tag} 盤暫無足夠同方向紀錄（已屏蔽鏡像干擾），建議觀望",
            "home_prob_pct": dc_hp,
            "away_prob_pct": dc_ap,
            "recommendation": d_side if d_side in ("HOME", "AWAY") else "NEUTRAL",
            "rec_label": d_side_lbl if d_side_lbl else "觀望（同方向樣本不足）",
        }

    dir_formula_summary = (
        f"【主客分家 0.00】共 {dir_unique_n} 場同主客方向原場紀錄："
        f"完全同邊配對 主{dir_p_hw}:客{dir_p_aw}（{dir_p_tot} 場）"
        f" ＋ 額外主單邊 {len(dir_extra_home)} 場({dir_ex_h_pass}過/{dir_ex_h_fail}未過)"
        f" · 額外客單邊 {len(dir_extra_away)} 場({dir_ex_a_pass}過/{dir_ex_a_fail}未過)"
        f"（嚴格不借鏡像、不設容差）"
    )
    dir_raw_evidence = {
        "unique_match_count": dir_unique_n,
        "is_sparse_sample": bool(dir_unique_n <= 2),
        "pair_total": dir_p_tot,
        "pair_home_wins": dir_p_hw,
        "pair_away_wins": dir_p_aw,
        "extra_home_total": len(dir_extra_home),
        "extra_home_pass": dir_ex_h_pass,
        "extra_home_fail": dir_ex_h_fail,
        "extra_away_total": len(dir_extra_away),
        "extra_away_pass": dir_ex_a_pass,
        "extra_away_fail": dir_ex_a_fail,
        "same_league_count": len(dir_same_lg_ids),
        "eff_home_weight": round(dir_eff_h, 2),
        "eff_away_weight": round(dir_eff_a, 2),
        "prior_weight": PRIOR_K_MAIN,
        "formula_summary": dir_formula_summary,
        "pair_matches": dir_pair_matches[:25],
        "extra_home_matches": dir_extra_home[:15],
        "extra_away_matches": dir_extra_away[:15],
    }

    strict_dir_view = {
        "home_prob_pct": dir_home_pct,
        "away_prob_pct": dir_away_pct,
        "win_prob_pct": dir_win_pct,
        "recommendation": dir_direct_rec,
        "rec_label": dir_direct_label,
        "is_golden_pair": dir_is_golden,
        "unique_match_count": dir_unique_n,
        "is_sparse_sample": bool(dir_unique_n <= 2),
        "pair_ab_nature": dir_pair_nature,
        "loop_tiers": dir_loop_tiers,
        "ab_conditional": dir_ab_cond,
        "raw_evidence": dir_raw_evidence,
    }

    # ==================== AI SELF-LEARNING VIEW (BAYESIAN HMM + ONLINE BLEND + 3-WAY TRIFECTA) ====================
    hmm_info = (ctx.get("hmm_league_probs") or {}).get(league)
    hmm_prob_a = float(hmm_info["prob_a"]) if hmm_info else 0.50
    hmm_prob_b = 1.0 - hmm_prob_a
    hmm_lg_n = int(hmm_info["n"]) if hmm_info else 0
    ai_cfg = ctx.get("ai_self_learn") or {}
    w_s = float(ai_cfg.get("w_strict", 0.60))

    sd_a_p = float((dir_ab_cond.get("A") or {}).get("home_prob_pct", 50.0)) / 100.0
    sd_b_p = float((dir_ab_cond.get("B") or {}).get("home_prob_pct", 50.0)) / 100.0
    lg_a_p = float((ab_conditional.get("A") or {}).get("home_prob_pct", 50.0)) / 100.0
    lg_b_p = float((ab_conditional.get("B") or {}).get("home_prob_pct", 50.0)) / 100.0

    ai_strict_hmm = hmm_prob_a * sd_a_p + hmm_prob_b * sd_b_p
    ai_legacy_hmm = hmm_prob_a * lg_a_p + hmm_prob_b * lg_b_p
    ai_home_p = w_s * ai_strict_hmm + (1.0 - w_s) * ai_legacy_hmm
    ai_home_pct = round(min(94.0, max(6.0, ai_home_p * 100.0)), 1)
    ai_away_pct = round(100.0 - ai_home_pct, 1)
    ai_win_pct = max(ai_home_pct, ai_away_pct)

    if ai_home_pct >= 60.0:
        ai_rec = "HOME"
        ai_rec_label = f"買主：{home_team} [{home_line}]"
    elif ai_away_pct >= 60.0:
        ai_rec = "AWAY"
        ai_rec_label = f"買客：{away_team} [{away_line}]"
    else:
        ai_rec = "NEUTRAL"
        ai_rec_label = f"AI觀望 ({ai_win_pct}%)"

    # Resolve canonical Strict & Legacy active picks (under auto-cycle if available, else direct) for 3-Way Trifecta!
    cy_cur = league_cycle_state.get("current_code") if isinstance(league_cycle_state, dict) else None
    if cy_cur in ("A", "B"):
        s_t = dir_loop_tiers.get(cy_cur) or {}
        strict_active_rec = (
            s_t["side"]
            if (s_t.get("tier") not in (None, "NONE") and s_t.get("side") in ("HOME", "AWAY"))
            else str((dir_ab_cond.get(cy_cur) or {}).get("recommendation") or "NEUTRAL")
        )
        l_t = loop_tiers.get(cy_cur) or {}
        legacy_active_rec = (
            l_t["side"]
            if (l_t.get("tier") not in (None, "NONE") and l_t.get("side") in ("HOME", "AWAY"))
            else str((ab_conditional.get(cy_cur) or {}).get("recommendation") or "NEUTRAL")
        )
    else:
        strict_active_rec = dir_direct_rec
        legacy_active_rec = recommendation

    is_trifecta = bool(
        ai_rec in ("HOME", "AWAY")
        and strict_active_rec == ai_rec
        and legacy_active_rec == ai_rec
    )
    ai_blocked_pair = bool(
        strict_active_rec in ("HOME", "AWAY")
        and strict_active_rec == legacy_active_rec
        and ai_rec != strict_active_rec
    )

    ai_hmm_view = {
        "home_prob_pct": ai_home_pct,
        "away_prob_pct": ai_away_pct,
        "win_prob_pct": ai_win_pct,
        "recommendation": ai_rec,
        "rec_label": ai_rec_label,
        "hmm_prob_a_pct": round(hmm_prob_a * 100.0, 1),
        "hmm_prob_b_pct": round(hmm_prob_b * 100.0, 1),
        "league_ab_samples": hmm_lg_n,
        "w_strict_pct": round(w_s * 100.0, 1),
        "w_legacy_pct": round((1.0 - w_s) * 100.0, 1),
        "trained_matches": int(ai_cfg.get("trained_matches") or ctx.get("total_decided") or 0),
        "is_trifecta": is_trifecta,
        "trifecta_side": ai_rec if is_trifecta else None,
        "ai_blocked_pair": ai_blocked_pair,
    }

    return {
        "match_date": match_date,
        "kickoff_time": fx.get("kickoff_time"),
        "league": league,
        "league_category": league_cat,
        "home_team": home_team,
        "away_team": away_team,
        "home_line": home_line,
        "home_odds": home_odds,
        "away_line": away_line,
        "away_odds": away_odds,
        "home_prob_pct": home_pct,
        "away_prob_pct": away_pct,
        "win_prob_pct": win_prob_pct,
        "recommendation": recommendation,
        "rec_label": rec_label,
        "confidence_tier": conf_tier,
        "sample_strength": "高" if (exact_pair_tot >= 3 or unique_match_count >= 10) else ("中" if unique_match_count >= 4 else f"低（僅 {unique_match_count} 場）"),
        "direct_odds_summary": direct_odds_summary,
        "pair_ab_nature": pair_ab_nature,
        "pair_ab_nature_label": pair_ab_nature_label,
        "loop_tiers": loop_tiers,
        "league_cycle_state": league_cycle_state,
        "raw_evidence": raw_evidence,
        "strict_dir_view": strict_dir_view,
        "ai_hmm_view": ai_hmm_view,
        "odds_polarity": odds_polarity,
        "league_polarity_signal": league_polarity_signal,
        "ab_prediction": {
            "predicted_code": pred_code,
            "prob_a_pct": prob_a_pct,
            "prob_b_pct": prob_b_pct,
            "confidence_pct": code_conf,
            "confidence_tier": code_tier,
            "signals": ab_signals,
            "markov_stay_rate_pct": ctx["markov_stay_rate_pct"],
        },
        "ab_conditional": ab_conditional,
        "ab_flip_alert": ab_flip_alert,
        "home_prev_match": home_prev,
        "away_prev_match": away_prev,
        "pair_matches": pair_matches[:15],
        "reasons": reasons,
        "model_ref": model_ref,
        "hist_line_ref": hist_line_ref,
    }


def infer_settled_match_code(
    match_row: Dict[str, Any],
    result: str,
    ctx: Dict[str, Any],
    prev_league_code: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Step 3 of the A/B Closed-Loop System:
    Automatically classify a newly settled match as A or B without manual input,
    verify whether the league STAYED in its current code or SWITCHED to the opposite code,
    and return human-readable cycle feedback.
    """
    res = str(result).strip().upper()
    lg = str(match_row.get("league", "")).strip()
    hl = str(match_row.get("home_line", "")).strip()
    al = str(match_row.get("away_line", "")).strip()
    ho = round(float(match_row["home_odds"]), 2)
    ao = round(float(match_row["away_odds"]), 2)

    lg_state = ctx.get("league_cycle_states", {}).get(lg)
    active_prev = normalize_ab_code(prev_league_code) or (lg_state["current_code"] if lg_state else None)

    if res not in ("HOME_WIN", "AWAY_WIN"):
        return {
            "inferred_code": None,
            "method": "NONE",
            "cycle_status": "PENDING",
            "league": lg,
            "prev_league_code": active_prev,
            "new_league_code": active_prev,
            "message": "已還原為待補錄狀態",
        }

    # 1. Primary: Objective 4-column / exact-pair classification (Tier-1 saves to DB, Tier-2 updates league cycle!)
    inferred, method, reason = _infer_code_from_dictionaries(
        hl, ho, al, ao, res, ctx["side_exact_all"], ctx["pair_index"], allow_tier2=True
    )

    # 2. Secondary (Step 3 check against league's current active code):
    # If league had a clear P1/P2 recommendation under active_prev, winning confirms active_prev, losing detects switch!
    win_side = "HOME" if res == "HOME_WIN" else "AWAY"
    pred_check_status: Optional[str] = None
    if active_prev in ("A", "B") and method != "UNIVERSAL":
        pred = predict_fixture_with_ab_engine(
            {
                "match_date": str(match_row.get("match_date", "")),
                "kickoff_time": match_row.get("kickoff_time"),
                "league": lg,
                "home_team": str(match_row.get("home_team", "")),
                "away_team": str(match_row.get("away_team", "")),
                "home_line": hl,
                "home_odds": ho,
                "away_line": al,
                "away_odds": ao,
            },
            ctx,
            include_league_model=False,
        )
        lt = pred["loop_tiers"][active_prev]
        if lt["tier"] in ("P1", "P2") and lt["side"] in ("HOME", "AWAY"):
            opp_prev = "B" if active_prev == "A" else "A"
            if win_side == lt["side"]:
                pred_check_status = "STAY"
                if inferred is None:
                    inferred = active_prev
                    method = "CYCLE_PASS"
                    reason = f"跟進 {lg} {active_prev} 盤（{lt['tier_label']}）成功過關 → 確認屬 {active_prev} 盤"
            else:
                pred_check_status = "SWITCHED"
                if inferred is None:
                    inferred = opp_prev
                    method = "CYCLE_SWITCH"
                    reason = f"跟進 {lg} {active_prev} 盤（{lt['tier_label']}）未能過關 → 偵測轉為 {opp_prev} 盤"

    if inferred in ("A", "B"):
        auto_save = method in ("EXACT_PAIR", "PROVEN_4COL")
        save_tag = f"已自動歸檔 {inferred} 盤" if auto_save else f"建議留意轉盤（未強制改寫底層字典）"
        if active_prev in ("A", "B"):
            if inferred == active_prev:
                cycle_status = "STAY"
                msg = f"✅ 確認過關：{lg} 繼續維持 {inferred} 盤（{save_tag} · {reason or ''}）"
            else:
                cycle_status = "SWITCHED"
                msg = f"🔄 偵測轉盤：{lg} 已由 {active_prev} 盤轉為 {inferred} 盤！（{save_tag}，下場改睇 {inferred} 盤）"
        else:
            cycle_status = "INIT"
            msg = f"📌 已自動判定此場為 {inferred} 盤（{lg} 初始啟動狀態：{inferred} 盤）"
        return {
            "inferred_code": inferred,
            "auto_save_to_db": auto_save,
            "method": method,
            "cycle_status": cycle_status,
            "league": lg,
            "prev_league_code": active_prev,
            "new_league_code": inferred,
            "reason": reason,
            "message": msg,
        }

    return {
        "inferred_code": None,
        "auto_save_to_db": False,
        "method": method,
        "cycle_status": "UNCLASSIFIED",
        "league": lg,
        "prev_league_code": active_prev,
        "new_league_code": active_prev,
        "reason": reason,
        "message": f"✓ 賽果已入庫（{reason or '此組倍率屬混合／待累積，未強制改寫聯賽狀態'}）",
    }


def compute_ab_deep_breakdown(settled_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Build rich 3-dimension A-Code vs B-Code breakdown for interactive exploration:
      1. by_league_category + by_league (聯賽種類 & 單一聯賽)
      2. by_odds_band + exact top A/B odds (賠率區間 & 精確賠率)
      3. by_team (隊伍 A/B 傾向與各自勝率)
    """
    labeled = [
        r for r in settled_rows
        if r.get("result") in ("HOME_WIN", "AWAY_WIN") and normalize_ab_code(r.get("zheng_fan")) in ("A", "B")
    ]

    cat_map: Dict[str, Dict[str, int]] = defaultdict(lambda: {"A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0})
    lg_map: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"cat": "", "A_h": 0, "A_a": 0, "B_h": 0, "B_a": 0})
    band_map: Dict[str, Dict[str, int]] = defaultdict(lambda: {"A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
    exact_odds_map: Dict[Tuple[str, str], Dict[str, int]] = defaultdict(lambda: {"A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0})
    team_map: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {"league": "", "A_w": 0, "A_l": 0, "B_w": 0, "B_l": 0, "recent_codes": []}
    )

    ordered = sorted(labeled, key=lambda x: (str(x.get("match_date", "")), int(x.get("id", 0) or 0)))

    for r in ordered:
        ab = normalize_ab_code(r.get("zheng_fan"))
        if ab not in ("A", "B"):
            continue
        lg = str(r["league"]).strip()
        cat = classify_league_category(lg)
        res = r["result"]
        k_side = f"{ab}_h" if res == "HOME_WIN" else f"{ab}_a"

        cat_map[cat][k_side] += 1
        lg_map[lg]["cat"] = cat
        lg_map[lg][k_side] += 1

        ho = round(float(r["home_odds"]), 2)
        ao = round(float(r["away_odds"]), 2)
        hl = str(r["home_line"])
        al = str(r["away_line"])

        for od, ln, won, tm in (
            (ho, hl, res == "HOME_WIN", r["home_team"]),
            (ao, al, res == "AWAY_WIN", r["away_team"]),
        ):
            wk = f"{ab}_{'w' if won else 'l'}"
            band_map[classify_odds_band(od)][wk] += 1
            exact_odds_map[(ln, f"{od:.2f}")][wk] += 1
            t = team_map[tm]
            t["league"] = lg
            t[wk] += 1
            t["recent_codes"].append(ab)

    def _fmt_lg_row(name: str, d: Dict[str, Any], cat_name: Optional[str] = None) -> Dict[str, Any]:
        na = d["A_h"] + d["A_a"]
        nb = d["B_h"] + d["B_a"]
        tot = na + nb
        return {
            "name": name,
            "category": cat_name or d.get("cat") or name,
            "total": tot,
            "a_count": na,
            "b_count": nb,
            "a_share_pct": round(na / tot * 100.0, 1) if tot else 0.0,
            "b_share_pct": round(nb / tot * 100.0, 1) if tot else 0.0,
            "dominant_code": "A" if na >= nb else "B",
            "a_home_win": d["A_h"],
            "a_away_win": d["A_a"],
            "a_home_pct": round(d["A_h"] / na * 100.0, 1) if na else None,
            "b_home_win": d["B_h"],
            "b_away_win": d["B_a"],
            "b_home_pct": round(d["B_h"] / nb * 100.0, 1) if nb else None,
        }

    by_category = sorted(
        [_fmt_lg_row(k, v, k) for k, v in cat_map.items()],
        key=lambda x: x["total"],
        reverse=True,
    )
    by_league = sorted(
        [_fmt_lg_row(k, v) for k, v in lg_map.items()],
        key=lambda x: x["total"],
        reverse=True,
    )

    by_odds_band = []
    for b in ODDS_BAND_ORDER:
        d = band_map[b]
        na = d["A_w"] + d["A_l"]
        nb = d["B_w"] + d["B_l"]
        by_odds_band.append(
            {
                "band": b,
                "a_win": d["A_w"],
                "a_loss": d["A_l"],
                "a_total": na,
                "a_win_pct": round(d["A_w"] / na * 100.0, 1) if na else 0.0,
                "b_win": d["B_w"],
                "b_loss": d["B_l"],
                "b_total": nb,
                "b_win_pct": round(d["B_w"] / nb * 100.0, 1) if nb else 0.0,
            }
        )

    by_exact_odds = []
    for (ln, od_s), d in exact_odds_map.items():
        na = d["A_w"] + d["A_l"]
        nb = d["B_w"] + d["B_l"]
        tot = na + nb
        if tot < 3:
            continue
        by_exact_odds.append(
            {
                "line": ln,
                "odds_str": od_s,
                "total": tot,
                "a_win": d["A_w"],
                "a_loss": d["A_l"],
                "a_total": na,
                "a_win_pct": round(d["A_w"] / na * 100.0, 1) if na else None,
                "b_win": d["B_w"],
                "b_loss": d["B_l"],
                "b_total": nb,
                "b_win_pct": round(d["B_w"] / nb * 100.0, 1) if nb else None,
                "dominant_code": "A" if na >= nb else "B",
                "ab_gap_pct": (
                    round(abs((d["A_w"] / na) - (d["B_w"] / nb)) * 100.0, 1)
                    if na >= 2 and nb >= 2
                    else 0.0
                ),
            }
        )
    by_exact_odds.sort(key=lambda x: (x["total"], x["ab_gap_pct"]), reverse=True)

    by_team = []
    for tm, d in team_map.items():
        na = d["A_w"] + d["A_l"]
        nb = d["B_w"] + d["B_l"]
        tot = na + nb
        if tot < 2:
            continue
        dom_share = max(na, nb) / tot * 100.0
        by_team.append(
            {
                "team": tm,
                "league": d["league"],
                "category": classify_league_category(d["league"]),
                "total": tot,
                "a_count": na,
                "b_count": nb,
                "a_share_pct": round(na / tot * 100.0, 1),
                "b_share_pct": round(nb / tot * 100.0, 1),
                "dominant_code": "A" if na >= nb else "B",
                "dominant_share_pct": round(dom_share, 1),
                "a_win": d["A_w"],
                "a_loss": d["A_l"],
                "a_win_pct": round(d["A_w"] / na * 100.0, 1) if na else None,
                "b_win": d["B_w"],
                "b_loss": d["B_l"],
                "b_win_pct": round(d["B_w"] / nb * 100.0, 1) if nb else None,
                "recent_codes": list(reversed(d["recent_codes"][-5:])),
            }
        )
    by_team.sort(key=lambda x: (x["total"] >= 4, x["dominant_share_pct"], x["total"]), reverse=True)

    return {
        "total_labeled_matches": len(ordered),
        "by_category": by_category,
        "by_league": by_league,
        "by_odds_band": by_odds_band,
        "by_exact_odds": by_exact_odds[:120],
        "by_team": by_team[:250],
    }


def run_historical_ab_validation(settled_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Strict chronological out-of-sample validation across all existing decided HKJC records.
    Predicts each match using ONLY strictly earlier matches (no future leakage!).
    """
    ordered = sorted(
        [r for r in settled_rows if r.get("result") in ("HOME_WIN", "AWAY_WIN")],
        key=lambda x: (str(x.get("match_date", "")), int(x.get("id", 0) or 0)),
    )
    if len(ordered) < 120:
        return {"error": "歷史樣本少於 120 場，未足夠進行交叉驗證", "total_evaluated": 0}

    warmup = min(200, len(ordered) // 3)
    refit_step = 40

    total_eval = win_hits = 0
    high_conf_n = high_conf_hits = 0
    exact_pair_n = exact_pair_hits = 0
    ab_eval = ab_hits = 0
    ab_high_n = ab_high_hits = 0
    pred_a_n = pred_a_hits = 0
    pred_b_n = pred_b_hits = 0

    ctx = None
    for i in range(warmup, len(ordered)):
        if ctx is None or (i - warmup) % refit_step == 0:
            ctx = fit_ab_intelligence_context(ordered[:i])
        r = ordered[i]
        pred = predict_fixture_with_ab_engine(r, ctx, include_league_model=False)
        actual_res = r["result"]
        actual_code = normalize_ab_code(r.get("zheng_fan"))

        if pred["recommendation"] in ("HOME", "AWAY"):
            total_eval += 1
            hit = (pred["recommendation"] == "HOME" and actual_res == "HOME_WIN") or (
                pred["recommendation"] == "AWAY" and actual_res == "AWAY_WIN"
            )
            if hit:
                win_hits += 1
            if pred["win_prob_pct"] >= 60.0:
                high_conf_n += 1
                if hit:
                    high_conf_hits += 1
            if pred["pair_matches"]:
                exact_pair_n += 1
                if hit:
                    exact_pair_hits += 1
            if pred["ab_prediction"]["predicted_code"] == "A":
                pred_a_n += 1
                if hit:
                    pred_a_hits += 1
            else:
                pred_b_n += 1
                if hit:
                    pred_b_hits += 1

        if actual_code in ("A", "B"):
            ab_eval += 1
            ab_ok = pred["ab_prediction"]["predicted_code"] == actual_code
            if ab_ok:
                ab_hits += 1
            if pred["ab_prediction"]["confidence_pct"] >= 65.0:
                ab_high_n += 1
                if ab_ok:
                    ab_high_hits += 1

    full_ctx = fit_ab_intelligence_context(ordered)
    return {
        "total_db_matches": len(ordered),
        "warmup_matches": warmup,
        "total_evaluated": total_eval,
        "overall_win_hit_rate_pct": round(win_hits / max(1, total_eval) * 100.0, 1),
        "overall_win_hits": win_hits,
        "high_conf_matches": high_conf_n,
        "high_conf_hits": high_conf_hits,
        "high_conf_hit_rate_pct": round(high_conf_hits / max(1, high_conf_n) * 100.0, 1),
        "exact_pair_matches": exact_pair_n,
        "exact_pair_hits": exact_pair_hits,
        "exact_pair_hit_rate_pct": round(exact_pair_hits / max(1, exact_pair_n) * 100.0, 1),
        "ab_evaluated": ab_eval,
        "ab_hits": ab_hits,
        "ab_accuracy_pct": round(ab_hits / max(1, ab_eval) * 100.0, 1),
        "ab_high_conf_matches": ab_high_n,
        "ab_high_conf_hits": ab_high_hits,
        "ab_high_conf_accuracy_pct": round(ab_high_hits / max(1, ab_high_n) * 100.0, 1),
        "pred_a_matches": pred_a_n,
        "pred_a_hit_rate_pct": round(pred_a_hits / max(1, pred_a_n) * 100.0, 1),
        "pred_b_matches": pred_b_n,
        "pred_b_hit_rate_pct": round(pred_b_hits / max(1, pred_b_n) * 100.0, 1),
        "markov_stay_rate_pct": full_ctx["markov_stay_rate_pct"],
        "markov_aa_pct": full_ctx["markov_aa_pct"],
        "markov_bb_pct": full_ctx["markov_bb_pct"],
        "markov_samples": full_ctx["markov_samples"],
    }


def compute_golden_pairs_board(
    settled_rows: List[Dict[str, Any]],
    league_filter: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Live 0.00-error Mirrored Exact Opening-Odds Pair Board & Side-Invariant A/B Polarity Table.
    100% pure HKJC screenshot raw data — mirrors Home & Away identically so:
      [line1]@odds1 vs [line2]@odds2 is unified regardless of home/away placement!
    Also preserves the user's core principle:
      Every exact [handicap line] @ [opening odds] defines its own A vs B passing polarity regardless of home/away.
    """
    decided = [
        r
        for r in settled_rows
        if r.get("result") in ("HOME_WIN", "AWAY_WIN")
        and (not league_filter or league_filter == "ALL" or r.get("league") == league_filter)
    ]
    all_leagues = sorted(
        {str(r.get("league", "")).strip() for r in settled_rows if r.get("result") in ("HOME_WIN", "AWAY_WIN") and r.get("league")}
    )

    pair_buckets: Dict[Tuple[Tuple[str, str], Tuple[str, str]], Dict[str, Any]] = {}
    side_buckets: Dict[Tuple[str, str], Dict[str, Any]] = {}
    league_ab_timeline: Dict[str, List[Tuple[str, int, str]]] = defaultdict(list)

    for r in decided:
        hl = str(r.get("home_line", "")).strip()
        al = str(r.get("away_line", "")).strip()
        ho_f = round(float(r["home_odds"]), 2)
        ao_f = round(float(r["away_odds"]), 2)
        ho = f"{ho_f:.2f}"
        ao = f"{ao_f:.2f}"
        hw = r["result"] == "HOME_WIN"
        ab = normalize_ab_code(r.get("zheng_fan"))
        lg = str(r.get("league", "")).strip()
        if ab in ("A", "B") and lg:
            league_ab_timeline[lg].append((str(r.get("match_date", "")), int(r.get("id", 0) or 0), ab))

        # 1. Canonical mirrored pair key (side-invariant!) + track Home vs Away placement breakdown
        s1 = (hl, ho)
        s2 = (al, ao)
        if s1 <= s2:
            key = (s1, s2)
            s1_won = hw
            s1_is_home = True
        else:
            key = (s2, s1)
            s1_won = not hw
            s1_is_home = False

        if key not in pair_buckets:
            pair_buckets[key] = {
                "s1": key[0],
                "s2": key[1],
                "s1_wins": 0,
                "s2_wins": 0,
                "s1_home_w": 0,
                "s1_home_l": 0,
                "s1_away_w": 0,
                "s1_away_l": 0,
                "s1_a_wins": 0,
                "s1_b_wins": 0,
                "s2_a_wins": 0,
                "s2_b_wins": 0,
                "leagues": defaultdict(int),
                "matches": [],
            }
        pb = pair_buckets[key]
        if s1_is_home:
            if s1_won:
                pb["s1_home_w"] += 1
            else:
                pb["s1_home_l"] += 1
        else:
            if s1_won:
                pb["s1_away_w"] += 1
            else:
                pb["s1_away_l"] += 1
        if s1_won:
            pb["s1_wins"] += 1
            if ab == "A":
                pb["s1_a_wins"] += 1
            elif ab == "B":
                pb["s1_b_wins"] += 1
        else:
            pb["s2_wins"] += 1
            if ab == "A":
                pb["s2_a_wins"] += 1
            elif ab == "B":
                pb["s2_b_wins"] += 1
        pb["leagues"][lg] += 1
        pb["matches"].append(
            {
                "id": int(r["id"]),
                "date": str(r.get("match_date", "")),
                "league": lg,
                "home_team": str(r.get("home_team", "")),
                "away_team": str(r.get("away_team", "")),
                "home_line": hl,
                "home_odds": ho,
                "away_line": al,
                "away_odds": ao,
                "result": r["result"],
                "zheng_fan": ab,
                "s1_won": s1_won,
            }
        )

        # 2. Single-side exact [line]@odds polarity & winning-odds A/B password dictionary (100% side-invariant!)
        for ln_s, od_s, won in ((hl, ho, hw), (al, ao, not hw)):
            sk = (ln_s, od_s)
            if sk not in side_buckets:
                side_buckets[sk] = {
                    "line": ln_s,
                    "odds_str": od_s,
                    "pass_count": 0,
                    "fail_count": 0,
                    "a_pass": 0,
                    "a_fail": 0,
                    "b_pass": 0,
                    "b_fail": 0,
                    "win_matches": [],
                }
            sb = side_buckets[sk]
            if won:
                sb["pass_count"] += 1
                if ab == "A":
                    sb["a_pass"] += 1
                elif ab == "B":
                    sb["b_pass"] += 1
                if ab in ("A", "B"):
                    sb["win_matches"].append(
                        {
                            "id": int(r["id"]),
                            "date": str(r.get("match_date", "")),
                            "league": lg,
                            "home_team": str(r.get("home_team", "")),
                            "away_team": str(r.get("away_team", "")),
                            "home_line": hl,
                            "home_odds": ho,
                            "away_line": al,
                            "away_odds": ao,
                            "result": r["result"],
                            "zheng_fan": ab,
                        }
                    )
            else:
                sb["fail_count"] += 1
                if ab == "A":
                    sb["a_fail"] += 1
                elif ab == "B":
                    sb["b_fail"] += 1

    # Format mirrored pairs sorted by: Golden (>=3 & >=75%) first, then total desc, then win_pct desc
    pairs_out: List[Dict[str, Any]] = []
    golden_count = 0
    for pb in pair_buckets.values():
        tot = pb["s1_wins"] + pb["s2_wins"]
        if pb["s1_wins"] >= pb["s2_wins"]:
            win_s, lose_s = pb["s1"], pb["s2"]
            win_c, lose_c = pb["s1_wins"], pb["s2_wins"]
            win_a, win_b = pb["s1_a_wins"], pb["s1_b_wins"]
            lose_a, lose_b = pb["s2_a_wins"], pb["s2_b_wins"]
            as_home_w, as_home_l = pb["s1_home_w"], pb["s1_home_l"]
            as_away_w, as_away_l = pb["s1_away_w"], pb["s1_away_l"]
            matches_fmt = [
                {**m, "win_side_won": bool(m["s1_won"])}
                for m in reversed(pb["matches"])
            ]
        else:
            win_s, lose_s = pb["s2"], pb["s1"]
            win_c, lose_c = pb["s2_wins"], pb["s1_wins"]
            win_a, win_b = pb["s2_a_wins"], pb["s2_b_wins"]
            lose_a, lose_b = pb["s1_a_wins"], pb["s1_b_wins"]
            # When s1 was away, s2 was home (and won when s1 lost!)
            as_home_w, as_home_l = pb["s1_away_l"], pb["s1_away_w"]
            as_away_w, as_away_l = pb["s1_home_l"], pb["s1_home_w"]
            matches_fmt = [
                {**m, "win_side_won": not bool(m["s1_won"])}
                for m in reversed(pb["matches"])
            ]
        as_home_t = as_home_w + as_home_l
        as_away_t = as_away_w + as_away_l
        as_home_pct = round(as_home_w / as_home_t * 100.0, 1) if as_home_t > 0 else None
        as_away_pct = round(as_away_w / as_away_t * 100.0, 1) if as_away_t > 0 else None
        win_pct = round(win_c / tot * 100.0, 1)
        is_golden = bool(tot >= 3 and win_pct >= 75.0)
        if is_golden:
            golden_count += 1

        # Side-invariant A/B polarity summary for this exact pair
        a_tot_p = win_a + lose_a
        b_tot_p = win_b + lose_b
        win_side_code: Optional[str] = None
        if win_a + win_b >= 2:
            if win_a > win_b * 1.4:
                win_side_code = "A"
            elif win_b > win_a * 1.4:
                win_side_code = "B"
        lose_side_code: Optional[str] = None
        if lose_a + lose_b >= 2:
            if lose_a > lose_b * 1.4:
                lose_side_code = "A"
            elif lose_b > lose_a * 1.4:
                lose_side_code = "B"

        a_pref = None
        if a_tot_p > 0:
            if win_a >= lose_a:
                a_pref = f"[{win_s[0]}]@{win_s[1]} ({win_a}/{a_tot_p})"
            else:
                a_pref = f"[{lose_s[0]}]@{lose_s[1]} ({lose_a}/{a_tot_p})"
        b_pref = None
        if b_tot_p > 0:
            if win_b >= lose_b:
                b_pref = f"[{win_s[0]}]@{win_s[1]} ({win_b}/{b_tot_p})"
            else:
                b_pref = f"[{lose_s[0]}]@{lose_s[1]} ({lose_b}/{b_tot_p})"

        top_lgs = [
            {"league": k, "count": v}
            for k, v in sorted(pb["leagues"].items(), key=lambda x: -x[1])[:4]
        ]

        # Classify pair A/B nature: UNIVERSAL (both A & B win same side -> NEVER flip!) vs FLIP (A & B win opposite sides!)
        a_win_r = win_a / a_tot_p if a_tot_p > 0 else 0.5
        b_win_r = win_b / b_tot_p if b_tot_p > 0 else 0.5
        if is_golden and a_tot_p >= 2 and b_tot_p >= 2 and win_a > lose_a and win_b > lose_b:
            ab_nature = "UNIVERSAL"
        elif a_tot_p >= 2 and b_tot_p >= 2 and abs(a_win_r - b_win_r) >= 0.45 and (
            (win_a > lose_a and lose_b > win_b) or (lose_a > win_a and win_b > lose_b)
        ):
            ab_nature = "FLIP"
        elif (a_tot_p >= 3 and max(win_a, lose_a) / a_tot_p >= 0.75) or (
            b_tot_p >= 3 and max(win_b, lose_b) / b_tot_p >= 0.75
        ):
            ab_nature = "ONE_SIDE"
        else:
            ab_nature = "NEUTRAL"

        pairs_out.append(
            {
                "pair_id": f"{win_s[0]}@{win_s[1]}_vs_{lose_s[0]}@{lose_s[1]}",
                "win_line": win_s[0],
                "win_odds_str": win_s[1],
                "lose_line": lose_s[0],
                "lose_odds_str": lose_s[1],
                "win_count": win_c,
                "lose_count": lose_c,
                "total": tot,
                "win_pct": win_pct,
                "is_golden": is_golden,
                "ab_nature": ab_nature,
                "as_home_wins": as_home_w,
                "as_home_total": as_home_t,
                "as_home_pct": as_home_pct,
                "as_away_wins": as_away_w,
                "as_away_total": as_away_t,
                "as_away_pct": as_away_pct,
                "win_side_a_wins": win_a,
                "win_side_b_wins": win_b,
                "lose_side_a_wins": lose_a,
                "lose_side_b_wins": lose_b,
                "win_side_code": win_side_code,
                "lose_side_code": lose_side_code,
                "a_pref": a_pref,
                "b_pref": b_pref,
                "a_total": a_tot_p,
                "b_total": b_tot_p,
                "top_leagues": top_lgs,
                "matches": matches_fmt[:30],
            }
        )

    pairs_out.sort(key=lambda x: (not x["is_golden"], -x["total"], -x["win_pct"]))

    # Build proven double-sided A <-> B Switch Pairs table (🔄 核心雙邊反轉對照表)
    ab_flip_pairs: List[Dict[str, Any]] = []
    for p in pairs_out:
        if p["ab_nature"] != "FLIP":
            continue
        wa, la_ = p["win_side_a_wins"], p["lose_side_a_wins"]
        wb, lb_ = p["win_side_b_wins"], p["lose_side_b_wins"]
        at_, bt_ = p["a_total"], p["b_total"]
        a_buy_line = p["win_line"] if wa >= la_ else p["lose_line"]
        a_buy_odds = p["win_odds_str"] if wa >= la_ else p["lose_odds_str"]
        a_buy_w = max(wa, la_)
        b_buy_line = p["win_line"] if wb >= lb_ else p["lose_line"]
        b_buy_odds = p["win_odds_str"] if wb >= lb_ else p["lose_odds_str"]
        b_buy_w = max(wb, lb_)
        ab_flip_pairs.append(
            {
                "pair_id": p["pair_id"],
                "side1": f"[{p['win_line']}]@{p['win_odds_str']}",
                "side2": f"[{p['lose_line']}]@{p['lose_odds_str']}",
                "total": at_ + bt_,
                "a_buy": f"[{a_buy_line}]@{a_buy_odds}",
                "a_stat": f"{a_buy_w}/{at_}",
                "a_pct": round(a_buy_w / max(1, at_) * 100.0),
                "b_buy": f"[{b_buy_line}]@{b_buy_odds}",
                "b_stat": f"{b_buy_w}/{bt_}",
                "b_pct": round(b_buy_w / max(1, bt_) * 100.0),
                "matches": p["matches"][:15],
            }
        )
    ab_flip_pairs.sort(key=lambda x: (-x["total"], -(x["a_pct"] + x["b_pct"])))

    # Format side-invariant single-side polarity + extreme hot/cold table
    polarity_out: List[Dict[str, Any]] = []
    for sb in side_buckets.values():
        tot = sb["pass_count"] + sb["fail_count"]
        if tot < 3:
            continue
        an = sb["a_pass"] + sb["a_fail"]
        bn = sb["b_pass"] + sb["b_fail"]
        ap = round(sb["a_pass"] / an * 100.0, 1) if an > 0 else None
        bp = round(sb["b_pass"] / bn * 100.0, 1) if bn > 0 else None
        gap = round(abs(ap - bp), 1) if (ap is not None and bp is not None) else 0.0
        pass_code: Optional[str] = None
        if ap is not None and bp is not None and gap >= 15.0:
            pass_code = "A" if ap > bp else "B"
        elif sb["a_pass"] + sb["b_pass"] >= 3:
            if sb["a_pass"] >= sb["b_pass"] * 2:
                pass_code = "A"
            elif sb["b_pass"] >= sb["a_pass"] * 2:
                pass_code = "B"
        polarity_out.append(
            {
                "line": sb["line"],
                "odds_str": sb["odds_str"],
                "pass_count": sb["pass_count"],
                "fail_count": sb["fail_count"],
                "total": tot,
                "pass_pct": round(sb["pass_count"] / tot * 100.0, 1),
                "a_pass": sb["a_pass"],
                "a_total": an,
                "a_win_pct": ap,
                "b_pass": sb["b_pass"],
                "b_total": bn,
                "b_win_pct": bp,
                "ab_gap_pct": gap,
                "pass_code": pass_code,
            }
        )
    polarity_out.sort(key=lambda x: (-x["ab_gap_pct"], -x["total"]))

    # 3. Step 1 Full 4-Column A/B Odds Classification Dictionary (A過/A唔過 | B過/B唔過)
    ab_pass_dictionary: List[Dict[str, Any]] = []
    strong_a_cnt = 0
    strong_b_cnt = 0
    universal_side_cnt = 0
    for sb in side_buckets.values():
        ab_win_tot = sb["a_pass"] + sb["b_pass"]
        an = sb["a_pass"] + sb["a_fail"]
        bn = sb["b_pass"] + sb["b_fail"]
        if an + bn < 1:
            continue
        c4 = classify_side_ab_4col(sb["a_pass"], sb["a_fail"], sb["b_pass"], sb["b_fail"])
        ap = c4["a_win_pct"]
        bp = c4["b_win_pct"]
        gap = round(abs(ap - bp), 1) if (ap is not None and bp is not None) else 0.0
        a_share = round(sb["a_pass"] / ab_win_tot * 100.0, 1) if ab_win_tot > 0 else 0.0
        b_share = round(sb["b_pass"] / ab_win_tot * 100.0, 1) if ab_win_tot > 0 else 0.0

        ab_class = c4["ab_class"]
        if ab_class == "A_BELONG":
            dict_side = "A"
            is_strong = True
            strong_a_cnt += 1
        elif ab_class == "B_BELONG":
            dict_side = "B"
            is_strong = True
            strong_b_cnt += 1
        else:
            if ab_class == "UNIVERSAL":
                universal_side_cnt += 1
            if ab_win_tot > 0 and sb["a_pass"] > sb["b_pass"] and a_share >= 65.0:
                dict_side = "A"
            elif ab_win_tot > 0 and sb["b_pass"] > sb["a_pass"] and b_share >= 65.0:
                dict_side = "B"
            else:
                dict_side = "MIXED"
            is_strong = bool(ab_class != "UNIVERSAL" and ab_class != "COLD" and ab_win_tot >= 3 and max(a_share, b_share) >= 70.0)
            if is_strong and dict_side == "A":
                strong_a_cnt += 1
            elif is_strong and dict_side == "B":
                strong_b_cnt += 1

        wm_sorted = sorted(sb["win_matches"], key=lambda x: (x["date"], x["id"]), reverse=True)[:20]

        is_universal_side = bool(ab_class == "UNIVERSAL" or (dict_side == "A" and bn >= 2 and bp is not None and bp >= 65.0) or (dict_side == "B" and an >= 2 and ap is not None and ap >= 65.0))
        opp_code_lbl = "B" if dict_side == "A" else ("A" if dict_side == "B" else None)
        if is_universal_side:
            self_action = f"★ A/B 皆過 [{sb['line']}]@{sb['odds_str']}"
            opp_action = "⚠️ 通殺倍率（兩盤都贏 · 切勿反買）"
        elif ab_class == "COLD":
            self_action = f"❄️ A/B 兩盤常唔過"
            opp_action = "⚠️ 雙冷伏位（勿盲買）"
        elif dict_side in ("A", "B"):
            self_action = f"① 開 {dict_side} 盤 → 正買 [{sb['line']}]@{sb['odds_str']}"
            opp_action = f"② 開 {opp_code_lbl} 盤 → 常唔過（反買對面）"
        else:
            self_action = None
            opp_action = None

        ab_pass_dictionary.append(
            {
                "key": f"{sb['line']}@{sb['odds_str']}",
                "line": sb["line"],
                "odds_str": sb["odds_str"],
                "a_pass": sb["a_pass"],
                "a_fail": sb["a_fail"],
                "a_total": an,
                "a_win_pct": ap,
                "a_fail_pct": c4["a_fail_pct"],
                "b_pass": sb["b_pass"],
                "b_fail": sb["b_fail"],
                "b_total": bn,
                "b_win_pct": bp,
                "b_fail_pct": c4["b_fail_pct"],
                "ab_pass_total": ab_win_tot,
                "ab_total": an + bn,
                "a_pass_share_pct": a_share,
                "b_pass_share_pct": b_share,
                "ab_gap_pct": gap,
                "ab_class": ab_class,
                "ab_class_label": c4["ab_class_label"],
                "dict_side": dict_side,
                "is_strong": is_strong,
                "is_universal_side": is_universal_side,
                "self_action": self_action,
                "opp_action": opp_action,
                "win_matches": wm_sorted,
            }
        )
    ab_pass_dictionary.sort(
        key=lambda x: (
            x["ab_class"] not in ("A_BELONG", "B_BELONG"),
            not x["is_strong"],
            -x["ab_gap_pct"],
            -x["ab_total"],
        )
    )

    # 4. League Live Cycle State (ALL leagues including 1-match & newly seen leagues!)
    full_ctx_for_cycle = fit_ab_intelligence_context(decided)
    cycle_map = full_ctx_for_cycle.get("league_cycle_states", {})
    league_recent_regime: List[Dict[str, Any]] = []
    for lg_name, st in cycle_map.items():
        if st["total_matches"] < 1:
            continue
        league_recent_regime.append(
            {
                "league": lg_name,
                "a_count": st["a_count"],
                "b_count": st["b_count"],
                "total": st["total_matches"],
                "dominant_code": st["dominant_code"],
                "dominant_pct": st["dominant_pct"],
                "latest_code": st["current_code"],
                "prev_code": st["prev_code"],
                "just_switched": st["just_switched"],
                "streak": st["streak"],
                "latest_date": st["latest_date"],
                "last_match": st["last_match"],
                "recent_codes": st["recent_codes"],
            }
        )
    league_recent_regime.sort(key=lambda x: (-x["total"], -x["dominant_pct"]))

    total_ab_labeled = sum(1 for r in decided if normalize_ab_code(r.get("zheng_fan")) in ("A", "B"))

    return {
        "total_decided_matches": len(decided),
        "total_ab_labeled": total_ab_labeled,
        "total_unique_pairs": len(pairs_out),
        "golden_pairs_count": golden_count,
        "strong_a_dict_count": strong_a_cnt,
        "strong_b_dict_count": strong_b_cnt,
        "universal_side_count": universal_side_cnt,
        "available_leagues": all_leagues,
        "pairs": pairs_out,
        "ab_flip_pairs": ab_flip_pairs,
        "side_polarity": polarity_out,
        "ab_pass_dictionary": ab_pass_dictionary,
        "league_recent_regime": league_recent_regime,
    }
