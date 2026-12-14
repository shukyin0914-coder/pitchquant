from __future__ import annotations

import math
from collections import defaultdict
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
    # More negative line = team giving more goals (盤口加深); more positive = receiving more (盤口變淺/受讓增加)
    if diff < 0:
        return f"讓球加深 {abs(diff):g} 球"
    return f"讓球變淺/受讓 +{diff:g} 球"


def fit_ab_intelligence_context(settled_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Build calibrated multi-signal empirical intelligence tables + L2-regularized
    logistic model for A/B regime classification & opening-odds win correlation.
    Expects `settled_rows` containing ONLY decided matches (HOME_WIN / AWAY_WIN),
    in ANY order (sorted internally chronologically ascending).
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
    league_ab: Dict[str, Dict[str, int]] = defaultdict(lambda: {"A": 0, "B": 0})
    league_line_ab: Dict[Tuple[str, str], Dict[str, int]] = defaultdict(lambda: {"A": 0, "B": 0})

    # Collect features chronologically for leak-free L2 logistic model
    X_rows: List[List[float]] = []
    y_rows: List[float] = []

    for r in ordered:
        lg = str(r.get("league", "")).strip()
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

        # Lookup strictly prior team history BEFORE appending current row
        h_prev = team_history[ht]
        a_prev = team_history[at]

        if code in ("A", "B"):
            # Extract prior Markov signals before updating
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

            # Build feature vector for L2 logistic regression
            lf = hkjc_line_to_float(hl) or 0.0
            overround = (1.0 / max(ho, 1.01)) + (1.0 / max(ao, 1.01)) - 1.0
            ph_val = 1.0 if prev_h_last == "A" else (-1.0 if prev_h_last == "B" else 0.0)
            pa_val = 1.0 if prev_a_last == "A" else (-1.0 if prev_a_last == "B" else 0.0)
            h3 = prev_h_codes[-3:]
            a3 = prev_a_codes[-3:]
            h_streak = (sum(1.0 if c == "A" else -1.0 for c in h3) / len(h3)) if h3 else 0.0
            a_streak = (sum(1.0 if c == "A" else -1.0 for c in a3) / len(a3)) if a3 else 0.0
            lg_a_cnt = league_ab[lg]["A"]
            lg_b_cnt = league_ab[lg]["B"]
            lg_prior = ((lg_a_cnt + 2.0) / (lg_a_cnt + lg_b_cnt + 4.0)) - 0.5

            X_rows.append([lf, ho, ao, ho - ao, overround, ph_val, pa_val, h_streak, a_streak, lg_prior])
            y_rows.append(1.0 if code == "A" else 0.0)

            if code == "A":
                n_a_total += 1
            else:
                n_b_total += 1
            league_ab[lg][code] += 1
            league_line_ab[(lg, hl)][code] += 1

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
                "date": r.get("match_date", ""),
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

        # Update exact single-side indices (Home perspective & Away perspective)
        for ln_s, od_s, won in ((hl, ho_s, res == "HOME_WIN"), (al, ao_s, res == "AWAY_WIN")):
            for bucket in (side_exact_all[(ln_s, od_s)], side_exact_league[(lg, ln_s, od_s)]):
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

    # Fit L2-regularized Logistic Regression for P(A | odds geometry + team streak + league)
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
        lam = 4.0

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

    # Empirical Markov persistence probabilities (Beta-smoothed)
    p_stay_a = (stay_aa + 5.5) / (stay_aa + switch_ab + 10.0)
    p_stay_b = (stay_bb + 5.5) / (stay_bb + switch_ba + 10.0)
    total_trans = stay_aa + switch_ab + stay_bb + switch_ba
    stay_all_pct = round((stay_aa + stay_bb) / max(1, total_trans) * 100.0, 1)
    p_a_global = (n_a_total + 5.0) / (n_a_total + n_b_total + 10.0)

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
        "pair_index": pair_index,
        "side_exact_all": side_exact_all,
        "side_exact_league": side_exact_league,
        "league_ab": league_ab,
        "league_line_ab": league_line_ab,
        "logreg_weights": logreg_weights,
        "logreg_mean": logreg_mean,
        "logreg_std": logreg_std,
    }


