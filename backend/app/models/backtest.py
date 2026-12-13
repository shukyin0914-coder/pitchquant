from __future__ import annotations

import math
import time
from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from ..config import DEFAULT_LEAGUES, LEAGUES, SEASON_LABELS
from ..database import query_matches
from .analytics import remove_overround
from .dixon_coles import DixonColesModel, asian_handicap_outcome, settle_bet_pnl
from .elo import EloEngine


def _day_ord(date_str: str) -> int:
    return datetime.strptime(date_str, "%Y-%m-%d").toordinal()


def _apply_hkjc_vig(odds_list: List[Optional[float]], target_overround: float) -> List[Optional[float]]:
    """
    Convert sharp/market odds to realistic HKJC odds by removing existing vig
    and applying HKJC's typical overround (e.g. ~8.5% for HDC/OU, ~12% for HAD 1X2).
    """
    if any(o is None or o <= 1.01 for o in odds_list):
        return odds_list
    inv = [1.0 / float(o) for o in odds_list]  # type: ignore[arg-type]
    s = sum(inv)
    if s <= 0:
        return odds_list
    fair_probs = [x / s for x in inv]
    scale = 1.0 + target_overround
    return [round(max(1.01, 1.0 / (p * scale)), 3) for p in fair_probs]


def _extract_odds(match: Dict[str, Any], source: str) -> Dict[str, Optional[float]]:
    """
    Extract odds for 1X2, O/U 2.5, Asian Handicap, and optional BTTS
    preferring the chosen bookmaker (`avg`, `b365`, `pinnacle`, `max`, `hkjc_sim`).
    """
    if source == "hkjc_sim":
        # Start from sharpest available (Pinnacle > Avg) and apply realistic HKJC margin
        oh = match.get("psh") or match.get("avgh")
        od = match.get("psd") or match.get("avgd")
        oa = match.get("psa") or match.get("avga")
        oo = match.get("p_over25") or match.get("avg_over25")
        ou = match.get("p_under25") or match.get("avg_under25")
        ahh = match.get("p_ahh") or match.get("avg_ahh")
        aha = match.get("p_aha") or match.get("avg_aha")

        oh, od, oa = _apply_hkjc_vig([oh, od, oa], 0.12)
        oo, ou = _apply_hkjc_vig([oo, ou], 0.085)
        ahh, aha = _apply_hkjc_vig([ahh, aha], 0.085)
        return {
            "h": oh,
            "d": od,
            "a": oa,
            "over25": oo,
            "under25": ou,
            "ah_line": match.get("ah_line"),
            "ahh": ahh,
            "aha": aha,
            "btts_yes": match.get("btts_yes"),
            "btts_no": match.get("btts_no"),
        }

    if source == "b365":
        oh, od, oa = match.get("b365h"), match.get("b365d"), match.get("b365a")
        oo, ou = match.get("b365_over25"), match.get("b365_under25")
        ahh, aha = match.get("b365_ahh"), match.get("b365_aha")
    elif source == "pinnacle":
        oh, od, oa = match.get("psh"), match.get("psd"), match.get("psa")
        oo, ou = match.get("p_over25"), match.get("p_under25")
        ahh, aha = match.get("p_ahh"), match.get("p_aha")
    elif source == "max":
        oh, od, oa = match.get("maxh"), match.get("maxd"), match.get("maxa")
        oo, ou = match.get("max_over25"), match.get("max_under25")
        ahh, aha = match.get("max_ahh"), match.get("max_aha")
    else:
        oh, od, oa = match.get("avgh"), match.get("avgd"), match.get("avga")
        oo, ou = match.get("avg_over25"), match.get("avg_under25")
        ahh, aha = match.get("avg_ahh"), match.get("avg_aha")

    # Fallback to avg if specific bookmaker missing for an older match
    return {
        "h": oh or match.get("avgh"),
        "d": od or match.get("avgd"),
        "a": oa or match.get("avga"),
        "over25": oo or match.get("avg_over25"),
        "under25": ou or match.get("avg_under25"),
        "ah_line": match.get("ah_line"),
        "ahh": ahh or match.get("avg_ahh"),
        "aha": aha or match.get("avg_aha"),
        "btts_yes": match.get("btts_yes"),
        "btts_no": match.get("btts_no"),
    }


