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

from .ab_engine import (
    classify_side_ab_4col,
    fit_ab_intelligence_context,
    hmm_predict_next_a,
    infer_settled_match_code,
    normalize_ab_code,
    predict_fixture_with_ab_engine,
)
from .database import db_session, query_matches
from .hkjc_zh_cleaner import (
    are_same_hkjc_match,
    choose_canonical_match_row,
    clean_hkjc_league,
    clean_hkjc_pattern_database,
    clean_hkjc_team,
    detect_suspected_zh_typos,
    infer_known_hkjc_league,
    is_corrupted_ocr_team,
    is_dirty_hkjc_league,
    register_learned_team_aliases,
    rows_need_hkjc_cleaning,
    validate_and_clean_hkjc_fields,
)
from .models.analytics import get_fitted_models
from .models.dixon_coles import DixonColesModel, asian_handicap_outcome
from .team_zh import LEAGUE_ZH_TO_CODE, to_en_team, to_zh_team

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


def _date_window_3(match_date: str) -> List[str]:
    from datetime import date as _date, timedelta as _td

    raw = str(match_date or "").strip()[:10]
    try:
        d = _date.fromisoformat(raw)
        return [(d + _td(days=off)).isoformat() for off in (0, -1, 1, -2, 2, -3, 3)]
    except Exception:
        return [raw] if raw else []


def _match_existing_pattern_in_rows(
    cand: Dict[str, Any],
    rows: List[Dict[str, Any]],
) -> Optional[Tuple[Dict[str, Any], str]]:
    """Pure in-memory unified match identity lookup (exact key -> line shift / ±1d midnight / OCR typo)."""
    if not rows:
        return None

    cand_md = str(cand.get("match_date") or "").strip()
    cand_ht = clean_hkjc_team(str(cand.get("home_team") or ""))
    cand_at = clean_hkjc_team(str(cand.get("away_team") or ""))
    cand_hl = normalize_hkjc_line(str(cand.get("home_line") or ""))

    # 1. Exact primary unique key match wins immediately
    for r in rows:
        if (
            str(r.get("match_date") or "").strip() == cand_md
            and clean_hkjc_team(str(r.get("home_team") or "")) == cand_ht
            and clean_hkjc_team(str(r.get("away_team") or "")) == cand_at
            and normalize_hkjc_line(str(r.get("home_line") or "")) == cand_hl
        ):
            return r, "EXACT_DUP"

    # 2. Unified match identity match (line shift / midnight ±1 day / OCR typo)
    reason_rank = {"EXACT_DUP": 4, "LINE_SHIFT": 3, "MIDNIGHT_DRIFT": 2, "OCR_TYPO": 1}
    best_match: Optional[Tuple[Dict[str, Any], str]] = None
    best_score: Tuple[int, int, int] = (-1, -1, -1)
    for r in rows:
        reason = are_same_hkjc_match(cand, r)
        if not reason:
            continue
        is_settled = 1 if str(r.get("result") or "").upper() in ("HOME_WIN", "AWAY_WIN") else 0
        sc = (reason_rank.get(reason, 0), is_settled, int(r.get("id") or 0))
        if sc > best_score:
            best_score = sc
            best_match = (r, reason)
    return best_match


def _find_existing_pattern_record(
    conn: Any,
    cand: Dict[str, Any],
) -> Optional[Tuple[Dict[str, Any], str]]:
    """
    Find an existing `hkjc_pattern_records` row matching the SAME football fixture
    (covering exact match, handicap line shift 變盤, ±1 day midnight drift, and 1-char OCR typos).
    Returns (existing_row_dict, reason) or None.
    """
    dates = _date_window_3(str(cand.get("match_date") or ""))
    if not dates:
        return None
    placeholders = ",".join("?" for _ in dates)
    rows = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM hkjc_pattern_records WHERE match_date IN ({placeholders}) ORDER BY id DESC",
            dates,
        ).fetchall()
    ]
    return _match_existing_pattern_in_rows(cand, rows)


def _sanitize_kickoff_time(raw: Optional[str]) -> Optional[str]:
    """Validate & normalize HH:MM kickoff time strictly within 00:00..23:59 (rejects OCR garbage like 60:52)."""
    s = str(raw or "").strip()
    if not s:
        return None
    m = re.fullmatch(r"(\d{1,2}):(\d{2})", s)
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    if 0 <= hh <= 23 and 0 <= mm <= 59:
        return f"{hh:02d}:{mm:02d}"
    return None


def _compute_pending_midnight_date_fixes(recs: List[Dict[str, Any]]) -> Dict[int, str]:
    """
    Detect PENDING matches within the SAME screenshot (`source_image`) whose kickoff time jumped backwards
    by >90 mins on the exact same `match_date` (e.g. 23:30 -> 00:00 or 22:00 -> 10:00 due to missed mid-page
    date banner) and compute their corrected +1 day ISO match_date.
    """
    from datetime import datetime as _dt, timedelta as _td

    by_img: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in recs:
        src = str(r.get("source_image") or "").strip()
        if src and src != "upcoming_ask":
            by_img[src].append(r)

    fixes: Dict[int, str] = {}
    for _src, items in by_img.items():
        if len(items) < 2:
            continue
        items_sorted = sorted(items, key=lambda x: int(x.get("id") or 0))
        rolled_days = 0
        prev_raw_date = str(items_sorted[0].get("match_date") or "").strip()[:10]
        ko0 = _sanitize_kickoff_time(items_sorted[0].get("kickoff_time"))
        prev_min: Optional[int] = (int(ko0[:2]) * 60 + int(ko0[3:])) if ko0 else None

        for rec in items_sorted[1:]:
            cur_raw_date = str(rec.get("match_date") or "").strip()[:10]
            ko = _sanitize_kickoff_time(rec.get("kickoff_time"))
            cur_min: Optional[int] = (int(ko[:2]) * 60 + int(ko[3:])) if ko else None

            if cur_raw_date != prev_raw_date:
                rolled_days = 0
                prev_raw_date = cur_raw_date
            elif prev_min is not None and cur_min is not None and cur_min < prev_min - 90:
                rolled_days += 1

            if rolled_days > 0 and str(rec.get("result") or "").upper() == "PENDING" and cur_raw_date:
                try:
                    new_d = (_dt.strptime(cur_raw_date, "%Y-%m-%d") + _td(days=rolled_days)).strftime("%Y-%m-%d")
                    if new_d != cur_raw_date:
                        fixes[int(rec["id"])] = new_d
                except Exception:
                    pass

            if cur_min is not None:
                prev_min = cur_min
    return fixes


def _merge_best_match_meta(
    existing: Dict[str, Any],
    incoming: Dict[str, Any],
) -> Dict[str, Any]:
    """Combine existing & incoming metadata, always keeping cleaner team names, real league, valid kickoff_time, and midnight-safe date."""
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz

    ex_ko = _sanitize_kickoff_time(existing.get("kickoff_time"))
    in_ko = _sanitize_kickoff_time(incoming.get("kickoff_time"))
    best_ko = in_ko or ex_ko

    ex_md = str(existing.get("match_date") or "").strip()
    in_md = str(incoming.get("match_date") or "").strip()
    today_hk = _dt.now(_tz(_td(hours=8))).strftime("%Y-%m-%d")
    ex_is_pending = str(existing.get("result") or "").upper() == "PENDING"

    if best_ko and best_ko < "07:00" and ex_md and in_md:
        best_md = max(ex_md, in_md)
    elif ex_is_pending and ex_md and in_md and in_md > ex_md and ex_md <= today_hk:
        # Allow a cleaner re-upload to fix an off-by-1-day wrong past date on a PENDING match
        best_md = in_md
    elif not ex_ko and in_ko and in_md:
        best_md = in_md
    else:
        best_md = ex_md or in_md

    ex_lg = clean_hkjc_league(str(existing.get("league") or ""))
    in_lg = clean_hkjc_league(str(incoming.get("league") or ""))
    if in_lg and in_lg != "未知聯賽":
        best_lg = in_lg
    elif ex_lg and ex_lg != "未知聯賽":
        best_lg = ex_lg
    else:
        best_lg = in_lg or ex_lg or "未知聯賽"

    ex_ht = clean_hkjc_team(str(existing.get("home_team") or ""))
    in_ht = clean_hkjc_team(str(incoming.get("home_team") or ""))
    if ex_ht and not is_corrupted_ocr_team(ex_ht) and is_corrupted_ocr_team(in_ht):
        best_ht = ex_ht
    elif in_ht and not is_corrupted_ocr_team(in_ht):
        best_ht = in_ht
    else:
        best_ht = ex_ht or in_ht

    ex_at = clean_hkjc_team(str(existing.get("away_team") or ""))
    in_at = clean_hkjc_team(str(incoming.get("away_team") or ""))
    if ex_at and not is_corrupted_ocr_team(ex_at) and is_corrupted_ocr_team(in_at):
        best_at = ex_at
    elif in_at and not is_corrupted_ocr_team(in_at):
        best_at = in_at
    else:
        best_at = ex_at or in_at

    return {
        "match_date": best_md,
        "kickoff_time": best_ko,
        "league": best_lg,
        "home_team": best_ht,
        "away_team": best_at,
    }


def _sync_log_metadata_safe(
    conn: Any,
    record_id: int,
    match_date: str,
    kickoff_time: Optional[str],
    league: str,
    home_team: str,
    away_team: str,
) -> None:
    """Sync non-prediction metadata (date/time/league/team names) to the VERIFIED matching log safely without violating UNIQUE."""
    cand = {
        "match_date": match_date,
        "kickoff_time": kickoff_time,
        "league": league,
        "home_team": home_team,
        "away_team": away_team,
    }
    log_ex = _find_existing_prediction_log(conn, cand, record_id)
    if not log_ex:
        return
    sp = f"sp_logmeta_{record_id}"
    try:
        conn.execute(f"SAVEPOINT {sp}")
        conn.execute(
            """
            UPDATE pattern_prediction_logs
            SET record_id = ?, match_date = ?, kickoff_time = COALESCE(NULLIF(?, ''), kickoff_time),
                league = ?, home_team = ?, away_team = ?
            WHERE id = ?
            """,
            (record_id, match_date, kickoff_time or "", league, home_team, away_team, int(log_ex["id"])),
        )
        conn.execute(f"RELEASE SAVEPOINT {sp}")
    except Exception:
        try:
            conn.execute(f"ROLLBACK TO SAVEPOINT {sp}")
            conn.execute(f"RELEASE SAVEPOINT {sp}")
        except Exception:
            pass


def upsert_pattern_records(records: List[Dict[str, Any]]) -> Dict[str, int]:
    inserted = 0
    updated = 0
    skipped = 0

    with db_session() as conn:
        try:
            aliases_raw = _kv_get_json(conn, "learned_team_aliases", {})
            if isinstance(aliases_raw, dict) and aliases_raw:
                register_learned_team_aliases(aliases_raw)
        except Exception:
            pass
        for idx_r, r in enumerate(records):
            sp_name = f"sp_ups_{idx_r}"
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
                if result not in {"HOME_WIN", "AWAY_WIN", "PENDING", "UNMARKED"}:
                    result = "UNMARKED"
                zf = normalize_ab_code(r.get("zheng_fan"))
                kickoff = str(r.get("kickoff_time") or "").strip() or None
                src_img = str(r.get("source_image") or "").strip() or None

                if result == "UNMARKED":
                    skipped += 1
                    continue
                if not match_date or not home_line or not away_line:
                    skipped += 1
                    continue
                cleaned_fields = validate_and_clean_hkjc_fields(league, home_team, away_team)
                if not cleaned_fields:
                    skipped += 1
                    continue
                league, home_team, away_team = cleaned_fields
                if is_corrupted_ocr_team(home_team) or is_corrupted_ocr_team(away_team):
                    skipped += 1
                    continue
                inv_sum = (1.0 / home_odds) + (1.0 / away_odds)
                if not (1.02 <= inv_sum <= 1.16) or home_odds < 1.10 or away_odds < 1.10 or home_odds > 6.50 or away_odds > 6.50:
                    skipped += 1
                    continue

                cand_obj = {
                    "match_date": match_date,
                    "kickoff_time": kickoff,
                    "league": league,
                    "home_team": home_team,
                    "away_team": away_team,
                    "home_line": home_line,
                    "home_odds": home_odds,
                    "away_line": away_line,
                    "away_odds": away_odds,
                }

                conn.execute(f"SAVEPOINT {sp_name}")
                try:
                    found = _find_existing_pattern_record(conn, cand_obj)
                    if found:
                        ex, _reason = found
                        prev_res = str(ex.get("result") or "").upper()
                        # Never downgrade an already-settled match back to PENDING
                        final_res = prev_res if (prev_res in ("HOME_WIN", "AWAY_WIN") and result == "PENDING") else result
                        meta = _merge_best_match_meta(ex, cand_obj)
                        conn.execute(
                            """
                            UPDATE hkjc_pattern_records
                            SET match_date = ?, league = ?, kickoff_time = ?,
                                home_team = ?, away_team = ?,
                                home_line = ?, home_odds = ?, away_line = ?, away_odds = ?,
                                result = ?, zheng_fan = COALESCE(?, zheng_fan),
                                source_image = COALESCE(?, source_image)
                            WHERE id = ?
                            """,
                            (
                                meta["match_date"],
                                meta["league"],
                                meta["kickoff_time"],
                                meta["home_team"],
                                meta["away_team"],
                                home_line,
                                home_odds,
                                away_line,
                                away_odds,
                                final_res,
                                zf,
                                src_img,
                                ex["id"],
                            ),
                        )
                        _sync_log_metadata_safe(
                            conn,
                            int(ex["id"]),
                            meta["match_date"],
                            meta["kickoff_time"],
                            meta["league"],
                            meta["home_team"],
                            meta["away_team"],
                        )
                        if final_res in ("HOME_WIN", "AWAY_WIN"):
                            upd_row = conn.execute(
                                "SELECT * FROM hkjc_pattern_records WHERE id = ?",
                                (ex["id"],),
                            ).fetchone()
                            if upd_row:
                                upd_d = dict(upd_row)
                                upd_d["zheng_fan"] = normalize_ab_code(upd_d.get("zheng_fan"))
                                _sync_prediction_log_settlement(
                                    conn,
                                    upd_d,
                                    was_pending=(prev_res == "PENDING"),
                                    prior_ctx=None,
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
                    conn.execute(f"RELEASE SAVEPOINT {sp_name}")
                except Exception:
                    try:
                        conn.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                        conn.execute(f"RELEASE SAVEPOINT {sp_name}")
                    except Exception:
                        pass
                    skipped += 1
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
    # Strictly decided matches only (exclude draw/push '-')
    sql = "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN')"
    params: List[Any] = []
    if league_filter and league_filter != "ALL":
        sql += " AND league = ?"
        params.append(clean_hkjc_league(league_filter))
    norm_zf_filter = normalize_ab_code(zheng_fan_filter) if (zheng_fan_filter and zheng_fan_filter != "ALL") else None
    if norm_zf_filter == "A":
        sql += " AND zheng_fan IN ('A', '正')"
    elif norm_zf_filter == "B":
        sql += " AND zheng_fan IN ('B', '反')"
    sql += " ORDER BY match_date DESC, id DESC"

    with db_session() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
        all_league_rows = conn.execute(
            "SELECT league, COUNT(*) AS cnt FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') GROUP BY league ORDER BY league ASC"
        ).fetchall()
        pending_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM hkjc_pattern_records
                WHERE result = 'PENDING'
                ORDER BY match_date ASC,
                         CASE WHEN kickoff_time IS NULL OR kickoff_time = '' THEN '99:99' ELSE kickoff_time END ASC,
                         id ASC
                LIMIT 200
                """
            ).fetchall()
        ]
        # Self-healing one-time auto-cleanup: 0 extra queries once DB is clean (<1ms in-memory check)
        if (
            rows_need_hkjc_cleaning(rows)
            or rows_need_hkjc_cleaning(pending_rows)
            or any(is_dirty_hkjc_league(r["league"]) for r in all_league_rows)
        ):
            clean_hkjc_pattern_database(conn)
            rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
            all_league_rows = conn.execute(
                "SELECT league, COUNT(*) AS cnt FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') GROUP BY league ORDER BY league ASC"
            ).fetchall()
            pending_rows = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT * FROM hkjc_pattern_records
                    WHERE result = 'PENDING'
                    ORDER BY match_date ASC,
                             CASE WHEN kickoff_time IS NULL OR kickoff_time = '' THEN '99:99' ELSE kickoff_time END ASC,
                             id ASC
                    LIMIT 200
                    """
                ).fetchall()
            ]
        # Reuse full decided rows for live pending suggestions (only query full set if a filter narrowed `rows`)
        all_decided_for_pending = (
            rows
            if (not params)
            else [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
                ).fetchall()
            ]
        ) if pending_rows else []
        all_leagues = [str(r["league"]) for r in all_league_rows]
        available_league_counts = {str(r["league"]): int(r["cnt"]) for r in all_league_rows}
        total_raw_matches = sum(available_league_counts.values())
        total_images = conn.execute(
            "SELECT COUNT(DISTINCT source_image) FROM hkjc_pattern_records WHERE source_image IS NOT NULL AND result IN ('HOME_WIN', 'AWAY_WIN')"
        ).fetchone()[0]

    for r in rows:
        r["zheng_fan"] = normalize_ab_code(r.get("zheng_fan"))
    for pr in pending_rows:
        pr["zheng_fan"] = normalize_ab_code(pr.get("zheng_fan"))

    # Enrich every pending match with live 0.00 pure-HKJC recommendation + Raw Data evidence!
    if pending_rows:
        pending_ctx = fit_ab_intelligence_context(all_decided_for_pending)
        for pr in pending_rows:
            try:
                fx_norm = {
                    "match_date": pr.get("match_date") or "",
                    "kickoff_time": pr.get("kickoff_time"),
                    "league": pr.get("league") or "",
                    "home_team": pr.get("home_team") or "",
                    "away_team": pr.get("away_team") or "",
                    "home_line": normalize_hkjc_line(str(pr.get("home_line") or "")),
                    "away_line": normalize_hkjc_line(str(pr.get("away_line") or "")),
                    "home_odds": float(pr.get("home_odds") or 1.9),
                    "away_odds": float(pr.get("away_odds") or 1.9),
                }
                pred = predict_fixture_with_ab_engine(fx_norm, pending_ctx, include_league_model=False)
                dos = pred["direct_odds_summary"]
                pr["suggestion"] = {
                    "home_prob_pct": pred["home_prob_pct"],
                    "away_prob_pct": pred["away_prob_pct"],
                    "win_prob_pct": pred["win_prob_pct"],
                    "recommendation": pred["recommendation"],
                    "rec_label": pred["rec_label"],
                    "confidence_tier": pred["confidence_tier"],
                    "is_golden_pair": dos["is_golden_pair"],
                    "is_same_dir_golden": dos["is_same_dir_golden"],
                    "is_super_golden": dos["is_super_golden"],
                    "unique_match_count": pred["raw_evidence"]["unique_match_count"],
                    "is_sparse_sample": pred["raw_evidence"]["is_sparse_sample"],
                    "pair_ab_nature": pred.get("pair_ab_nature"),
                    "pair_ab_nature_label": pred.get("pair_ab_nature_label"),
                    "loop_tiers": pred.get("loop_tiers"),
                    "league_cycle_state": pred.get("league_cycle_state"),
                    "ab_conditional": pred.get("ab_conditional"),
                    "league_polarity_signal": pred.get("league_polarity_signal"),
                    "raw_evidence": pred["raw_evidence"],
                    "strict_dir_view": pred.get("strict_dir_view"),
                    "ai_hmm_view": pred.get("ai_hmm_view"),
                }
            except Exception:
                pr["suggestion"] = None

    by_line: Dict[str, Dict[str, Dict[str, Any]]] = defaultdict(dict)
    by_league_side: Dict[str, Dict[str, Dict[str, Dict[str, Dict[str, Any]]]]] = defaultdict(
        lambda: {"HOME": defaultdict(dict), "AWAY": defaultdict(dict)}
    )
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
        if zf == "A":
            league_summary[lg]["zheng"] += 1
        elif zf == "B":
            league_summary[lg]["fan"] += 1
        if res == "HOME_WIN":
            league_summary[lg]["home_win"] += 1
            zf_summary[zf]["home_win"] += 1
        elif res == "AWAY_WIN":
            league_summary[lg]["away_win"] += 1
            zf_summary[zf]["away_win"] += 1
        zf_summary[zf]["matches"] += 1

        sides_to_process: List[Tuple[str, str, float, str, str, str]] = []
        if side_filter in ("ALL", "HOME"):
            h_out = "PASS" if res == "HOME_WIN" else "FAIL"
            sides_to_process.append(("主", r["home_line"], float(r["home_odds"]), h_out, r["home_team"], r["away_team"]))
        if side_filter in ("ALL", "AWAY"):
            a_out = "PASS" if res == "AWAY_WIN" else "FAIL"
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
                "id": int(r["id"]),
                "result": res,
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
                if zf == "A":
                    cell["zheng_pass"] += 1
                elif zf == "B":
                    cell["fan_pass"] += 1
            else:
                cell["fail_count"] += 1
                cell["fail_leagues"][lg] += 1
                cell["fail_matches"].append(match_item)
                line_totals[line_str]["fail"] += 1
                if zf == "A":
                    cell["zheng_fail"] += 1
                elif zf == "B":
                    cell["fan_fail"] += 1

            if zf == "A":
                line_totals[line_str]["zheng"] += 1
            elif zf == "B":
                line_totals[line_str]["fan"] += 1

            side_key = "HOME" if side_zh == "主" else "AWAY"
            lg_bucket = by_league_side[lg][side_key][line_str]
            if odds_key not in lg_bucket:
                lg_bucket[odds_key] = {
                    "odds": round(odds_val, 2),
                    "odds_str": odds_key,
                    "pass_count": 0,
                    "fail_count": 0,
                    "push_count": 0,
                    "zheng_pass": 0,
                    "zheng_fail": 0,
                    "fan_pass": 0,
                    "fan_fail": 0,
                    "pass_matches": [],
                    "fail_matches": [],
                    "push_matches": [],
                }
            lcell = lg_bucket[odds_key]
            if outcome == "PASS":
                lcell["pass_count"] += 1
                lcell["pass_matches"].append(match_item)
                if zf == "A":
                    lcell["zheng_pass"] += 1
                elif zf == "B":
                    lcell["fan_pass"] += 1
            else:
                lcell["fail_count"] += 1
                lcell["fail_matches"].append(match_item)
                if zf == "A":
                    lcell["zheng_fail"] += 1
                elif zf == "B":
                    lcell["fan_fail"] += 1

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

    # Build hierarchical League -> Home/Away -> Handicap Line -> Exact Odds breakdown
    def _build_side_lines(side_dict: Dict[str, Dict[str, Dict[str, Any]]]) -> List[Dict[str, Any]]:
        out_lines: List[Dict[str, Any]] = []
        ordered_lns = sorted(side_dict.keys(), key=lambda x: (LINE_RANK.get(x, 999), x))
        for ln in ordered_lns:
            entries = []
            l_pass = l_fail = l_push = 0
            for ok in sorted(side_dict[ln].keys(), key=lambda x: float(x)):
                c = side_dict[ln][ok]
                tot = c["pass_count"] + c["fail_count"] + c["push_count"]
                if tot < min_count:
                    continue
                dec = c["pass_count"] + c["fail_count"]
                pr = round(c["pass_count"] / dec * 100.0, 1) if dec > 0 else 0.0
                l_pass += c["pass_count"]
                l_fail += c["fail_count"]
                l_push += c["push_count"]
                entries.append(
                    {
                        "odds": c["odds"],
                        "odds_str": c["odds_str"],
                        "pass_count": c["pass_count"],
                        "fail_count": c["fail_count"],
                        "push_count": c["push_count"],
                        "total_count": tot,
                        "pass_rate_pct": pr,
                        "zheng_pass": c["zheng_pass"],
                        "zheng_fail": c["zheng_fail"],
                        "fan_pass": c["fan_pass"],
                        "fan_fail": c["fan_fail"],
                        "pass_matches": c["pass_matches"],
                        "fail_matches": c["fail_matches"],
                        "push_matches": c["push_matches"],
                    }
                )
            if entries:
                ldec = l_pass + l_fail
                out_lines.append(
                    {
                        "line": ln,
                        "pass_total": l_pass,
                        "fail_total": l_fail,
                        "push_total": l_push,
                        "pass_rate_pct": round(l_pass / ldec * 100.0, 1) if ldec > 0 else 0.0,
                        "entries": entries,
                    }
                )
        return out_lines

    league_breakdowns: List[Dict[str, Any]] = []
    for lg_item in leagues_out:
        lg_name = lg_item["league"]
        home_lines = _build_side_lines(by_league_side[lg_name]["HOME"])
        away_lines = _build_side_lines(by_league_side[lg_name]["AWAY"])
        if home_lines or away_lines:
            league_breakdowns.append(
                {
                    "league": lg_name,
                    "matches": lg_item["matches"],
                    "home_win": lg_item["home_win"],
                    "away_win": lg_item["away_win"],
                    "push": lg_item["push"],
                    "zheng": lg_item["zheng"],
                    "fan": lg_item["fan"],
                    "home_lines": home_lines,
                    "away_lines": away_lines,
                }
            )

    unlabeled_rows = [r for r in rows if r.get("zheng_fan") not in ("A", "B")]

    return {
        "summary": {
            "total_matches": total_raw_matches,
            "filtered_matches": len(rows),
            "pending_count": len(pending_rows),
            "unlabeled_count": len(unlabeled_rows),
            "total_images": total_images,
            "leagues_count": len(all_leagues),
            "unique_line_odds": flat_combinations,
        },
        "available_leagues": all_leagues,
        "available_league_counts": available_league_counts,
        "available_lines": sorted_lines,
        "zheng_fan_summary": zf_out,
        "league_summary": leagues_out,
        "league_breakdowns": league_breakdowns,
        "line_groups": line_groups,
        "pending_records": pending_rows,
        "unlabeled_records": unlabeled_rows[:500],
        "raw_records": rows[:300],
    }


