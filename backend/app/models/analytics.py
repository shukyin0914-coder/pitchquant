from __future__ import annotations

import math
import time
from collections import defaultdict
from typing import Any, Dict, List, Optional, Tuple

from ..config import LEAGUES, SEASON_LABELS
from ..database import db_session, query_matches
from .dixon_coles import DixonColesModel, asian_handicap_outcome
from .elo import EloEngine

# Simple in-memory model, trends & overview caches
_MODEL_CACHE: Dict[Tuple[str, int, str, float], Tuple[DixonColesModel, EloEngine]] = {}
_TRENDS_CACHE: Dict[Tuple[str, int, str], Dict[str, Any]] = {}
_OVERVIEW_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_OVERVIEW_CACHE_TTL_SEC = 120.0


def clear_overview_cache() -> None:
    _OVERVIEW_CACHE.clear()


def get_fitted_models(
    league_code: str,
    xi: float = 0.0018,
) -> Tuple[DixonColesModel, EloEngine, List[Dict[str, Any]]]:
    matches = query_matches(leagues=[league_code])
    if not matches:
        return DixonColesModel(xi=xi), EloEngine(), []

    latest_date = matches[-1]["match_date"]
    cache_key = (league_code, len(matches), latest_date, round(xi, 5))
    if cache_key in _MODEL_CACHE:
        dc, elo = _MODEL_CACHE[cache_key]
        return dc, elo, matches

    dc = DixonColesModel(xi=xi).fit(matches, ref_date=latest_date, warm_start=False)
    elo = EloEngine().fit_matches(matches)

    # Keep cache bounded
    if len(_MODEL_CACHE) > 20:
        _MODEL_CACHE.clear()
    _MODEL_CACHE[cache_key] = (dc, elo)
    return dc, elo, matches


def remove_overround(odds_list: List[Optional[float]]) -> Tuple[List[Optional[float]], Optional[float]]:
    """Convert raw decimal odds to vig-removed implied probabilities & overround %."""
    valid = [o for o in odds_list if o is not None and o > 1.0]
    if len(valid) != len(odds_list) or not valid:
        return [None for _ in odds_list], None
    inv = [1.0 / o for o in valid]
    total = sum(inv)
    fair_probs = [p / total for p in inv]
    overround_pct = (total - 1.0) * 100.0
    return fair_probs, round(overround_pct, 2)


def signal_grade(ev: float) -> str:
    if ev >= 0.10:
        return "A+"
    elif ev >= 0.06:
        return "A"
    elif ev >= 0.03:
        return "B"
    elif ev > 0.0:
        return "C"
    return "PASS"


def evaluate_standard_bet(
    market: str,
    selection: str,
    selection_label: str,
    model_prob: float,
    bookie_odds: Optional[float],
    market_fair_prob: Optional[float] = None,
    bankroll: float = 10000.0,
    kelly_fraction: float = 0.25,
    max_stake_pct: float = 0.05,
    line: Optional[float] = None,
) -> Dict[str, Any]:
    fair_odds = round(1.0 / max(model_prob, 1e-6), 3)
    if bookie_odds is None or bookie_odds <= 1.01:
        return {
            "market": market,
            "selection": selection,
            "selection_label": selection_label,
            "line": line,
            "model_prob": round(model_prob, 4),
            "fair_odds": fair_odds,
            "bookie_odds": None,
            "implied_prob": None,
            "market_fair_prob": round(market_fair_prob, 4) if market_fair_prob else None,
            "edge_pct": None,
            "ev_pct": None,
            "kelly_pct": 0.0,
            "recommended_stake": 0.0,
            "grade": "NO_ODDS",
        }

    implied_prob = 1.0 / bookie_odds
    ev = model_prob * bookie_odds - 1.0
    edge = model_prob - (market_fair_prob if market_fair_prob is not None else implied_prob)
    full_kelly = max(0.0, ev / max(bookie_odds - 1.0, 1e-6))
    adj_kelly = min(max_stake_pct, full_kelly * kelly_fraction) if ev > 0 else 0.0
    rec_stake = round(bankroll * adj_kelly, 2)

    return {
        "market": market,
        "selection": selection,
        "selection_label": selection_label,
        "line": line,
        "model_prob": round(model_prob, 4),
        "fair_odds": fair_odds,
        "bookie_odds": round(bookie_odds, 3),
        "implied_prob": round(implied_prob, 4),
        "market_fair_prob": round(market_fair_prob, 4) if market_fair_prob else None,
        "edge_pct": round(edge * 100.0, 2),
        "ev_pct": round(ev * 100.0, 2),
        "kelly_pct": round(adj_kelly * 100.0, 2),
        "recommended_stake": rec_stake,
        "grade": signal_grade(ev),
    }