def _get_team_prior_snapshot(
    team: str,
    curr_date: str,
    curr_line: str,
    curr_odds: float,
    team_history: Dict[str, List[Dict[str, Any]]],
) -> Optional[Dict[str, Any]]:
    hist = team_history.get(team, [])
    if not hist:
        return None
    # Prefer matches strictly earlier than curr_date; if none (e.g. undated test), take latest
    prior = [m for m in hist if not curr_date or m["date"] < curr_date]
    if not prior:
        prior = hist
    latest = prior[-1]
    recent_5 = list(reversed(prior[-5:]))
    recent_codes = [m["code"] for m in recent_5 if m["code"] in ("A", "B")]
    odds_diff = round(curr_odds - float(latest["team_odds"]), 2)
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
        "recent_history": recent_5[:4],
    }


def predict_fixture_with_ab_engine(
    fx: Dict[str, Any],
    ctx: Dict[str, Any],
    include_league_model: bool = True,
) -> Dict[str, Any]:
    league = str(fx.get("league", "")).strip()
    match_date = str(fx.get("match_date", "")).strip()
    home_team = str(fx.get("home_team", "")).strip()
    away_team = str(fx.get("away_team", "")).strip()
    home_line = str(fx.get("home_line", "")).strip()
    away_line = str(fx.get("away_line", "")).strip()
    home_odds = round(float(fx["home_odds"]), 2)
    away_odds = round(float(fx["away_odds"]), 2)
    ho_s = f"{home_odds:.2f}"
    ao_s = f"{away_odds:.2f}"

    # 1. Previous Match Opening Odds & A/B Streak Comparison for Home & Away
    home_prev = _get_team_prior_snapshot(home_team, match_date, home_line, home_odds, ctx["team_history"])
    away_prev = _get_team_prior_snapshot(away_team, match_date, away_line, away_odds, ctx["team_history"])

    # 2. Exact 4-tuple opening odds pair lookup (direct + mirror)
    direct_pair = ctx["pair_index"].get((home_line, ho_s, away_line, ao_s))
    mirror_pair = (
        ctx["pair_index"].get((away_line, ao_s, home_line, ho_s))
        if (home_line, ho_s) != (away_line, ao_s)
        else None
    )

    pair_h_wins = pair_a_wins = 0
    pair_code_a = pair_code_b = 0
    pair_a_hw = pair_a_aw = pair_b_hw = pair_b_aw = 0
    pair_matches: List[Dict[str, Any]] = []

    if direct_pair:
        pair_h_wins += direct_pair["home_wins"]
        pair_a_wins += direct_pair["away_wins"]
        pair_code_a += direct_pair["code_a"]
        pair_code_b += direct_pair["code_b"]
        pair_a_hw += direct_pair["a_home_wins"]
        pair_a_aw += direct_pair["a_away_wins"]
        pair_b_hw += direct_pair["b_home_wins"]
        pair_b_aw += direct_pair["b_away_wins"]
        for m in reversed(direct_pair["matches"][-8:]):
            pair_matches.append(
                {
                    **m,
                    "match_type": "完全同邊",
                    "mapped_side_won": "主" if m["result"] == "HOME_WIN" else "客",
                }
            )
    if mirror_pair:
        pair_h_wins += mirror_pair["away_wins"]
        pair_a_wins += mirror_pair["home_wins"]
        pair_code_a += mirror_pair["code_a"]
        pair_code_b += mirror_pair["code_b"]
        pair_a_hw += mirror_pair["a_away_wins"]
        pair_a_aw += mirror_pair["a_home_wins"]
        pair_b_hw += mirror_pair["b_away_wins"]
        pair_b_aw += mirror_pair["b_home_wins"]
        for m in reversed(mirror_pair["matches"][-8:]):
            pair_matches.append(
                {
                    **m,
                    "match_type": "鏡像對調",
                    "mapped_side_won": "客" if m["result"] == "HOME_WIN" else "主",
                }
            )

    # 3. Exact single-side odds lookup (cross-league & same-league)
    h_ex_all = ctx["side_exact_all"].get((home_line, ho_s), {"pass": 0, "fail": 0, "code_a": 0, "code_b": 0, "a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    a_ex_all = ctx["side_exact_all"].get((away_line, ao_s), {"pass": 0, "fail": 0, "code_a": 0, "code_b": 0, "a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    h_ex_lg = ctx["side_exact_league"].get((league, home_line, ho_s), {"pass": 0, "fail": 0, "code_a": 0, "code_b": 0, "a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})
    a_ex_lg = ctx["side_exact_league"].get((league, away_line, ao_s), {"pass": 0, "fail": 0, "code_a": 0, "code_b": 0, "a_pass": 0, "a_fail": 0, "b_pass": 0, "b_fail": 0})

    # Micro-proximity (±0.02) ONLY as low-weight fallback when exact sample is scarce
    near_h_pass = near_h_fail = near_a_pass = near_a_fail = 0
    near_a_hw = near_a_aw = near_b_hw = near_b_aw = 0
    for delta in (-0.02, -0.01, 0.01, 0.02):
        kh = (home_line, f"{home_odds + delta:.2f}")
        ka = (away_line, f"{away_odds + delta:.2f}")
        bh = ctx["side_exact_all"].get(kh)
        ba = ctx["side_exact_all"].get(ka)
        if bh:
            near_h_pass += bh["pass"]
            near_h_fail += bh["fail"]
            near_a_hw += bh["a_pass"]
            near_a_aw += bh["a_fail"]
            near_b_hw += bh["b_pass"]
            near_b_aw += bh["b_fail"]
        if ba:
            near_a_pass += ba["pass"]
            near_a_fail += ba["fail"]
            near_a_hw += ba["a_fail"]
            near_a_aw += ba["a_pass"]
            near_b_hw += ba["b_fail"]
            near_b_aw += ba["b_pass"]

    # ==================== PART A: PREDICT CODE 'A' vs 'B' ====================
    p_a_global = ctx["p_a_global"]
    base_logit = _logit(p_a_global)
    log_odds_a = base_logit
    ab_signals: List[str] = []

    # Signal 1: Exact 4-Tuple Opening Odds Pair A/B Signature (strongest!)
    pair_ab_n = pair_code_a + pair_code_b
    if pair_ab_n > 0:
        p_pair_a = (pair_code_a + 1.5 * p_a_global) / (pair_ab_n + 1.5)
        w_pair = min(1.8, 0.45 * pair_ab_n)
        log_odds_a += w_pair * (_logit(p_pair_a) - base_logit)
        dom = "A" if pair_code_a >= pair_code_b else "B"
        ab_signals.append(
            f"精確雙邊原始盤指紋：歷史 A {pair_code_a} 次 vs B {pair_code_b} 次（偏向 {dom}）"
        )

    # Signal 2: Exact Single-Side Opening Odds A/B Signature (same-league + global)
    side_a_cnt = h_ex_all["code_a"] + a_ex_all["code_a"]
    side_b_cnt = h_ex_all["code_b"] + a_ex_all["code_b"]
    lg_side_a = h_ex_lg["code_a"] + a_ex_lg["code_a"]
    lg_side_b = h_ex_lg["code_b"] + a_ex_lg["code_b"]
    if lg_side_a + lg_side_b > 0:
        p_ls = (lg_side_a + 2.0 * p_a_global) / (lg_side_a + lg_side_b + 2.0)
        log_odds_a += 0.9 * (_logit(p_ls) - base_logit)
        ab_signals.append(f"同聯賽精確盤口賠率：A {lg_side_a} 次 vs B {lg_side_b} 次")
    elif side_a_cnt + side_b_cnt > 0:
        p_s = (side_a_cnt + 4.0 * p_a_global) / (side_a_cnt + side_b_cnt + 4.0)
        log_odds_a += 0.55 * (_logit(p_s) - base_logit)

    # Signal 3: Team Previous Match Markov Persistence (e.g. Man City prev = B -> strong B signal!)
    p_stay_a = ctx["p_stay_a"]
    p_stay_b = ctx["p_stay_b"]
    for label_side, tm_name, prev_obj in (("主隊", home_team, home_prev), ("客隊", away_team, away_prev)):
        if prev_obj and prev_obj["prev_code"] in ("A", "B"):
            pc = prev_obj["prev_code"]
            if pc == "A":
                # P(Next=A | Prev=A) vs P(Next=B | Prev=A)
                markov_logit = _logit(p_stay_a) - base_logit
                log_odds_a += 1.15 * markov_logit
            else:
                markov_logit = _logit(1.0 - p_stay_b) - base_logit
                log_odds_a += 1.15 * markov_logit
            streak_str = "→".join(reversed(prev_obj["recent_codes"][:4]))
            ab_signals.append(
                f"{label_side}「{tm_name}」上輪屬 {pc}（原始盤 [{prev_obj['prev_line']}]@{prev_obj['prev_odds']:.2f} {'✓勝出' if prev_obj['prev_won'] else '✗未過'}，近期代碼 {streak_str}）"
            )

    # Signal 4: League x Line A/B Prior
    ll_ab = ctx["league_line_ab"].get((league, home_line), {"A": 0, "B": 0})
    ll_n = ll_ab["A"] + ll_ab["B"]
    if ll_n >= 3:
        p_ll = (ll_ab["A"] + 3.0 * p_a_global) / (ll_n + 3.0)
        log_odds_a += 0.55 * (_logit(p_ll) - base_logit)
        ab_signals.append(f"{league} [{home_line}] 歷史代碼分佈：A {ll_ab['A']} 次 vs B {ll_ab['B']} 次")

    # Signal 5: L2-Regularized Logistic Model on Odds-Geometry + Team Streaks
    prob_a_bayes = _sigmoid(log_odds_a)
    if ctx["logreg_weights"] is not None:
        lf = hkjc_line_to_float(home_line) or 0.0
        overround = (1.0 / max(home_odds, 1.01)) + (1.0 / max(away_odds, 1.01)) - 1.0
        ph_c = home_prev["prev_code"] if home_prev else None
        pa_c = away_prev["prev_code"] if away_prev else None
        ph_val = 1.0 if ph_c == "A" else (-1.0 if ph_c == "B" else 0.0)
        pa_val = 1.0 if pa_c == "A" else (-1.0 if pa_c == "B" else 0.0)
        h3 = (home_prev["recent_codes"][:3] if home_prev else [])
        a3 = (away_prev["recent_codes"][:3] if away_prev else [])
        h_st = (sum(1.0 if c == "A" else -1.0 for c in h3) / len(h3)) if h3 else 0.0
        a_st = (sum(1.0 if c == "A" else -1.0 for c in a3) / len(a3)) if a3 else 0.0
        lg_ab_d = ctx["league_ab"].get(league, {"A": 0, "B": 0})
        lg_pr = ((lg_ab_d["A"] + 2.0) / (lg_ab_d["A"] + lg_ab_d["B"] + 4.0)) - 0.5
        feat = np.array([lf, home_odds, away_odds, home_odds - away_odds, overround, ph_val, pa_val, h_st, a_st, lg_pr], dtype=np.float64)
        fs = (feat - ctx["logreg_mean"]) / ctx["logreg_std"]
        z_lr = float(ctx["logreg_weights"][0] + np.dot(ctx["logreg_weights"][1:], fs))
        prob_a_lr = _sigmoid(z_lr)
        # Blend empirical Bayes (70%) + L2-Logistic model (30%)
        prob_a = 0.70 * prob_a_bayes + 0.30 * prob_a_lr
    else:
        prob_a = prob_a_bayes

    prob_a = min(0.95, max(0.05, prob_a))
    prob_a_pct = round(prob_a * 100.0, 1)
    prob_b_pct = round(100.0 - prob_a_pct, 1)
    pred_code = "A" if prob_a_pct >= 50.0 else "B"
    code_conf = max(prob_a_pct, prob_b_pct)
    code_tier = "極強" if code_conf >= 75.0 else ("強" if code_conf >= 65.0 else ("中" if code_conf >= 56.0 else "偏弱"))

    if not ab_signals:
        ab_signals.append(f"暫無該隊歷史紀錄，根據原始盤賠率結構與全域分佈推估（{pred_code} {code_conf}%）")

    # ==================== PART B: PREDICT WINNER (HOME vs AWAY) ====================
    inv_h = 1.0 / max(home_odds, 1.01)
    inv_a = 1.0 / max(away_odds, 1.01)
    prior_h = inv_h / (inv_h + inv_a)

    # Conditional A vs B win rates (Home perspective = Home pass + Away fail)
    ab_conditional: Dict[str, Any] = {}
    cond_prob_h: Dict[str, float] = {}
    for code_tag in ("A", "B"):
        p_hw = pair_a_hw if code_tag == "A" else pair_b_hw
        p_aw = pair_a_aw if code_tag == "A" else pair_b_aw
        lg_hw = (h_ex_lg["a_pass"] + a_ex_lg["a_fail"]) if code_tag == "A" else (h_ex_lg["b_pass"] + a_ex_lg["b_fail"])
        lg_aw = (a_ex_lg["a_pass"] + h_ex_lg["a_fail"]) if code_tag == "A" else (a_ex_lg["b_pass"] + h_ex_lg["b_fail"])
        ex_hw = (h_ex_all["a_pass"] + a_ex_all["a_fail"]) if code_tag == "A" else (h_ex_all["b_pass"] + a_ex_all["b_fail"])
        ex_aw = (a_ex_all["a_pass"] + h_ex_all["a_fail"]) if code_tag == "A" else (a_ex_all["b_pass"] + h_ex_all["b_fail"])
        nr_hw = near_a_hw if code_tag == "A" else near_b_hw
        nr_aw = near_a_aw if code_tag == "A" else near_b_aw

        # Exact pair (2.0x) + Same-league exact (1.8x) + Global exact (1.0x) + Micro-near (0.20x only when exact is scarce)
        exact_tot_c = p_hw + p_aw + ex_hw + ex_aw
        near_w = 0.20 if exact_tot_c < 4 else 0.0
        eff_h_c = p_hw * 2.0 + lg_hw * 1.8 + ex_hw * 1.0 + nr_hw * near_w
        eff_a_c = p_aw * 2.0 + lg_aw * 1.8 + ex_aw * 1.0 + nr_aw * near_w
        eff_tot_c = eff_h_c + eff_a_c

        p_h_c = (eff_h_c + 7.0 * prior_h) / (eff_tot_c + 7.0)
        cond_prob_h[code_tag] = p_h_c
        hp_c = round(p_h_c * 100.0, 1)
        ap_c = round(100.0 - hp_c, 1)

        if eff_tot_c < 1.0:
            rec_c, lbl_c = "NEUTRAL", "暫無足夠樣本"
        elif hp_c >= 54.0:
            rec_c, lbl_c = "HOME", f"主勝 {home_team}"
        elif ap_c >= 54.0:
            rec_c, lbl_c = "AWAY", f"客勝 {away_team}"
        else:
            rec_c, lbl_c = "NEUTRAL", "五五波"

        ab_conditional[code_tag] = {
            "exact_pair_home": p_hw,
            "exact_pair_away": p_aw,
            "exact_home_wins": ex_hw,
            "exact_away_wins": ex_aw,
            "same_league_home": lg_hw,
            "same_league_away": lg_aw,
            "home_prob_pct": hp_c,
            "away_prob_pct": ap_c,
            "recommendation": rec_c,
            "rec_label": lbl_c,
        }

    # Unconditional exact-odds evidence (captures unlabeled matches too!)
    ex_all_h = h_ex_all["pass"] + a_ex_all["fail"]
    ex_all_a = a_ex_all["pass"] + h_ex_all["fail"]
    ex_lg_h = h_ex_lg["pass"] + a_ex_lg["fail"]
    ex_lg_a = a_ex_lg["pass"] + h_ex_lg["fail"]
    exact_uncond_tot = pair_h_wins + pair_a_wins + ex_all_h + ex_all_a
    near_w_u = 0.20 if exact_uncond_tot < 5 else 0.0

    eff_u_h = pair_h_wins * 2.2 + ex_lg_h * 1.8 + ex_all_h * 1.0 + (near_h_pass + near_a_fail) * near_w_u
    eff_u_a = pair_a_wins * 2.2 + ex_lg_a * 1.8 + ex_all_a * 1.0 + (near_a_pass + near_h_fail) * near_w_u
    eff_u_n = eff_u_h + eff_u_a
    uncond_prob_h = (eff_u_h + 8.0 * prior_h) / (eff_u_n + 8.0)

    # Bayesian Law of Total Probability: P(H) = P(A)*P(H|A) + P(B)*P(H|B)
    marginal_ab_h = prob_a * cond_prob_h["A"] + (1.0 - prob_a) * cond_prob_h["B"]

    # Fuse A/B marginalized probability (60%) + unconditional exact-pair probability (40%)
    pattern_h = 0.60 * marginal_ab_h + 0.40 * uncond_prob_h

    # Optional multi-league Dixon-Coles + Elo tiebreaker (across all 30 leagues!)
    model_ref = None
    hist_line_ref = None
    if include_league_model:
        lg_code = LEAGUE_ZH_TO_CODE.get(league)
        ah_float = hkjc_line_to_float(home_line)
        if lg_code and ah_float is not None:
            try:
                lg_matches = query_matches(leagues=[lg_code])
                if lg_matches:
                    h_cov = a_cov = 0
                    for m in lg_matches:
                        if m.get("ah_line") is None:
                            continue
                        if abs(float(m["ah_line"]) - ah_float) < 0.01:
                            out = asian_handicap_outcome(int(m["fthg"]), int(m["ftag"]), ah_float, "H")
                            if out in ("WIN", "HALF_WIN"):
                                h_cov += 1
                            elif out in ("LOSS", "HALF_LOSS"):
                                a_cov += 1
                    dec_l = h_cov + a_cov
                    if dec_l >= 5:
                        hist_line_ref = {
                            "league": league,
                            "ah_line": home_line,
                            "total_matches": dec_l,
                            "home_cover": h_cov,
                            "away_cover": a_cov,
                            "home_cover_pct": round(h_cov / dec_l * 100.0, 1),
                            "away_cover_pct": round(a_cov / dec_l * 100.0, 1),
                        }
                en_h = to_en_team(home_team)
                en_a = to_en_team(away_team)
                if en_h and en_a:
                    dc, elo, _ = get_fitted_models(lg_code)
                    if dc.fitted and en_h in dc.team_to_idx and en_a in dc.team_to_idx:
                        mat, lam_h, lam_a = dc.scoreline_matrix(en_h, en_a)
                        ah_p = DixonColesModel.asian_handicap_probs(mat, ah_float)
                        model_ref = {
                            "home_prob_pct": round(ah_p["home"]["effective_prob"] * 100.0, 1),
                            "away_prob_pct": round(ah_p["away"]["effective_prob"] * 100.0, 1),
                            "expected_goals": {"home": round(lam_h, 2), "away": round(lam_a, 2)},
                            "home_elo": round(elo.get_rating(en_h), 0),
                            "away_elo": round(elo.get_rating(en_a), 0),
                        }
            except Exception:
                pass

    if model_ref is not None:
        model_h = model_ref["home_prob_pct"] / 100.0
        w_pat = min(0.78, (eff_u_n + 2.0) / (eff_u_n + 7.0))
        final_h = w_pat * pattern_h + (1.0 - w_pat) * model_h
    else:
        final_h = pattern_h

    home_pct = round(min(94.0, max(6.0, final_h * 100.0)), 1)
    away_pct = round(100.0 - home_pct, 1)
    win_prob_pct = max(home_pct, away_pct)

    if home_pct >= 53.5:
        recommendation = "HOME"
        rec_label = f"買主：{home_team} [{home_line}]"
    elif away_pct >= 53.5:
        recommendation = "AWAY"
        rec_label = f"買客：{away_team} [{away_line}]"
    else:
        recommendation = "NEUTRAL"
        rec_label = "五五波（訊號接近）"

    conf_tier = "高" if (win_prob_pct >= 62.0 and exact_uncond_tot >= 4) else ("中" if win_prob_pct >= 55.0 else "低")

    ab_flip_alert = (
        ab_conditional["A"]["recommendation"] in ("HOME", "AWAY")
        and ab_conditional["B"]["recommendation"] in ("HOME", "AWAY")
        and ab_conditional["A"]["recommendation"] != ab_conditional["B"]["recommendation"]
    )

    reasons: List[str] = []
    if ab_flip_alert:
        reasons.append(
            f"⚡ A/B 強分化訊號：代碼 A 傾向{ab_conditional['A']['rec_label']} ({max(ab_conditional['A']['home_prob_pct'], ab_conditional['A']['away_prob_pct'])}%)；代碼 B 傾向{ab_conditional['B']['rec_label']} ({max(ab_conditional['B']['home_prob_pct'], ab_conditional['B']['away_prob_pct'])}%) → 本場模型判定為 {pred_code} ({code_conf}%)"
        )
    if pair_h_wins + pair_a_wins > 0:
        reasons.append(
            f"精確雙邊原始盤配對（0.00 誤差）：共 {pair_h_wins + pair_a_wins} 場，主邊勝出 {pair_h_wins} 次 vs 客邊勝出 {pair_a_wins} 次"
        )
    if h_ex_lg["pass"] + h_ex_lg["fail"] > 0 or a_ex_lg["pass"] + a_ex_lg["fail"] > 0:
        reasons.append(
            f"同聯賽（{league}）精確水位：主盤 剔 {h_ex_lg['pass']}/{h_ex_lg['pass'] + h_ex_lg['fail']} · 客盤 剔 {a_ex_lg['pass']}/{a_ex_lg['pass'] + a_ex_lg['fail']}"
        )
    if h_ex_all["pass"] + h_ex_all["fail"] > 0:
        reasons.append(
            f"主盤 {home_line}@{home_odds:.2f} 精確紀錄：剔勝出 {h_ex_all['pass']} 次 / 未過 {h_ex_all['fail']} 次"
        )
    if a_ex_all["pass"] + a_ex_all["fail"] > 0:
        reasons.append(
            f"客盤 {away_line}@{away_odds:.2f} 精確紀錄：剔勝出 {a_ex_all['pass']} 次 / 未過 {a_ex_all['fail']} 次"
        )
    if model_ref:
        reasons.append(
            f"聯賽實力模型 ({home_team} vs {away_team})：主盤 {model_ref['home_prob_pct']}% vs 客盤 {model_ref['away_prob_pct']}%（預期入球 {model_ref['expected_goals']['home']}-{model_ref['expected_goals']['away']}）"
        )
    if hist_line_ref:
        reasons.append(
            f"同聯賽多年 [{home_line}] 讓球盤路（{hist_line_ref['total_matches']} 場）：主贏盤 {hist_line_ref['home_cover_pct']}% vs 客 {hist_line_ref['away_cover_pct']}%"
        )
    if not reasons:
        reasons.append("暫未有完全相同原始盤水位，已根據盤口結構與鄰近數據推估")

    return {
        "match_date": match_date,
        "kickoff_time": fx.get("kickoff_time"),
        "league": league,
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
        "sample_strength": "高" if exact_uncond_tot >= 10 else ("中" if exact_uncond_tot >= 4 or model_ref else "低（待積累樣本）"),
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
        "pair_matches": pair_matches[:8],
        "reasons": reasons,
        "model_ref": model_ref,
        "hist_line_ref": hist_line_ref,
    }


def run_historical_ab_validation(settled_rows: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Strict chronological out-of-sample validation across all existing decided HKJC records.
    Predicts each match using ONLY strictly earlier matches (no future leakage!), proving
    whether the A/B Markov persistence & opening-odds correlation actually hold.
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
            if pred["ab_prediction"]["confidence_pct"] >= 62.0:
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