def lookup_line_odds(
    line: str,
    odds: float,
    league: Optional[str] = None,
    side: str = "ALL",
    code: Optional[str] = None,
    opp_odds: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Zero-tolerance (0.00 error) exact historical verification for opening handicap line @ exact odds.
    Strictly excludes draw/push (-) and forbids fuzzy ±0.03 matching.
    """
    norm_line = normalize_hkjc_line(line)
    target_odds_str = f"{round(float(odds), 2):.2f}"
    opp_odds_str = f"{round(float(opp_odds), 2):.2f}" if (opp_odds is not None and opp_odds > 1.0) else None
    norm_code = normalize_ab_code(code) if (code and code != "ALL") else None

    sql = "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN')"
    params: List[Any] = []
    if league and league != "ALL":
        sql += " AND league = ?"
        params.append(clean_hkjc_league(league))
    if norm_code == "A":
        sql += " AND zheng_fan IN ('A', '正')"
    elif norm_code == "B":
        sql += " AND zheng_fan IN ('B', '反')"
    sql += " ORDER BY match_date DESC, id DESC"

    with db_session() as conn:
        rows = [dict(r) for r in conn.execute(sql, params).fetchall()]

    pass_matches: List[Dict[str, Any]] = []
    fail_matches: List[Dict[str, Any]] = []
    pass_leagues: Dict[str, int] = defaultdict(int)
    fail_leagues: Dict[str, int] = defaultdict(int)
    a_pass = a_fail = b_pass = b_fail = 0

    for r in rows:
        res = r["result"]
        ab = normalize_ab_code(r.get("zheng_fan"))
        hl, ho_s = str(r["home_line"]), f"{round(float(r['home_odds']), 2):.2f}"
        al, ao_s = str(r["away_line"]), f"{round(float(r['away_odds']), 2):.2f}"

        candidates = []
        if side in ("ALL", "HOME"):
            candidates.append(("主", hl, ho_s, ao_s, res == "HOME_WIN", r["home_team"], r["away_team"]))
        if side in ("ALL", "AWAY"):
            candidates.append(("客", al, ao_s, ho_s, res == "AWAY_WIN", r["away_team"], r["home_team"]))

        for s_zh, ln_s, od_s, other_od_s, won, tm, opp in candidates:
            if ln_s != norm_line or od_s != target_odds_str:
                continue
            if opp_odds_str is not None and other_od_s != opp_odds_str:
                continue
            item = {
                "id": int(r["id"]),
                "result": res,
                "date": r["match_date"],
                "league": r["league"],
                "side": s_zh,
                "team": tm,
                "opponent": opp,
                "opp_odds": other_od_s,
                "zheng_fan": ab,
            }
            if won:
                pass_matches.append(item)
                pass_leagues[r["league"]] += 1
                if ab == "A":
                    a_pass += 1
                elif ab == "B":
                    b_pass += 1
            else:
                fail_matches.append(item)
                fail_leagues[r["league"]] += 1
                if ab == "A":
                    a_fail += 1
                elif ab == "B":
                    b_fail += 1

    total = len(pass_matches) + len(fail_matches)
    exact_obj = None
    if total > 0:
        exact_obj = {
            "line": norm_line,
            "odds": round(float(odds), 2),
            "odds_str": target_odds_str,
            "opp_odds_str": opp_odds_str,
            "pass_count": len(pass_matches),
            "fail_count": len(fail_matches),
            "total_count": total,
            "pass_rate_pct": round(len(pass_matches) / total * 100.0, 1),
            "zheng_pass": a_pass,
            "zheng_fail": a_fail,
            "fan_pass": b_pass,
            "fan_fail": b_fail,
            "code_a_rate_pct": round(a_pass / (a_pass + a_fail) * 100.0, 1) if (a_pass + a_fail) > 0 else None,
            "code_b_rate_pct": round(b_pass / (b_pass + b_fail) * 100.0, 1) if (b_pass + b_fail) > 0 else None,
            "pass_leagues": sorted(
                [{"league": k, "count": v} for k, v in pass_leagues.items()],
                key=lambda x: x["count"],
                reverse=True,
            ),
            "fail_leagues": sorted(
                [{"league": k, "count": v} for k, v in fail_leagues.items()],
                key=lambda x: x["count"],
                reverse=True,
            ),
            "pass_matches": pass_matches,
            "fail_matches": fail_matches,
        }

    return {
        "query": {
            "line": norm_line,
            "odds": round(float(odds), 2),
            "odds_str": target_odds_str,
            "opp_odds_str": opp_odds_str,
            "league": clean_hkjc_league(league) if (league and league != "ALL") else "ALL",
            "side": side,
            "code": norm_code or "ALL",
            "tolerance": 0.0,
        },
        "exact": exact_obj,
    }


def export_pattern_matrix_csv() -> str:
    data = compute_pattern_matrix(min_count=1)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "讓球盤口",
            "精確賠率",
            "剔(勝出)次數",
            "剔-聯賽及球隊明細",
            "冇剔(未過)次數",
            "冇剔-聯賽及球隊明細",
            "總出現次數",
            "勝率%",
            "代碼A(勝/負)",
            "代碼B(勝/負)",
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
            writer.writerow(
                [
                    e["line"],
                    e["odds_str"],
                    e["pass_count"],
                    p_lg,
                    e["fail_count"],
                    f_lg,
                    e["pass_count"] + e["fail_count"],
                    f"{e['pass_rate_pct']}%",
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
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            resp = await client.post(url, headers={"x-goog-api-key": key}, json=payload)
            if resp.status_code == 200:
                data = resp.json()
                cands = data.get("candidates") or []
                parts = (cands[0].get("content") or {}).get("parts") or [] if cands else []
                text = str(parts[0].get("text", "[]")) if parts else "[]"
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
        rec_row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        if not rec_row:
            raise ValueError("Record not found")
        rec_d = dict(rec_row)
        conn.execute("DELETE FROM hkjc_pattern_records WHERE id = ?", (record_id,))
        # Safely remove ONLY verified matching prediction log(s) (never touches unrelated stale record_ids!)
        for _ in range(5):
            log_m = _find_existing_prediction_log(conn, rec_d, record_id)
            if not log_m:
                break
            conn.execute("DELETE FROM pattern_prediction_logs WHERE id = ?", (int(log_m["id"]),))


def settle_pattern_record(
    record_id: int,
    result: str,
    zheng_fan: Optional[str] = None,
) -> Dict[str, Any]:
    res = result.strip().upper()
    if res not in {"HOME_WIN", "AWAY_WIN", "PENDING"}:
        raise ValueError("Invalid result status (only HOME_WIN / AWAY_WIN / PENDING)")
    clear_zf = zheng_fan is not None and zheng_fan.strip().upper() in {"", "CLEAR", "NONE"}
    zf = normalize_ab_code(zheng_fan) if not clear_zf else None
    cycle_feedback: Optional[Dict[str, Any]] = None

    with db_session() as conn:
        existing_row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        if not existing_row:
            raise ValueError("Record not found")
        existing = dict(existing_row)
        existing_zf = normalize_ab_code(existing.get("zheng_fan"))

        # Step 3 Closed-Loop Auto-Classification:
        # When settling HOME_WIN / AWAY_WIN without manual A/B, automatically infer A/B & detect league switch!
        if res in ("HOME_WIN", "AWAY_WIN") and not clear_zf:
            prior_rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') AND id != ? ORDER BY match_date ASC, id ASC",
                    (record_id,),
                ).fetchall()
            ]
            ctx = fit_ab_intelligence_context(prior_rows)
            lg = str(existing.get("league", "")).strip()
            lg_state = ctx.get("league_cycle_states", {}).get(lg)
            prev_lg_code = lg_state["current_code"] if lg_state else None

            if zf is None and existing_zf is None:
                cycle_feedback = infer_settled_match_code(existing, res, ctx, prev_league_code=prev_lg_code)
                if cycle_feedback.get("auto_save_to_db") and cycle_feedback.get("inferred_code") in ("A", "B"):
                    zf = cycle_feedback["inferred_code"]
            else:
                final_manual = zf or existing_zf
                if final_manual in ("A", "B"):
                    if prev_lg_code in ("A", "B"):
                        switched = final_manual != prev_lg_code
                        cycle_feedback = {
                            "inferred_code": final_manual,
                            "method": "MANUAL",
                            "cycle_status": "SWITCHED" if switched else "STAY",
                            "league": lg,
                            "prev_league_code": prev_lg_code,
                            "new_league_code": final_manual,
                            "message": (
                                f"🔄 已標記 {final_manual} 盤：{lg} 由 {prev_lg_code} 盤轉為 {final_manual} 盤"
                                if switched
                                else f"✅ 已標記 {final_manual} 盤：{lg} 繼續維持 {final_manual} 盤"
                            ),
                        }
                    else:
                        cycle_feedback = {
                            "inferred_code": final_manual,
                            "method": "MANUAL",
                            "cycle_status": "INIT",
                            "league": lg,
                            "prev_league_code": None,
                            "new_league_code": final_manual,
                            "message": f"📌 已入庫 {final_manual} 盤（{lg} 目前狀態：{final_manual} 盤）",
                        }

        if clear_zf:
            conn.execute(
                "UPDATE hkjc_pattern_records SET result = ?, zheng_fan = NULL WHERE id = ?",
                (res, record_id),
            )
        else:
            conn.execute(
                "UPDATE hkjc_pattern_records SET result = ?, zheng_fan = COALESCE(?, zheng_fan) WHERE id = ?",
                (res, zf, record_id),
            )
        row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        settled_dict = dict(row)
        settled_dict["zheng_fan"] = normalize_ab_code(settled_dict.get("zheng_fan"))
        # Auto-grade frozen pre-match prediction log (if one exists or was just settled from PENDING!)
        _sync_prediction_log_settlement(
            conn,
            settled_dict,
            was_pending=(str(existing.get("result") or "").upper() == "PENDING"),
            prior_ctx=ctx if res in ("HOME_WIN", "AWAY_WIN") and not clear_zf else None,
        )

    d = settled_dict
    if cycle_feedback:
        d["cycle_feedback"] = cycle_feedback
    return d


def list_pattern_records(
    search: Optional[str] = None,
    league: Optional[str] = None,
    code: Optional[str] = None,
    result_filter: Optional[str] = None,
    line: Optional[str] = None,
    odds: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    sort_by: str = "date_desc",
    page: int = 1,
    page_size: int = 50,
) -> Dict[str, Any]:
    """
    Full filterable & paginated match data manager API for `hkjc_pattern_records`.
    Excludes PUSH/draw records per product rule. Works identically on SQLite & PostgreSQL.
    """
    with db_session() as conn:
        all_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN', 'PENDING') ORDER BY match_date DESC, id DESC"
            ).fetchall()
        ]

    league_counts: Dict[str, int] = defaultdict(int)
    lines_set: set[str] = set()
    decided_pair_counts: Dict[Tuple[Tuple[str, str], Tuple[str, str]], int] = defaultdict(int)

    def _canon_pair_k(hl: str, ho: float, al: str, ao: float) -> Tuple[Tuple[str, str], Tuple[str, str]]:
        s1 = (hl.strip(), f"{round(float(ho), 2):.2f}")
        s2 = (al.strip(), f"{round(float(ao), 2):.2f}")
        return (s1, s2) if s1 <= s2 else (s2, s1)

    for r in all_rows:
        r["zheng_fan"] = normalize_ab_code(r.get("zheng_fan"))
        lg_s = str(r.get("league") or "").strip()
        if lg_s:
            league_counts[lg_s] += 1
        hl_s = str(r.get("home_line") or "").strip()
        al_s = str(r.get("away_line") or "").strip()
        if hl_s:
            lines_set.add(hl_s)
        if al_s:
            lines_set.add(al_s)
        if r.get("result") in ("HOME_WIN", "AWAY_WIN"):
            pk = _canon_pair_k(hl_s, float(r.get("home_odds") or 0.0), al_s, float(r.get("away_odds") or 0.0))
            decided_pair_counts[pk] += 1

    kw = (search or "").strip().lower()
    lg_flt = clean_hkjc_league(league) if (league and league != "ALL") else None
    code_flt = (code or "ALL").strip().upper()
    res_flt = (result_filter or "ALL").strip().upper()
    line_flt = normalize_hkjc_line(line) if (line and line != "ALL") else None
    odds_flt = (odds or "").strip()
    if odds_flt:
        try:
            odds_flt = f"{round(float(odds_flt), 2):.2f}"
        except ValueError:
            pass
    d_from = (date_from or "").strip()
    d_to = (date_to or "").strip()

    filtered: List[Dict[str, Any]] = []
    sum_hw = sum_aw = sum_pend = sum_a = sum_b = sum_un = 0

    for r in all_rows:
        lg_s = str(r.get("league") or "")
        if lg_flt and lg_s != lg_flt:
            continue

        zf = r.get("zheng_fan")
        if code_flt == "A" and zf != "A":
            continue
        elif code_flt == "B" and zf != "B":
            continue
        elif code_flt == "UNLABELED" and zf in ("A", "B"):
            continue

        res = str(r.get("result") or "")
        if res_flt == "DECIDED" and res not in ("HOME_WIN", "AWAY_WIN"):
            continue
        elif res_flt in ("HOME_WIN", "AWAY_WIN", "PENDING") and res != res_flt:
            continue

        hl_s = str(r.get("home_line") or "")
        al_s = str(r.get("away_line") or "")
        if line_flt and hl_s != line_flt and al_s != line_flt:
            continue

        ho_s = f"{round(float(r.get('home_odds') or 0.0), 2):.2f}"
        ao_s = f"{round(float(r.get('away_odds') or 0.0), 2):.2f}"
        if odds_flt and odds_flt not in ho_s and odds_flt not in ao_s:
            continue

        md = str(r.get("match_date") or "")
        if d_from and md < d_from:
            continue
        if d_to and md > d_to:
            continue

        if kw:
            hay = f"{r.get('id','')} {md} {lg_s} {r.get('home_team','')} {r.get('away_team','')} {hl_s}@{ho_s} {al_s}@{ao_s}".lower()
            if kw not in hay:
                continue

        filtered.append(r)
        if res == "HOME_WIN":
            sum_hw += 1
        elif res == "AWAY_WIN":
            sum_aw += 1
        elif res == "PENDING":
            sum_pend += 1
        if zf == "A":
            sum_a += 1
        elif zf == "B":
            sum_b += 1
        else:
            sum_un += 1

    if sort_by == "date_asc":
        filtered.sort(key=lambda x: (str(x.get("match_date") or ""), str(x.get("kickoff_time") or ""), int(x.get("id") or 0)))
    elif sort_by == "league":
        filtered.sort(key=lambda x: (str(x.get("league") or ""), str(x.get("match_date") or "")), reverse=False)
    elif sort_by == "odds_desc":
        filtered.sort(key=lambda x: max(float(x.get("home_odds") or 0.0), float(x.get("away_odds") or 0.0)), reverse=True)
    else:
        filtered.sort(key=lambda x: (str(x.get("match_date") or ""), str(x.get("kickoff_time") or ""), int(x.get("id") or 0)), reverse=True)

    p_size = max(10, min(200, int(page_size or 50)))
    filtered_total = len(filtered)
    total_pages = max(1, (filtered_total + p_size - 1) // p_size)
    cur_page = max(1, min(int(page or 1), total_pages))
    start = (cur_page - 1) * p_size
    page_items = []
    for item in filtered[start : start + p_size]:
        pk = _canon_pair_k(
            str(item.get("home_line") or ""),
            float(item.get("home_odds") or 0.0),
            str(item.get("away_line") or ""),
            float(item.get("away_odds") or 0.0),
        )
        tot_same = decided_pair_counts.get(pk, 0)
        self_in = 1 if item.get("result") in ("HOME_WIN", "AWAY_WIN") else 0
        page_items.append({**item, "same_pair_count": max(0, tot_same - self_in)})

    available_leagues = sorted(league_counts.keys(), key=lambda x: (-league_counts[x], x))
    available_lines = sorted(lines_set, key=lambda x: (LINE_RANK.get(x, 999), x))

    return {
        "total": len(all_rows),
        "filtered_total": filtered_total,
        "page": cur_page,
        "page_size": p_size,
        "total_pages": total_pages,
        "summary": {
            "home_win": sum_hw,
            "away_win": sum_aw,
            "pending": sum_pend,
            "code_a": sum_a,
            "code_b": sum_b,
            "unlabeled": sum_un,
        },
        "available_leagues": available_leagues,
        "available_league_counts": dict(league_counts),
        "available_lines": available_lines,
        "records": page_items,
    }


def create_pattern_record(data: Dict[str, Any]) -> Dict[str, Any]:
    match_date = str(data.get("match_date") or "").strip()
    kickoff = str(data.get("kickoff_time") or "").strip() or None
    league = clean_hkjc_league(str(data.get("league") or "").strip())
    home_team = str(data.get("home_team") or "").strip()
    away_team = str(data.get("away_team") or "").strip()
    home_line = normalize_hkjc_line(str(data.get("home_line") or ""))
    away_line = normalize_hkjc_line(str(data.get("away_line") or ""))
    home_odds = round(float(data.get("home_odds") or 0.0), 2)
    away_odds = round(float(data.get("away_odds") or 0.0), 2)
    res = str(data.get("result") or "PENDING").strip().upper()
    if res not in {"HOME_WIN", "AWAY_WIN", "PENDING"}:
        raise ValueError("賽果只接受 HOME_WIN / AWAY_WIN / PENDING")
    zf = normalize_ab_code(data.get("zheng_fan"))

    if not match_date or not league or not home_team or not away_team:
        raise ValueError("請填齊日期、聯賽、主隊及客隊名稱")
    if not home_line or not away_line:
        raise ValueError("請填寫有效主客讓球盤口（例如 0/-0.5 同 0/+0.5）")
    if home_odds < 1.10 or away_odds < 1.10 or home_odds > 6.50 or away_odds > 6.50:
        raise ValueError("賠率數值超出合理範圍（1.10 ~ 6.50）")

    with db_session() as conn:
        cand_obj = {
            "match_date": match_date,
            "kickoff_time": kickoff,
            "league": league,
            "home_team": clean_hkjc_team(home_team),
            "away_team": clean_hkjc_team(away_team),
            "home_line": home_line,
            "home_odds": home_odds,
            "away_line": away_line,
            "away_odds": away_odds,
        }
        dup = _find_existing_pattern_record(conn, cand_obj)
        if dup:
            ex_d, _ = dup
            raise ValueError(
                f"資料庫已有相同賽事紀錄（ID #{ex_d['id']}：{ex_d['match_date']} {ex_d['home_team']} vs {ex_d['away_team']} [{ex_d['home_line']}]），請直接編輯原紀錄以免重複"
            )
        cur = conn.execute(
            """
            INSERT INTO hkjc_pattern_records (
                source_image, match_date, kickoff_time, league,
                home_team, away_team, home_line, home_odds,
                away_line, away_odds, result, zheng_fan
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "manual_entry",
                match_date,
                kickoff,
                league,
                clean_hkjc_team(home_team),
                clean_hkjc_team(away_team),
                home_line,
                home_odds,
                away_line,
                away_odds,
                res,
                zf,
            ),
        )
        new_id = int(cur.lastrowid)
        row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (new_id,)).fetchone()
    d = dict(row)
    d["zheng_fan"] = normalize_ab_code(d.get("zheng_fan"))
    return d


def update_pattern_record(record_id: int, data: Dict[str, Any]) -> Dict[str, Any]:
    with db_session() as conn:
        existing_row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        if not existing_row:
            raise ValueError("搵唔到呢筆賽事紀錄")
        ex = dict(existing_row)

        match_date = str(data.get("match_date") if data.get("match_date") is not None else ex["match_date"]).strip()
        kickoff_raw = data.get("kickoff_time") if "kickoff_time" in data else ex.get("kickoff_time")
        kickoff = str(kickoff_raw or "").strip() or None
        league = clean_hkjc_league(str(data.get("league") if data.get("league") is not None else ex["league"]).strip())
        home_team = str(data.get("home_team") if data.get("home_team") is not None else ex["home_team"]).strip()
        away_team = str(data.get("away_team") if data.get("away_team") is not None else ex["away_team"]).strip()
        home_line = normalize_hkjc_line(str(data.get("home_line") if data.get("home_line") is not None else ex["home_line"]))
        away_line = normalize_hkjc_line(str(data.get("away_line") if data.get("away_line") is not None else ex["away_line"]))
        home_odds = round(float(data.get("home_odds") if data.get("home_odds") is not None else ex["home_odds"]), 2)
        away_odds = round(float(data.get("away_odds") if data.get("away_odds") is not None else ex["away_odds"]), 2)
        res = str(data.get("result") if data.get("result") is not None else ex["result"]).strip().upper()
        if res not in {"HOME_WIN", "AWAY_WIN", "PENDING"}:
            raise ValueError("賽果只接受 HOME_WIN / AWAY_WIN / PENDING")

        if "zheng_fan" in data:
            raw_zf = data.get("zheng_fan")
            if raw_zf is None or str(raw_zf).strip().upper() in {"", "CLEAR", "NONE"}:
                zf = None
            else:
                zf = normalize_ab_code(str(raw_zf))
        else:
            zf = normalize_ab_code(ex.get("zheng_fan"))

        if not match_date or not league or not home_team or not away_team or not home_line or not away_line:
            raise ValueError("日期、聯賽、隊名及讓球盤口不可留空")
        if home_odds < 1.10 or away_odds < 1.10 or home_odds > 6.50 or away_odds > 6.50:
            raise ValueError("賠率數值超出合理範圍（1.10 ~ 6.50）")

        conn.execute(
            """
            UPDATE hkjc_pattern_records
            SET match_date = ?, kickoff_time = ?, league = ?,
                home_team = ?, away_team = ?,
                home_line = ?, home_odds = ?, away_line = ?, away_odds = ?,
                result = ?, zheng_fan = ?
            WHERE id = ?
            """,
            (
                match_date,
                kickoff,
                league,
                home_team,
                away_team,
                home_line,
                home_odds,
                away_line,
                away_odds,
                res,
                zf,
                record_id,
            ),
        )
        _sync_log_metadata_safe(
            conn,
            record_id,
            match_date,
            kickoff,
            league,
            home_team,
            away_team,
        )
        row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        upd_dict = dict(row)
        upd_dict["zheng_fan"] = normalize_ab_code(upd_dict.get("zheng_fan"))
        _sync_prediction_log_settlement(
            conn,
            upd_dict,
            was_pending=(str(ex.get("result") or "").upper() == "PENDING"),
            prior_ctx=None,
        )
    return upd_dict