def evaluate_ah_bet(
    side: str,
    selection_label: str,
    ah_side_probs: Dict[str, Any],
    bookie_odds: Optional[float],
    bankroll: float = 10000.0,
    kelly_fraction: float = 0.25,
    max_stake_pct: float = 0.05,
) -> Dict[str, Any]:
    line = ah_side_probs["line"]
    eff_prob = ah_side_probs["effective_prob"]
    fair_odds = ah_side_probs["fair_odds"]
    if bookie_odds is None or bookie_odds <= 1.01:
        return {
            "market": "AH",
            "selection": f"AH_{side}",
            "selection_label": selection_label,
            "line": line,
            "model_prob": eff_prob,
            "fair_odds": fair_odds,
            "bookie_odds": None,
            "implied_prob": None,
            "market_fair_prob": None,
            "edge_pct": None,
            "ev_pct": None,
            "kelly_pct": 0.0,
            "recommended_stake": 0.0,
            "grade": "NO_ODDS",
            "ah_breakdown": ah_side_probs,
        }

    ev, full_kelly = DixonColesModel.asian_handicap_ev(ah_side_probs, bookie_odds)
    implied_prob = 1.0 / bookie_odds
    edge = eff_prob - implied_prob
    adj_kelly = min(max_stake_pct, full_kelly * kelly_fraction) if ev > 0 else 0.0
    rec_stake = round(bankroll * adj_kelly, 2)

    return {
        "market": "AH",
        "selection": f"AH_{side}",
        "selection_label": selection_label,
        "line": line,
        "model_prob": eff_prob,
        "fair_odds": fair_odds,
        "bookie_odds": round(bookie_odds, 3),
        "implied_prob": round(implied_prob, 4),
        "market_fair_prob": None,
        "edge_pct": round(edge * 100.0, 2),
        "ev_pct": round(ev * 100.0, 2),
        "kelly_pct": round(adj_kelly * 100.0, 2),
        "recommended_stake": rec_stake,
        "grade": signal_grade(ev),
        "ah_breakdown": ah_side_probs,
    }


def _team_split_stats(matches: List[Dict[str, Any]], team: str, venue: str = "ALL", last_n: Optional[int] = None) -> Dict[str, Any]:
    filtered = []
    for m in matches:
        if venue == "HOME" and m["home_team"] == team:
            filtered.append((m, True))
        elif venue == "AWAY" and m["away_team"] == team:
            filtered.append((m, False))
        elif venue == "ALL" and (m["home_team"] == team or m["away_team"] == team):
            filtered.append((m, m["home_team"] == team))

    if last_n is not None:
        filtered = filtered[-last_n:]

    played = len(filtered)
    if played == 0:
        return {
            "played": 0,
            "wins": 0,
            "draws": 0,
            "losses": 0,
            "gf": 0,
            "ga": 0,
            "ppg": 0.0,
            "gf_pg": 0.0,
            "ga_pg": 0.0,
            "over25_pct": 0.0,
            "btts_pct": 0.0,
            "clean_sheet_pct": 0.0,
            "ah_cover_pct": None,
            "shots_pg": None,
            "sot_pg": None,
            "form": "",
        }

    wins = draws = losses = gf = ga = over25 = btts = cs = 0
    ah_covered = ah_total = 0.0
    shots_sum = sot_sum = shots_cnt = 0
    form_chars: List[str] = []

    for m, is_home in filtered:
        fthg, ftag = int(m["fthg"]), int(m["ftag"])
        scored = fthg if is_home else ftag
        conceded = ftag if is_home else fthg
        gf += scored
        ga += conceded

        if scored > conceded:
            wins += 1
            form_chars.append("W")
        elif scored == conceded:
            draws += 1
            form_chars.append("D")
        else:
            losses += 1
            form_chars.append("L")

        if fthg + ftag > 2.5:
            over25 += 1
        if fthg >= 1 and ftag >= 1:
            btts += 1
        if conceded == 0:
            cs += 1

        if m.get("ah_line") is not None:
            side = "H" if is_home else "A"
            out = asian_handicap_outcome(fthg, ftag, float(m["ah_line"]), side)
            if out == "WIN":
                ah_covered += 1.0
                ah_total += 1.0
            elif out == "HALF_WIN":
                ah_covered += 0.5
                ah_total += 0.5
            elif out == "HALF_LOSS":
                ah_total += 0.5
            elif out == "LOSS":
                ah_total += 1.0

        s_val = m.get("hs") if is_home else m.get("as_")
        st_val = m.get("hst") if is_home else m.get("ast")
        if s_val is not None:
            shots_sum += int(s_val)
            shots_cnt += 1
        if st_val is not None:
            sot_sum += int(st_val)

    pts = wins * 3 + draws
    return {
        "played": played,
        "wins": wins,
        "draws": draws,
        "losses": losses,
        "gf": gf,
        "ga": ga,
        "ppg": round(pts / played, 2),
        "gf_pg": round(gf / played, 2),
        "ga_pg": round(ga / played, 2),
        "over25_pct": round(over25 / played * 100.0, 1),
        "btts_pct": round(btts / played * 100.0, 1),
        "clean_sheet_pct": round(cs / played * 100.0, 1),
        "ah_cover_pct": round(ah_covered / ah_total * 100.0, 1) if ah_total > 0 else None,
        "shots_pg": round(shots_sum / shots_cnt, 1) if shots_cnt > 0 else None,
        "sot_pg": round(sot_sum / shots_cnt, 1) if shots_cnt > 0 else None,
        "form": "".join(form_chars[-10:]),
    }