def _odds_band(odds: float) -> str:
    if odds < 1.70:
        return "< 1.70 (熱門)"
    elif odds < 2.20:
        return "1.70 - 2.20 (中熱)"
    elif odds < 3.00:
        return "2.20 - 3.00 (均勢)"
    elif odds < 4.50:
        return "3.00 - 4.50 (次冷)"
    return "4.50+ (高水冷門)"


def _ev_band(ev_pct: float) -> str:
    if ev_pct < 4.0:
        return "0% - 4%"
    elif ev_pct < 7.0:
        return "4% - 7%"
    elif ev_pct < 12.0:
        return "7% - 12%"
    return "12%+"


def _summarize_group(bets: List[Dict[str, Any]]) -> Dict[str, Any]:
    n = len(bets)
    if n == 0:
        return {
            "bets": 0,
            "wins": 0,
            "half_wins": 0,
            "pushes": 0,
            "half_losses": 0,
            "losses": 0,
            "win_rate_pct": 0.0,
            "total_staked": 0.0,
            "net_profit": 0.0,
            "roi_pct": 0.0,
            "avg_odds": 0.0,
            "avg_ev_pct": 0.0,
        }
    wins = sum(1 for b in bets if b["outcome"] == "WIN")
    hw = sum(1 for b in bets if b["outcome"] == "HALF_WIN")
    pushes = sum(1 for b in bets if b["outcome"] == "PUSH")
    hl = sum(1 for b in bets if b["outcome"] == "HALF_LOSS")
    losses = sum(1 for b in bets if b["outcome"] == "LOSS")
    staked = sum(b["stake"] for b in bets)
    profit = sum(b["pnl"] for b in bets)
    decided = n - pushes
    eff_wins = wins + 0.5 * hw
    return {
        "bets": n,
        "wins": wins,
        "half_wins": hw,
        "pushes": pushes,
        "half_losses": hl,
        "losses": losses,
        "win_rate_pct": round(eff_wins / max(decided, 1) * 100.0, 1),
        "total_staked": round(staked, 2),
        "net_profit": round(profit, 2),
        "roi_pct": round(profit / max(staked, 1e-6) * 100.0, 2),
        "avg_odds": round(sum(b["odds"] for b in bets) / n, 3),
        "avg_ev_pct": round(sum(b["ev_pct"] for b in bets) / n, 2),
    }