def batch_update_pattern_records(ids: List[int], action: str) -> Dict[str, Any]:
    clean_ids = [int(i) for i in ids if int(i) > 0]
    if not clean_ids:
        raise ValueError("請先勾選最少 1 場賽事")
    act = str(action or "").strip().upper()
    if act not in {"SET_A", "SET_B", "CLEAR_CODE", "DELETE"}:
        raise ValueError("不支援的批量操作")

    placeholders = ",".join("?" for _ in clean_ids)
    with db_session() as conn:
        if act == "SET_A":
            cur = conn.execute(f"UPDATE hkjc_pattern_records SET zheng_fan = 'A' WHERE id IN ({placeholders})", clean_ids)
        elif act == "SET_B":
            cur = conn.execute(f"UPDATE hkjc_pattern_records SET zheng_fan = 'B' WHERE id IN ({placeholders})", clean_ids)
        elif act == "CLEAR_CODE":
            cur = conn.execute(f"UPDATE hkjc_pattern_records SET zheng_fan = NULL WHERE id IN ({placeholders})", clean_ids)
        else:
            del_rows = [
                dict(r)
                for r in conn.execute(
                    f"SELECT * FROM hkjc_pattern_records WHERE id IN ({placeholders})",
                    clean_ids,
                ).fetchall()
            ]
            cur = conn.execute(f"DELETE FROM hkjc_pattern_records WHERE id IN ({placeholders})", clean_ids)
            for dr in del_rows:
                for _ in range(5):
                    log_m = _find_existing_prediction_log(conn, dr, int(dr["id"]))
                    if not log_m:
                        break
                    conn.execute("DELETE FROM pattern_prediction_logs WHERE id = ?", (int(log_m["id"]),))
        affected = int(cur.rowcount or 0)
    return {"action": act, "affected": affected}


def get_pattern_record_compare(
    record_id: int,
    before_only: bool = False,
) -> Dict[str, Any]:
    """
    Compare a specific match record against all OTHER settled matches with the exact same
    opening handicap line & odds (0.00 error, both mirrored double-sided pairs and single-side).
    Strictly excludes `record_id` itself; optionally restricts to matches strictly prior in date.
    """
    with db_session() as conn:
        target_row = conn.execute("SELECT * FROM hkjc_pattern_records WHERE id = ?", (record_id,)).fetchone()
        if not target_row:
            raise ValueError("搵唔到呢筆賽事紀錄")
        target = dict(target_row)
        target["zheng_fan"] = normalize_ab_code(target.get("zheng_fan"))

        other_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') AND id != ? ORDER BY match_date ASC, id ASC",
                (record_id,),
            ).fetchall()
        ]

    target_date = str(target.get("match_date") or "")
    if before_only and target_date:
        other_rows = [
            r
            for r in other_rows
            if str(r.get("match_date") or "") < target_date
            or (str(r.get("match_date") or "") == target_date and int(r.get("id") or 0) < int(record_id))
        ]

    ctx = fit_ab_intelligence_context(other_rows)
    fx_norm = {
        "match_date": target_date,
        "kickoff_time": target.get("kickoff_time"),
        "league": str(target.get("league") or ""),
        "home_team": str(target.get("home_team") or ""),
        "away_team": str(target.get("away_team") or ""),
        "home_line": normalize_hkjc_line(str(target.get("home_line") or "")),
        "away_line": normalize_hkjc_line(str(target.get("away_line") or "")),
        "home_odds": float(target.get("home_odds") or 1.9),
        "away_odds": float(target.get("away_odds") or 1.9),
    }
    pred = predict_fixture_with_ab_engine(fx_norm, ctx, include_league_model=False)

    return {
        "record": target,
        "before_only": bool(before_only),
        "compared_pool_size": len(other_rows),
        "home_prob_pct": pred["home_prob_pct"],
        "away_prob_pct": pred["away_prob_pct"],
        "recommendation": pred["recommendation"],
        "rec_label": pred["rec_label"],
        "pair_ab_nature": pred.get("pair_ab_nature"),
        "pair_ab_nature_label": pred.get("pair_ab_nature_label"),
        "ab_conditional": pred.get("ab_conditional"),
        "loop_tiers": pred.get("loop_tiers"),
        "league_cycle_state": pred.get("league_cycle_state"),
        "raw_evidence": pred.get("raw_evidence"),
        "strict_dir_view": pred.get("strict_dir_view"),
        "ai_hmm_view": pred.get("ai_hmm_view"),
    }


def export_full_backup_json() -> Dict[str, Any]:
    """
    Non-blocking read-only snapshot of all user tables (PostgreSQL MVCC / SQLite WAL safe).
    Never locks writers and never interferes with live editing or running predictions.
    """
    from datetime import datetime, timezone
    from .database import is_postgres

    user_tables = (
        "hkjc_pattern_records",
        "pattern_prediction_logs",
        "simulation_batches",
        "simulation_picks",
        "hkjc_fixtures",
        "hkjc_odds_snapshots",
        "saved_bets",
        "live_bet_tickets",
        "live_bet_legs",
    )
    tables_out: Dict[str, List[Dict[str, Any]]] = {}
    counts: Dict[str, int] = {}

    with db_session() as conn:
        for idx_t, tbl in enumerate(user_tables):
            sp = f"sp_exp_{idx_t}"
            try:
                conn.execute(f"SAVEPOINT {sp}")
                rows = [dict(r) for r in conn.execute(f"SELECT * FROM {tbl} ORDER BY id ASC").fetchall()]
                conn.execute(f"RELEASE SAVEPOINT {sp}")
            except Exception:
                try:
                    conn.execute(f"ROLLBACK TO SAVEPOINT {sp}")
                    conn.execute(f"RELEASE SAVEPOINT {sp}")
                except Exception:
                    pass
                rows = []
            # Ensure JSON-safe serialization (timestamps / Decimals)
            clean_rows: List[Dict[str, Any]] = []
            for row in rows:
                clean_rows.append(
                    {
                        k: (v if isinstance(v, (str, int, float, bool)) or v is None else str(v))
                        for k, v in row.items()
                    }
                )
            tables_out[tbl] = clean_rows
            counts[tbl] = len(clean_rows)

    return {
        "version": "pitchquant_backup_v1",
        "backed_up_at": datetime.now(timezone.utc).isoformat(),
        "db_engine": "postgresql" if is_postgres() else "sqlite",
        "counts": counts,
        "tables": tables_out,
    }


def restore_full_backup_json(payload: Dict[str, Any], mode: str = "merge") -> Dict[str, Any]:
    """
    Safely restore `hkjc_pattern_records` from a PitchQuant backup JSON snapshot.
    - mode='merge' (default): restores deleted records & updates matching records without deleting newer entries.
    - mode='replace': atomically replaces `hkjc_pattern_records` with the exact backup snapshot.
    """
    tables = payload.get("tables") if isinstance(payload, dict) else None
    if not isinstance(tables, dict) or not isinstance(tables.get("hkjc_pattern_records"), list):
        raise ValueError("備份檔格式不正確（找不到 hkjc_pattern_records 資料表）")

    raw_recs = tables["hkjc_pattern_records"]
    if not raw_recs:
        raise ValueError("備份檔內沒有賽事紀錄")

    m = str(mode or "merge").strip().lower()
    if m not in {"merge", "replace"}:
        raise ValueError("還原模式只接受 merge 或 replace")

    inserted = 0
    updated = 0
    skipped = 0

    logs_restored = 0
    with db_session() as conn:
        if m == "replace":
            conn.execute("DELETE FROM hkjc_pattern_records")

        for idx_r, r in enumerate(raw_recs):
            sp = f"sp_rst_{idx_r}"
            try:
                match_date = str(r.get("match_date") or "").strip()
                league = str(r.get("league") or "").strip()
                home_team = str(r.get("home_team") or "").strip()
                away_team = str(r.get("away_team") or "").strip()
                home_line = normalize_hkjc_line(str(r.get("home_line") or ""))
                away_line = normalize_hkjc_line(str(r.get("away_line") or ""))
                home_odds = round(float(r["home_odds"]), 2)
                away_odds = round(float(r["away_odds"]), 2)
                res = str(r.get("result") or "PENDING").strip().upper()
                if res not in {"HOME_WIN", "AWAY_WIN", "PENDING", "PUSH"}:
                    skipped += 1
                    continue
                zf = normalize_ab_code(r.get("zheng_fan"))
                kickoff = str(r.get("kickoff_time") or "").strip() or None
                src_img = str(r.get("source_image") or "").strip() or None
                if not match_date or not league or not home_team or not away_team or not home_line or not away_line:
                    skipped += 1
                    continue

                conn.execute(f"SAVEPOINT {sp}")
                try:
                    cand_rst = {
                        "match_date": match_date,
                        "kickoff_time": kickoff,
                        "league": league,
                        "home_team": home_team,
                        "away_team": away_team,
                        "home_line": home_line,
                        "home_odds": home_odds,
                        "away_line": away_line,
                        "away_odds": away_odds,
                    }
                    found_rst = _find_existing_pattern_record(conn, cand_rst) if m == "merge" else None
                    ex = found_rst[0] if found_rst else None
                    if not ex:
                        ex_row = conn.execute(
                            """
                            SELECT * FROM hkjc_pattern_records
                            WHERE match_date = ? AND home_team = ? AND away_team = ? AND home_line = ?
                            """,
                            (match_date, home_team, away_team, home_line),
                        ).fetchone()
                        ex = dict(ex_row) if ex_row else None

                    if ex:
                        prev_res = str(ex.get("result") or "").upper()
                        final_res = prev_res if (prev_res in ("HOME_WIN", "AWAY_WIN") and res == "PENDING") else res
                        meta = _merge_best_match_meta(ex, cand_rst)
                        conn.execute(
                            """
                            UPDATE hkjc_pattern_records
                            SET match_date = ?, league = ?, kickoff_time = ?,
                                home_team = ?, away_team = ?,
                                home_line = ?, home_odds = ?,
                                away_line = ?, away_odds = ?, result = ?,
                                zheng_fan = COALESCE(?, zheng_fan), source_image = COALESCE(?, source_image)
                            WHERE id = ?
                            """,
                            (
                                meta["match_date"],
                                meta["league"],
                                meta["kickoff_time"],
                                meta["home_team"],
                                meta["away_team"],
                                home_line,
                                home_odds,
                                away_line,
                                away_odds,
                                final_res,
                                zf,
                                src_img,
                                ex["id"],
                            ),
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
                                res,
                                zf,
                            ),
                        )
                        inserted += 1
                    conn.execute(f"RELEASE SAVEPOINT {sp}")
                except Exception:
                    try:
                        conn.execute(f"ROLLBACK TO SAVEPOINT {sp}")
                        conn.execute(f"RELEASE SAVEPOINT {sp}")
                    except Exception:
                        pass
                    skipped += 1
            except Exception:
                skipped += 1

        # Also restore pattern_prediction_logs if included in backup (prevents losing live scoreboard!)
        raw_logs = tables.get("pattern_prediction_logs")
        if isinstance(raw_logs, list) and raw_logs:
            if m == "replace":
                conn.execute("DELETE FROM pattern_prediction_logs")
            for idx_l, lg_r in enumerate(raw_logs):
                sp_l = f"sp_rlog_{idx_l}"
                try:
                    md_l = str(lg_r.get("match_date") or "").strip()
                    ht_l = str(lg_r.get("home_team") or "").strip()
                    at_l = str(lg_r.get("away_team") or "").strip()
                    hl_l = normalize_hkjc_line(str(lg_r.get("home_line") or ""))
                    if not md_l or not ht_l or not at_l or not hl_l:
                        continue
                    conn.execute(f"SAVEPOINT {sp_l}")
                    try:
                        cand_l = {
                            "match_date": md_l,
                            "kickoff_time": lg_r.get("kickoff_time"),
                            "league": str(lg_r.get("league") or ""),
                            "home_team": ht_l,
                            "away_team": at_l,
                            "home_line": hl_l,
                            "home_odds": round(float(lg_r.get("home_odds") or 1.9), 2),
                            "away_odds": round(float(lg_r.get("away_odds") or 1.9), 2),
                        }
                        # Relink record_id to matching hkjc_pattern_records row if present
                        rec_found = _find_existing_pattern_record(conn, cand_l)
                        linked_rid = int(rec_found[0]["id"]) if rec_found else None
                        ex_l = _find_existing_prediction_log(conn, cand_l, linked_rid)
                        if not ex_l:
                            conn.execute(
                                """
                                INSERT INTO pattern_prediction_logs (
                                    record_id, match_date, kickoff_time, league,
                                    home_team, away_team, home_line, home_odds,
                                    away_line, away_odds,
                                    pred_side, pred_team, pred_source, pred_label, pred_win_prob,
                                    cycle_code, direct_side, direct_win_prob, is_golden_pair,
                                    actual_result, actual_code, is_hit, pnl, settled_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                """,
                                (
                                    linked_rid,
                                    md_l,
                                    lg_r.get("kickoff_time"),
                                    str(lg_r.get("league") or ""),
                                    ht_l,
                                    at_l,
                                    hl_l,
                                    round(float(lg_r.get("home_odds") or 1.9), 2),
                                    normalize_hkjc_line(str(lg_r.get("away_line") or "")),
                                    round(float(lg_r.get("away_odds") or 1.9), 2),
                                    str(lg_r.get("pred_side") or "NEUTRAL"),
                                    lg_r.get("pred_team"),
                                    str(lg_r.get("pred_source") or "NEUTRAL"),
                                    lg_r.get("pred_label"),
                                    float(lg_r.get("pred_win_prob") or 50.0),
                                    normalize_ab_code(lg_r.get("cycle_code")),
                                    str(lg_r.get("direct_side") or "NEUTRAL"),
                                    float(lg_r.get("direct_win_prob") or 50.0),
                                    int(lg_r.get("is_golden_pair") or 0),
                                    str(lg_r.get("actual_result") or "PENDING"),
                                    normalize_ab_code(lg_r.get("actual_code")),
                                    lg_r.get("is_hit"),
                                    lg_r.get("pnl"),
                                    lg_r.get("settled_at"),
                                ),
                            )
                            logs_restored += 1
                        conn.execute(f"RELEASE SAVEPOINT {sp_l}")
                    except Exception:
                        try:
                            conn.execute(f"ROLLBACK TO SAVEPOINT {sp_l}")
                            conn.execute(f"RELEASE SAVEPOINT {sp_l}")
                        except Exception:
                            pass
                except Exception:
                    pass

    return {
        "mode": m,
        "total_in_backup": len(raw_recs),
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "logs_restored": logs_restored,
    }


def _extract_primary_prediction(pred: Dict[str, Any]) -> Dict[str, Any]:
    """
    Capture the exact default pre-match prediction shown to the user (Auto-Cycle first, then Dual-Core/Direct).
    """
    cs = pred.get("league_cycle_state")
    cy = cs.get("current_code") if isinstance(cs, dict) else None
    dos = pred.get("direct_odds_summary") or {}
    lps = pred.get("league_polarity_signal") or {}
    ab_cond = pred.get("ab_conditional") or {}
    lt_map = pred.get("loop_tiers") or {}

    pred_side = "NEUTRAL"
    pred_source = "NEUTRAL"
    pred_label = "觀望"
    pred_win_prob = float(pred.get("win_prob_pct") or 50.0)

    if cy in ("A", "B"):
        lt = lt_map.get(cy) or {}
        cond = ab_cond.get(cy) or {}
        if lt.get("tier") in ("P1", "P2", "UNIVERSAL") and lt.get("side") in ("HOME", "AWAY"):
            pred_side = lt["side"]
            pred_source = f"CYCLE_{lt['tier']}"
            pred_label = f"🔄 循環 {cy} · {lt.get('tier_label', '')}"
            pred_win_prob = float(cond.get("home_prob_pct", 50.0) if pred_side == "HOME" else cond.get("away_prob_pct", 50.0))
        elif cond.get("recommendation") in ("HOME", "AWAY"):
            pred_side = cond["recommendation"]
            pred_source = "CYCLE_COND"
            pred_label = f"🔄 循環 {cy} 盤配對"
            pred_win_prob = float(max(cond.get("home_prob_pct", 50.0), cond.get("away_prob_pct", 50.0)))
        else:
            pred_side = "NEUTRAL"
            pred_source = "NEUTRAL"
            pred_label = f"🔄 循環 {cy} · 觀望"
            pred_win_prob = float(max(cond.get("home_prob_pct", 50.0), cond.get("away_prob_pct", 50.0)))
    else:
        if dos.get("is_golden_pair") and pred.get("recommendation") in ("HOME", "AWAY"):
            pred_side = pred["recommendation"]
            pred_source = "GOLDEN"
            pred_label = "★ 黃金配對"
            pred_win_prob = float(pred.get("win_prob_pct") or 50.0)
        elif lps.get("triggered") and lps.get("side") in ("HOME", "AWAY"):
            pred_side = lps["side"]
            pred_source = "RESONANCE"
            pred_label = "⚡ 聯賽×極性共振"
            pred_win_prob = float(lps.get("cond_win_prob_pct") or pred.get("win_prob_pct") or 50.0)
        elif pred.get("recommendation") in ("HOME", "AWAY"):
            pred_side = pred["recommendation"]
            pred_source = "DIRECT"
            pred_label = "🎯 直球盤口"
            pred_win_prob = float(pred.get("win_prob_pct") or 50.0)
        else:
            pred_side = "NEUTRAL"
            pred_source = "NEUTRAL"
            pred_label = "觀望"
            pred_win_prob = float(pred.get("win_prob_pct") or 50.0)

    pred_team = (
        pred.get("home_team")
        if pred_side == "HOME"
        else (pred.get("away_team") if pred_side == "AWAY" else None)
    )
    return {
        "pred_side": pred_side,
        "pred_team": pred_team,
        "pred_source": pred_source,
        "pred_label": pred_label,
        "pred_win_prob": round(pred_win_prob, 1),
        "cycle_code": cy if cy in ("A", "B") else None,
        "direct_side": pred.get("recommendation") or "NEUTRAL",
        "direct_win_prob": round(float(pred.get("win_prob_pct") or 50.0), 1),
        "is_golden_pair": 1 if dos.get("is_golden_pair") else 0,
    }


def _find_existing_prediction_log(
    conn: Any,
    cand: Dict[str, Any],
    record_id: Optional[int] = None,
) -> Optional[Dict[str, Any]]:
    """
    Find an existing prediction log by VERIFIED record_id FIRST (guarding against stale post-restore record_ids!),
    then by unified match identity (±1 day, ignoring line shift / 1-char typo).
    """
    if record_id:
        by_rid = conn.execute(
            "SELECT * FROM pattern_prediction_logs WHERE record_id = ? ORDER BY id ASC LIMIT 1",
            (record_id,),
        ).fetchone()
        if by_rid:
            d_rid = dict(by_rid)
            if are_same_hkjc_match(cand, d_rid):
                return d_rid

    dates = _date_window_3(str(cand.get("match_date") or ""))
    if not dates:
        return None
    placeholders = ",".join("?" for _ in dates)
    rows = [
        dict(r)
        for r in conn.execute(
            f"SELECT * FROM pattern_prediction_logs WHERE match_date IN ({placeholders}) ORDER BY id ASC",
            dates,
        ).fetchall()
    ]
    for r in rows:
        if are_same_hkjc_match(cand, r):
            return r
    return None


def _record_frozen_prediction(conn: Any, item: Dict[str, Any], record_id: Optional[int]) -> None:
    """
    Freeze pre-match system prediction ONCE per match (never overwrites original pick after kickoff,
    and NEVER inserts a duplicate log for the same record_id, shifted line, ±1 day, or fixed team name!).
    """
    ex = _find_existing_prediction_log(conn, item, record_id)
    if ex:
        if record_id and ex.get("record_id") != record_id:
            conn.execute("UPDATE pattern_prediction_logs SET record_id = ? WHERE id = ?", (record_id, ex["id"]))
        if item.get("kickoff_time") and not str(ex.get("kickoff_time") or "").strip():
            conn.execute(
                "UPDATE pattern_prediction_logs SET kickoff_time = ? WHERE id = ?",
                (item["kickoff_time"], ex["id"]),
            )
        return

    snap = _extract_primary_prediction(item)
    conn.execute(
        """
        INSERT INTO pattern_prediction_logs (
            record_id, match_date, kickoff_time, league,
            home_team, away_team, home_line, home_odds,
            away_line, away_odds,
            pred_side, pred_team, pred_source, pred_label, pred_win_prob,
            cycle_code, direct_side, direct_win_prob, is_golden_pair,
            actual_result
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
        """,
        (
            record_id,
            item["match_date"],
            item.get("kickoff_time"),
            item["league"],
            item["home_team"],
            item["away_team"],
            item["home_line"],
            round(float(item["home_odds"]), 2),
            item["away_line"],
            round(float(item["away_odds"]), 2),
            snap["pred_side"],
            snap["pred_team"],
            snap["pred_source"],
            snap["pred_label"],
            snap["pred_win_prob"],
            snap["cycle_code"],
            snap["direct_side"],
            snap["direct_win_prob"],
            snap["is_golden_pair"],
        ),
    )


def _sync_prediction_log_settlement(
    conn: Any,
    rec: Dict[str, Any],
    was_pending: bool = False,
    prior_ctx: Optional[Dict[str, Any]] = None,
) -> None:
    """
    Automatically grade the frozen pre-match prediction when the user submits the final result.
    If an existing PENDING match had no log yet (uploaded before this feature), snapshots it
    strictly using prior settled records right before grading.
    """
    from datetime import datetime, timezone

    rid = int(rec["id"])
    log = _find_existing_prediction_log(conn, rec, rid)

    res = str(rec.get("result") or "PENDING").strip().upper()

    if not log and was_pending and res in ("HOME_WIN", "AWAY_WIN"):
        try:
            ctx_use = prior_ctx
            if ctx_use is None:
                prior_rows = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') AND id != ? ORDER BY match_date ASC, id ASC",
                        (rid,),
                    ).fetchall()
                ]
                ctx_use = fit_ab_intelligence_context(prior_rows)
            fx_norm = {
                "match_date": str(rec.get("match_date") or ""),
                "kickoff_time": rec.get("kickoff_time"),
                "league": str(rec.get("league") or ""),
                "home_team": str(rec.get("home_team") or ""),
                "away_team": str(rec.get("away_team") or ""),
                "home_line": normalize_hkjc_line(str(rec.get("home_line") or "")),
                "away_line": normalize_hkjc_line(str(rec.get("away_line") or "")),
                "home_odds": float(rec.get("home_odds") or 1.9),
                "away_odds": float(rec.get("away_odds") or 1.9),
            }
            pred = predict_fixture_with_ab_engine(fx_norm, ctx_use, include_league_model=False)
            _record_frozen_prediction(conn, pred, rid)
            log = _find_existing_prediction_log(conn, rec, rid)
        except Exception:
            log = None

    if not log:
        return

    ac = normalize_ab_code(rec.get("zheng_fan"))
    if res in ("HOME_WIN", "AWAY_WIN"):
        win_side = "HOME" if res == "HOME_WIN" else "AWAY"
        ps = str(log.get("pred_side") or "NEUTRAL")
        if ps in ("HOME", "AWAY"):
            is_hit = 1 if ps == win_side else 0
            used_odds = float(log["home_odds"]) if ps == "HOME" else float(log["away_odds"])
            pnl = round(used_odds - 1.0, 2) if is_hit == 1 else -1.0
        else:
            is_hit = None
            pnl = None
        settled_ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            """
            UPDATE pattern_prediction_logs
            SET record_id = ?, actual_result = ?, actual_code = ?,
                is_hit = ?, pnl = ?, settled_at = ?
            WHERE id = ?
            """,
            (rid, res, ac, is_hit, pnl, settled_ts, log["id"]),
        )
    else:
        conn.execute(
            """
            UPDATE pattern_prediction_logs
            SET record_id = ?, actual_result = 'PENDING', actual_code = ?,
                is_hit = NULL, pnl = NULL, settled_at = NULL
            WHERE id = ?
            """,
            (rid, ac, log["id"]),
        )