def compute_h2h(matches: List[Dict[str, Any]], home_team: str, away_team: str) -> Dict[str, Any]:
    h2h_matches = [
        m
        for m in matches
        if (m["home_team"] == home_team and m["away_team"] == away_team)
        or (m["home_team"] == away_team and m["away_team"] == home_team)
    ]
    home_wins = away_wins = draws = over25 = btts = total_goals = 0
    history = []
    for m in h2h_matches:
        fthg, ftag = int(m["fthg"]), int(m["ftag"])
        total_goals += fthg + ftag
        if fthg + ftag > 2.5:
            over25 += 1
        if fthg >= 1 and ftag >= 1:
            btts += 1
        if m["home_team"] == home_team:
            if fthg > ftag:
                home_wins += 1
            elif fthg < ftag:
                away_wins += 1
            else:
                draws += 1
        else:
            if ftag > fthg:
                home_wins += 1
            elif ftag < fthg:
                away_wins += 1
            else:
                draws += 1

        history.append(
            {
                "date": m["match_date"],
                "season": SEASON_LABELS.get(m["season"], m["season"]),
                "home_team": m["home_team"],
                "away_team": m["away_team"],
                "score": f"{fthg}-{ftag}",
                "fthg": fthg,
                "ftag": ftag,
                "ftr": m["ftr"],
            }
        )

    n = len(h2h_matches)
    return {
        "total_meetings": n,
        "home_team_wins": home_wins,
        "draws": draws,
        "away_team_wins": away_wins,
        "avg_goals": round(total_goals / n, 2) if n else 0.0,
        "over25_pct": round(over25 / n * 100.0, 1) if n else 0.0,
        "btts_pct": round(btts / n * 100.0, 1) if n else 0.0,
        "recent_matches": list(reversed(history[-10:])),
    }


