from __future__ import annotations

from typing import Any, Dict, List, Optional

from .ab_engine import (
    fit_ab_intelligence_context,
    infer_settled_match_code,
    normalize_ab_code,
    predict_fixture_with_ab_engine,
    run_historical_ab_validation,
)
from .database import db_session
from .pattern_matrix import normalize_hkjc_line, upsert_pattern_records


def _load_decided_patterns() -> List[Dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
        ).fetchall()
    return [dict(r) for r in rows]


def create_simulation_batch(
    fixtures: List[Dict[str, Any]],
    title: Optional[str] = None,
    target_date: Optional[str] = None,
    source_image: Optional[str] = None,
    notes: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Lock in pre-match A/B code & win-rate predictions for upcoming fixtures (e.g. tomorrow's slate)
    so the user can scientifically verify the opening-odds correlation after full-time.
    """
    if not fixtures:
        raise ValueError("未能從截圖或輸入識別到有效賽事")

    settled_rows = _load_decided_patterns()
    ctx = fit_ab_intelligence_context(settled_rows)

    analyzed_items: List[Dict[str, Any]] = []
    for fx in fixtures:
        try:
            fx_norm = {
                **fx,
                "home_line": normalize_hkjc_line(str(fx.get("home_line", ""))),
                "away_line": normalize_hkjc_line(str(fx.get("away_line", ""))),
            }
            analyzed_items.append(predict_fixture_with_ab_engine(fx_norm, ctx, include_league_model=False))
        except Exception:
            continue

    if not analyzed_items:
        raise ValueError("未能成功分析任何賽事")

    # Sort Dual-Core, Super Golden, Golden Pairs & League×Polarity first, then highest win% & sample size
    analyzed_items.sort(
        key=lambda x: (
            bool(x.get("league_polarity_signal", {}).get("is_dual_core")),
            bool(x.get("direct_odds_summary", {}).get("is_super_golden")),
            bool(x.get("direct_odds_summary", {}).get("is_golden_pair")),
            bool(x.get("league_polarity_signal", {}).get("triggered")),
            x.get("recommendation") in ("HOME", "AWAY"),
            float(x.get("win_prob_pct", 50.0)),
            int(x.get("raw_evidence", {}).get("unique_match_count", 0)),
        ),
        reverse=True,
    )

    batch_date = (target_date or analyzed_items[0].get("match_date") or "未指定日期").strip()
    batch_title = (title or f"{batch_date} 賽事關聯模擬驗證 ({len(analyzed_items)} 場)").strip()

    with db_session() as conn:
        cur = conn.execute(
            "INSERT INTO simulation_batches (title, target_date, source_image, notes) VALUES (?, ?, ?, ?)",
            (batch_title, batch_date, source_image, notes),
        )
        batch_id = int(cur.lastrowid)

        saved_picks: List[Dict[str, Any]] = []
        for item in analyzed_items:
            ab = item["ab_prediction"]
            hp = item.get("home_prev_match")
            ap = item.get("away_prev_match")
            prev_h_txt = (
                f"上輪 {hp['prev_code'] or '未標'} · [{hp['prev_line']}]@{hp['prev_odds']:.2f} ({'✓勝' if hp['prev_won'] else '✗負'}) · {hp['line_shift']}"
                if hp
                else "暫無上輪紀錄"
            )
            prev_a_txt = (
                f"上輪 {ap['prev_code'] or '未標'} · [{ap['prev_line']}]@{ap['prev_odds']:.2f} ({'✓勝' if ap['prev_won'] else '✗負'}) · {ap['line_shift']}"
                if ap
                else "暫無上輪紀錄"
            )
            ev_txt = item.get("raw_evidence", {}).get("formula_summary") or " | ".join(item["reasons"][:3])

            p_cur = conn.execute(
                """
                INSERT INTO simulation_picks (
                    batch_id, match_date, kickoff_time, league,
                    home_team, away_team, home_line, home_odds, away_line, away_odds,
                    predicted_code, prob_a_pct, prob_b_pct,
                    predicted_side, predicted_win_prob, confidence_tier,
                    prev_home_summary, prev_away_summary, evidence_summary,
                    actual_result
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
                """,
                (
                    batch_id,
                    item["match_date"] or batch_date,
                    item.get("kickoff_time"),
                    item["league"],
                    item["home_team"],
                    item["away_team"],
                    item["home_line"],
                    float(item["home_odds"]),
                    item["away_line"],
                    float(item["away_odds"]),
                    ab["predicted_code"],
                    float(ab["prob_a_pct"]),
                    float(ab["prob_b_pct"]),
                    item["recommendation"],
                    float(item["win_prob_pct"]),
                    item["confidence_tier"],
                    prev_h_txt,
                    prev_a_txt,
                    ev_txt,
                ),
            )
            saved_picks.append({"id": int(p_cur.lastrowid), **item})

    return {
        "batch_id": batch_id,
        "title": batch_title,
        "target_date": batch_date,
        "picks_created": len(saved_picks),
        "picks": saved_picks,
    }


def verify_simulation_pick(
    pick_id: int,
    actual_result: str,
    actual_code: Optional[str] = None,
    sync_to_patterns: bool = True,
) -> Dict[str, Any]:
    res = actual_result.strip().upper()
    if res not in {"HOME_WIN", "AWAY_WIN", "PENDING"}:
        raise ValueError("賽果只接受主勝 (HOME_WIN) 或客勝 (AWAY_WIN)")
    code = normalize_ab_code(actual_code)
    cycle_feedback: Optional[Dict[str, Any]] = None

    with db_session() as conn:
        row = conn.execute("SELECT * FROM simulation_picks WHERE id = ?", (pick_id,)).fetchone()
        if not row:
            raise ValueError("搵唔到呢筆模擬場次")
        p = dict(row)

        # Step 3 Auto-Inference if user settles result without manually tagging A/B
        if res in ("HOME_WIN", "AWAY_WIN") and code is None and not normalize_ab_code(p.get("actual_code")):
            prior_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
                ).fetchall()
            ]
            ctx = fit_ab_intelligence_context(prior_rows)
            cycle_feedback = infer_settled_match_code(p, res, ctx)
            if cycle_feedback.get("auto_save_to_db") and cycle_feedback.get("inferred_code") in ("A", "B"):
                code = cycle_feedback["inferred_code"]

        is_win_hit: Optional[int] = None
        if res in ("HOME_WIN", "AWAY_WIN") and p["predicted_side"] in ("HOME", "AWAY"):
            hit = (p["predicted_side"] == "HOME" and res == "HOME_WIN") or (
                p["predicted_side"] == "AWAY" and res == "AWAY_WIN"
            )
            is_win_hit = 1 if hit else 0

        is_code_hit: Optional[int] = None
        if code in ("A", "B"):
            is_code_hit = 1 if p["predicted_code"] == code else 0

        synced_flag = int(p.get("synced_to_patterns") or 0)
        if sync_to_patterns and res in ("HOME_WIN", "AWAY_WIN"):
            synced_flag = 1

        conn.execute(
            """
            UPDATE simulation_picks
            SET actual_result = ?, actual_code = COALESCE(?, actual_code),
                is_winner_hit = ?, is_code_hit = ?, synced_to_patterns = ?
            WHERE id = ?
            """,
            (res, code, is_win_hit, is_code_hit, synced_flag, pick_id),
        )
        updated = dict(conn.execute("SELECT * FROM simulation_picks WHERE id = ?", (pick_id,)).fetchone())

    if sync_to_patterns and res in ("HOME_WIN", "AWAY_WIN"):
        upsert_pattern_records(
            [
                {
                    "source_image": "simulator_verified",
                    "match_date": updated["match_date"],
                    "kickoff_time": updated.get("kickoff_time"),
                    "league": updated["league"],
                    "home_team": updated["home_team"],
                    "away_team": updated["away_team"],
                    "home_line": updated["home_line"],
                    "home_odds": updated["home_odds"],
                    "away_line": updated["away_line"],
                    "away_odds": updated["away_odds"],
                    "result": res,
                    "zheng_fan": updated.get("actual_code"),
                }
            ]
        )

    if cycle_feedback:
        updated["cycle_feedback"] = cycle_feedback
    return updated


def delete_simulation_batch(batch_id: int) -> None:
    with db_session() as conn:
        conn.execute("DELETE FROM simulation_picks WHERE batch_id = ?", (batch_id,))
        cur = conn.execute("DELETE FROM simulation_batches WHERE id = ?", (batch_id,))
        if cur.rowcount == 0:
            raise ValueError("Batch not found")


def delete_simulation_pick(pick_id: int) -> None:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM simulation_picks WHERE id = ?", (pick_id,))
        if cur.rowcount == 0:
            raise ValueError("Pick not found")


def get_simulator_overview() -> Dict[str, Any]:
    with db_session() as conn:
        batches = [
            dict(r)
            for r in conn.execute("SELECT * FROM simulation_batches ORDER BY id DESC LIMIT 40").fetchall()
        ]
        picks = [
            dict(r)
            for r in conn.execute("SELECT * FROM simulation_picks ORDER BY id DESC LIMIT 500").fetchall()
        ]

    # Enrich every pick (including previously saved batches) with live deduplicated raw_evidence & recalc!
    if picks:
        settled_rows = _load_decided_patterns()
        live_ctx = fit_ab_intelligence_context(settled_rows)
        for p in picks:
            try:
                fx_norm = {
                    "match_date": p.get("match_date") or "",
                    "kickoff_time": p.get("kickoff_time"),
                    "league": p.get("league") or "",
                    "home_team": p.get("home_team") or "",
                    "away_team": p.get("away_team") or "",
                    "home_line": normalize_hkjc_line(str(p.get("home_line") or "")),
                    "away_line": normalize_hkjc_line(str(p.get("away_line") or "")),
                    "home_odds": float(p.get("home_odds") or 1.9),
                    "away_odds": float(p.get("away_odds") or 1.9),
                }
                live_pred = predict_fixture_with_ab_engine(fx_norm, live_ctx, include_league_model=False)
                p["raw_evidence"] = live_pred["raw_evidence"]
                p["live_recalc"] = {
                    "home_prob_pct": live_pred["home_prob_pct"],
                    "away_prob_pct": live_pred["away_prob_pct"],
                    "win_prob_pct": live_pred["win_prob_pct"],
                    "recommendation": live_pred["recommendation"],
                    "rec_label": live_pred["rec_label"],
                    "confidence_tier": live_pred["confidence_tier"],
                    "is_golden_pair": live_pred["direct_odds_summary"]["is_golden_pair"],
                    "is_same_dir_golden": live_pred["direct_odds_summary"]["is_same_dir_golden"],
                    "is_super_golden": live_pred["direct_odds_summary"]["is_super_golden"],
                    "league_polarity_signal": live_pred.get("league_polarity_signal"),
                    "unique_match_count": live_pred["raw_evidence"]["unique_match_count"],
                    "is_sparse_sample": live_pred["raw_evidence"]["is_sparse_sample"],
                }
            except Exception:
                p["raw_evidence"] = None
                p["live_recalc"] = None

    by_batch: Dict[int, List[Dict[str, Any]]] = {}
    for p in picks:
        by_batch.setdefault(int(p["batch_id"]), []).append(p)

    # Aggregate live validation metrics
    total_picks = len(picks)
    pending_picks = [p for p in picks if p["actual_result"] == "PENDING"]
    verified_picks = [p for p in picks if p["actual_result"] in ("HOME_WIN", "AWAY_WIN")]

    decided_side = [p for p in verified_picks if p["is_winner_hit"] is not None]
    win_hits = sum(1 for p in decided_side if p["is_winner_hit"] == 1)

    code_verified = [p for p in verified_picks if p["is_code_hit"] is not None]
    code_hits = sum(1 for p in code_verified if p["is_code_hit"] == 1)

    # Calibration by confidence tier (高 / 中 / 低)
    tiers = []
    for tier in ("高", "中", "低"):
        t_picks = [p for p in decided_side if p["confidence_tier"] == tier]
        t_hits = sum(1 for p in t_picks if p["is_winner_hit"] == 1)
        tiers.append(
            {
                "tier": tier,
                "verified": len(t_picks),
                "hits": t_hits,
                "hit_rate_pct": round(t_hits / len(t_picks) * 100.0, 1) if t_picks else 0.0,
            }
        )

    # Breakdown by predicted A vs B
    ab_perf = {}
    for code in ("A", "B"):
        c_picks = [p for p in decided_side if p["predicted_code"] == code]
        c_hits = sum(1 for p in c_picks if p["is_winner_hit"] == 1)
        ab_perf[code] = {
            "verified": len(c_picks),
            "hits": c_hits,
            "hit_rate_pct": round(c_hits / len(c_picks) * 100.0, 1) if c_picks else 0.0,
        }

    enriched_batches = []
    for b in batches:
        bp = by_batch.get(int(b["id"]), [])
        bp_sorted = sorted(bp, key=lambda x: float(x["predicted_win_prob"]), reverse=True)
        b_ver = [p for p in bp_sorted if p["actual_result"] in ("HOME_WIN", "AWAY_WIN")]
        b_dec = [p for p in b_ver if p["is_winner_hit"] is not None]
        b_hits = sum(1 for p in b_dec if p["is_winner_hit"] == 1)
        b_c_ver = [p for p in b_ver if p["is_code_hit"] is not None]
        b_c_hits = sum(1 for p in b_c_ver if p["is_code_hit"] == 1)
        enriched_batches.append(
            {
                **b,
                "total_picks": len(bp_sorted),
                "pending_count": len(bp_sorted) - len(b_ver),
                "verified_count": len(b_ver),
                "win_hits": b_hits,
                "win_hit_rate_pct": round(b_hits / len(b_dec) * 100.0, 1) if b_dec else None,
                "code_verified": len(b_c_ver),
                "code_hits": b_c_hits,
                "code_hit_rate_pct": round(b_c_hits / len(b_c_ver) * 100.0, 1) if b_c_ver else None,
                "picks": bp_sorted,
            }
        )

    return {
        "summary": {
            "total_batches": len(batches),
            "total_picks": total_picks,
            "pending_picks": len(pending_picks),
            "verified_picks": len(verified_picks),
            "win_hits": win_hits,
            "win_hit_rate_pct": round(win_hits / len(decided_side) * 100.0, 1) if decided_side else None,
            "code_verified": len(code_verified),
            "code_hits": code_hits,
            "code_accuracy_pct": round(code_hits / len(code_verified) * 100.0, 1) if code_verified else None,
        },
        "confidence_tiers": tiers,
        "ab_performance": ab_perf,
        "batches": enriched_batches,
    }


def run_db_correlation_validation() -> Dict[str, Any]:
    settled = _load_decided_patterns()
    return run_historical_ab_validation(settled)