def get_prediction_scoreboard(
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    league: Optional[str] = None,
    source: Optional[str] = None,
    view_mode: str = "unified",
    exclude_away_fav: bool = False,
) -> Dict[str, Any]:
    """
    Daily & cumulative live scoreboard comparing frozen pre-match system picks vs final results.
    Default `view_mode='unified'` unifies into S-tier (Trifecta ≤2.00) + A-tier (AI ≤2.00) + PASS.
    Also preserves `unified_s`, `unified_a`, `trifecta`, `ai_hmm`, `strict_dir`, and `legacy` modes.
    """
    vm = str(view_mode or "unified").strip().lower()
    if vm not in ("unified", "unified_s", "unified_a", "legacy", "strict_dir", "ai_hmm", "trifecta"):
        vm = "unified"
    is_strict_mode = vm == "strict_dir"
    with db_session() as conn:
        all_logs = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM pattern_prediction_logs ORDER BY match_date DESC, COALESCE(kickoff_time, '') DESC, id DESC"
            ).fetchall()
        ]
        settled_pattern_rows = (
            [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
                ).fetchall()
            ]
            if all_logs
            else []
        )

    full_ctx_sb = fit_ab_intelligence_context(settled_pattern_rows) if settled_pattern_rows else {}
    cycle_states: Dict[str, Any] = full_ctx_sb.get("league_cycle_states", {}) if full_ctx_sb else {}
    ai_cfg_sb = full_ctx_sb.get("ai_self_learn", {}) if full_ctx_sb else {}
    sb_global_stay = float(ai_cfg_sb.get("global_stay_pct", 65.0)) / 100.0
    sb_w_strict = float(ai_cfg_sb.get("w_strict", 0.60))

    # Zero-leakage chronological sweep: compute Strict Home/Away (0.00), AI HMM & 3-Way Trifecta for every log row!
    if all_logs:
        logs_asc = sorted(all_logs, key=lambda x: (str(x.get("match_date") or ""), int(x.get("id") or 0)))
        pair_dir_b: Dict[Tuple[str, str, str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        side_dir_b: Dict[Tuple[str, str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        side_all_b: Dict[Tuple[str, str], Dict[str, List[int]]] = defaultdict(
            lambda: {"A": [0, 0], "B": [0, 0]}
        )
        lg_latest_b: Dict[str, str] = {}
        lg_seq_b: Dict[str, List[str]] = defaultdict(list)
        p_idx = 0
        n_settled = len(settled_pattern_rows)

        for r in logs_asc:
            md = str(r.get("match_date") or "")
            while p_idx < n_settled and str(settled_pattern_rows[p_idx].get("match_date") or "") < md:
                sr = settled_pattern_rows[p_idx]
                p_idx += 1
                sab = normalize_ab_code(sr.get("zheng_fan"))
                if sab not in ("A", "B"):
                    continue
                slg = str(sr.get("league") or "").strip()
                if slg:
                    lg_latest_b[slg] = sab
                    lg_seq_b[slg].append(sab)
                shl = normalize_hkjc_line(str(sr.get("home_line") or ""))
                sal = normalize_hkjc_line(str(sr.get("away_line") or ""))
                sho = f"{round(float(sr['home_odds']), 2):.2f}"
                sao = f"{round(float(sr['away_odds']), 2):.2f}"
                shw = sr.get("result") == "HOME_WIN"
                pair_dir_b[(shl, sho, sal, sao)][sab][0 if shw else 1] += 1
                side_dir_b[("H", shl, sho)][sab][0 if shw else 1] += 1
                side_dir_b[("A", sal, sao)][sab][1 if shw else 0] += 1
                side_all_b[(shl, sho)][sab][0 if shw else 1] += 1
                side_all_b[(sal, sao)][sab][1 if shw else 0] += 1

            lg_cur_name = str(r.get("league") or "").strip()
            hl = normalize_hkjc_line(str(r.get("home_line") or ""))
            al = normalize_hkjc_line(str(r.get("away_line") or ""))
            ho_s = f"{round(float(r['home_odds']), 2):.2f}"
            ao_s = f"{round(float(r['away_odds']), 2):.2f}"
            cy = normalize_ab_code(r.get("cycle_code")) or lg_latest_b.get(lg_cur_name)
            sd_side = "NEUTRAL"
            sd_tier = "NONE"
            sd_label = "觀望"
            if cy in ("A", "B"):
                opp = "B" if cy == "A" else "A"
                p_cur = pair_dir_b[(hl, ho_s, al, ao_s)][cy]
                p_opp = pair_dir_b[(hl, ho_s, al, ao_s)][opp]
                p_a = pair_dir_b[(hl, ho_s, al, ao_s)]["A"]
                p_b = pair_dir_b[(hl, ho_s, al, ao_s)]["B"]
                hs_a, hs_b = side_dir_b[("H", hl, ho_s)]["A"], side_dir_b[("H", hl, ho_s)]["B"]
                as_a, as_b = side_dir_b[("A", al, ao_s)]["A"], side_dir_b[("A", al, ao_s)]["B"]
                h4 = classify_side_ab_4col(hs_a[0], hs_a[1], hs_b[0], hs_b[1])
                a4 = classify_side_ab_4col(as_a[0], as_a[1], as_b[0], as_b[1])
                pa_tot, pb_tot = p_a[0] + p_a[1], p_b[0] + p_b[1]
                is_univ = False
                if pa_tot >= 2 and pb_tot >= 2:
                    if (p_a[0] / pa_tot >= 0.65 and p_b[0] / pb_tot >= 0.65) or (
                        p_a[0] / pa_tot <= 0.35 and p_b[0] / pb_tot <= 0.35
                    ):
                        is_univ = True
                if is_univ:
                    sd_side = "HOME" if (p_a[0] + p_b[0]) >= (p_a[1] + p_b[1]) else "AWAY"
                    sd_tier = "UNIVERSAL"
                    sd_label = "★ 同向通殺"
                else:
                    ptot = p_cur[0] + p_cur[1]
                    if ptot >= 2 and p_cur[0] / ptot >= 0.75:
                        sd_side, sd_tier, sd_label = "HOME", "P1", f"① 同向{cy}盤配對"
                    elif ptot >= 2 and p_cur[1] / ptot >= 0.75:
                        sd_side, sd_tier, sd_label = "AWAY", "P1", f"① 同向{cy}盤配對"
                    else:
                        hs_c = hs_a if cy == "A" else hs_b
                        as_c = as_a if cy == "A" else as_b
                        ht, at = hs_c[0] + hs_c[1], as_c[0] + as_c[1]
                        h_p1 = ht >= 3 and (hs_c[0] / ht) >= 0.70 and not (ptot >= 2 and p_cur[1] > p_cur[0])
                        a_p1 = at >= 3 and (as_c[0] / at) >= 0.70 and not (ptot >= 2 and p_cur[0] > p_cur[1])
                        if h_p1 and not a_p1:
                            sd_side, sd_tier, sd_label = "HOME", "P1", f"① 同向{cy}盤主單邊"
                        elif a_p1 and not h_p1:
                            sd_side, sd_tier, sd_label = "AWAY", "P1", f"① 同向{cy}盤客單邊"
                        else:
                            hs_o = hs_b if cy == "A" else hs_a
                            as_o = as_b if cy == "A" else as_a
                            hot, aot = hs_o[0] + hs_o[1], as_o[0] + as_o[1]
                            h_p2 = (
                                hot >= 3
                                and (hs_o[1] / hot) >= 0.70
                                and h4["ab_class"] != "COLD"
                                and a4["ab_class"] != "UNIVERSAL"
                                and not (ptot >= 2 and p_cur[1] > p_cur[0])
                            )
                            a_p2 = (
                                aot >= 3
                                and (as_o[1] / aot) >= 0.70
                                and a4["ab_class"] != "COLD"
                                and h4["ab_class"] != "UNIVERSAL"
                                and not (ptot >= 2 and p_cur[0] > p_cur[1])
                            )
                            if h_p2 and not a_p2:
                                sd_side, sd_tier, sd_label = "HOME", "P2", f"② 同向{opp}盤主唔過"
                            elif a_p2 and not h_p2:
                                sd_side, sd_tier, sd_label = "AWAY", "P2", f"② 同向{opp}盤客唔過"

            # Zero-leakage AI Self-Learning HMM benchmark strictly < match_date!
            hmm_p_a, _ = hmm_predict_next_a(lg_seq_b.get(lg_cur_name, []), global_stay=sb_global_stay)
            hmm_p_b = 1.0 - hmm_p_a

            def _inc_cond_hp(code_k: str, strict: bool) -> float:
                if strict:
                    pc = pair_dir_b[(hl, ho_s, al, ao_s)][code_k]
                    hc = side_dir_b[("H", hl, ho_s)][code_k]
                    ac = side_dir_b[("A", al, ao_s)][code_k]
                    eh = 3.0 * pc[0] + 1.0 * max(0, hc[0] - pc[0]) + 1.0 * max(0, ac[1] - pc[0])
                    ea = 3.0 * pc[1] + 1.0 * max(0, hc[1] - pc[1]) + 1.0 * max(0, ac[0] - pc[1])
                else:
                    pd = pair_dir_b[(hl, ho_s, al, ao_s)][code_k]
                    pm = pair_dir_b[(al, ao_s, hl, ho_s)][code_k]
                    phw = pd[0] + pm[1]
                    paw = pd[1] + pm[0]
                    hc = side_all_b[(hl, ho_s)][code_k]
                    ac = side_all_b[(al, ao_s)][code_k]
                    eh = 3.0 * phw + 1.0 * max(0, hc[0] - phw) + 1.0 * max(0, ac[1] - phw)
                    ea = 3.0 * paw + 1.0 * max(0, hc[1] - paw) + 1.0 * max(0, ac[0] - paw)
                return (eh + 2.5) / (eh + ea + 5.0)

            ai_ps = hmm_p_a * _inc_cond_hp("A", True) + hmm_p_b * _inc_cond_hp("B", True)
            ai_pl = hmm_p_a * _inc_cond_hp("A", False) + hmm_p_b * _inc_cond_hp("B", False)
            ai_ph = round(min(94.0, max(6.0, (sb_w_strict * ai_ps + (1.0 - sb_w_strict) * ai_pl) * 100.0)), 1)
            ai_pa = round(100.0 - ai_ph, 1)
            ai_side = "HOME" if ai_ph >= 60.0 else ("AWAY" if ai_pa >= 60.0 else "NEUTRAL")
            ai_prob = ai_ph if ai_side == "HOME" else (ai_pa if ai_side == "AWAY" else max(ai_ph, ai_pa))

            leg_side = str(r.get("pred_side") or "NEUTRAL")
            tri_side = ai_side if (ai_side in ("HOME", "AWAY") and sd_side == ai_side and leg_side == ai_side) else "NEUTRAL"

            ar = str(r.get("actual_result") or "PENDING")

            def _grade(pick_s: str) -> Tuple[Optional[int], Optional[float]]:
                if pick_s not in ("HOME", "AWAY") or ar not in ("HOME_WIN", "AWAY_WIN"):
                    return None, None
                win_s = "HOME" if ar == "HOME_WIN" else "AWAY"
                h_v = 1 if pick_s == win_s else 0
                od_v = float(r["home_odds"]) if pick_s == "HOME" else float(r["away_odds"])
                return h_v, (round(od_v - 1.0, 2) if h_v == 1 else -1.0)

            sd_hit, sd_pnl = _grade(sd_side)
            ai_hit, ai_pnl = _grade(ai_side)
            tri_hit, tri_pnl = _grade(tri_side)

            ai_odds = (
                float(r["home_odds"])
                if ai_side == "HOME"
                else (float(r["away_odds"]) if ai_side == "AWAY" else None)
            )
            ai_line_str = (
                str(r.get("home_line") or "")
                if ai_side == "HOME"
                else (str(r.get("away_line") or "") if ai_side == "AWAY" else "")
            )
            u_high_odds = bool(ai_side in ("HOME", "AWAY") and ai_odds is not None and ai_odds > 2.00 + 1e-6)
            u_away_fav = bool(ai_side == "AWAY" and "-" in ai_line_str)
            u_raw_tier = (
                "S"
                if tri_side in ("HOME", "AWAY")
                else ("A" if ai_side in ("HOME", "AWAY") else "PASS")
            )
            if u_raw_tier in ("S", "A") and not u_high_odds and not (exclude_away_fav and u_away_fav):
                u_tier = u_raw_tier
                u_side = ai_side
            else:
                u_tier = "PASS"
                u_side = "NEUTRAL"
            u_hit, u_pnl = _grade(u_side)

            r["strict_dir_side"] = sd_side
            r["strict_dir_tier"] = sd_tier
            r["strict_dir_label"] = sd_label
            r["strict_dir_hit"] = sd_hit
            r["strict_dir_pnl"] = sd_pnl
            r["ai_hmm_side"] = ai_side
            r["ai_hmm_prob"] = ai_prob
            r["ai_hmm_hit"] = ai_hit
            r["ai_hmm_pnl"] = ai_pnl
            r["trifecta_side"] = tri_side
            r["trifecta_hit"] = tri_hit
            r["trifecta_pnl"] = tri_pnl
            r["unified_tier"] = u_tier
            r["unified_raw_tier"] = u_raw_tier
            r["unified_side"] = u_side
            r["unified_hit"] = u_hit
            r["unified_pnl"] = u_pnl
            r["unified_high_odds_filtered"] = u_high_odds
            r["unified_away_fav_warn"] = u_away_fav

    all_leagues = sorted({str(r["league"]) for r in all_logs if r.get("league")})
    lg_flt = clean_hkjc_league(league) if (league and league != "ALL") else None
    src_flt = (source or "ALL").strip().upper()
    d_from = (date_from or "").strip()
    d_to = (date_to or "").strip()

    def _row_view_fields(row: Dict[str, Any]) -> Tuple[str, str, Optional[int], Optional[float]]:
        if vm == "unified":
            ut = str(row.get("unified_tier") or "PASS")
            us = str(row.get("unified_side") or "NEUTRAL")
            src_u = "S_TIER" if ut == "S" else ("A_TIER" if ut == "A" else "NONE")
            return us, src_u, row.get("unified_hit"), row.get("unified_pnl")
        if vm == "unified_s":
            if str(row.get("unified_tier") or "") == "S":
                return str(row.get("unified_side") or "NEUTRAL"), "S_TIER", row.get("unified_hit"), row.get("unified_pnl")
            return "NEUTRAL", "NONE", None, None
        if vm == "unified_a":
            if str(row.get("unified_tier") or "") == "A":
                return str(row.get("unified_side") or "NEUTRAL"), "A_TIER", row.get("unified_hit"), row.get("unified_pnl")
            return "NEUTRAL", "NONE", None, None
        if vm == "trifecta":
            ts = str(row.get("trifecta_side") or "NEUTRAL")
            return ts, ("TRIFECTA" if ts in ("HOME", "AWAY") else "NONE"), row.get("trifecta_hit"), row.get("trifecta_pnl")
        if vm == "ai_hmm":
            ais = str(row.get("ai_hmm_side") or "NEUTRAL")
            return ais, ("AI_HMM" if ais in ("HOME", "AWAY") else "NONE"), row.get("ai_hmm_hit"), row.get("ai_hmm_pnl")
        if is_strict_mode:
            return str(row.get("strict_dir_side") or "NEUTRAL"), str(row.get("strict_dir_tier") or "NONE"), row.get("strict_dir_hit"), row.get("strict_dir_pnl")
        return str(row.get("pred_side") or "NEUTRAL"), str(row.get("pred_source") or "NEUTRAL"), row.get("is_hit"), row.get("pnl")

    filtered: List[Dict[str, Any]] = []
    league_scope_rows: List[Dict[str, Any]] = []
    for r in all_logs:
        md = str(r.get("match_date") or "")
        if d_from and md < d_from:
            continue
        if d_to and md > d_to:
            continue
        if src_flt != "ALL":
            active_side_flt, active_src_flt, _, _ = _row_view_fields(r)
            if src_flt == "PICKED" and active_side_flt not in ("HOME", "AWAY"):
                continue
            elif src_flt == "S_TIER" and str(r.get("unified_tier") or "") != "S":
                continue
            elif src_flt == "A_TIER" and str(r.get("unified_tier") or "") != "A":
                continue
            elif src_flt == "STRICT_DIR" and r.get("strict_dir_side") not in ("HOME", "AWAY"):
                continue
            elif src_flt == "TRIFECTA" and r.get("trifecta_side") not in ("HOME", "AWAY"):
                continue
            elif src_flt == "CYCLE" and not str(r.get("pred_source") or "").startswith("CYCLE_"):
                continue
            elif src_flt not in ("PICKED", "S_TIER", "A_TIER", "STRICT_DIR", "TRIFECTA", "CYCLE") and active_src_flt != src_flt:
                continue
        league_scope_rows.append(r)
        if lg_flt and str(r.get("league") or "") != lg_flt:
            continue
        filtered.append(r)

    total_submitted = len(filtered)
    total_picked = 0
    total_neutral = 0
    pending_count = 0
    hits = 0
    misses = 0
    total_pnl = 0.0
    direct_hits = 0
    direct_settled = 0
    direct_pnl = 0.0
    strict_dir_picked = 0
    strict_dir_settled = 0
    strict_dir_hits = 0
    strict_dir_pnl = 0.0
    legacy_picked = 0
    legacy_settled = 0
    legacy_hits = 0
    legacy_pnl = 0.0
    ai_hmm_picked = 0
    ai_hmm_settled = 0
    ai_hmm_hits = 0
    ai_hmm_pnl = 0.0
    trifecta_picked = 0
    trifecta_settled = 0
    trifecta_hits = 0
    trifecta_pnl = 0.0
    unified_s_picked = 0
    unified_s_settled = 0
    unified_s_hits = 0
    unified_s_pnl = 0.0
    unified_a_picked = 0
    unified_a_settled = 0
    unified_a_hits = 0
    unified_a_pnl = 0.0

    by_day: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    source_stats: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {"source": "", "picked": 0, "settled": 0, "hits": 0, "misses": 0, "pnl": 0.0}
    )

    SOURCE_LABELS = {
        "S_TIER": "🔥 S 級（首選・1注）",
        "A_TIER": "⭐ A 級（次選・半注）",
        "CYCLE_P1": "🔄 循環 ①優先",
        "CYCLE_P2": "🔄 循環 ②次選",
        "CYCLE_UNIVERSAL": "★ 通殺倍率",
        "CYCLE_COND": "🔄 循環 盤口配對",
        "GOLDEN": "★ 黃金配對",
        "RESONANCE": "⚡ 聯賽×極性共振",
        "DIRECT": "🎯 直球盤口",
        "P1": "🎯 同向 ①優先",
        "P2": "🎯 同向 ②次選反推",
        "UNIVERSAL": "★ 同向通殺",
        "AI_HMM": "🧠 AI自學習 HMM (≥60%)",
        "TRIFECTA": "🔥 三合一鐵膽 (新+舊+AI)",
    }

    for r in filtered:
        md = str(r.get("match_date") or "未知日期")
        by_day[md].append(r)
        ar = str(r.get("actual_result") or "PENDING")

        ps, src_k, row_hit, row_pnl = _row_view_fields(r)

        if ar == "PENDING":
            pending_count += 1
        if ps in ("HOME", "AWAY"):
            total_picked += 1
            st = source_stats[src_k]
            st["source"] = src_k
            st["label"] = SOURCE_LABELS.get(src_k, src_k)
            st["picked"] += 1
            if ar in ("HOME_WIN", "AWAY_WIN"):
                st["settled"] += 1
                if row_hit == 1:
                    hits += 1
                    st["hits"] += 1
                elif row_hit == 0:
                    misses += 1
                    st["misses"] += 1
                p_val = float(row_pnl or 0.0)
                total_pnl += p_val
                st["pnl"] += p_val
        else:
            total_neutral += 1

        # Always compute ALL 4 benchmarks on the exact same matches for instant comparison
        lps = str(r.get("pred_side") or "NEUTRAL")
        if lps in ("HOME", "AWAY"):
            legacy_picked += 1
            if r.get("is_hit") in (0, 1):
                legacy_settled += 1
                if r.get("is_hit") == 1:
                    legacy_hits += 1
                legacy_pnl += float(r.get("pnl") or 0.0)

        sds = str(r.get("strict_dir_side") or "NEUTRAL")
        if sds in ("HOME", "AWAY"):
            strict_dir_picked += 1
            if r.get("strict_dir_hit") in (0, 1):
                strict_dir_settled += 1
                if r.get("strict_dir_hit") == 1:
                    strict_dir_hits += 1
                strict_dir_pnl += float(r.get("strict_dir_pnl") or 0.0)

        ais = str(r.get("ai_hmm_side") or "NEUTRAL")
        if ais in ("HOME", "AWAY"):
            ai_hmm_picked += 1
            if r.get("ai_hmm_hit") in (0, 1):
                ai_hmm_settled += 1
                if r.get("ai_hmm_hit") == 1:
                    ai_hmm_hits += 1
                ai_hmm_pnl += float(r.get("ai_hmm_pnl") or 0.0)

        trs = str(r.get("trifecta_side") or "NEUTRAL")
        if trs in ("HOME", "AWAY"):
            trifecta_picked += 1
            if r.get("trifecta_hit") in (0, 1):
                trifecta_settled += 1
                if r.get("trifecta_hit") == 1:
                    trifecta_hits += 1
                trifecta_pnl += float(r.get("trifecta_pnl") or 0.0)

        ut_row = str(r.get("unified_tier") or "PASS")
        if ut_row == "S":
            unified_s_picked += 1
            if r.get("unified_hit") in (0, 1):
                unified_s_settled += 1
                if r.get("unified_hit") == 1:
                    unified_s_hits += 1
                unified_s_pnl += float(r.get("unified_pnl") or 0.0)
        elif ut_row == "A":
            unified_a_picked += 1
            if r.get("unified_hit") in (0, 1):
                unified_a_settled += 1
                if r.get("unified_hit") == 1:
                    unified_a_hits += 1
                unified_a_pnl += float(r.get("unified_pnl") or 0.0)

        # Parallel direct-odds benchmark on the same submitted matches
        ds = str(r.get("direct_side") or "NEUTRAL")
        if ds in ("HOME", "AWAY") and ar in ("HOME_WIN", "AWAY_WIN"):
            direct_settled += 1
            win_s = "HOME" if ar == "HOME_WIN" else "AWAY"
            if ds == win_s:
                direct_hits += 1
                d_od = float(r["home_odds"]) if ds == "HOME" else float(r["away_odds"])
                direct_pnl += d_od - 1.0
            else:
                direct_pnl -= 1.0

    settled_picked = hits + misses
    hit_rate = round(hits / settled_picked * 100.0, 1) if settled_picked > 0 else None
    roi_pct = round(total_pnl / settled_picked * 100.0, 1) if settled_picked > 0 else None

    daily_rows: List[Dict[str, Any]] = []
    for md in sorted(by_day.keys(), reverse=True):
        items = by_day[md]
        d_sub = len(items)
        d_pick = 0
        d_hits = 0
        d_miss = 0
        d_pnl_sum = 0.0
        for x in items:
            x_ps, _, x_hit, x_pnl = _row_view_fields(x)
            if x_ps in ("HOME", "AWAY"):
                d_pick += 1
            if x_hit == 1:
                d_hits += 1
                d_pnl_sum += float(x_pnl or 0.0)
            elif x_hit == 0:
                d_miss += 1
                d_pnl_sum += float(x_pnl or 0.0)
        d_pnl = round(d_pnl_sum, 2)
        d_neu = d_sub - d_pick
        d_pend = sum(1 for x in items if x.get("actual_result") == "PENDING")
        d_dec = d_hits + d_miss
        daily_rows.append(
            {
                "date": md,
                "submitted": d_sub,
                "picked": d_pick,
                "neutral": d_neu,
                "pending": d_pend,
                "hits": d_hits,
                "misses": d_miss,
                "settled_picked": d_dec,
                "hit_rate_pct": round(d_hits / d_dec * 100.0, 1) if d_dec > 0 else None,
                "pnl": d_pnl,
                "roi_pct": round(d_pnl / d_dec * 100.0, 1) if d_dec > 0 else None,
                "items": items,
            }
        )

    by_source_out = []
    for st in source_stats.values():
        dec = st["settled"]
        by_source_out.append(
            {
                "source": st["source"],
                "label": st.get("label") or st["source"],
                "picked": st["picked"],
                "settled": dec,
                "hits": st["hits"],
                "misses": st["misses"],
                "hit_rate_pct": round(st["hits"] / dec * 100.0, 1) if dec > 0 else None,
                "pnl": round(st["pnl"], 2),
                "roi_pct": round(st["pnl"] / dec * 100.0, 1) if dec > 0 else None,
            }
        )
    by_source_out.sort(key=lambda x: (-x["settled"], -x["picked"]))

    league_stats: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {
            "league": "",
            "submitted": 0,
            "picked": 0,
            "pending": 0,
            "settled": 0,
            "hits": 0,
            "misses": 0,
            "pnl": 0.0,
        }
    )
    for r in league_scope_rows:
        lg_name = str(r.get("league") or "未知聯賽").strip() or "未知聯賽"
        ls = league_stats[lg_name]
        ls["league"] = lg_name
        ls["submitted"] += 1
        ps, _, r_hit, r_pnl = _row_view_fields(r)
        ar = str(r.get("actual_result") or "PENDING")
        if ar == "PENDING":
            ls["pending"] += 1
        if ps in ("HOME", "AWAY"):
            ls["picked"] += 1
            if ar in ("HOME_WIN", "AWAY_WIN"):
                ls["settled"] += 1
                if r_hit == 1:
                    ls["hits"] += 1
                elif r_hit == 0:
                    ls["misses"] += 1
                ls["pnl"] += float(r_pnl or 0.0)

    by_league_out = []
    for ls in league_stats.values():
        dec = ls["settled"]
        pnl_r = round(ls["pnl"], 2)
        cs = cycle_states.get(ls["league"]) or cycle_states.get(clean_hkjc_league(ls["league"]))
        by_league_out.append(
            {
                "league": ls["league"],
                "submitted": ls["submitted"],
                "picked": ls["picked"],
                "pending": ls["pending"],
                "settled": dec,
                "hits": ls["hits"],
                "misses": ls["misses"],
                "hit_rate_pct": round(ls["hits"] / dec * 100.0, 1) if dec > 0 else None,
                "miss_rate_pct": round(ls["misses"] / dec * 100.0, 1) if dec > 0 else None,
                "pnl": pnl_r,
                "roi_pct": round(pnl_r / dec * 100.0, 1) if dec > 0 else None,
                "dominant_code": cs["dominant_code"] if cs else None,
                "dominant_pct": cs["dominant_pct"] if cs else None,
                "stay_rate_pct": cs.get("stay_rate_pct") if cs else None,
                "league_regime_tag": cs.get("league_regime_tag") if cs else None,
                "a_count": cs["a_count"] if cs else 0,
                "b_count": cs["b_count"] if cs else 0,
                "trail_codes_chrono": (cs.get("trail_codes_chrono") or [])[-10:] if cs else [],
                "recent_3_code": cs.get("recent_3_code") if cs else None,
                "recent_3_summary": cs.get("recent_3_summary") if cs else None,
            }
        )
    by_league_out.sort(key=lambda x: (-x["pnl"], -x["hits"], -x["settled"], x["league"]))

    return {
        "view_mode": vm,
        "summary": {
            "total_submitted": total_submitted,
            "total_picked": total_picked,
            "total_neutral": total_neutral,
            "pending_count": pending_count,
            "settled_picked": settled_picked,
            "hits": hits,
            "misses": misses,
            "hit_rate_pct": hit_rate,
            "total_pnl": round(total_pnl, 2),
            "roi_pct": roi_pct,
            "direct_settled": direct_settled,
            "direct_hits": direct_hits,
            "direct_hit_rate_pct": round(direct_hits / direct_settled * 100.0, 1) if direct_settled > 0 else None,
            "direct_pnl": round(direct_pnl, 2),
            "strict_dir_picked": strict_dir_picked,
            "strict_dir_settled": strict_dir_settled,
            "strict_dir_hits": strict_dir_hits,
            "strict_dir_hit_rate_pct": round(strict_dir_hits / strict_dir_settled * 100.0, 1) if strict_dir_settled > 0 else None,
            "strict_dir_pnl": round(strict_dir_pnl, 2),
            "strict_dir_roi_pct": round(strict_dir_pnl / strict_dir_settled * 100.0, 1) if strict_dir_settled > 0 else None,
            "legacy_picked": legacy_picked,
            "legacy_settled": legacy_settled,
            "legacy_hits": legacy_hits,
            "legacy_hit_rate_pct": round(legacy_hits / legacy_settled * 100.0, 1) if legacy_settled > 0 else None,
            "legacy_pnl": round(legacy_pnl, 2),
            "legacy_roi_pct": round(legacy_pnl / legacy_settled * 100.0, 1) if legacy_settled > 0 else None,
            "ai_hmm_picked": ai_hmm_picked,
            "ai_hmm_settled": ai_hmm_settled,
            "ai_hmm_hits": ai_hmm_hits,
            "ai_hmm_hit_rate_pct": round(ai_hmm_hits / ai_hmm_settled * 100.0, 1) if ai_hmm_settled > 0 else None,
            "ai_hmm_pnl": round(ai_hmm_pnl, 2),
            "ai_hmm_roi_pct": round(ai_hmm_pnl / ai_hmm_settled * 100.0, 1) if ai_hmm_settled > 0 else None,
            "trifecta_picked": trifecta_picked,
            "trifecta_settled": trifecta_settled,
            "trifecta_hits": trifecta_hits,
            "trifecta_hit_rate_pct": round(trifecta_hits / trifecta_settled * 100.0, 1) if trifecta_settled > 0 else None,
            "trifecta_pnl": round(trifecta_pnl, 2),
            "trifecta_roi_pct": round(trifecta_pnl / trifecta_settled * 100.0, 1) if trifecta_settled > 0 else None,
            "unified_s_picked": unified_s_picked,
            "unified_s_settled": unified_s_settled,
            "unified_s_hits": unified_s_hits,
            "unified_s_hit_rate_pct": round(unified_s_hits / unified_s_settled * 100.0, 1) if unified_s_settled > 0 else None,
            "unified_s_pnl": round(unified_s_pnl, 2),
            "unified_s_roi_pct": round(unified_s_pnl / unified_s_settled * 100.0, 1) if unified_s_settled > 0 else None,
            "unified_a_picked": unified_a_picked,
            "unified_a_settled": unified_a_settled,
            "unified_a_hits": unified_a_hits,
            "unified_a_hit_rate_pct": round(unified_a_hits / unified_a_settled * 100.0, 1) if unified_a_settled > 0 else None,
            "unified_a_pnl": round(unified_a_pnl, 2),
            "unified_a_roi_pct": round(unified_a_pnl / unified_a_settled * 100.0, 1) if unified_a_settled > 0 else None,
            "unified_all_picked": unified_s_picked + unified_a_picked,
            "unified_all_settled": unified_s_settled + unified_a_settled,
            "unified_all_hits": unified_s_hits + unified_a_hits,
            "unified_all_hit_rate_pct": (
                round((unified_s_hits + unified_a_hits) / (unified_s_settled + unified_a_settled) * 100.0, 1)
                if (unified_s_settled + unified_a_settled) > 0
                else None
            ),
            "unified_all_pnl": round(unified_s_pnl + unified_a_pnl, 2),
            "unified_all_roi_pct": (
                round((unified_s_pnl + unified_a_pnl) / (unified_s_settled + unified_a_settled) * 100.0, 1)
                if (unified_s_settled + unified_a_settled) > 0
                else None
            ),
            "unified_weighted_pnl": round(unified_s_pnl + 0.5 * unified_a_pnl, 2),
            "unified_weighted_roi_pct": (
                round((unified_s_pnl + 0.5 * unified_a_pnl) / (unified_s_settled + 0.5 * unified_a_settled) * 100.0, 1)
                if (unified_s_settled + 0.5 * unified_a_settled) > 0
                else None
            ),
            "exclude_away_fav": bool(exclude_away_fav),
            "ai_w_strict_pct": round(sb_w_strict * 100.0, 1),
        },
        "by_source": by_source_out,
        "by_league": by_league_out,
        "daily_rows": daily_rows,
        "available_leagues": all_leagues,
    }


def delete_prediction_log(log_id: int) -> None:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM pattern_prediction_logs WHERE id = ?", (log_id,))
        if cur.rowcount == 0:
            raise ValueError("搵唔到呢筆戰績紀錄")


def hkjc_line_to_float(line_str: str) -> Optional[float]:
    s = normalize_hkjc_line(line_str)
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


def _analyze_one_fixture(
    fx: Dict[str, Any],
    settled_rows: List[Dict[str, Any]],
) -> Dict[str, Any]:
    league = str(fx.get("league", "")).strip()
    home_team = str(fx.get("home_team", "")).strip()
    away_team = str(fx.get("away_team", "")).strip()
    home_line = normalize_hkjc_line(str(fx.get("home_line", "")))
    away_line = normalize_hkjc_line(str(fx.get("away_line", "")))
    home_odds = float(fx["home_odds"])
    away_odds = float(fx["away_odds"])

    # 1. Cross-reference HKJC Screenshot Pattern DB (overall + split by 正 / 反)
    def scan_side(target_line: str, target_odds: float) -> Dict[str, Any]:
        exact_all = {"pass": 0, "fail": 0, "push": 0, "matches": []}
        exact_league = {"pass": 0, "fail": 0, "push": 0, "matches": []}
        near_all = {"pass": 0, "fail": 0, "push": 0}
        near_league = {"pass": 0, "fail": 0, "push": 0}
        zf_exact = {"正": {"pass": 0, "fail": 0, "push": 0}, "反": {"pass": 0, "fail": 0, "push": 0}}
        zf_near = {"正": {"pass": 0, "fail": 0, "push": 0}, "反": {"pass": 0, "fail": 0, "push": 0}}

        for r in settled_rows:
            res = r["result"]
            r_zf = r.get("zheng_fan")
            sides = [
                ("主", r["home_line"], float(r["home_odds"]), "PASS" if res == "HOME_WIN" else ("PUSH" if res == "PUSH" else "FAIL"), r["home_team"], r["away_team"]),
                ("客", r["away_line"], float(r["away_odds"]), "PASS" if res == "AWAY_WIN" else ("PUSH" if res == "PUSH" else "FAIL"), r["away_team"], r["home_team"]),
            ]
            for s_zh, ln, od, out, tm, opp in sides:
                if ln != target_line:
                    continue
                diff = abs(od - target_odds)
                same_lg = r["league"] == league
                key = "pass" if out == "PASS" else ("push" if out == "PUSH" else "fail")
                if diff < 0.005:
                    exact_all[key] += 1
                    exact_all["matches"].append(
                        {
                            "date": r["match_date"],
                            "league": r["league"],
                            "side": s_zh,
                            "team": tm,
                            "opponent": opp,
                            "outcome": out,
                            "zheng_fan": r_zf,
                        }
                    )
                    if same_lg:
                        exact_league[key] += 1
                        exact_league["matches"].append(exact_all["matches"][-1])
                    if r_zf in zf_exact:
                        zf_exact[r_zf][key] += 1
                if diff <= 0.035:
                    near_all[key] += 1
                    if same_lg:
                        near_league[key] += 1
                    if r_zf in zf_near:
                        zf_near[r_zf][key] += 1

        def pct(d: Dict[str, Any]) -> Optional[float]:
            dec = d["pass"] + d["fail"]
            return round(d["pass"] / dec * 100.0, 1) if dec > 0 else None

        return {
            "line": target_line,
            "odds": round(target_odds, 2),
            "exact_all": {**exact_all, "pass_rate_pct": pct(exact_all), "matches": exact_all["matches"][:10]},
            "exact_league": {**exact_league, "pass_rate_pct": pct(exact_league), "matches": exact_league["matches"][:10]},
            "near_all": {**near_all, "pass_rate_pct": pct(near_all)},
            "near_league": {**near_league, "pass_rate_pct": pct(near_league)},
            "zf_exact": zf_exact,
            "zf_near": zf_near,
        }

    home_stats = scan_side(home_line, home_odds)
    away_stats = scan_side(away_line, away_odds)

    # Check exact pair / mirror matches in screenshot DB (e.g. [0/+0.5]@1.74 vs [0/-0.5]@2.05)
    pair_matches: List[Dict[str, Any]] = []
    for r in settled_rows:
        hl, ho, al, ao = r["home_line"], float(r["home_odds"]), r["away_line"], float(r["away_odds"])
        direct = (hl == home_line and abs(ho - home_odds) < 0.005 and al == away_line and abs(ao - away_odds) < 0.005)
        mirror = (hl == away_line and abs(ho - away_odds) < 0.005 and al == home_line and abs(ao - home_odds) < 0.005)
        if direct or mirror:
            if direct:
                mapped_winner = "主" if r["result"] == "HOME_WIN" else ("客" if r["result"] == "AWAY_WIN" else "走盤")
            else:
                mapped_winner = "客" if r["result"] == "HOME_WIN" else ("主" if r["result"] == "AWAY_WIN" else "走盤")
            pair_matches.append(
                {
                    "date": r["match_date"],
                    "league": r["league"],
                    "home_team": r["home_team"],
                    "away_team": r["away_team"],
                    "home_line": hl,
                    "home_odds": ho,
                    "away_line": al,
                    "away_odds": ao,
                    "match_type": "完全同邊" if direct else "鏡像對調",
                    "mapped_side_won": mapped_winner,
                    "zheng_fan": r.get("zheng_fan"),
                }
            )

    # 2. Cross-reference 13,116-match European Leagues DB if league & teams match
    model_ref = None
    hist_line_ref = None
    lg_code = LEAGUE_ZH_TO_CODE.get(league)
    ah_float = hkjc_line_to_float(home_line)
    if lg_code and ah_float is not None:
        # Historical line + odds band stats in this league
        lg_matches = query_matches(leagues=[lg_code])
        if lg_matches:
            h_cov = a_cov = p_cnt = 0
            for m in lg_matches:
                if m.get("ah_line") is None:
                    continue
                if abs(float(m["ah_line"]) - ah_float) < 0.01:
                    out = asian_handicap_outcome(int(m["fthg"]), int(m["ftag"]), ah_float, "H")
                    if out in ("WIN", "HALF_WIN"):
                        h_cov += 1
                    elif out in ("LOSS", "HALF_LOSS"):
                        a_cov += 1
                    else:
                        p_cnt += 1
            dec_l = h_cov + a_cov
            if dec_l >= 5:
                hist_line_ref = {
                    "league": league,
                    "ah_line": home_line,
                    "total_matches": dec_l + p_cnt,
                    "home_cover": h_cov,
                    "away_cover": a_cov,
                    "push": p_cnt,
                    "home_cover_pct": round(h_cov / dec_l * 100.0, 1),
                    "away_cover_pct": round(a_cov / dec_l * 100.0, 1),
                }

        en_h = to_en_team(home_team)
        en_a = to_en_team(away_team)
        if en_h and en_a:
            try:
                dc, elo, _ = get_fitted_models(lg_code)
                if dc.fitted and en_h in dc.team_to_idx and en_a in dc.team_to_idx:
                    mat, lam_h, lam_a = dc.scoreline_matrix(en_h, en_a)
                    ah_p = DixonColesModel.asian_handicap_probs(mat, ah_float)
                    model_ref = {
                        "home_prob_pct": round(ah_p["home"]["effective_prob"] * 100.0, 1),
                        "away_prob_pct": round(ah_p["away"]["effective_prob"] * 100.0, 1),
                        "push_prob_pct": round(ah_p["home"]["p_push"] * 100.0, 1),
                        "expected_goals": {"home": round(lam_h, 2), "away": round(lam_a, 2)},
                        "home_elo": round(elo.get_rating(en_h), 0),
                        "away_elo": round(elo.get_rating(en_a), 0),
                    }
            except Exception:
                pass

    # 3. Synthesize Home vs Away probability signal (clear Bayesian-shrunk blend so tiny samples stay honest!)
    # Prior starts from vig-removed HKJC odds
    inv_h = 1.0 / max(home_odds, 1.01)
    inv_a = 1.0 / max(away_odds, 1.01)
    prior_h = inv_h / (inv_h + inv_a)

    # Combine pattern DB wins for Home perspective (Home pass + Away fail) vs Away perspective (Away pass + Home fail)
    # Weight exact matches higher than nearby matches, shrink toward prior with strength k=6
    exact_h_wins = home_stats["exact_all"]["pass"] + away_stats["exact_all"]["fail"]
    exact_a_wins = away_stats["exact_all"]["pass"] + home_stats["exact_all"]["fail"]
    near_h_wins = home_stats["near_all"]["pass"] + away_stats["near_all"]["fail"]
    near_a_wins = away_stats["near_all"]["pass"] + home_stats["near_all"]["fail"]

    # Weighted pseudo-counts from screenshot DB
    eff_h = exact_h_wins * 1.0 + max(0, near_h_wins - exact_h_wins) * 0.35
    eff_a = exact_a_wins * 1.0 + max(0, near_a_wins - exact_a_wins) * 0.35
    eff_n = eff_h + eff_a

    # Bayesian posterior from screenshot pattern DB
    k_prior = 6.0
    pattern_prob_h = (eff_h + k_prior * prior_h) / (eff_n + k_prior)

    if model_ref is not None:
        model_h = model_ref["home_prob_pct"] / 100.0
        # Blend screenshot pattern posterior + Dixon-Coles/Elo model
        w_pat = min(0.65, eff_n / (eff_n + 8.0))
        final_h = w_pat * pattern_prob_h + (1.0 - w_pat) * model_h
    else:
        final_h = pattern_prob_h

    home_pct = round(final_h * 100.0, 1)
    away_pct = round(100.0 - home_pct, 1)

    if home_pct >= 54.0:
        recommendation = "HOME"
        rec_label = f"傾向買主：{home_team} [{home_line}]"
    elif away_pct >= 54.0:
        recommendation = "AWAY"
        rec_label = f"傾向買客：{away_team} [{away_line}]"
    else:
        recommendation = "NEUTRAL"
        rec_label = "五五波 / 樣本暫少（建議觀望）"

    reasons: List[str] = []
    if pair_matches:
        hw = sum(1 for p in pair_matches if p["mapped_side_won"] == "主")
        aw = sum(1 for p in pair_matches if p["mapped_side_won"] == "客")
        reasons.append(f"截圖庫發現 {len(pair_matches)} 場「完全相同／鏡像水位對」：主邊過 {hw} 次、客邊過 {aw} 次")
    if home_stats["exact_all"]["pass"] + home_stats["exact_all"]["fail"] > 0:
        reasons.append(
            f"主盤 {home_line}@{home_odds:.2f} 截圖庫紀錄：剔 {home_stats['exact_all']['pass']} 次 / 冇剔 {home_stats['exact_all']['fail']} 次"
        )
    if away_stats["exact_all"]["pass"] + away_stats["exact_all"]["fail"] > 0:
        reasons.append(
            f"客盤 {away_line}@{away_odds:.2f} 截圖庫紀錄：剔 {away_stats['exact_all']['pass']} 次 / 冇剔 {away_stats['exact_all']['fail']} 次"
        )
    if home_stats["near_all"]["pass"] + home_stats["near_all"]["fail"] > 0 or away_stats["near_all"]["pass"] + away_stats["near_all"]["fail"] > 0:
        reasons.append(
            f"相近水位 (±0.03)：主線過關 {home_stats['near_all']['pass']}/{home_stats['near_all']['pass'] + home_stats['near_all']['fail']} · 客線過關 {away_stats['near_all']['pass']}/{away_stats['near_all']['pass'] + away_stats['near_all']['fail']}"
        )
    if model_ref:
        reasons.append(
            f"五大聯賽歷史模型 ({home_team} vs {away_team})：主盤過關率 {model_ref['home_prob_pct']}% vs 客盤 {model_ref['away_prob_pct']}%（預期入球 {model_ref['expected_goals']['home']}-{model_ref['expected_goals']['away']}）"
        )
    if hist_line_ref:
        reasons.append(
            f"同聯賽 8 季開 [{home_line}] 盤路（共 {hist_line_ref['total_matches']} 場）：主隊贏盤 {hist_line_ref['home_cover_pct']}% vs 客隊 {hist_line_ref['away_cover_pct']}%"
        )
    if not reasons:
        reasons.append("目前截圖庫未有相同或相近盤口紀錄（上傳 300+ 張歷史圖後準確度會大幅提升）")

    # 3b. Dedicated 正 vs 反 conditional split analysis
    zf_analysis: Dict[str, Any] = {}
    for tag in ("正", "反"):
        ex_h = home_stats["zf_exact"][tag]["pass"] + away_stats["zf_exact"][tag]["fail"]
        ex_a = away_stats["zf_exact"][tag]["pass"] + home_stats["zf_exact"][tag]["fail"]
        nr_h = home_stats["zf_near"][tag]["pass"] + away_stats["zf_near"][tag]["fail"]
        nr_a = away_stats["zf_near"][tag]["pass"] + home_stats["zf_near"][tag]["fail"]
        e_h = ex_h * 1.0 + max(0, nr_h - ex_h) * 0.35
        e_a = ex_a * 1.0 + max(0, nr_a - ex_a) * 0.35
        e_tot = e_h + e_a
        p_h_tag = (e_h + 4.0 * prior_h) / (e_tot + 4.0)
        hp = round(p_h_tag * 100.0, 1)
        ap = round(100.0 - hp, 1)
        if e_tot < 1.0:
            rec_t = "NEUTRAL"
            lbl_t = "暫無足夠樣本"
        elif hp >= 55.0:
            rec_t = "HOME"
            lbl_t = f"買主 {home_team}"
        elif ap >= 55.0:
            rec_t = "AWAY"
            lbl_t = f"買客 {away_team}"
        else:
            rec_t = "NEUTRAL"
            lbl_t = "五五波"
        zf_analysis[tag] = {
            "exact_home_wins": ex_h,
            "exact_away_wins": ex_a,
            "near_home_wins": nr_h,
            "near_away_wins": nr_a,
            "home_prob_pct": hp,
            "away_prob_pct": ap,
            "recommendation": rec_t,
            "rec_label": lbl_t,
        }

    zf_flip_alert = (
        zf_analysis["正"]["recommendation"] in ("HOME", "AWAY")
        and zf_analysis["反"]["recommendation"] in ("HOME", "AWAY")
        and zf_analysis["正"]["recommendation"] != zf_analysis["反"]["recommendation"]
    )
    if zf_flip_alert:
        reasons.insert(
            0,
            f"⚡ 正反強反轉訊號：若屬「正」傾向{zf_analysis['正']['rec_label']} ({max(zf_analysis['正']['home_prob_pct'], zf_analysis['正']['away_prob_pct'])}%)；若屬「反」傾向{zf_analysis['反']['rec_label']} ({max(zf_analysis['反']['home_prob_pct'], zf_analysis['反']['away_prob_pct'])}%)",
        )

    return {
        "match_date": str(fx.get("match_date", "")),
        "kickoff_time": fx.get("kickoff_time"),
        "league": league,
        "home_team": home_team,
        "away_team": away_team,
        "home_line": home_line,
        "home_odds": round(home_odds, 2),
        "away_line": away_line,
        "away_odds": round(away_odds, 2),
        "home_prob_pct": home_pct,
        "away_prob_pct": away_pct,
        "recommendation": recommendation,
        "rec_label": rec_label,
        "sample_strength": "高" if eff_n >= 15 else ("中" if eff_n >= 5 or model_ref else "低（待補更多舊圖）"),
        "reasons": reasons,
        "zf_analysis": zf_analysis,
        "zf_flip_alert": zf_flip_alert,
        "home_db_stats": home_stats,
        "away_db_stats": away_stats,
        "pair_matches": pair_matches,
        "model_ref": model_ref,
        "hist_line_ref": hist_line_ref,
    }


def analyze_upcoming_fixtures(
    fixtures: List[Dict[str, Any]],
    save_as_pending: bool = True,
) -> Dict[str, Any]:
    """
    Analyze 1..N upcoming fixtures with the live 1.0 prediction engine and (when save_as_pending=True)
    persist/update PENDING records & freeze pre-match prediction logs in a SINGLE DB connection
    using batched SQL (<= 7 roundtrips total even for 30+ multi-screenshot matches on Cloud Neon!).
    """
    from .database import is_postgres

    pg_mode = is_postgres()
    analyzed: List[Dict[str, Any]] = []
    saved_pending = 0

    with db_session() as conn:
        try:
            aliases_raw = _kv_get_json(conn, "learned_team_aliases", {})
            if isinstance(aliases_raw, dict) and aliases_raw:
                register_learned_team_aliases(aliases_raw)
        except Exception:
            pass
        # Read 1: All settled matches for fitting the live 1.0 A/B + AI HMM engine
        settled_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
            ).fetchall()
        ]
        ctx = fit_ab_intelligence_context(settled_rows)

        # Predict every fixture in memory first
        item_sources: List[Tuple[Dict[str, Any], str]] = []
        for fx in fixtures:
            try:
                fx_norm = {
                    **fx,
                    "home_line": normalize_hkjc_line(str(fx.get("home_line", ""))),
                    "away_line": normalize_hkjc_line(str(fx.get("away_line", ""))),
                }
                item = predict_fixture_with_ab_engine(fx_norm, ctx, include_league_model=False)
            except Exception:
                continue
            item["record_id"] = None
            analyzed.append(item)
            item_sources.append((item, str(fx.get("source_image") or "upcoming_ask")))

        if save_as_pending and item_sources:
            persistable: List[Tuple[Dict[str, Any], str]] = [
                (it, src)
                for it, src in item_sources
                if not (
                    is_corrupted_ocr_team(str(it.get("home_team") or ""))
                    or is_corrupted_ocr_team(str(it.get("away_team") or ""))
                )
            ]
            all_dates = sorted(
                {
                    d
                    for it, _ in persistable
                    for d in _date_window_3(str(it.get("match_date") or ""))
                }
            )

            # Read 2 & 3: Prefetch ALL existing records & prediction logs in the date window in 2 queries!
            window_recs: List[Dict[str, Any]] = []
            window_logs: List[Dict[str, Any]] = []
            if all_dates:
                ph_d = ",".join("?" for _ in all_dates)
                window_recs = [
                    dict(r)
                    for r in conn.execute(
                        f"SELECT * FROM hkjc_pattern_records WHERE match_date IN ({ph_d}) ORDER BY id DESC",
                        all_dates,
                    ).fetchall()
                ]
                window_logs = [
                    dict(r)
                    for r in conn.execute(
                        f"SELECT * FROM pattern_prediction_logs WHERE match_date IN ({ph_d}) ORDER BY id ASC",
                        all_dates,
                    ).fetchall()
                ]

            recs_by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
            for r in window_recs:
                recs_by_date[str(r.get("match_date") or "")[:10]].append(r)

            occupied_rec_keys = {
                (str(r["match_date"]), str(r["home_team"]), str(r["away_team"]), str(r["home_line"]))
                for r in window_recs
            }

            rec_pending_updates: Dict[int, Tuple[Any, ...]] = {}
            rec_ko_updates: Dict[int, Tuple[Any, ...]] = {}
            new_rec_entries: List[Tuple[Dict[str, Any], str, Dict[str, Any]]] = []
            # Each entry: (item, pending_id_or_neg_sentinel, canonical_meta_dict)
            log_sync_targets: List[Tuple[Dict[str, Any], int, Dict[str, Any]]] = []

            for item, src_img in persistable:
                d_win = _date_window_3(str(item.get("match_date") or ""))
                cand_rows: List[Dict[str, Any]] = []
                for dw in d_win:
                    cand_rows.extend(recs_by_date.get(dw, []))

                found_ex = _match_existing_pattern_in_rows(item, cand_rows)
                if found_ex:
                    ex, _reason = found_ex
                    ex_id = int(ex["id"])
                    ex_res = str(ex.get("result") or "").upper()
                    meta = _merge_best_match_meta(ex, item)

                    if ex_id < 0:
                        # Duplicate of a brand-new row earlier in THIS SAME batch -> inherit its sentinel ID
                        log_sync_targets.append((item, ex_id, meta))
                        continue

                    if ex_res == "PENDING":
                        old_k = (str(ex["match_date"]), str(ex["home_team"]), str(ex["away_team"]), str(ex["home_line"]))
                        new_md = str(meta["match_date"])
                        new_ht = str(meta["home_team"])
                        new_at = str(meta["away_team"])
                        new_hl = str(item["home_line"])
                        new_k = (new_md, new_ht, new_at, new_hl)
                        if new_k != old_k:
                            if new_k in occupied_rec_keys:
                                new_md, new_ht, new_at, new_hl = old_k
                            else:
                                occupied_rec_keys.discard(old_k)
                                occupied_rec_keys.add(new_k)
                        rec_pending_updates[ex_id] = (
                            new_md,
                            meta["kickoff_time"],
                            meta["league"],
                            new_ht,
                            new_at,
                            new_hl,
                            item["home_odds"],
                            item["away_line"],
                            item["away_odds"],
                            ex_id,
                        )
                        ex["match_date"] = new_md
                        ex["kickoff_time"] = meta["kickoff_time"]
                        ex["league"] = meta["league"]
                        ex["home_team"] = new_ht
                        ex["away_team"] = new_at
                        ex["home_line"] = new_hl
                        meta_final = {
                            "match_date": new_md,
                            "kickoff_time": meta["kickoff_time"],
                            "league": meta["league"],
                            "home_team": new_ht,
                            "away_team": new_at,
                        }
                        log_sync_targets.append((item, ex_id, meta_final))
                    else:
                        # Already settled: never revert or duplicate; only backfill missing kickoff_time
                        new_ko = str(ex.get("kickoff_time") or "").strip() or None
                        if item.get("kickoff_time") and not new_ko:
                            new_ko = str(item["kickoff_time"]).strip()
                            rec_ko_updates[ex_id] = (new_ko, ex_id)
                            ex["kickoff_time"] = new_ko
                        meta_final = {
                            "match_date": str(ex["match_date"]),
                            "kickoff_time": new_ko,
                            "league": str(ex["league"]),
                            "home_team": str(ex["home_team"]),
                            "away_team": str(ex["away_team"]),
                        }
                        log_sync_targets.append((item, ex_id, meta_final))
                    item["record_id"] = ex_id
                else:
                    # Brand-new match -> queue for batched INSERT and place negative sentinel in recs_by_date
                    sentinel_id = -(len(new_rec_entries) + 1)
                    stub = {
                        "id": sentinel_id,
                        "source_image": src_img,
                        "match_date": item["match_date"],
                        "kickoff_time": item.get("kickoff_time"),
                        "league": item["league"],
                        "home_team": item["home_team"],
                        "away_team": item["away_team"],
                        "home_line": item["home_line"],
                        "home_odds": item["home_odds"],
                        "away_line": item["away_line"],
                        "away_odds": item["away_odds"],
                        "result": "PENDING",
                    }
                    new_rec_entries.append((item, src_img, stub))
                    recs_by_date[str(item["match_date"])[:10]].append(stub)
                    occupied_rec_keys.add(
                        (str(item["match_date"]), str(item["home_team"]), str(item["away_team"]), str(item["home_line"]))
                    )
                    log_sync_targets.append(
                        (
                            item,
                            sentinel_id,
                            {
                                "match_date": str(item["match_date"]),
                                "kickoff_time": item.get("kickoff_time"),
                                "league": str(item["league"]),
                                "home_team": str(item["home_team"]),
                                "away_team": str(item["away_team"]),
                            },
                        )
                    )

            # Write 1 & 2: Batch-update existing PENDING rows & settled kickoff backfills
            if rec_pending_updates:
                conn.executemany(
                    """
                    UPDATE hkjc_pattern_records
                    SET match_date = ?, kickoff_time = ?, league = ?,
                        home_team = ?, away_team = ?,
                        home_line = ?, home_odds = ?, away_line = ?, away_odds = ?
                    WHERE id = ?
                    """,
                    list(rec_pending_updates.values()),
                )
            if rec_ko_updates:
                conn.executemany(
                    "UPDATE hkjc_pattern_records SET kickoff_time = ? WHERE id = ?",
                    list(rec_ko_updates.values()),
                )

            # Write 3: Batch-insert ALL brand-new PENDING records and recover their IDs in 1 roundtrip on Postgres!
            sentinel_to_real_id: Dict[int, int] = {}
            if new_rec_entries:
                if pg_mode:
                    values_sql = ",".join(
                        "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL)" for _ in new_rec_entries
                    )
                    flat_params: List[Any] = []
                    for it_new, src_new, _stub in new_rec_entries:
                        flat_params.extend(
                            [
                                src_new,
                                it_new["match_date"],
                                it_new.get("kickoff_time"),
                                it_new["league"],
                                it_new["home_team"],
                                it_new["away_team"],
                                it_new["home_line"],
                                it_new["home_odds"],
                                it_new["away_line"],
                                it_new["away_odds"],
                            ]
                        )
                    ins_rows = conn.execute(
                        f"""
                        INSERT INTO hkjc_pattern_records (
                            source_image, match_date, kickoff_time, league,
                            home_team, away_team, home_line, home_odds,
                            away_line, away_odds, result, zheng_fan
                        ) VALUES {values_sql}
                        ON CONFLICT (match_date, home_team, away_team, home_line) DO UPDATE
                        SET kickoff_time = COALESCE(EXCLUDED.kickoff_time, hkjc_pattern_records.kickoff_time)
                        RETURNING id
                        """,
                        flat_params,
                    ).fetchall()
                    for idx_n, (it_new, _src, stub) in enumerate(new_rec_entries):
                        if idx_n < len(ins_rows):
                            real_id = int(ins_rows[idx_n][0])
                            sentinel_to_real_id[int(stub["id"])] = real_id
                            it_new["record_id"] = real_id
                            saved_pending += 1
                else:
                    for it_new, src_new, stub in new_rec_entries:
                        try:
                            cur = conn.execute(
                                """
                                INSERT INTO hkjc_pattern_records (
                                    source_image, match_date, kickoff_time, league,
                                    home_team, away_team, home_line, home_odds,
                                    away_line, away_odds, result, zheng_fan
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL)
                                """,
                                (
                                    src_new,
                                    it_new["match_date"],
                                    it_new.get("kickoff_time"),
                                    it_new["league"],
                                    it_new["home_team"],
                                    it_new["away_team"],
                                    it_new["home_line"],
                                    it_new["home_odds"],
                                    it_new["away_line"],
                                    it_new["away_odds"],
                                ),
                            )
                            real_id = int(cur.lastrowid)
                            sentinel_to_real_id[int(stub["id"])] = real_id
                            it_new["record_id"] = real_id
                            saved_pending += 1
                        except Exception:
                            ex_fb = conn.execute(
                                "SELECT id FROM hkjc_pattern_records WHERE match_date = ? AND home_team = ? AND away_team = ? AND home_line = ?",
                                (it_new["match_date"], it_new["home_team"], it_new["away_team"], it_new["home_line"]),
                            ).fetchone()
                            if ex_fb:
                                real_id = int(ex_fb[0])
                                sentinel_to_real_id[int(stub["id"])] = real_id
                                it_new["record_id"] = real_id

            # Write 4 & 5: Batch-sync metadata & freeze pre-match prediction logs ONCE per match in memory!
            logs_by_rid: Dict[int, Dict[str, Any]] = {}
            logs_by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
            occupied_log_keys = {
                (str(l["match_date"]), str(l["home_team"]), str(l["away_team"]), str(l["home_line"]))
                for l in window_logs
            }
            for l in window_logs:
                if l.get("record_id") is not None:
                    logs_by_rid.setdefault(int(l["record_id"]), l)
                logs_by_date[str(l.get("match_date") or "")[:10]].append(l)

            log_updates: Dict[int, Tuple[Any, ...]] = {}
            log_inserts: List[Tuple[Any, ...]] = []
            seen_target_rids: set[int] = set()

            for item, raw_rid, meta_d in log_sync_targets:
                real_rid = sentinel_to_real_id.get(raw_rid, raw_rid) if raw_rid < 0 else raw_rid
                if not real_rid or real_rid <= 0:
                    continue
                item["record_id"] = real_rid
                if real_rid in seen_target_rids:
                    continue
                seen_target_rids.add(real_rid)

                # Match existing log by verified record_id first, then 3-day window unified match identity
                ex_log: Optional[Dict[str, Any]] = None
                cand_rid_log = logs_by_rid.get(real_rid)
                if cand_rid_log and are_same_hkjc_match(item, cand_rid_log):
                    ex_log = cand_rid_log
                if ex_log is None:
                    for dw in _date_window_3(str(meta_d.get("match_date") or item.get("match_date") or "")):
                        for lcand in logs_by_date.get(dw, []):
                            if are_same_hkjc_match(item, lcand):
                                ex_log = lcand
                                break
                        if ex_log is not None:
                            break

                if ex_log is not None:
                    lid = int(ex_log["id"])
                    if lid < 0:
                        # Already queued for insertion in this same batch
                        continue
                    old_lk = (
                        str(ex_log["match_date"]),
                        str(ex_log["home_team"]),
                        str(ex_log["away_team"]),
                        str(ex_log["home_line"]),
                    )
                    tgt_md = str(meta_d["match_date"])
                    tgt_ko = (
                        str(meta_d.get("kickoff_time") or "").strip()
                        or str(ex_log.get("kickoff_time") or "").strip()
                        or None
                    )
                    tgt_lg = str(meta_d["league"])
                    tgt_ht = str(meta_d["home_team"])
                    tgt_at = str(meta_d["away_team"])
                    new_lk = (tgt_md, tgt_ht, tgt_at, str(ex_log["home_line"]))
                    if new_lk != old_lk:
                        if new_lk in occupied_log_keys:
                            tgt_md, tgt_ht, tgt_at = old_lk[0], old_lk[1], old_lk[2]
                        else:
                            occupied_log_keys.discard(old_lk)
                            occupied_log_keys.add(new_lk)
                    changed = (
                        ex_log.get("record_id") != real_rid
                        or str(ex_log.get("match_date") or "") != tgt_md
                        or (str(ex_log.get("kickoff_time") or "").strip() or None) != tgt_ko
                        or str(ex_log.get("league") or "") != tgt_lg
                        or str(ex_log.get("home_team") or "") != tgt_ht
                        or str(ex_log.get("away_team") or "") != tgt_at
                    )
                    if changed:
                        log_updates[lid] = (real_rid, tgt_md, tgt_ko, tgt_lg, tgt_ht, tgt_at, lid)
                        ex_log["record_id"] = real_rid
                        ex_log["match_date"] = tgt_md
                        ex_log["kickoff_time"] = tgt_ko
                        ex_log["league"] = tgt_lg
                        ex_log["home_team"] = tgt_ht
                        ex_log["away_team"] = tgt_at
                else:
                    new_lk = (
                        str(item["match_date"]),
                        str(item["home_team"]),
                        str(item["away_team"]),
                        str(item["home_line"]),
                    )
                    if new_lk in occupied_log_keys:
                        continue
                    snap = _extract_primary_prediction(item)
                    log_inserts.append(
                        (
                            real_rid,
                            item["match_date"],
                            item.get("kickoff_time"),
                            item["league"],
                            item["home_team"],
                            item["away_team"],
                            item["home_line"],
                            round(float(item["home_odds"]), 2),
                            item["away_line"],
                            round(float(item["away_odds"]), 2),
                            snap["pred_side"],
                            snap["pred_team"],
                            snap["pred_source"],
                            snap["pred_label"],
                            snap["pred_win_prob"],
                            snap["cycle_code"],
                            snap["direct_side"],
                            snap["direct_win_prob"],
                            snap["is_golden_pair"],
                        )
                    )
                    occupied_log_keys.add(new_lk)
                    stub_log = {
                        "id": -(len(log_inserts)),
                        "record_id": real_rid,
                        "match_date": item["match_date"],
                        "kickoff_time": item.get("kickoff_time"),
                        "league": item["league"],
                        "home_team": item["home_team"],
                        "away_team": item["away_team"],
                        "home_line": item["home_line"],
                    }
                    logs_by_rid[real_rid] = stub_log
                    logs_by_date[str(item["match_date"])[:10]].append(stub_log)

            if log_updates:
                conn.executemany(
                    """
                    UPDATE pattern_prediction_logs
                    SET record_id = ?, match_date = ?, kickoff_time = ?,
                        league = ?, home_team = ?, away_team = ?
                    WHERE id = ?
                    """,
                    list(log_updates.values()),
                )
            if log_inserts:
                if pg_mode:
                    conn.executemany(
                        """
                        INSERT INTO pattern_prediction_logs (
                            record_id, match_date, kickoff_time, league,
                            home_team, away_team, home_line, home_odds,
                            away_line, away_odds,
                            pred_side, pred_team, pred_source, pred_label, pred_win_prob,
                            cycle_code, direct_side, direct_win_prob, is_golden_pair,
                            actual_result
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
                        ON CONFLICT (match_date, home_team, away_team, home_line) DO NOTHING
                        """,
                        log_inserts,
                    )
                else:
                    conn.executemany(
                        """
                        INSERT OR IGNORE INTO pattern_prediction_logs (
                            record_id, match_date, kickoff_time, league,
                            home_team, away_team, home_line, home_odds,
                            away_line, away_odds,
                            pred_side, pred_team, pred_source, pred_label, pred_win_prob,
                            cycle_code, direct_side, direct_win_prob, is_golden_pair,
                            actual_result
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
                        """,
                        log_inserts,
                    )

    analyzed.sort(
        key=lambda x: (
            bool(x.get("ai_hmm_view", {}).get("is_trifecta")),
            bool(x.get("league_polarity_signal", {}).get("is_dual_core")),
            bool(x.get("direct_odds_summary", {}).get("is_super_golden")),
            bool(x.get("direct_odds_summary", {}).get("is_golden_pair")),
            bool(x.get("league_polarity_signal", {}).get("triggered")),
            x.get("ai_hmm_view", {}).get("recommendation") in ("HOME", "AWAY"),
            x.get("recommendation") in ("HOME", "AWAY"),
            float(x.get("ai_hmm_view", {}).get("win_prob_pct", 50.0)),
            float(x.get("win_prob_pct", 50.0)),
            int(x.get("raw_evidence", {}).get("unique_match_count", 0)),
        ),
        reverse=True,
    )
    for idx, it in enumerate(analyzed, start=1):
        it["rank_in_batch"] = idx

    return {
        "db_settled_matches": len(settled_rows),
        "markov_stay_rate_pct": ctx["markov_stay_rate_pct"],
        "fixtures_analyzed": len(analyzed),
        "saved_pending": saved_pending,
        "results": analyzed,
    }