def predict_match_analysis(
    league_code: str,
    home_team: str,
    away_team: str,
    odds_1x2: Optional[Dict[str, Optional[float]]] = None,
    odds_ou25: Optional[Dict[str, Optional[float]]] = None,
    ah_line: Optional[float] = None,
    odds_ah: Optional[Dict[str, Optional[float]]] = None,
    odds_btts: Optional[Dict[str, Optional[float]]] = None,
    bankroll: float = 10000.0,
    kelly_fraction: float = 0.25,
    max_stake_pct: float = 0.05,
    dc_weight: float = 0.72,
    xi: float = 0.0018,
) -> Dict[str, Any]:
    dc, elo, matches = get_fitted_models(league_code, xi=xi)
    if not matches or not dc.fitted:
        raise ValueError(f"No sufficient historical data found for league {league_code}. Please sync data first.")

    # Ensure custom AH line is included in matrix evaluation
    base_lines = [-1.5, -1.25, -1.0, -0.75, -0.5, -0.25, 0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5]
    if ah_line is not None and ah_line not in base_lines:
        base_lines.append(ah_line)
        base_lines.sort()

    dc_pred = dc.predict_markets(home_team, away_team, ah_lines=base_lines)
    elo_h, elo_d, elo_a = elo.predict_1x2(home_team, away_team)

    w_dc = max(0.0, min(1.0, dc_weight))
    w_elo = 1.0 - w_dc

    p_h = w_dc * dc_pred["probs_1x2"]["home"] + w_elo * elo_h
    p_d = w_dc * dc_pred["probs_1x2"]["draw"] + w_elo * elo_d
    p_a = w_dc * dc_pred["probs_1x2"]["away"] + w_elo * elo_a
    norm = p_h + p_d + p_a
    p_h, p_d, p_a = p_h / norm, p_d / norm, p_a / norm

    # Pick natural AH line if none provided (closest quarter line where effective_prob ≈ 0.50)
    if ah_line is None:
        best_line = 0.0
        best_diff = 999.0
        for line_k, vals in dc_pred["asian_handicap"].items():
            diff = abs(vals["home"]["effective_prob"] - 0.5)
            if diff < best_diff:
                best_diff = diff
                best_line = float(line_k)
        ah_line = best_line

    # Evaluate all 4 markets
    evaluations: List[Dict[str, Any]] = []

    # 1. 1X2
    o_h = odds_1x2.get("home") if odds_1x2 else None
    o_d = odds_1x2.get("draw") if odds_1x2 else None
    o_a = odds_1x2.get("away") if odds_1x2 else None
    mkt_1x2_fair, overround_1x2 = remove_overround([o_h, o_d, o_a])

    eval_1x2 = [
        evaluate_standard_bet("1X2", "H", f"主勝 ({home_team})", p_h, o_h, mkt_1x2_fair[0], bankroll, kelly_fraction, max_stake_pct),
        evaluate_standard_bet("1X2", "D", "和局 (Draw)", p_d, o_d, mkt_1x2_fair[1], bankroll, kelly_fraction, max_stake_pct),
        evaluate_standard_bet("1X2", "A", f"客勝 ({away_team})", p_a, o_a, mkt_1x2_fair[2], bankroll, kelly_fraction, max_stake_pct),
    ]
    evaluations.extend(eval_1x2)

    # 2. Over/Under 2.5
    o_over = odds_ou25.get("over") if odds_ou25 else None
    o_under = odds_ou25.get("under") if odds_ou25 else None
    mkt_ou_fair, overround_ou = remove_overround([o_over, o_under])

    ou25 = dc_pred["over_under"]["2.5"]
    eval_ou = [
        evaluate_standard_bet("OU25", "OVER_2.5", "大球 (Over 2.5)", ou25["over"], o_over, mkt_ou_fair[0], bankroll, kelly_fraction, max_stake_pct, line=2.5),
        evaluate_standard_bet("OU25", "UNDER_2.5", "細球 (Under 2.5)", ou25["under"], o_under, mkt_ou_fair[1], bankroll, kelly_fraction, max_stake_pct, line=2.5),
    ]
    evaluations.extend(eval_ou)

    # 3. Asian Handicap
    ah_key = f"{ah_line:+.2f}"
    ah_probs = dc_pred["asian_handicap"].get(ah_key)
    if ah_probs is None:
        mat, _, _ = dc.scoreline_matrix(home_team, away_team)
        ah_probs = DixonColesModel.asian_handicap_probs(mat, ah_line)

    o_ahh = odds_ah.get("home") if odds_ah else None
    o_aha = odds_ah.get("away") if odds_ah else None
    _, overround_ah = remove_overround([o_ahh, o_aha])

    eval_ah = [
        evaluate_ah_bet("H", f"讓球主 ({home_team} {ah_line:+.2f})", ah_probs["home"], o_ahh, bankroll, kelly_fraction, max_stake_pct),
        evaluate_ah_bet("A", f"讓球客 ({away_team} {-ah_line:+.2f})", ah_probs["away"], o_aha, bankroll, kelly_fraction, max_stake_pct),
    ]
    evaluations.extend(eval_ah)

    # 4. BTTS
    o_by = odds_btts.get("yes") if odds_btts else None
    o_bn = odds_btts.get("no") if odds_btts else None
    mkt_btts_fair, overround_btts = remove_overround([o_by, o_bn])

    btts = dc_pred["btts"]
    eval_btts = [
        evaluate_standard_bet("BTTS", "BTTS_YES", "雙方入球 - 是 (BTTS Yes)", btts["yes"], o_by, mkt_btts_fair[0], bankroll, kelly_fraction, max_stake_pct),
        evaluate_standard_bet("BTTS", "BTTS_NO", "雙方入球 - 否 (BTTS No)", btts["no"], o_bn, mkt_btts_fair[1], bankroll, kelly_fraction, max_stake_pct),
    ]
    evaluations.extend(eval_btts)

    # Rank positive-EV recommendations
    recommendations = [
        e for e in evaluations if e["ev_pct"] is not None and e["ev_pct"] > 0
    ]
    recommendations.sort(key=lambda x: x["ev_pct"], reverse=True)

    # Team strengths & form context
    strengths = dc.team_strengths()
    h_str = strengths.get(home_team, {"attack_index": 100.0, "defense_index": 100.0, "net_strength": 0.0})
    a_str = strengths.get(away_team, {"attack_index": 100.0, "defense_index": 100.0, "net_strength": 0.0})

    h_elo = round(elo.get_rating(home_team), 1)
    a_elo = round(elo.get_rating(away_team), 1)

    return {
        "league": LEAGUES.get(league_code, {"code": league_code, "name": league_code}),
        "home_team": home_team,
        "away_team": away_team,
        "model_meta": {
            "matches_trained": len(matches),
            "latest_match_date": matches[-1]["match_date"],
            "dc_weight": w_dc,
            "elo_weight": w_elo,
            "rho": dc_pred["rho"],
            "home_advantage_gamma": round(dc.gamma, 3),
        },
        "expected_goals": dc_pred["expected_goals"],
        "blended_1x2": {
            "home": round(p_h, 4),
            "draw": round(p_d, 4),
            "away": round(p_a, 4),
            "fair_home": round(1.0 / max(p_h, 1e-6), 3),
            "fair_draw": round(1.0 / max(p_d, 1e-6), 3),
            "fair_away": round(1.0 / max(p_a, 1e-6), 3),
        },
        "dc_1x2": {k: round(v, 4) for k, v in dc_pred["probs_1x2"].items()},
        "elo_1x2": {"home": round(elo_h, 4), "draw": round(elo_d, 4), "away": round(elo_a, 4)},
        "over_under_all": dc_pred["over_under"],
        "btts": dc_pred["btts"],
        "selected_ah_line": ah_line,
        "asian_handicap_table": dc_pred["asian_handicap"],
        "overrounds": {
            "1x2": overround_1x2,
            "ou25": overround_ou,
            "ah": overround_ah,
            "btts": overround_btts,
        },
        "market_evaluations": evaluations,
        "recommendations": recommendations,
        "top_scorelines": dc_pred["top_scorelines"],
        "scoreline_heatmap": dc_pred["scoreline_heatmap"],
        "team_comparison": {
            "home": {
                "team": home_team,
                "elo": h_elo,
                "strength": h_str,
                "recent_10": _team_split_stats(matches, home_team, venue="ALL", last_n=10),
                "home_split": _team_split_stats(matches, home_team, venue="HOME", last_n=15),
            },
            "away": {
                "team": away_team,
                "elo": a_elo,
                "strength": a_str,
                "recent_10": _team_split_stats(matches, away_team, venue="ALL", last_n=10),
                "away_split": _team_split_stats(matches, away_team, venue="AWAY", last_n=15),
            },
            "elo_diff_with_home_adv": round((h_elo + elo.home_advantage) - a_elo, 1),
        },
        "h2h": compute_h2h(matches, home_team, away_team),
    }