def run_walkforward_backtest(
    leagues: Optional[List[str]] = None,
    seasons: Optional[List[str]] = None,
    markets: Optional[List[str]] = None,
    odds_source: str = "avg",
    min_ev: float = 0.03,
    max_ev: float = 0.35,
    min_odds: float = 1.45,
    max_odds: float = 5.50,
    staking_mode: str = "quarter_kelly",
    initial_bankroll: float = 10000.0,
    flat_stake: float = 100.0,
    max_stake_pct: float = 0.05,
    dc_weight: float = 0.72,
    xi: float = 0.0018,
    refit_interval_days: int = 21,
    warmup_matches: int = 120,
    one_bet_per_match: bool = True,
    simulate_btts_if_missing: bool = False,
) -> Dict[str, Any]:
    """
    Strict Chronological Out-of-Sample Walk-Forward Backtest.
    Guarantees zero future data leakage:
      - Models are refit strictly on matches played BEFORE the current match_date.
      - Elo ratings update only AFTER all matches on current match_date are evaluated.
      - Unified portfolio bankroll simulation runs chronologically across all selected leagues.
    """
    t0 = time.perf_counter()

    target_leagues = leagues or DEFAULT_LEAGUES
    target_markets = set(markets or ["1X2", "OU25", "AH"])
    target_seasons_set = set(seasons) if seasons else None

    w_dc = max(0.0, min(1.0, dc_weight))
    w_elo = 1.0 - w_dc

    candidate_signals: List[Dict[str, Any]] = []
    matches_evaluated = 0
    model_brier_sum = 0.0
    bookie_brier_sum = 0.0
    model_ll_sum = 0.0
    bookie_ll_sum = 0.0
    cal_count = 0
    btts_real_odds_count = 0

    for league in target_leagues:
        # Load ALL matches for this league so earlier seasons serve as natural warm-up
        all_matches = query_matches(leagues=[league])
        if len(all_matches) < warmup_matches + 10:
            continue

        # Group by match_date chronologically so same-day matches never leak into each other
        by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for m in all_matches:
            by_date[m["match_date"]].append(m)
        sorted_dates = sorted(by_date.keys())

        dc = DixonColesModel(xi=xi)
        elo = EloEngine()
        history_so_far: List[Dict[str, Any]] = []
        last_refit_ord: Optional[int] = None

        for dt_str in sorted_dates:
            day_matches = by_date[dt_str]
            dt_ord = _day_ord(dt_str)

            # Check whether any match today belongs to target test seasons
            any_in_target = any(
                (target_seasons_set is None or m["season"] in target_seasons_set)
                for m in day_matches
            )

            if len(history_so_far) >= warmup_matches and any_in_target:
                # Periodic warm-started Dixon-Coles MLE refit using strictly prior history
                if (not dc.fitted) or (last_refit_ord is None) or (dt_ord - last_refit_ord >= refit_interval_days):
                    # Keep up to last ~1200 matches (~3.5 seasons) in window for speed & relevance
                    window = history_so_far[-1400:]
                    dc.fit(window, ref_date=dt_str, warm_start=dc.fitted)
                    last_refit_ord = dt_ord

                for m in day_matches:
                    if target_seasons_set is not None and m["season"] not in target_seasons_set:
                        continue

                    matches_evaluated += 1
                    home_t = m["home_team"]
                    away_t = m["away_team"]
                    fthg, ftag = int(m["fthg"]), int(m["ftag"])
                    ftr = m["ftr"]

                    odds = _extract_odds(m, odds_source)

                    # Predict scoreline matrix & probabilities strictly pre-match
                    mat, lam_h, lam_a = dc.scoreline_matrix(home_t, away_t)
                    p_dc_h = float(mat[np.tril_indices(mat.shape[0], k=-1)].sum())
                    p_dc_d = float(np.trace(mat))
                    p_dc_a = max(0.0, 1.0 - p_dc_h - p_dc_d)

                    p_elo_h, p_elo_d, p_elo_a = elo.predict_1x2(home_t, away_t)
                    p_h = w_dc * p_dc_h + w_elo * p_elo_h
                    p_d = w_dc * p_dc_d + w_elo * p_elo_d
                    p_a = w_dc * p_dc_a + w_elo * p_elo_a
                    tot_1x2 = p_h + p_d + p_a
                    p_h, p_d, p_a = p_h / tot_1x2, p_d / tot_1x2, p_a / tot_1x2

                    # Calibration benchmark vs bookmaker (1X2)
                    if odds["h"] and odds["d"] and odds["a"] and odds["h"] > 1 and odds["d"] > 1 and odds["a"] > 1:
                        mkt_probs, _ = remove_overround([odds["h"], odds["d"], odds["a"]])
                        if mkt_probs[0] is not None:
                            y = (1.0 if ftr == "H" else 0.0, 1.0 if ftr == "D" else 0.0, 1.0 if ftr == "A" else 0.0)
                            model_brier_sum += (p_h - y[0]) ** 2 + (p_d - y[1]) ** 2 + (p_a - y[2]) ** 2
                            bookie_brier_sum += (mkt_probs[0] - y[0]) ** 2 + (mkt_probs[1] - y[1]) ** 2 + (mkt_probs[2] - y[2]) ** 2
                            p_act_m = p_h if ftr == "H" else (p_d if ftr == "D" else p_a)
                            p_act_b = mkt_probs[0] if ftr == "H" else (mkt_probs[1] if ftr == "D" else mkt_probs[2])
                            model_ll_sum += -math.log(max(p_act_m, 1e-6))
                            bookie_ll_sum += -math.log(max(p_act_b, 1e-6))
                            cal_count += 1

                    match_candidates: List[Dict[str, Any]] = []

                    # --- 1X2 Market ---
                    if "1X2" in target_markets:
                        for side_code, side_label, prob, o_val in (
                            ("1X2_H", "主勝 (1)", p_h, odds["h"]),
                            ("1X2_D", "和局 (X)", p_d, odds["d"]),
                            ("1X2_A", "客勝 (2)", p_a, odds["a"]),
                        ):
                            if o_val is None or not (min_odds <= o_val <= max_odds):
                                continue
                            ev = prob * o_val - 1.0
                            if min_ev <= ev <= max_ev:
                                full_kelly = max(0.0, ev / max(o_val - 1.0, 1e-6))
                                actual_win = (
                                    (side_code == "1X2_H" and ftr == "H")
                                    or (side_code == "1X2_D" and ftr == "D")
                                    or (side_code == "1X2_A" and ftr == "A")
                                )
                                match_candidates.append(
                                    {
                                        "match_date": dt_str,
                                        "league_code": league,
                                        "season": m["season"],
                                        "home_team": home_t,
                                        "away_team": away_t,
                                        "score": f"{fthg}-{ftag}",
                                        "market": "1X2",
                                        "market_sub": side_code,
                                        "selection_label": side_label,
                                        "line": None,
                                        "model_prob": round(prob, 4),
                                        "fair_odds": round(1.0 / max(prob, 1e-6), 3),
                                        "odds": round(o_val, 3),
                                        "ev": ev,
                                        "ev_pct": round(ev * 100.0, 2),
                                        "full_kelly": min(full_kelly, 0.5),
                                        "outcome": "WIN" if actual_win else "LOSS",
                                    }
                                )

                    # --- Over / Under 2.5 Market ---
                    if "OU25" in target_markets and (odds["over25"] or odds["under25"]):
                        p_under25 = float(
                            mat[0, 0] + mat[0, 1] + mat[1, 0] + mat[0, 2] + mat[2, 0] + mat[1, 1]
                        )
                        p_over25 = max(0.0, 1.0 - p_under25)
                        is_over = (fthg + ftag) > 2.5
                        for side_code, side_label, prob, o_val, won in (
                            ("OU_OVER25", "大球 (Over 2.5)", p_over25, odds["over25"], is_over),
                            ("OU_UNDER25", "細球 (Under 2.5)", p_under25, odds["under25"], not is_over),
                        ):
                            if o_val is None or not (min_odds <= o_val <= max_odds):
                                continue
                            ev = prob * o_val - 1.0
                            if min_ev <= ev <= max_ev:
                                full_kelly = max(0.0, ev / max(o_val - 1.0, 1e-6))
                                match_candidates.append(
                                    {
                                        "match_date": dt_str,
                                        "league_code": league,
                                        "season": m["season"],
                                        "home_team": home_t,
                                        "away_team": away_t,
                                        "score": f"{fthg}-{ftag}",
                                        "market": "OU25",
                                        "market_sub": side_code,
                                        "selection_label": side_label,
                                        "line": 2.5,
                                        "model_prob": round(prob, 4),
                                        "fair_odds": round(1.0 / max(prob, 1e-6), 3),
                                        "odds": round(o_val, 3),
                                        "ev": ev,
                                        "ev_pct": round(ev * 100.0, 2),
                                        "full_kelly": min(full_kelly, 0.5),
                                        "outcome": "WIN" if won else "LOSS",
                                    }
                                )

                    # --- Asian Handicap Market ---
                    if "AH" in target_markets and odds["ah_line"] is not None and (odds["ahh"] or odds["aha"]):
                        ah_line = float(odds["ah_line"])
                        ah_probs = DixonColesModel.asian_handicap_probs(mat, ah_line)
                        for side_char, side_key, side_code, side_label, o_val in (
                            ("H", "home", "AH_H", f"讓球主 ({ah_line:+.2f})", odds["ahh"]),
                            ("A", "away", "AH_A", f"讓球客 ({-ah_line:+.2f})", odds["aha"]),
                        ):
                            if o_val is None or not (min_odds <= o_val <= max_odds):
                                continue
                            side_p = ah_probs[side_key]
                            ev, full_kelly = DixonColesModel.asian_handicap_ev(side_p, o_val)
                            if min_ev <= ev <= max_ev:
                                outcome = asian_handicap_outcome(fthg, ftag, ah_line, side_char)
                                match_candidates.append(
                                    {
                                        "match_date": dt_str,
                                        "league_code": league,
                                        "season": m["season"],
                                        "home_team": home_t,
                                        "away_team": away_t,
                                        "score": f"{fthg}-{ftag}",
                                        "market": "AH",
                                        "market_sub": side_code,
                                        "selection_label": side_label,
                                        "line": side_p["line"],
                                        "model_prob": side_p["effective_prob"],
                                        "fair_odds": side_p["fair_odds"],
                                        "odds": round(o_val, 3),
                                        "ev": ev,
                                        "ev_pct": round(ev * 100.0, 2),
                                        "full_kelly": full_kelly,
                                        "outcome": outcome,
                                    }
                                )

                    # --- BTTS Market (real odds if uploaded via custom CSV) ---
                    if "BTTS" in target_markets:
                        o_by, o_bn = odds["btts_yes"], odds["btts_no"]
                        if o_by and o_bn:
                            btts_real_odds_count += 1
                        if o_by or o_bn:
                            p_btts_no = float(mat[0, :].sum() + mat[:, 0].sum() - mat[0, 0])
                            p_btts_yes = max(0.0, 1.0 - p_btts_no)
                            is_btts = fthg >= 1 and ftag >= 1
                            for side_code, side_label, prob, o_val, won in (
                                ("BTTS_Y", "雙方入球 - 是", p_btts_yes, o_by, is_btts),
                                ("BTTS_N", "雙方入球 - 否", p_btts_no, o_bn, not is_btts),
                            ):
                                if o_val is None or not (min_odds <= o_val <= max_odds):
                                    continue
                                ev = prob * o_val - 1.0
                                if min_ev <= ev <= max_ev:
                                    full_kelly = max(0.0, ev / max(o_val - 1.0, 1e-6))
                                    match_candidates.append(
                                        {
                                            "match_date": dt_str,
                                            "league_code": league,
                                            "season": m["season"],
                                            "home_team": home_t,
                                            "away_team": away_t,
                                            "score": f"{fthg}-{ftag}",
                                            "market": "BTTS",
                                            "market_sub": side_code,
                                            "selection_label": side_label,
                                            "line": None,
                                            "model_prob": round(prob, 4),
                                            "fair_odds": round(1.0 / max(prob, 1e-6), 3),
                                            "odds": round(o_val, 3),
                                            "ev": ev,
                                            "ev_pct": round(ev * 100.0, 2),
                                            "full_kelly": min(full_kelly, 0.5),
                                            "outcome": "WIN" if won else "LOSS",
                                        }
                                    )

                    if match_candidates:
                        if one_bet_per_match:
                            best = max(match_candidates, key=lambda x: x["ev"])
                            candidate_signals.append(best)
                        else:
                            # At most one side per market
                            by_mkt: Dict[str, Dict[str, Any]] = {}
                            for c in match_candidates:
                                mkt = c["market"]
                                if mkt not in by_mkt or c["ev"] > by_mkt[mkt]["ev"]:
                                    by_mkt[mkt] = c
                            candidate_signals.extend(by_mkt.values())

            # Update history & Elo AFTER evaluating all matches on this date
            for m in day_matches:
                history_so_far.append(m)
                elo.update(
                    home_team=m["home_team"],
                    away_team=m["away_team"],
                    fthg=int(m["fthg"]),
                    ftag=int(m["ftag"]),
                    match_date=dt_str,
                    season=m["season"],
                )

    # Sort all bets chronologically across all leagues for realistic unified bankroll simulation
    candidate_signals.sort(key=lambda x: (x["match_date"], x["league_code"], x["home_team"]))

    bankroll = float(initial_bankroll)
    peak_bankroll = bankroll
    max_dd_pct = 0.0
    max_dd_amt = 0.0

    settled_bets: List[Dict[str, Any]] = []
    equity_points: List[Dict[str, Any]] = [
        {
            "bet_num": 0,
            "date": candidate_signals[0]["match_date"] if candidate_signals else "",
            "bankroll": round(bankroll, 2),
            "cum_profit": 0.0,
            "drawdown_pct": 0.0,
        }
    ]

    bet_returns: List[float] = []
    gross_profit = 0.0
    gross_loss = 0.0
    cur_win_streak = cur_loss_streak = max_win_streak = max_loss_streak = 0

    for idx, sig in enumerate(candidate_signals, start=1):
        if bankroll <= 1.0:
            break

        # Determine stake size
        if staking_mode == "flat":
            stake = min(flat_stake, bankroll)
        elif staking_mode == "percentage":
            stake = bankroll * min(max_stake_pct, flat_stake / max(initial_bankroll, 1.0))
        elif staking_mode == "half_kelly":
            stake = bankroll * min(max_stake_pct, sig["full_kelly"] * 0.50)
        elif staking_mode == "full_kelly":
            stake = bankroll * min(max_stake_pct, sig["full_kelly"] * 1.00)
        else:  # quarter_kelly (default)
            stake = bankroll * min(max_stake_pct, sig["full_kelly"] * 0.25)

        stake = round(max(1.0, stake), 2)
        if stake > bankroll:
            stake = round(bankroll, 2)

        pnl = round(settle_bet_pnl(sig["outcome"], stake, sig["odds"]), 2)
        bankroll = round(bankroll + pnl, 2)
        cum_profit = round(bankroll - initial_bankroll, 2)

        if bankroll > peak_bankroll:
            peak_bankroll = bankroll
        dd_amt = peak_bankroll - bankroll
        dd_pct = (dd_amt / peak_bankroll * 100.0) if peak_bankroll > 0 else 0.0
        if dd_pct > max_dd_pct:
            max_dd_pct = dd_pct
        if dd_amt > max_dd_amt:
            max_dd_amt = dd_amt

        bet_returns.append(pnl / max(stake, 1e-6))
        if pnl > 0:
            gross_profit += pnl
            cur_win_streak += 1
            cur_loss_streak = 0
            max_win_streak = max(max_win_streak, cur_win_streak)
        elif pnl < 0:
            gross_loss += abs(pnl)
            cur_loss_streak += 1
            cur_win_streak = 0
            max_loss_streak = max(max_loss_streak, cur_loss_streak)

        bet_rec = {
            **sig,
            "bet_num": idx,
            "stake": stake,
            "pnl": pnl,
            "bankroll_after": bankroll,
            "season_label": SEASON_LABELS.get(sig["season"], sig["season"]),
            "league_name": LEAGUES.get(sig["league_code"], {}).get("short_zh", sig["league_code"]),
        }
        settled_bets.append(bet_rec)
        equity_points.append(
            {
                "bet_num": idx,
                "date": sig["match_date"],
                "bankroll": bankroll,
                "cum_profit": cum_profit,
                "drawdown_pct": round(-dd_pct, 2),
            }
        )

    # Downsample equity curve if huge (keep <= 320 points for crisp frontend rendering)
    if len(equity_points) > 320:
        step = max(1, len(equity_points) // 300)
        sampled_eq = equity_points[::step]
        if sampled_eq[-1] != equity_points[-1]:
            sampled_eq.append(equity_points[-1])
    else:
        sampled_eq = equity_points

    overall = _summarize_group(settled_bets)

    # Sharpe ratio (bet-level scaled to ~250 bets/year equivalent)
    if len(bet_returns) >= 5:
        mean_r = sum(bet_returns) / len(bet_returns)
        var_r = sum((r - mean_r) ** 2 for r in bet_returns) / max(len(bet_returns) - 1, 1)
        std_r = math.sqrt(var_r)
        sharpe = round((mean_r / std_r) * math.sqrt(min(len(bet_returns), 250)), 2) if std_r > 1e-9 else 0.0
    else:
        sharpe = 0.0

    profit_factor = round(gross_profit / gross_loss, 2) if gross_loss > 0 else (99.0 if gross_profit > 0 else 0.0)

    # Breakdowns
    by_league_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    by_season_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    by_market_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    by_submarket_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    by_odds_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    by_ev_map: Dict[str, List[Dict[str, Any]]] = defaultdict(list)

    for b in settled_bets:
        by_league_map[b["league_code"]].append(b)
        by_season_map[b["season"]].append(b)
        by_market_map[b["market"]].append(b)
        by_submarket_map[b["market_sub"]].append(b)
        by_odds_map[_odds_band(b["odds"])].append(b)
        by_ev_map[_ev_band(b["ev_pct"])].append(b)

    by_league = [
        {
            "league_code": lg,
            "league_name": LEAGUES.get(lg, {}).get("short_zh", lg),
            "flag": LEAGUES.get(lg, {}).get("flag", "⚽"),
            **_summarize_group(bets),
        }
        for lg, bets in sorted(by_league_map.items())
    ]

    by_season = [
        {
            "season": sn,
            "label": SEASON_LABELS.get(sn, sn),
            **_summarize_group(bets),
        }
        for sn, bets in sorted(by_season_map.items())
    ]

    market_labels = {
        "1X2": "主客和 (1X2)",
        "OU25": "入球大細 (O/U 2.5)",
        "AH": "讓球盤 / 亞盤 (AH)",
        "BTTS": "雙方入球 (BTTS)",
    }
    by_market = [
        {
            "market": mkt,
            "label": market_labels.get(mkt, mkt),
            **_summarize_group(bets),
        }
        for mkt, bets in sorted(by_market_map.items())
    ]

    sub_labels = {
        "1X2_H": "1X2 主勝",
        "1X2_D": "1X2 和局",
        "1X2_A": "1X2 客勝",
        "OU_OVER25": "大球 Over 2.5",
        "OU_UNDER25": "細球 Under 2.5",
        "AH_H": "亞盤 主隊讓/受讓",
        "AH_A": "亞盤 客隊讓/受讓",
        "BTTS_Y": "雙方入球 是",
        "BTTS_N": "雙方入球 否",
    }
    by_submarket = [
        {
            "submarket": sub,
            "label": sub_labels.get(sub, sub),
            **_summarize_group(bets),
        }
        for sub, bets in sorted(by_submarket_map.items())
    ]

    odds_order = ["< 1.70 (熱門)", "1.70 - 2.20 (中熱)", "2.20 - 3.00 (均勢)", "3.00 - 4.50 (次冷)", "4.50+ (高水冷門)"]
    by_odds_band = [
        {"band": band, **_summarize_group(by_odds_map[band])}
        for band in odds_order
        if band in by_odds_map
    ]

    ev_order = ["0% - 4%", "4% - 7%", "7% - 12%", "12%+"]
    by_ev_band = [
        {"band": band, **_summarize_group(by_ev_map[band])}
        for band in ev_order
        if band in by_ev_map
    ]

    elapsed = round(time.perf_counter() - t0, 2)

    notes: List[str] = []
    if "BTTS" in target_markets and btts_real_odds_count == 0:
        notes.append(
            "注意：football-data.co.uk 免費歷史 CSV 不含 BTTS 歷史賠率，因此本次回測中 BTTS 盤口未有可結算賠率（若透過『數據中心』上傳含 btts_yes / btts_no 欄位嘅 CSV，系統會自動納入 BTTS 回測）。"
        )

    return {
        "config": {
            "leagues": target_leagues,
            "seasons": seasons or "ALL",
            "markets": sorted(list(target_markets)),
            "odds_source": odds_source,
            "min_ev_pct": round(min_ev * 100.0, 1),
            "max_ev_pct": round(max_ev * 100.0, 1),
            "min_odds": min_odds,
            "max_odds": max_odds,
            "staking_mode": staking_mode,
            "initial_bankroll": initial_bankroll,
            "max_stake_pct": round(max_stake_pct * 100.0, 1),
            "dc_weight": w_dc,
            "one_bet_per_match": one_bet_per_match,
        },
        "summary": {
            **overall,
            "initial_bankroll": round(initial_bankroll, 2),
            "final_bankroll": round(bankroll, 2),
            "bankroll_return_pct": round((bankroll - initial_bankroll) / max(initial_bankroll, 1e-6) * 100.0, 2),
            "max_drawdown_pct": round(max_dd_pct, 2),
            "max_drawdown_amount": round(max_dd_amt, 2),
            "sharpe_ratio": sharpe,
            "profit_factor": profit_factor,
            "longest_win_streak": max_win_streak,
            "longest_loss_streak": max_loss_streak,
            "matches_evaluated": matches_evaluated,
            "model_brier": round(model_brier_sum / cal_count, 4) if cal_count else None,
            "bookie_brier": round(bookie_brier_sum / cal_count, 4) if cal_count else None,
            "model_logloss": round(model_ll_sum / cal_count, 4) if cal_count else None,
            "bookie_logloss": round(bookie_ll_sum / cal_count, 4) if cal_count else None,
            "elapsed_seconds": elapsed,
        },
        "notes": notes,
        "equity_curve": sampled_eq,
        "by_league": by_league,
        "by_season": by_season,
        "by_market": by_market,
        "by_submarket": by_submarket,
        "by_odds_band": by_odds_band,
        "by_ev_band": by_ev_band,
        "bet_ledger": list(reversed(settled_bets[-500:])),
        "total_ledger_count": len(settled_bets),
    }