UPCOMING_VISION_PROMPT = """你係專門解析香港馬會「足智彩 — 讓球」未開波手機截圖嘅高精準 OCR 分析器。
請仔細閱讀截圖中每一個**完整顯示**嘅賽事行（頂部或底部被裁切、缺少隊名或盤口線嘅殘缺行請略過）。

每場賽事包含：
- 頂部日期列：例如 `13/12/2026 星期日`（轉換成 `YYYY-MM-DD`，例如 `2026-12-13`）
- 聯賽名稱（繁體中文）
- 主隊名稱（第一行）同 客隊名稱（第二行）
- 開波時間（例如 `19:00`）
- 主隊讓球盤口 `[...]` 同賠率
- 客隊讓球盤口 `[...]` 同賠率

請只輸出純 JSON 陣列（不要加解釋文字），格式如下：
[
  {
    "match_date": "2026-12-13",
    "kickoff_time": "19:30",
    "league": "意大利甲組聯賽",
    "home_team": "拉素",
    "away_team": "羅馬",
    "home_line": "0/+0.5",
    "home_odds": 1.88,
    "away_line": "0/-0.5",
    "away_odds": 1.92
  }
]"""


async def parse_upcoming_screenshot_with_gemini(
    image_bytes: bytes,
    mime_type: str,
    filename: str,
    api_key: Optional[str] = None,
) -> List[Dict[str, Any]]:
    key = (api_key or os.getenv("GEMINI_API_KEY", "")).strip()
    if not key:
        raise ValueError("請先輸入 Gemini API Key（於上方設定或設定環境變數 GEMINI_API_KEY）")

    b64_img = base64.b64encode(image_bytes).decode("ascii")
    payload = {
        "contents": [
            {
                "parts": [
                    {"text": UPCOMING_VISION_PROMPT},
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
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            resp = await client.post(url, headers={"x-goog-api-key": key}, json=payload)
            if resp.status_code == 200:
                data = resp.json()
                cands = data.get("candidates") or []
                parts = (cands[0].get("content") or {}).get("parts") or [] if cands else []
                text = str(parts[0].get("text", "[]")) if parts else "[]"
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


_DUP_REASON_ZH: Dict[str, str] = {
    "EXACT_DUP": "完全重複",
    "LINE_SHIFT": "變盤重複",
    "MIDNIGHT_DRIFT": "跨午夜差1日",
    "EARLY_UPLOAD_DUP": "提早問盤日期偏差重複",
    "OCR_TYPO": "OCR錯字重複",
    "DUP_RECORD_ID": "同場多筆戰績",
    "ORPHAN_LOG": "已刪賽事殘留戰績",
}


def _cluster_duplicate_rows(rows: List[Dict[str, Any]]) -> List[Tuple[List[Dict[str, Any]], List[str]]]:
    """
    Fast date-bucketed Union-Find duplicate clusterer (O(N * matches_per_day), ~15ms for 2,000 rows).
    Only compares rows on the same date or consecutive date (±1 day).
    """
    from datetime import date as _date, timedelta as _td

    if len(rows) < 2:
        return []

    by_date: Dict[str, List[int]] = defaultdict(list)
    for idx, r in enumerate(rows):
        md = str(r.get("match_date") or "").strip()[:10]
        if md:
            by_date[md].append(idx)

    parent = list(range(len(rows)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x: int, y: int) -> None:
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[ry] = rx

    pair_reasons: Dict[Tuple[int, int], str] = {}

    for md, idxs in by_date.items():
        # Compare within same day
        n_d = len(idxs)
        for i in range(n_d):
            a_idx = idxs[i]
            for j in range(i + 1, n_d):
                b_idx = idxs[j]
                reason = are_same_hkjc_match(rows[a_idx], rows[b_idx])
                if reason:
                    union(a_idx, b_idx)
                    pair_reasons[(a_idx, b_idx)] = reason

        # Compare against md + 1..3 days (catches midnight drift AND 2–3 day early-upload duplicates!)
        try:
            base_d = _date.fromisoformat(md)
        except Exception:
            continue
        for delta_d in (1, 2, 3):
            next_md = (base_d + _td(days=delta_d)).isoformat()
            next_idxs = by_date.get(next_md)
            if not next_idxs:
                continue
            for a_idx in idxs:
                for b_idx in next_idxs:
                    reason = are_same_hkjc_match(rows[a_idx], rows[b_idx])
                    if reason:
                        union(a_idx, b_idx)
                        pair_reasons[(a_idx, b_idx)] = reason

    clusters: Dict[int, List[int]] = defaultdict(list)
    for i in range(len(rows)):
        clusters[find(i)].append(i)

    out: List[Tuple[List[Dict[str, Any]], List[str]]] = []
    for member_idxs in clusters.values():
        if len(member_idxs) < 2:
            continue
        member_set = set(member_idxs)
        reasons_set = {
            rsn
            for (u, v), rsn in pair_reasons.items()
            if u in member_set and v in member_set
        }
        out.append(([rows[i] for i in member_idxs], sorted(reasons_set)))
    return out


def _cluster_duplicate_logs(
    logs: List[Dict[str, Any]],
) -> List[Tuple[List[Dict[str, Any]], List[str]]]:
    """Find duplicate rows in `pattern_prediction_logs` (same non-null record_id OR same football match)."""
    if len(logs) < 2:
        return []
    parent = list(range(len(logs)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(x: int, y: int) -> None:
        rx, ry = find(x), find(y)
        if rx != ry:
            parent[ry] = rx

    pair_reasons: Dict[Tuple[int, int], str] = {}

    # 1. Exact same non-null record_id (ONLY when both logs represent the same football match!)
    by_rid: Dict[int, List[int]] = defaultdict(list)
    for idx, l in enumerate(logs):
        rid = l.get("record_id")
        if rid is not None:
            by_rid[int(rid)].append(idx)
    for idxs in by_rid.values():
        for i in range(len(idxs)):
            for j in range(i + 1, len(idxs)):
                if are_same_hkjc_match(logs[idxs[i]], logs[idxs[j]]):
                    union(idxs[i], idxs[j])
                    pair_reasons[(idxs[i], idxs[j])] = "DUP_RECORD_ID"

    # 2. Same match within ±1 day (line shift, midnight drift, OCR typo)
    from datetime import date as _date, timedelta as _td

    by_date: Dict[str, List[int]] = defaultdict(list)
    for idx, l in enumerate(logs):
        md = str(l.get("match_date") or "").strip()[:10]
        if md:
            by_date[md].append(idx)

    for md, idxs in by_date.items():
        for i in range(len(idxs)):
            a_idx = idxs[i]
            for j in range(i + 1, len(idxs)):
                b_idx = idxs[j]
                reason = are_same_hkjc_match(logs[a_idx], logs[b_idx])
                if reason:
                    union(a_idx, b_idx)
                    pair_reasons[(a_idx, b_idx)] = reason
        try:
            base_d = _date.fromisoformat(md)
        except Exception:
            continue
        for delta_d in (1, 2, 3):
            next_md = (base_d + _td(days=delta_d)).isoformat()
            for a_idx in idxs:
                for b_idx in by_date.get(next_md, []):
                    reason = are_same_hkjc_match(logs[a_idx], logs[b_idx])
                    if reason:
                        union(a_idx, b_idx)
                        pair_reasons[(a_idx, b_idx)] = reason

    clusters: Dict[int, List[int]] = defaultdict(list)
    for i in range(len(logs)):
        clusters[find(i)].append(i)

    out: List[Tuple[List[Dict[str, Any]], List[str]]] = []
    for member_idxs in clusters.values():
        if len(member_idxs) < 2:
            continue
        member_set = set(member_idxs)
        reasons_set = {
            rsn
            for (u, v), rsn in pair_reasons.items()
            if u in member_set and v in member_set
        }
        out.append(([logs[i] for i in member_idxs], sorted(reasons_set)))
    return out


def _build_records_date_index(
    rec_rows: List[Dict[str, Any]],
) -> Tuple[Dict[int, Dict[str, Any]], Dict[str, List[Dict[str, Any]]]]:
    by_id: Dict[int, Dict[str, Any]] = {}
    by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in rec_rows:
        by_id[int(r["id"])] = r
        md = str(r.get("match_date") or "").strip()[:10]
        if md:
            by_date[md].append(r)
    return by_id, by_date


def _resolve_true_record_for_log(
    log: Dict[str, Any],
    rec_by_id: Dict[int, Dict[str, Any]],
    rec_by_date: Dict[str, List[Dict[str, Any]]],
) -> Optional[Dict[str, Any]]:
    """Find the TRUE matching `hkjc_pattern_records` row for a prediction log (never fooled by stale post-restore record_ids!)."""
    rid = log.get("record_id")
    if rid is not None:
        direct = rec_by_id.get(int(rid))
        if direct and are_same_hkjc_match(log, direct):
            return direct

    best: Optional[Dict[str, Any]] = None
    best_sc: Tuple[int, int] = (-1, -1)
    for d_str in _date_window_3(str(log.get("match_date") or "")):
        for r in rec_by_date.get(d_str, []):
            if not are_same_hkjc_match(log, r):
                continue
            res_u = str(r.get("result") or "").upper()
            # Prefer HOME_WIN/AWAY_WIN > PENDING > PUSH
            rk = 3 if res_u in ("HOME_WIN", "AWAY_WIN") else (2 if res_u == "PENDING" else 1)
            sc = (rk, int(r["id"]))
            if sc > best_sc:
                best_sc = sc
                best = r
    return best


def audit_duplicate_pattern_records() -> Dict[str, Any]:
    """
    Read-only full database health & duplicate audit across `hkjc_pattern_records` AND `pattern_prediction_logs`:
      1. Duplicate match records (變盤重複 / 跨午夜差 1 日 / OCR 錯字重複)
      2. Duplicate prediction logs (同場多筆實戰戰績)
      3. Ghost PENDING logs whose match was already deleted or PUSHed from `hkjc_pattern_records` (e.g. stuck '待補錄賽果'!)
      4. Desynced PENDING logs whose true record in `hkjc_pattern_records` is ALREADY settled (HOME_WIN/AWAY_WIN)
      5. Stale/broken `record_id` links from earlier backup restores (relinked automatically during cleanup)
    """
    from collections import Counter

    with db_session() as conn:
        rec_rows = [
            dict(r)
            for r in conn.execute("SELECT * FROM hkjc_pattern_records ORDER BY match_date DESC, id ASC").fetchall()
        ]
        log_rows = [
            dict(r)
            for r in conn.execute("SELECT * FROM pattern_prediction_logs ORDER BY match_date DESC, id ASC").fetchall()
        ]

    team_freq: Counter[str] = Counter()
    for r in rec_rows:
        team_freq[clean_hkjc_team(str(r.get("home_team") or ""))] += 1
        team_freq[clean_hkjc_team(str(r.get("away_team") or ""))] += 1

    rec_clusters = _cluster_duplicate_rows(rec_rows)
    record_groups: List[Dict[str, Any]] = []
    extra_records = 0
    pending_extra_records = 0

    for grp, reasons in rec_clusters:
        keep, drops, merged_fields = choose_canonical_match_row(grp, team_freq)
        extra_records += len(drops)
        pending_extra_records += sum(1 for d in drops if str(d.get("result") or "").upper() == "PENDING")

        def _fmt_rec(r: Dict[str, Any]) -> Dict[str, Any]:
            return {
                "id": int(r["id"]),
                "match_date": str(r.get("match_date") or ""),
                "kickoff_time": r.get("kickoff_time"),
                "league": str(r.get("league") or ""),
                "home_team": str(r.get("home_team") or ""),
                "away_team": str(r.get("away_team") or ""),
                "home_line": str(r.get("home_line") or ""),
                "home_odds": round(float(r.get("home_odds") or 0.0), 2),
                "away_line": str(r.get("away_line") or ""),
                "away_odds": round(float(r.get("away_odds") or 0.0), 2),
                "result": str(r.get("result") or ""),
                "zheng_fan": normalize_ab_code(r.get("zheng_fan")),
                "source_image": r.get("source_image"),
            }

        record_groups.append(
            {
                "reasons": reasons,
                "reason_labels": [_DUP_REASON_ZH.get(x, x) for x in reasons],
                "keep": _fmt_rec(keep),
                "merged_preview": merged_fields,
                "drops": [_fmt_rec(d) for d in drops],
            }
        )

    pending_grps = sorted(
        [g for g in record_groups if g["keep"]["result"] == "PENDING" or any(d["result"] == "PENDING" for d in g["drops"])],
        key=lambda g: g["keep"]["match_date"],
        reverse=True,
    )
    settled_grps = sorted(
        [g for g in record_groups if not (g["keep"]["result"] == "PENDING" or any(d["result"] == "PENDING" for d in g["drops"]))],
        key=lambda g: g["keep"]["match_date"],
        reverse=True,
    )
    record_groups = pending_grps + settled_grps

    # Resolve every log's TRUE record (detects stale post-restore record_ids, ALL OCR-corrupted rows/logs, ghost PENDING logs, and desynced settlements!)
    rec_by_id, rec_by_date = _build_records_date_index(rec_rows)
    # Exclude records already dropped via duplicate merging so we don't double-count in audit
    dup_drop_rec_ids = {d["id"] for g in record_groups for d in g["drops"]}
    corrupted_rec_ids = {
        int(r["id"])
        for r in rec_rows
        if int(r["id"]) not in dup_drop_rec_ids
        and (
            is_corrupted_ocr_team(str(r.get("home_team") or ""))
            or is_corrupted_ocr_team(str(r.get("away_team") or ""))
        )
    }
    pending_midnight_fixes = _compute_pending_midnight_date_fixes(
        [r for r in rec_rows if int(r["id"]) not in dup_drop_rec_ids and int(r["id"]) not in corrupted_rec_ids]
    )
    typo_or_time_fix_ids = {
        int(r["id"])
        for r in rec_rows
        if int(r["id"]) not in dup_drop_rec_ids
        and int(r["id"]) not in corrupted_rec_ids
        and (
            clean_hkjc_team(str(r.get("home_team") or "")) != str(r.get("home_team") or "")
            or clean_hkjc_team(str(r.get("away_team") or "")) != str(r.get("away_team") or "")
            or infer_known_hkjc_league(str(r.get("league") or ""), str(r.get("home_team") or ""), str(r.get("away_team") or "")) != str(r.get("league") or "")
            or (str(r.get("kickoff_time") or "").strip() != "" and _sanitize_kickoff_time(r.get("kickoff_time")) != str(r.get("kickoff_time") or "").strip())
            or int(r["id"]) in pending_midnight_fixes
        )
    }
    ghost_pending_logs: List[Dict[str, Any]] = []
    desync_settled_logs: List[Dict[str, Any]] = []
    stale_record_id_logs = 0
    live_logs: List[Dict[str, Any]] = []

    for l in log_rows:
        l_res = str(l.get("actual_result") or "PENDING").strip().upper()
        if (
            is_corrupted_ocr_team(str(l.get("home_team") or ""))
            or is_corrupted_ocr_team(str(l.get("away_team") or ""))
        ):
            ghost_pending_logs.append(
                {
                    "id": int(l["id"]),
                    "match_date": str(l.get("match_date") or ""),
                    "kickoff_time": l.get("kickoff_time"),
                    "league": str(l.get("league") or ""),
                    "home_team": str(l.get("home_team") or ""),
                    "away_team": str(l.get("away_team") or ""),
                    "home_line": str(l.get("home_line") or ""),
                    "reason": "OCR 半截亂碼（將自動清除）",
                }
            )
            continue

        true_rec = _resolve_true_record_for_log(l, rec_by_id, rec_by_date)
        if true_rec is None:
            if l_res == "PENDING":
                ghost_pending_logs.append(
                    {
                        "id": int(l["id"]),
                        "match_date": str(l.get("match_date") or ""),
                        "kickoff_time": l.get("kickoff_time"),
                        "league": str(l.get("league") or ""),
                        "home_team": clean_hkjc_team(str(l.get("home_team") or "")),
                        "away_team": clean_hkjc_team(str(l.get("away_team") or "")),
                        "home_line": str(l.get("home_line") or ""),
                        "reason": "賽事庫已無此場（已刪除／走盤）",
                    }
                )
                continue
            live_logs.append(l)
            continue

        tr_res = str(true_rec.get("result") or "PENDING").strip().upper()
        if (l_res == "PENDING" and tr_res == "PUSH") or int(true_rec["id"]) in corrupted_rec_ids:
            ghost_pending_logs.append(
                {
                    "id": int(l["id"]),
                    "match_date": str(l.get("match_date") or ""),
                    "kickoff_time": l.get("kickoff_time"),
                    "league": str(l.get("league") or ""),
                    "home_team": clean_hkjc_team(str(l.get("home_team") or "")),
                    "away_team": clean_hkjc_team(str(l.get("away_team") or "")),
                    "home_line": str(l.get("home_line") or ""),
                    "reason": "OCR 亂碼紀錄" if int(true_rec["id"]) in corrupted_rec_ids else "賽事已走盤（PUSH）",
                }
            )
            continue

        if l.get("record_id") != int(true_rec["id"]):
            stale_record_id_logs += 1

        if l_res == "PENDING" and tr_res in ("HOME_WIN", "AWAY_WIN"):
            desync_settled_logs.append(
                {
                    "id": int(l["id"]),
                    "record_id": int(true_rec["id"]),
                    "match_date": str(true_rec.get("match_date") or l.get("match_date") or ""),
                    "home_team": clean_hkjc_team(str(true_rec.get("home_team") or "")),
                    "away_team": clean_hkjc_team(str(true_rec.get("away_team") or "")),
                    "actual_result": tr_res,
                }
            )
        live_logs.append(l)

    log_clusters = _cluster_duplicate_logs(live_logs)
    dup_log_extras = sum(len(g) - 1 for g, _ in log_clusters)
    extra_logs = dup_log_extras + len(ghost_pending_logs)

    log_groups_out: List[Dict[str, Any]] = []
    for grp, reasons in log_clusters:
        ordered = sorted(
            grp,
            key=lambda x: (
                0 if str(x.get("actual_result") or "").upper() in ("HOME_WIN", "AWAY_WIN") else 1,
                0 if (not is_corrupted_ocr_team(str(x.get("home_team") or "")) and not is_corrupted_ocr_team(str(x.get("away_team") or ""))) else 1,
                int(x["id"]),
            ),
        )
        disp_home = clean_hkjc_team(str(ordered[0].get("home_team") or ""))
        disp_away = clean_hkjc_team(str(ordered[0].get("away_team") or ""))
        log_groups_out.append(
            {
                "reasons": reasons,
                "reason_labels": [_DUP_REASON_ZH.get(x, x) for x in reasons],
                "keep_id": int(ordered[0]["id"]),
                "drop_ids": [int(x["id"]) for x in ordered[1:]],
                "match_date": str(ordered[0].get("match_date") or ""),
                "home_team": disp_home,
                "away_team": disp_away,
            }
        )

    total_cleanable = extra_records + len(corrupted_rec_ids) + len(typo_or_time_fix_ids) + extra_logs + len(desync_settled_logs)
    return {
        "total_records": len(rec_rows),
        "total_logs": len(log_rows),
        "record_duplicate_groups": len(record_groups),
        "extra_records": extra_records + len(corrupted_rec_ids) + len(typo_or_time_fix_ids),
        "typo_or_time_fixes": len(typo_or_time_fix_ids),
        "pending_extra_records": pending_extra_records + sum(
            1 for r in rec_rows if int(r["id"]) in corrupted_rec_ids and str(r.get("result") or "").upper() == "PENDING"
        ),
        "log_duplicate_groups": len(log_groups_out),
        "orphan_logs": len(ghost_pending_logs),
        "extra_logs": extra_logs,
        "ghost_pending_logs": ghost_pending_logs,
        "desync_settled_logs": desync_settled_logs,
        "stale_record_id_logs": stale_record_id_logs,
        "total_cleanable": total_cleanable,
        "record_groups": record_groups,
        "log_groups": log_groups_out,
    }


def cleanup_duplicate_pattern_records() -> Dict[str, Any]:
    """
    Atomically repair database integrity & clean all duplicates/corrupted OCR rows across
    `hkjc_pattern_records` AND `pattern_prediction_logs` in <= 6 batched SQL roundtrips
    (sub-second even on Cloud Neon PostgreSQL from Vercel serverless!):
      1. Merges duplicate `hkjc_pattern_records` (preserving settled results, A/B labels, kickoff times, real leagues, clean names)
         and removes unrecoverable half-cropped OCR garbled records (both PENDING & SETTLED).
      2. Safely relinks every `pattern_prediction_logs.record_id` to its VERIFIED matching record (fixes stale post-restore IDs!).
      3. Deletes corrupted/ghost `PENDING` logs whose match no longer exists in `hkjc_pattern_records` or was `PUSH`.
      4. Deduplicates `pattern_prediction_logs` keeping the original earliest frozen pre-match pick (NEVER overwrites frozen picks!).
      5. Auto-grades any remaining `PENDING` log whose true `hkjc_pattern_records` row is already `HOME_WIN`/`AWAY_WIN` & syncs clean metadata.
    Works identically on SQLite & Cloud Neon PostgreSQL.
    """
    from collections import Counter
    from datetime import datetime, timezone

    record_groups_merged = 0
    records_removed = 0
    logs_relinked = 0
    logs_removed = 0
    orphan_logs_removed = 0
    logs_synced_settled = 0

    with db_session() as conn:
        # Read 1 & 2: Load both tables ONCE in 2 roundtrips; compute ALL phases in memory!
        rec_rows = [
            dict(r)
            for r in conn.execute("SELECT * FROM hkjc_pattern_records ORDER BY id ASC").fetchall()
        ]
        all_logs = [
            dict(r)
            for r in conn.execute("SELECT * FROM pattern_prediction_logs ORDER BY id ASC").fetchall()
        ]

        # ---- Phase 1 & 1b (In-Memory): Merge duplicate records + remove corrupted OCR records ----
        team_freq: Counter[str] = Counter()
        for r in rec_rows:
            team_freq[clean_hkjc_team(str(r.get("home_team") or ""))] += 1
            team_freq[clean_hkjc_team(str(r.get("away_team") or ""))] += 1

        rec_clusters = _cluster_duplicate_rows(rec_rows)
        rec_drop_ids: set[int] = set()
        rec_merged_map: Dict[int, Dict[str, Any]] = {}
        for grp, _reasons in rec_clusters:
            keep, drops, mf = choose_canonical_match_row(grp, team_freq)
            keep_id = int(keep["id"])
            drop_ids = [int(d["id"]) for d in drops]
            if not drop_ids:
                continue
            rec_drop_ids.update(drop_ids)
            rec_merged_map[keep_id] = mf
            record_groups_merged += 1

        corrupted_rec_ids: set[int] = set()
        for r in rec_rows:
            rid = int(r["id"])
            if rid in rec_drop_ids:
                continue
            mf = rec_merged_map.get(rid)
            ht_chk = str(mf["home_team"] if mf else r.get("home_team") or "")
            at_chk = str(mf["away_team"] if mf else r.get("away_team") or "")
            if is_corrupted_ocr_team(ht_chk) or is_corrupted_ocr_team(at_chk):
                corrupted_rec_ids.add(rid)
                rec_merged_map.pop(rid, None)

        all_rec_delete_set = rec_drop_ids | corrupted_rec_ids
        all_rec_delete_ids = sorted(all_rec_delete_set)

        surviving_recs = [dict(r) for r in rec_rows if int(r["id"]) not in all_rec_delete_set]
        pending_midnight_fixes = _compute_pending_midnight_date_fixes(surviving_recs)
        occupied_rec_keys = {
            (str(r["match_date"]), str(r["home_team"]), str(r["away_team"]), str(r["home_line"]))
            for r in surviving_recs
        }

        rec_update_tuples: List[Tuple[Any, ...]] = []
        for r in surviving_recs:
            rid = int(r["id"])
            mf = rec_merged_map.get(rid)
            orig_date = str(r["match_date"])
            orig_ko = r.get("kickoff_time")
            orig_lg = str(r["league"])
            orig_ht = str(r["home_team"])
            orig_at = str(r["away_team"])
            orig_zf = r.get("zheng_fan")
            orig_src = r.get("source_image")

            if mf:
                new_date = str(mf["match_date"])
                new_ko = _sanitize_kickoff_time(mf["kickoff_time"])
                new_ht = clean_hkjc_team(str(mf["home_team"]))
                new_at = clean_hkjc_team(str(mf["away_team"]))
                new_lg = infer_known_hkjc_league(str(mf["league"]), new_ht, new_at)
                new_zf = mf["zheng_fan"]
                new_src = mf["source_image"]
            else:
                new_date = pending_midnight_fixes.get(rid, orig_date)
                new_ko = _sanitize_kickoff_time(orig_ko)
                new_ht = clean_hkjc_team(orig_ht)
                new_at = clean_hkjc_team(orig_at)
                new_lg = infer_known_hkjc_league(orig_lg, new_ht, new_at)
                new_zf = normalize_ab_code(orig_zf)
                new_src = orig_src

            # If a single-row fix didn't change anything at all, skip DB update
            if (
                not mf
                and new_date == orig_date
                and (new_ko or None) == (str(orig_ko).strip() or None if orig_ko is not None else None)
                and new_lg == orig_lg
                and new_ht == orig_ht
                and new_at == orig_at
                and new_zf == orig_zf
            ):
                continue

            old_k = (orig_date, orig_ht, orig_at, str(r["home_line"]))
            new_k = (new_date, new_ht, new_at, str(r["home_line"]))
            if new_k != old_k:
                if new_k in occupied_rec_keys:
                    # Preserve original unique key tuple if another surviving row already occupies target key
                    new_date, new_ht, new_at = orig_date, orig_ht, orig_at
                else:
                    occupied_rec_keys.discard(old_k)
                    occupied_rec_keys.add(new_k)
            rec_update_tuples.append(
                (
                    new_date,
                    new_ko,
                    new_lg,
                    new_ht,
                    new_at,
                    new_zf,
                    new_src,
                    rid,
                )
            )
            r["match_date"] = new_date
            r["kickoff_time"] = new_ko
            r["league"] = new_lg
            r["home_team"] = new_ht
            r["away_team"] = new_at
            r["zheng_fan"] = new_zf
            r["source_image"] = new_src

        # Write 1 & 2: Single batched DELETE + single batched UPDATE on hkjc_pattern_records!
        if all_rec_delete_ids:
            ph_rd = ",".join("?" for _ in all_rec_delete_ids)
            cur_rd = conn.execute(f"DELETE FROM hkjc_pattern_records WHERE id IN ({ph_rd})", all_rec_delete_ids)
            records_removed = int(cur_rd.rowcount or len(all_rec_delete_ids))
        if rec_update_tuples:
            conn.executemany(
                """
                UPDATE hkjc_pattern_records
                SET match_date = ?, kickoff_time = ?, league = ?,
                    home_team = ?, away_team = ?,
                    zheng_fan = ?, source_image = ?
                WHERE id = ?
                """,
                rec_update_tuples,
            )

        # ---- Phase 2, 3 & 4 (In-Memory): Relink, remove ghost/corrupted/dup logs, sync metadata & settlements ----
        rec_by_id, rec_by_date = _build_records_date_index(surviving_recs)
        orig_logs_by_id = {int(l["id"]): dict(l) for l in all_logs}

        ghost_ids: set[int] = set()
        surviving_logs: List[Dict[str, Any]] = []
        for l in all_logs:
            lid = int(l["id"])
            l_res = str(l.get("actual_result") or "PENDING").strip().upper()
            if (
                is_corrupted_ocr_team(str(l.get("home_team") or ""))
                or is_corrupted_ocr_team(str(l.get("away_team") or ""))
            ):
                ghost_ids.add(lid)
                continue
            true_rec = _resolve_true_record_for_log(l, rec_by_id, rec_by_date)
            if true_rec is None:
                if l_res == "PENDING":
                    ghost_ids.add(lid)
                    continue
                l["record_id"] = None
                surviving_logs.append(l)
                continue

            tr_res = str(true_rec.get("result") or "PENDING").strip().upper()
            if l_res == "PENDING" and tr_res == "PUSH":
                ghost_ids.add(lid)
                continue

            tr_id = int(true_rec["id"])
            if l.get("record_id") != tr_id:
                l["record_id"] = tr_id
                logs_relinked += 1
            surviving_logs.append(l)

        log_clusters = _cluster_duplicate_logs(surviving_logs)
        dup_log_drop_ids: set[int] = set()
        for grp, _reasons in log_clusters:
            ordered = sorted(
                grp,
                key=lambda x: (
                    0 if str(x.get("actual_result") or "").upper() in ("HOME_WIN", "AWAY_WIN") else 1,
                    0 if (not is_corrupted_ocr_team(str(x.get("home_team") or "")) and not is_corrupted_ocr_team(str(x.get("away_team") or ""))) else 1,
                    0 if x.get("record_id") is not None else 1,
                    int(x["id"]),
                ),
            )
            for d_log in ordered[1:]:
                dup_log_drop_ids.add(int(d_log["id"]))

        all_log_delete_set = ghost_ids | dup_log_drop_ids
        all_log_delete_ids = sorted(all_log_delete_set)
        orphan_logs_removed = len(ghost_ids)
        logs_removed = len(dup_log_drop_ids)

        final_logs = [l for l in surviving_logs if int(l["id"]) not in dup_log_drop_ids]
        occupied_log_keys = {
            (
                str(orig_logs_by_id[int(l["id"])]["match_date"]),
                str(orig_logs_by_id[int(l["id"])]["home_team"]),
                str(orig_logs_by_id[int(l["id"])]["away_team"]),
                str(orig_logs_by_id[int(l["id"])]["home_line"]),
            )
            for l in final_logs
        }

        settled_ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        log_update_tuples: List[Tuple[Any, ...]] = []
        for l in final_logs:
            lid = int(l["id"])
            orig = orig_logs_by_id[lid]
            linked_rid = l.get("record_id")
            rec_ref = rec_by_id.get(int(linked_rid)) if linked_rid is not None else None

            if rec_ref and are_same_hkjc_match(l, rec_ref):
                tgt_rid: Optional[int] = int(rec_ref["id"])
                tgt_date = str(rec_ref["match_date"])
                rec_ko = _sanitize_kickoff_time(rec_ref.get("kickoff_time"))
                orig_ko = _sanitize_kickoff_time(orig.get("kickoff_time"))
                tgt_ko: Optional[str] = rec_ko or orig_ko
                tgt_ht = clean_hkjc_team(str(rec_ref["home_team"]))
                tgt_at = clean_hkjc_team(str(rec_ref["away_team"]))
                tgt_lg = infer_known_hkjc_league(str(rec_ref["league"]), tgt_ht, tgt_at)
            else:
                tgt_rid = None
                tgt_date = str(orig.get("match_date") or "")
                tgt_ko = _sanitize_kickoff_time(orig.get("kickoff_time"))
                tgt_ht = clean_hkjc_team(str(orig.get("home_team") or ""))
                tgt_at = clean_hkjc_team(str(orig.get("away_team") or ""))
                tgt_lg = infer_known_hkjc_league(str(orig.get("league") or ""), tgt_ht, tgt_at)

            old_k = (str(orig["match_date"]), str(orig["home_team"]), str(orig["away_team"]), str(orig["home_line"]))
            new_k = (tgt_date, tgt_ht, tgt_at, str(orig["home_line"]))
            if new_k != old_k:
                if new_k in occupied_log_keys:
                    tgt_date, tgt_ht, tgt_at = str(orig["match_date"]), str(orig["home_team"]), str(orig["away_team"])
                else:
                    occupied_log_keys.discard(old_k)
                    occupied_log_keys.add(new_k)

            tgt_res = orig.get("actual_result")
            tgt_code = orig.get("actual_code")
            tgt_hit = orig.get("is_hit")
            tgt_pnl = orig.get("pnl")
            tgt_sat = orig.get("settled_at")

            if (
                rec_ref
                and str(orig.get("actual_result") or "PENDING").strip().upper() == "PENDING"
                and str(rec_ref.get("result") or "").strip().upper() in ("HOME_WIN", "AWAY_WIN")
            ):
                res_u = str(rec_ref["result"]).strip().upper()
                win_side = "HOME" if res_u == "HOME_WIN" else "AWAY"
                ps = str(orig.get("pred_side") or "NEUTRAL")
                if ps in ("HOME", "AWAY"):
                    tgt_hit = 1 if ps == win_side else 0
                    used_odds = float(orig["home_odds"]) if ps == "HOME" else float(orig["away_odds"])
                    tgt_pnl = round(used_odds - 1.0, 2) if tgt_hit == 1 else -1.0
                else:
                    tgt_hit = None
                    tgt_pnl = None
                tgt_res = res_u
                tgt_code = normalize_ab_code(rec_ref.get("zheng_fan"))
                tgt_sat = settled_ts
                logs_synced_settled += 1

            changed = (
                orig.get("record_id") != tgt_rid
                or str(orig.get("match_date") or "") != tgt_date
                or (str(orig.get("kickoff_time") or "").strip() or None) != tgt_ko
                or str(orig.get("league") or "") != tgt_lg
                or str(orig.get("home_team") or "") != tgt_ht
                or str(orig.get("away_team") or "") != tgt_at
                or orig.get("actual_result") != tgt_res
                or orig.get("actual_code") != tgt_code
                or orig.get("is_hit") != tgt_hit
                or orig.get("pnl") != tgt_pnl
                or orig.get("settled_at") != tgt_sat
            )
            if changed:
                log_update_tuples.append(
                    (
                        tgt_rid,
                        tgt_date,
                        tgt_ko,
                        tgt_lg,
                        tgt_ht,
                        tgt_at,
                        tgt_res,
                        tgt_code,
                        tgt_hit,
                        tgt_pnl,
                        tgt_sat,
                        lid,
                    )
                )

        # Write 3 & 4: Single batched DELETE + single batched UPDATE on pattern_prediction_logs!
        if all_log_delete_ids:
            ph_ld = ",".join("?" for _ in all_log_delete_ids)
            conn.execute(f"DELETE FROM pattern_prediction_logs WHERE id IN ({ph_ld})", all_log_delete_ids)
        if log_update_tuples:
            conn.executemany(
                """
                UPDATE pattern_prediction_logs
                SET record_id = ?, match_date = ?, kickoff_time = ?,
                    league = ?, home_team = ?, away_team = ?,
                    actual_result = ?, actual_code = ?, is_hit = ?, pnl = ?, settled_at = ?
                WHERE id = ?
                """,
                log_update_tuples,
            )

    return {
        "record_groups_merged": record_groups_merged,
        "records_removed": records_removed,
        "logs_relinked": logs_relinked,
        "logs_removed": logs_removed,
        "orphan_logs_removed": orphan_logs_removed,
        "logs_synced_settled": logs_synced_settled,
        "total_removed": records_removed + logs_removed + orphan_logs_removed,
    }


def get_parlay5_recommendations() -> Dict[str, Any]:
    """
    Evaluate all UNSTARTED (未開波) matches in `hkjc_pattern_records` (result='PENDING')
    using the live 1.0 prediction engine (`🔥 三合一`, `🧠 AI自學習`, `🎯 新睇法`, `🔄 舊睇法`)
    and return ranked candidates with proven backtest quality scores, league-regime stats,
    empirically calibrated single-leg win probabilities, and kickoff timestamps for Cash-Out staggering.
    """
    from datetime import datetime, timedelta, timezone

    hk_tz = timezone(timedelta(hours=8))
    now_hk = datetime.now(hk_tz)
    today_hk = now_hk.strftime("%Y-%m-%d")

    with db_session() as conn:
        settled_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
            ).fetchall()
        ]
        pending_rows = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM hkjc_pattern_records
                WHERE result = 'PENDING'
                ORDER BY match_date ASC,
                         CASE WHEN kickoff_time IS NULL OR kickoff_time = '' THEN '99:99' ELSE kickoff_time END ASC,
                         id ASC
                """
            ).fetchall()
        ]

    ctx = fit_ab_intelligence_context(settled_rows) if settled_rows else {}

    upcoming_candidates: List[Dict[str, Any]] = []
    started_count = 0

    for pr in pending_rows:
        md = str(pr.get("match_date") or "").strip()[:10]
        kt = str(pr.get("kickoff_time") or "").strip()
        kickoff_dt: Optional[datetime] = None
        has_time = False
        if md and re.match(r"^\d{4}-\d{2}-\d{2}$", md):
            m_t = re.match(r"^(\d{1,2}):(\d{2})$", kt)
            if m_t:
                try:
                    hh, mm = int(m_t.group(1)), int(m_t.group(2))
                    if 0 <= hh <= 23 and 0 <= mm <= 59:
                        kickoff_dt = datetime.strptime(f"{md} {hh:02d}:{mm:02d}", "%Y-%m-%d %H:%M").replace(tzinfo=hk_tz)
                        has_time = True
                except Exception:
                    kickoff_dt = None

        if kickoff_dt is not None:
            # Strict unstarted filter (未開波): exclude matches already kicked off!
            if kickoff_dt <= now_hk:
                started_count += 1
                continue
            mins_to_ko = int((kickoff_dt - now_hk).total_seconds() // 60)
            ko_sort_key = kickoff_dt.strftime("%Y-%m-%d %H:%M")
            ko_epoch_ms = int(kickoff_dt.timestamp() * 1000)
        else:
            # Missing kickoff_time: exclude past dates (< today_hk), keep today/future with flag
            if not md or md < today_hk:
                started_count += 1
                continue
            mins_to_ko = None
            ko_sort_key = f"{md} 99:99"
            ko_epoch_ms = None

        ho = round(float(pr.get("home_odds") or 1.9), 2)
        ao = round(float(pr.get("away_odds") or 1.9), 2)
        hl = normalize_hkjc_line(str(pr.get("home_line") or ""))
        al = normalize_hkjc_line(str(pr.get("away_line") or ""))
        lg = clean_hkjc_league(str(pr.get("league") or "").strip())
        ht = clean_hkjc_team(str(pr.get("home_team") or "").strip())
        at = clean_hkjc_team(str(pr.get("away_team") or "").strip())
        kt = _sanitize_kickoff_time(kt) or ""
        if is_corrupted_ocr_team(ht) or is_corrupted_ocr_team(at):
            continue

        fx_norm = {
            "match_date": md,
            "kickoff_time": kt or None,
            "league": lg,
            "home_team": ht,
            "away_team": at,
            "home_line": hl,
            "home_odds": ho,
            "away_line": al,
            "away_odds": ao,
        }
        try:
            pred = predict_fixture_with_ab_engine(fx_norm, ctx, include_league_model=False)
        except Exception:
            continue

        cs = pred.get("league_cycle_state") or {}
        cy = cs.get("current_code") if isinstance(cs, dict) else None
        stay_rate = float(cs.get("stay_rate_pct") or 50.0) if isinstance(cs, dict) else 50.0
        just_sw = bool(cs.get("just_switched")) if isinstance(cs, dict) else False
        lg_streak = int(cs.get("streak") or 0) if isinstance(cs, dict) else 0

        sd = pred.get("strict_dir_view") or {}
        ai = pred.get("ai_hmm_view") or {}

        if cy in ("A", "B"):
            st = (sd.get("loop_tiers") or {}).get(cy) or {}
            sc = (sd.get("ab_conditional") or {}).get(cy) or {}
            new_rec = (
                st["side"]
                if (st.get("tier") not in (None, "NONE") and st.get("side") in ("HOME", "AWAY"))
                else str(sc.get("recommendation") or "NEUTRAL")
            )
            new_p = (
                float(sc.get("home_prob_pct", 50.0))
                if new_rec == "HOME"
                else (float(sc.get("away_prob_pct", 50.0)) if new_rec == "AWAY" else max(float(sc.get("home_prob_pct", 50.0)), float(sc.get("away_prob_pct", 50.0))))
            )
            new_pair_n = int(sc.get("exact_pair_home") or 0) + int(sc.get("exact_pair_away") or 0)

            lt = (pred.get("loop_tiers") or {}).get(cy) or {}
            lc = (pred.get("ab_conditional") or {}).get(cy) or {}
            old_rec = (
                lt["side"]
                if (lt.get("tier") not in (None, "NONE") and lt.get("side") in ("HOME", "AWAY"))
                else str(lc.get("recommendation") or "NEUTRAL")
            )
            old_p = (
                float(lc.get("home_prob_pct", 50.0))
                if old_rec == "HOME"
                else (float(lc.get("away_prob_pct", 50.0)) if old_rec == "AWAY" else max(float(lc.get("home_prob_pct", 50.0)), float(lc.get("away_prob_pct", 50.0))))
            )
        else:
            new_rec = str(sd.get("recommendation") or "NEUTRAL")
            new_p = float(sd.get("win_prob_pct") or 50.0)
            new_pair_n = 0
            old_rec = str(pred.get("recommendation") or "NEUTRAL")
            old_p = float(pred.get("win_prob_pct") or 50.0)

        ai_rec = str(ai.get("recommendation") or "NEUTRAL")
        ai_p = float(ai.get("win_prob_pct") or 50.0)
        is_trifecta = bool(ai.get("is_trifecta"))
        hmm_a = float(ai.get("hmm_prob_a_pct") or 50.0)
        hmm_b = float(ai.get("hmm_prob_b_pct") or 50.0)
        hmm_conf = max(hmm_a, hmm_b)

        both_agree = bool(new_rec in ("HOME", "AWAY") and new_rec == old_rec)
        disagree = bool(new_rec in ("HOME", "AWAY") and old_rec in ("HOME", "AWAY") and new_rec != old_rec)

        # Canonical pick side: prefer AI when active, else Both-Agree side
        if is_trifecta and ai_rec in ("HOME", "AWAY"):
            pick_side = ai_rec
        elif ai_rec in ("HOME", "AWAY") and not disagree:
            pick_side = ai_rec
        elif both_agree:
            pick_side = new_rec
        elif ai_rec in ("HOME", "AWAY"):
            pick_side = ai_rec
        else:
            pick_side = "NEUTRAL"

        pick_team = ht if pick_side == "HOME" else (at if pick_side == "AWAY" else None)
        pick_line = hl if pick_side == "HOME" else (al if pick_side == "AWAY" else hl)
        pick_odds = ho if pick_side == "HOME" else (ao if pick_side == "AWAY" else min(ho, ao))
        is_quarter_ball = "/" in str(pick_line or "")
        is_away_fav = bool(pick_side == "AWAY" and "-" in str(pick_line or ""))
        unified_tier = (
            "S"
            if (is_trifecta and not disagree and pick_odds <= 2.00 + 1e-6)
            else (
                "A"
                if (ai_rec in ("HOME", "AWAY") and not disagree and pick_odds <= 2.00 + 1e-6)
                else "PASS"
            )
        )

        # Classify tier & rejection reasons (directly grounded in 982-match zero-leakage backtest!)
        reject_reason: Optional[str] = None
        if disagree:
            tier_code = "DISAGREE"
            tier_label = "🔴 新舊唱反調（建議剔除）"
            reject_reason = f"新睇法({ '買主' if new_rec == 'HOME' else '買客' } {new_p:.1f}%) 與 舊睇法({ '買主' if old_rec == 'HOME' else '買客' } {old_p:.1f}%) 唱反調，實測勝率僅 ~33–44%"
        elif is_trifecta:
            tier_code = "TRIFECTA"
            tier_label = "🔥 三合一鐵膽"
        elif ai_rec in ("HOME", "AWAY"):
            tier_code = "AI_STRONG"
            tier_label = "🧠 AI 自學習精選"
        elif both_agree:
            tier_code = "BOTH_AGREE"
            tier_label = "✅ 新＋舊雙一致"
        else:
            tier_code = "WEAK"
            tier_label = "⏸️ 訊號不足／觀望"
            reject_reason = "未達 AI ≥60% 或新舊雙一致門檻（單邊觀望場實測 ROI ≈ 0%）"

        # Composite quality score matching our winning backtest `score_smart`!
        q_score = ai_p
        if is_trifecta:
            q_score += 18.0
        elif both_agree:
            q_score += 8.0
        q_score += (hmm_conf - 50.0) * 0.25
        if new_pair_n >= 2:
            q_score += 3.0
        if pick_odds >= 2.02:
            q_score -= 4.0
        if just_sw:
            q_score -= 5.0
        if disagree:
            q_score -= 30.0
        elif tier_code == "WEAK":
            q_score -= 20.0

        # Empirically calibrated realistic win probability (conservative, grounded in 982-match OOS backtest)
        if is_trifecta:
            cal_p = 66.5
            if hmm_conf >= 70.0:
                cal_p += 3.5
            if pick_odds <= 1.98:
                cal_p += 2.0
            if ai_p >= 65.0:
                cal_p += 1.5
            cal_p = min(74.5, cal_p)
        elif tier_code == "AI_STRONG":
            cal_p = 61.5 + max(0.0, min(7.0, (ai_p - 60.0) * 0.65))
            if pick_odds > 2.00:
                cal_p -= 2.0
            cal_p = min(69.5, max(58.0, cal_p))
        elif tier_code == "BOTH_AGREE":
            cal_p = 59.5 + (1.5 if pick_odds <= 1.98 else -1.5)
        elif disagree:
            cal_p = 48.0
        else:
            cal_p = 51.0

        # Also provide bookmaker implied fair win probability (stripping ~6% HKJC overround)
        implied_fair_p = round((1.0 / max(1.10, pick_odds)) / 1.06 * 100.0, 1)

        upcoming_candidates.append(
            {
                "id": int(pr["id"]),
                "match_date": md,
                "kickoff_time": kt or None,
                "has_kickoff_time": has_time,
                "kickoff_sort_key": ko_sort_key,
                "kickoff_epoch_ms": ko_epoch_ms,
                "minutes_to_kickoff": mins_to_ko,
                "league": lg,
                "home_team": ht,
                "away_team": at,
                "home_line": hl,
                "home_odds": ho,
                "away_line": al,
                "away_odds": ao,
                "pick_side": pick_side,
                "pick_team": pick_team,
                "pick_line": pick_line,
                "pick_odds": pick_odds,
                "is_quarter_ball": is_quarter_ball,
                "is_away_fav": is_away_fav,
                "unified_tier": unified_tier,
                "tier_code": tier_code,
                "tier_label": tier_label,
                "reject_reason": reject_reason,
                "is_trifecta": is_trifecta,
                "both_agree": both_agree,
                "disagree": disagree,
                "cycle_code": cy,
                "league_streak": lg_streak,
                "league_stay_rate_pct": round(stay_rate, 1),
                "just_switched": just_sw,
                "hmm_conf_pct": round(hmm_conf, 1),
                "new_rec": new_rec,
                "new_prob_pct": round(new_p, 1),
                "new_pair_samples": new_pair_n,
                "old_rec": old_rec,
                "old_prob_pct": round(old_p, 1),
                "ai_rec": ai_rec,
                "ai_prob_pct": round(ai_p, 1),
                "calibrated_win_prob_pct": round(cal_p, 1),
                "implied_fair_prob_pct": implied_fair_p,
                "quality_score": round(q_score, 2),
            }
        )

    upcoming_candidates.sort(key=lambda x: (-x["quality_score"], x["kickoff_sort_key"], x["id"]))

    return {
        "generated_at_hk": now_hk.strftime("%Y-%m-%d %H:%M"),
        "total_pending_in_db": len(pending_rows),
        "started_excluded_count": started_count,
        "upcoming_total": len(upcoming_candidates),
        "trifecta_count": sum(1 for c in upcoming_candidates if c["is_trifecta"]),
        "ai_eligible_count": sum(1 for c in upcoming_candidates if c["tier_code"] in ("TRIFECTA", "AI_STRONG")),
        "agree_eligible_count": sum(1 for c in upcoming_candidates if c["tier_code"] in ("TRIFECTA", "AI_STRONG", "BOTH_AGREE")),
        "disagree_count": sum(1 for c in upcoming_candidates if c["disagree"]),
        "candidates": upcoming_candidates,
    }


# ---------------------------------------------------------------------------
# Automatic Periodic Maintenance & Self-Learning Chinese Typo Watchdog
# ---------------------------------------------------------------------------
def _ensure_kv_table(conn: Any) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS system_kv_state (
            k TEXT PRIMARY KEY,
            v TEXT NOT NULL,
            updated_at TEXT
        )
        """
    )


def _kv_get_json(conn: Any, key: str, default: Any) -> Any:
    _ensure_kv_table(conn)
    row = conn.execute("SELECT v FROM system_kv_state WHERE k = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row[0])
    except Exception:
        return default


def _kv_set_json(conn: Any, key: str, val: Any) -> None:
    from datetime import datetime, timezone

    _ensure_kv_table(conn)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    payload = json.dumps(val, ensure_ascii=False)
    conn.execute(
        """
        INSERT INTO system_kv_state (k, v, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at
        """,
        (key, payload, now_iso),
    )


def sync_learned_aliases_from_db() -> Tuple[Dict[str, str], set[str]]:
    """Load persisted user-confirmed OCR aliases & ignored teams into runtime cleaner."""
    with db_session() as conn:
        aliases_raw = _kv_get_json(conn, "learned_team_aliases", {})
        ignores_raw = _kv_get_json(conn, "ignored_zh_suspects", [])
    aliases = {str(k): str(v) for k, v in (aliases_raw or {}).items() if k and v}
    ignores = {str(x) for x in (ignores_raw or []) if x}
    register_learned_team_aliases(aliases)
    return aliases, ignores


def run_auto_maintenance(
    force: bool = False,
    auto_fix: bool = True,
    interval_hours: float = 12.0,
    trigger: str = "app_open",
) -> Dict[str, Any]:
    """
    Periodic automated database health watchdog (runs via daily Vercel Cron at 04:00 HKT
    AND automatically on app open whenever >= 12 hours have elapsed since last run, or on-demand!).
      1. Loads self-learned Chinese OCR aliases from DB so previous user fixes auto-apply forever.
      2. Audits duplicates, known Chinese OCR typos, unknown leagues, and ghost/desynced logs.
      3. When due (or force=True) & auto_fix=True, silently auto-fixes all 100%-safe issues.
      4. Runs zero-false-positive suspected Chinese OCR typo detector to surface any brand-new
         unseen typos for 1-click user confirmation.
    """
    from datetime import datetime, timedelta, timezone

    aliases, ignores = sync_learned_aliases_from_db()
    now_utc = datetime.now(timezone.utc)
    now_hk = now_utc + timedelta(hours=8)

    with db_session() as conn:
        state = _kv_get_json(conn, "maintenance_state", {}) or {}

    last_run_iso = str(state.get("last_run_at") or "").strip()
    is_due = force or not last_run_iso
    if not is_due and last_run_iso:
        try:
            last_dt = datetime.fromisoformat(last_run_iso.replace("Z", "+00:00"))
            elapsed_h = (now_utc - last_dt).total_seconds() / 3600.0
            if elapsed_h >= interval_hours:
                is_due = True
        except Exception:
            is_due = True

    auto_cleaned_now = False
    cleanup_summary: Optional[Dict[str, Any]] = None
    pre_audit = audit_duplicate_pattern_records()
    pre_cleanable = int(pre_audit.get("total_cleanable") or 0)

    if auto_fix and (is_due or pre_cleanable > 0):
        if pre_cleanable > 0:
            cleanup_summary = cleanup_duplicate_pattern_records()
            auto_cleaned_now = True
        post_audit = audit_duplicate_pattern_records()
    else:
        post_audit = pre_audit

    with db_session() as conn:
        rec_rows = [
            dict(r)
            for r in conn.execute("SELECT id, match_date, league, home_team, away_team, result FROM hkjc_pattern_records").fetchall()
        ]
        log_rows = [
            dict(r)
            for r in conn.execute("SELECT id, match_date, league, home_team, away_team, actual_result FROM pattern_prediction_logs").fetchall()
        ]

    suspected_zh = detect_suspected_zh_typos(rec_rows, log_rows, ignored_teams=ignores)

    if is_due or auto_cleaned_now:
        next_state = {
            "last_run_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "last_run_hk": now_hk.strftime("%Y-%m-%d %H:%M"),
            "last_trigger": trigger,
            "last_pre_cleanable": pre_cleanable,
            "last_auto_fixed": pre_cleanable if auto_cleaned_now else 0,
            "last_cleanup": cleanup_summary,
            "suspected_zh_count": len(suspected_zh),
            "interval_hours": interval_hours,
        }
        with db_session() as conn:
            _kv_set_json(conn, "maintenance_state", next_state)
        state = next_state

    return {
        "ok": True,
        "ran_now": bool(is_due or auto_cleaned_now),
        "auto_cleaned_now": auto_cleaned_now,
        "auto_fixed_count": pre_cleanable if auto_cleaned_now else 0,
        "cleanup_summary": cleanup_summary,
        "remaining_cleanable": int(post_audit.get("total_cleanable") or 0),
        "total_records": int(post_audit.get("total_records") or len(rec_rows)),
        "total_logs": int(post_audit.get("total_logs") or len(log_rows)),
        "suspected_zh_typos": suspected_zh,
        "suspected_zh_count": len(suspected_zh),
        "learned_aliases_count": len(aliases),
        "last_run_hk": state.get("last_run_hk") or now_hk.strftime("%Y-%m-%d %H:%M"),
        "last_trigger": state.get("last_trigger") or trigger,
        "schedule_note": "每日 04:00 雲端自動體檢 ＋ 每次開 App (每 12 小時) 自動檢查",
    }


def apply_user_zh_team_fix(wrong_name: str, correct_name: str) -> Dict[str, Any]:
    """
    User 1-click confirms a suspected Chinese OCR typo fix (`wrong_name -> correct_name`):
      1. Persists the alias into `system_kv_state['learned_team_aliases']` & runtime cleaner.
      2. Updates all matching rows across `hkjc_pattern_records`, `pattern_prediction_logs`, and `live_bet_legs`.
      3. Runs `cleanup_duplicate_pattern_records()` immediately in case fixing the typo revealed a hidden duplicate!
    """
    w = str(wrong_name or "").strip()
    c = str(correct_name or "").strip()
    if not w or not c:
        raise ValueError("請填寫原本錯字同正確中文隊名")
    if w == c:
        raise ValueError("新舊隊名相同，無需修改")

    with db_session() as conn:
        aliases = _kv_get_json(conn, "learned_team_aliases", {}) or {}
        aliases[w] = c
        _kv_set_json(conn, "learned_team_aliases", aliases)

        ignores = _kv_get_json(conn, "ignored_zh_suspects", []) or []
        if w in ignores:
            ignores = [x for x in ignores if x != w]
            _kv_set_json(conn, "ignored_zh_suspects", ignores)

        # Also update live_bet_legs immediately if present
        try:
            conn.execute("UPDATE live_bet_legs SET home_team = ? WHERE home_team = ?", (c, w))
            conn.execute("UPDATE live_bet_legs SET away_team = ? WHERE away_team = ?", (c, w))
        except Exception:
            pass

    register_learned_team_aliases({w: c})
    # Cleanup handles UNIQUE-key-safe renaming + merging any newly exposed duplicate matches & logs!
    cleanup_res = cleanup_duplicate_pattern_records()
    health = run_auto_maintenance(force=True, auto_fix=False, trigger="user_zh_fix")
    return {
        "ok": True,
        "wrong_name": w,
        "correct_name": c,
        "cleanup": cleanup_res,
        "health": health,
    }


def ignore_zh_suspect_team(team_name: str) -> Dict[str, Any]:
    """Mark a flagged rare team name as a genuine club so the watchdog won't alert on it again."""
    t = str(team_name or "").strip()
    if not t:
        raise ValueError("隊名不能為空")
    with db_session() as conn:
        ignores = _kv_get_json(conn, "ignored_zh_suspects", []) or []
        if t not in ignores:
            ignores.append(t)
            _kv_set_json(conn, "ignored_zh_suspects", ignores)
    health = run_auto_maintenance(force=False, auto_fix=False, trigger="user_ignore")
    return {"ok": True, "ignored": t, "health": health}