def compute_league_trends(league_code: str) -> Dict[str, Any]:
    # Lightweight single-query fetch (11 columns instead of SELECT * 52 columns) for blazing-fast cloud load!
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT season, match_date, home_team, away_team, fthg, ftag, ftr,
                   avgh, avgd, avga, ah_line
            FROM matches
            WHERE league_code = ?
            ORDER BY match_date ASC, id ASC
            """,
            (league_code,),
        ).fetchall()
    matches = [dict(r) for r in rows]
    if not matches:
        return {
            "league": LEAGUES.get(league_code, {"code": league_code}),
            "seasons": [],
            "standings": [],
            "elo_rankings": [],
        }

    latest_date = matches[-1]["match_date"]
    cache_key = (league_code, len(matches), latest_date)
    if cache_key in _TRENDS_CACHE:
        return _TRENDS_CACHE[cache_key]

    # Ultra-fast Elo engine (~15ms on 2,800 matches — no heavy Dixon-Coles MLE needed for standings/trends!)
    elo = EloEngine().fit_matches(matches)

    by_season: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for m in matches:
        by_season[m["season"]].append(m)

    season_rows = []
    for sn in sorted(by_season.keys()):
        ms = by_season[sn]
        n = len(ms)
        hw = sum(1 for m in ms if m["ftr"] == "H")
        dw = sum(1 for m in ms if m["ftr"] == "D")
        aw = sum(1 for m in ms if m["ftr"] == "A")
        goals = sum(int(m["fthg"]) + int(m["ftag"]) for m in ms)
        o25 = sum(1 for m in ms if int(m["fthg"]) + int(m["ftag"]) > 2.5)
        btts = sum(1 for m in ms if int(m["fthg"]) >= 1 and int(m["ftag"]) >= 1)

        fav_wins = fav_total = 0
        overrounds = []
        for m in ms:
            oh, od, oa = m.get("avgh"), m.get("avgd"), m.get("avga")
            if oh and od and oa and oh > 1 and od > 1 and oa > 1:
                overrounds.append((1 / oh + 1 / od + 1 / oa - 1.0) * 100.0)
                fav = "H" if oh <= oa else "A"
                fav_total += 1
                if m["ftr"] == fav:
                    fav_wins += 1

        season_rows.append(
            {
                "season": sn,
                "label": SEASON_LABELS.get(sn, sn),
                "matches": n,
                "home_win_pct": round(hw / n * 100.0, 1),
                "draw_pct": round(dw / n * 100.0, 1),
                "away_win_pct": round(aw / n * 100.0, 1),
                "avg_goals": round(goals / n, 2),
                "over25_pct": round(o25 / n * 100.0, 1),
                "btts_pct": round(btts / n * 100.0, 1),
                "fav_win_pct": round(fav_wins / fav_total * 100.0, 1) if fav_total else None,
                "avg_overround_pct": round(sum(overrounds) / len(overrounds), 2) if overrounds else None,
            }
        )

    latest_season = sorted(by_season.keys())[-1]
    latest_ms = by_season[latest_season]
    latest_teams = sorted(
        {m["home_team"] for m in latest_ms}
        | {m["away_team"] for m in latest_ms}
    )

    # Single-pass standings & recent form over latest season (O(N), <5ms!)
    standings_raw = []
    for tm in latest_teams:
        ov = _team_split_stats(latest_ms, tm, venue="ALL")
        hm = _team_split_stats(latest_ms, tm, venue="HOME")
        aw = _team_split_stats(latest_ms, tm, venue="AWAY")
        standings_raw.append(
            {
                "team": tm,
                "played": ov["played"],
                "wins": ov["wins"],
                "losses": ov["losses"],
                "gf": ov["gf"],
                "ga": ov["ga"],
                "gd": ov["gf"] - ov["ga"],
                "pts": ov["wins"] * 3 + ov["draws"],
                "home_win_pct": round(hm["wins"] / max(1, hm["played"]) * 100.0, 1) if hm["played"] else 0.0,
                "away_win_pct": round(aw["wins"] / max(1, aw["played"]) * 100.0, 1) if aw["played"] else 0.0,
                "ah_cover_pct": ov["ah_cover_pct"],
                "attack_index": round(ov["gf_pg"] * 65.0, 1),
                "defense_index": round(max(40.0, 130.0 - ov["ga_pg"] * 30.0), 1),
                "elo": round(elo.get_rating(tm), 0),
                "recent_form": ov["form"][-5:],
            }
        )
    standings_raw.sort(key=lambda x: (x["pts"], x["gd"], x["gf"]), reverse=True)
    for idx_s, row_s in enumerate(standings_raw, start=1):
        row_s["pos"] = idx_s

    rankings = elo.leaderboard(active_teams=latest_teams)
    st_by_team = {x["team"]: x for x in standings_raw}
    for r in rankings:
        st = st_by_team.get(r["team"], {})
        r["attack_index"] = st.get("attack_index", 100.0)
        r["defense_index"] = st.get("defense_index", 100.0)
        r["recent_form"] = st.get("recent_form", "")

    result = {
        "league": LEAGUES.get(league_code, {"code": league_code}),
        "latest_season_label": SEASON_LABELS.get(latest_season, latest_season),
        "total_matches": len(matches),
        "date_range": {"start": matches[0]["match_date"], "end": matches[-1]["match_date"]},
        "seasons": season_rows,
        "standings": standings_raw,
        "elo_rankings": rankings,
    }
    if len(_TRENDS_CACHE) > 35:
        _TRENDS_CACHE.clear()
    _TRENDS_CACHE[cache_key] = result
    return result


def compute_team_profile(league_code: str, team_name: str) -> Dict[str, Any]:
    # Lightweight single query + fast Elo (~18ms) so Vercel cloud team pages load instantaneously!
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT season, match_date, home_team, away_team, fthg, ftag, ftr,
                   hs, as_, hst, ast, ah_line
            FROM matches
            WHERE league_code = ?
            ORDER BY match_date ASC, id ASC
            """,
            (league_code,),
        ).fetchall()
    matches = [dict(r) for r in rows]
    team_matches = [m for m in matches if m["home_team"] == team_name or m["away_team"] == team_name]
    if not team_matches:
        raise ValueError(f"Team '{team_name}' not found in league '{league_code}'.")

    elo = EloEngine().fit_matches(matches)
    ov_all = _team_split_stats(team_matches, team_name, venue="ALL")
    atk_idx = round(ov_all["gf_pg"] * 65.0, 1)
    def_idx = round(max(40.0, 130.0 - ov_all["ga_pg"] * 30.0), 1)
    strengths = {"attack_index": atk_idx, "defense_index": def_idx, "net_strength": round(atk_idx - (100.0 - def_idx), 1)}
    elo_hist = elo.history.get(team_name, [])

    # Downsample Elo curve cleanly if very long (keep every match if <= 180)
    if len(elo_hist) > 180:
        step = max(1, len(elo_hist) // 160)
        elo_curve = elo_hist[::step]
        if elo_curve[-1] != elo_hist[-1]:
            elo_curve.append(elo_hist[-1])
    else:
        elo_curve = elo_hist

    by_season: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for m in team_matches:
        by_season[m["season"]].append(m)

    season_breakdown = []
    for sn in sorted(by_season.keys()):
        st = _team_split_stats(by_season[sn], team_name, venue="ALL")
        st["season"] = sn
        st["label"] = SEASON_LABELS.get(sn, sn)
        season_breakdown.append(st)

    recent_log = []
    for m in reversed(team_matches[-20:]):
        is_home = m["home_team"] == team_name
        gf = int(m["fthg"]) if is_home else int(m["ftag"])
        ga = int(m["ftag"]) if is_home else int(m["fthg"])
        res = "W" if gf > ga else ("D" if gf == ga else "L")
        ah_res = None
        if m.get("ah_line") is not None:
            ah_res = asian_handicap_outcome(int(m["fthg"]), int(m["ftag"]), float(m["ah_line"]), "H" if is_home else "A")
        recent_log.append(
            {
                "date": m["match_date"],
                "season": SEASON_LABELS.get(m["season"], m["season"]),
                "venue": "主" if is_home else "客",
                "opponent": m["away_team"] if is_home else m["home_team"],
                "score": f"{gf}-{ga}",
                "result": res,
                "over25": (gf + ga) > 2.5,
                "btts": gf >= 1 and ga >= 1,
                "ah_line": float(m["ah_line"]) if (is_home and m.get("ah_line") is not None) else (-float(m["ah_line"]) if m.get("ah_line") is not None else None),
                "ah_result": ah_res,
            }
        )

    # Attach HKJC Screenshot Opening-Odds & A/B History for this team!
    from ..team_zh import to_zh_team

    zh_name = to_zh_team(team_name)
    hkjc_history: List[Dict[str, Any]] = []
    with db_session() as conn:
        h_rows = conn.execute(
            """
            SELECT match_date, league, home_team, away_team, home_line, home_odds,
                   away_line, away_odds, result, zheng_fan
            FROM hkjc_pattern_records
            WHERE result IN ('HOME_WIN', 'AWAY_WIN')
              AND (home_team = ? OR away_team = ? OR home_team = ? OR away_team = ?)
            ORDER BY match_date DESC, id DESC
            LIMIT 25
            """,
            (zh_name, zh_name, team_name, team_name),
        ).fetchall()
    for hr in h_rows:
        is_h = hr["home_team"] in (zh_name, team_name)
        raw_c = str(hr["zheng_fan"] or "").strip().upper()
        ab_c = "A" if raw_c in ("A", "正") else ("B" if raw_c in ("B", "反") else None)
        hkjc_history.append(
            {
                "date": hr["match_date"],
                "league": hr["league"],
                "side": "主" if is_h else "客",
                "opponent": hr["away_team"] if is_h else hr["home_team"],
                "line": hr["home_line"] if is_h else hr["away_line"],
                "odds": round(float(hr["home_odds"] if is_h else hr["away_odds"]), 2),
                "opp_line": hr["away_line"] if is_h else hr["home_line"],
                "opp_odds": round(float(hr["away_odds"] if is_h else hr["home_odds"]), 2),
                "won": (hr["result"] == "HOME_WIN") if is_h else (hr["result"] == "AWAY_WIN"),
                "code": ab_c,
            }
        )

    return {
        "league": LEAGUES.get(league_code, {"code": league_code}),
        "team": team_name,
        "current_elo": round(elo.get_rating(team_name), 1),
        "strength": strengths,
        "overall": _team_split_stats(team_matches, team_name, venue="ALL"),
        "home": _team_split_stats(team_matches, team_name, venue="HOME"),
        "away": _team_split_stats(team_matches, team_name, venue="AWAY"),
        "last_10": _team_split_stats(team_matches, team_name, venue="ALL", last_n=10),
        "season_breakdown": season_breakdown,
        "elo_history": elo_curve,
        "recent_matches": recent_log,
        "hkjc_history": hkjc_history,
    }


def get_database_overview() -> Dict[str, Any]:
    now = time.monotonic()
    cached = _OVERVIEW_CACHE.get("default")
    if cached and (now - cached[0]) < _OVERVIEW_CACHE_TTL_SEC:
        return cached[1]

    with db_session() as conn:
        league_stats = conn.execute(
            """
            SELECT
                league_code,
                COUNT(*) AS matches,
                COUNT(DISTINCT season) AS seasons,
                MIN(match_date) AS first_date,
                MAX(match_date) AS last_date,
                SUM(CASE WHEN avgh IS NOT NULL THEN 1 ELSE 0 END) AS has_1x2,
                SUM(CASE WHEN avg_over25 IS NOT NULL THEN 1 ELSE 0 END) AS has_ou25,
                SUM(CASE WHEN ah_line IS NOT NULL AND avg_ahh IS NOT NULL THEN 1 ELSE 0 END) AS has_ah,
                SUM(CASE WHEN btts_yes IS NOT NULL THEN 1 ELSE 0 END) AS has_btts
            FROM matches
            GROUP BY league_code
            ORDER BY matches DESC
            """
        ).fetchall()

        season_matrix = conn.execute(
            """
            SELECT league_code, season, COUNT(*) AS matches
            FROM matches
            GROUP BY league_code, season
            ORDER BY season ASC
            """
        ).fetchall()

        recent_syncs = conn.execute(
            """
            SELECT synced_at, league_code, season, rows_imported, status, message
            FROM sync_logs
            ORDER BY id DESC
            LIMIT 15
            """
        ).fetchall()

    total_matches = sum(int(r["matches"] or 0) for r in league_stats)
    leagues_out = []
    for r in league_stats:
        d = dict(r)
        meta = LEAGUES.get(d["league_code"], {"name": d["league_code"], "zh_name": d["league_code"], "short_zh": d["league_code"], "flag": "⚽"})
        d.update(meta)
        leagues_out.append(d)

    matrix: Dict[str, Dict[str, int]] = defaultdict(dict)
    all_seasons = set()
    for r in season_matrix:
        matrix[r["league_code"]][r["season"]] = r["matches"]
        all_seasons.add(r["season"])

    result = {
        "total_matches": total_matches,
        "leagues": leagues_out,
        "seasons_available": sorted(all_seasons),
        "coverage_matrix": dict(matrix),
        "recent_syncs": [dict(r) for r in recent_syncs],
    }
    _OVERVIEW_CACHE["default"] = (now, result)
    return result
