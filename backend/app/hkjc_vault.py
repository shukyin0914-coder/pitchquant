from __future__ import annotations

import csv
import io
from datetime import datetime
from typing import Any, Dict, List, Optional

from .config import LEAGUES
from .database import db_session
from .ingestion import upsert_matches
from .models.analytics import _MODEL_CACHE, get_fitted_models, remove_overround
from .models.dixon_coles import DixonColesModel


def _infer_season(match_date: str) -> str:
    """Infer football season code like '2627' from YYYY-MM-DD."""
    try:
        dt = datetime.strptime(match_date[:10], "%Y-%m-%d")
        y = dt.year
        if dt.month >= 7:
            return f"{str(y)[2:]}{str(y + 1)[2:]}"
        else:
            return f"{str(y - 1)[2:]}{str(y)[2:]}"
    except Exception:
        return "2627"


def record_hkjc_snapshot(
    league_code: str,
    match_date: str,
    home_team: str,
    away_team: str,
    match_code: Optional[str] = None,
    kickoff_time: Optional[str] = None,
    stage: str = "SNAPSHOT",
    had_h: Optional[float] = None,
    had_d: Optional[float] = None,
    had_a: Optional[float] = None,
    hdc_line: Optional[float] = None,
    hdc_h: Optional[float] = None,
    hdc_a: Optional[float] = None,
    hil_line: Optional[float] = 2.5,
    hil_over: Optional[float] = None,
    hil_under: Optional[float] = None,
    btts_y: Optional[float] = None,
    btts_n: Optional[float] = None,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    lg = league_code.strip().upper()
    ht = home_team.strip()
    at = away_team.strip()
    dt = match_date.strip()[:10]
    season = _infer_season(dt)

    with db_session() as conn:
        existing = conn.execute(
            """
            SELECT id FROM hkjc_fixtures
            WHERE league_code = ? AND match_date = ? AND home_team = ? AND away_team = ?
            """,
            (lg, dt, ht, at),
        ).fetchone()

        if existing:
            fixture_id = int(existing["id"])
            if match_code or kickoff_time:
                conn.execute(
                    """
                    UPDATE hkjc_fixtures
                    SET match_code = COALESCE(?, match_code),
                        kickoff_time = COALESCE(?, kickoff_time)
                    WHERE id = ?
                    """,
                    (match_code, kickoff_time, fixture_id),
                )
        else:
            cur = conn.execute(
                """
                INSERT INTO hkjc_fixtures (
                    match_code, league_code, season, match_date, kickoff_time, home_team, away_team
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (match_code, lg, season, dt, kickoff_time, ht, at),
            )
            fixture_id = int(cur.lastrowid)

        # Auto-label first snapshot as OPENING if stage is default SNAPSHOT
        snap_cnt = conn.execute(
            "SELECT COUNT(*) FROM hkjc_odds_snapshots WHERE fixture_id = ?",
            (fixture_id,),
        ).fetchone()[0]
        eff_stage = "OPENING" if (snap_cnt == 0 and stage == "SNAPSHOT") else stage.upper()

        cur_s = conn.execute(
            """
            INSERT INTO hkjc_odds_snapshots (
                fixture_id, stage, had_h, had_d, had_a,
                hdc_line, hdc_h, hdc_a,
                hil_line, hil_over, hil_under,
                btts_y, btts_n, note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                fixture_id,
                eff_stage,
                had_h,
                had_d,
                had_a,
                hdc_line,
                hdc_h,
                hdc_a,
                hil_line,
                hil_over,
                hil_under,
                btts_y,
                btts_n,
                note,
            ),
        )
        snap_id = int(cur_s.lastrowid)

    return {"fixture_id": fixture_id, "snapshot_id": snap_id, "stage": eff_stage}


def _compute_movement_summary(snapshots: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not snapshots:
        return {
            "snapshot_count": 0,
            "opening": None,
            "latest": None,
            "hdc_line_delta": None,
            "hdc_h_delta": None,
            "hdc_a_delta": None,
            "hdc_overround_pct": None,
            "had_overround_pct": None,
            "steam_signal": None,
        }

    opening = snapshots[0]
    latest = snapshots[-1]

    hdc_line_delta = None
    if opening.get("hdc_line") is not None and latest.get("hdc_line") is not None:
        hdc_line_delta = round(float(latest["hdc_line"]) - float(opening["hdc_line"]), 2)

    hdc_h_delta = None
    if opening.get("hdc_h") is not None and latest.get("hdc_h") is not None:
        hdc_h_delta = round(float(latest["hdc_h"]) - float(opening["hdc_h"]), 3)

    hdc_a_delta = None
    if opening.get("hdc_a") is not None and latest.get("hdc_a") is not None:
        hdc_a_delta = round(float(latest["hdc_a"]) - float(opening["hdc_a"]), 3)

    _, hdc_overround = remove_overround([latest.get("hdc_h"), latest.get("hdc_a")])
    _, had_overround = remove_overround([latest.get("had_h"), latest.get("had_d"), latest.get("had_a")])

    steam_signal = None
    if hdc_line_delta is not None and abs(hdc_line_delta) >= 0.25:
        steam_signal = "主隊升盤熱錢" if hdc_line_delta < 0 else "客隊升盤熱錢"
    elif hdc_h_delta is not None and hdc_h_delta <= -0.08:
        steam_signal = f"主盤跌水 ({hdc_h_delta:+.2f})"
    elif hdc_a_delta is not None and hdc_a_delta <= -0.08:
        steam_signal = f"客盤跌水 ({hdc_a_delta:+.2f})"

    return {
        "snapshot_count": len(snapshots),
        "opening": opening,
        "latest": latest,
        "hdc_line_delta": hdc_line_delta,
        "hdc_h_delta": hdc_h_delta,
        "hdc_a_delta": hdc_a_delta,
        "hdc_overround_pct": hdc_overround,
        "had_overround_pct": had_overround,
        "steam_signal": steam_signal,
    }


def _quick_hdc_ev(league_code: str, home_team: str, away_team: str, latest: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not latest or latest.get("hdc_line") is None or (not latest.get("hdc_h") and not latest.get("hdc_a")):
        return None
    try:
        dc, _, matches = get_fitted_models(league_code)
        if not matches or not dc.fitted:
            return None
        mat, _, _ = dc.scoreline_matrix(home_team, away_team)
        line = float(latest["hdc_line"])
        ah_p = DixonColesModel.asian_handicap_probs(mat, line)

        best = None
        if latest.get("hdc_h"):
            ev_h, _ = DixonColesModel.asian_handicap_ev(ah_p["home"], float(latest["hdc_h"]))
            best = {
                "side": "H",
                "label": f"主 {line:+.2f}",
                "odds": float(latest["hdc_h"]),
                "fair_odds": ah_p["home"]["fair_odds"],
                "ev_pct": round(ev_h * 100.0, 2),
            }
        if latest.get("hdc_a"):
            ev_a, _ = DixonColesModel.asian_handicap_ev(ah_p["away"], float(latest["hdc_a"]))
            cand = {
                "side": "A",
                "label": f"客 {-line:+.2f}",
                "odds": float(latest["hdc_a"]),
                "fair_odds": ah_p["away"]["fair_odds"],
                "ev_pct": round(ev_a * 100.0, 2),
            }
            if best is None or cand["ev_pct"] > best["ev_pct"]:
                best = cand
        return best
    except Exception:
        return None


def list_hkjc_vault(
    status: Optional[str] = None,
    league_code: Optional[str] = None,
) -> Dict[str, Any]:
    sql = "SELECT * FROM hkjc_fixtures WHERE 1=1"
    params: List[Any] = []
    if status and status != "ALL":
        sql += " AND status = ?"
        params.append(status.upper())
    if league_code and league_code != "ALL":
        sql += " AND league_code = ?"
        params.append(league_code.upper())
    sql += " ORDER BY match_date DESC, id DESC LIMIT 200"

    with db_session() as conn:
        fixtures = [dict(r) for r in conn.execute(sql, params).fetchall()]
        total_fixtures = conn.execute("SELECT COUNT(*) FROM hkjc_fixtures").fetchone()[0]
        total_snapshots = conn.execute("SELECT COUNT(*) FROM hkjc_odds_snapshots").fetchone()[0]
        finished_count = conn.execute(
            "SELECT COUNT(*) FROM hkjc_fixtures WHERE status = 'FINISHED'"
        ).fetchone()[0]
        synced_count = conn.execute(
            "SELECT COUNT(*) FROM hkjc_fixtures WHERE synced_to_matches = 1"
        ).fetchone()[0]

        out = []
        for fx in fixtures:
            snaps = [
                dict(s)
                for s in conn.execute(
                    "SELECT * FROM hkjc_odds_snapshots WHERE fixture_id = ? ORDER BY captured_at ASC, id ASC",
                    (fx["id"],),
                ).fetchall()
            ]
            mv = _compute_movement_summary(snaps)
            ev_preview = _quick_hdc_ev(fx["league_code"], fx["home_team"], fx["away_team"], mv["latest"])
            lg_meta = LEAGUES.get(fx["league_code"], {"short_zh": fx["league_code"], "flag": "⚽"})
            out.append(
                {
                    **fx,
                    "league_name": lg_meta.get("short_zh", fx["league_code"]),
                    "flag": lg_meta.get("flag", "⚽"),
                    **mv,
                    "model_hdc_best": ev_preview,
                    "snapshots": snaps,
                }
            )

    return {
        "summary": {
            "total_fixtures": total_fixtures,
            "total_snapshots": total_snapshots,
            "upcoming": total_fixtures - finished_count,
            "finished": finished_count,
            "synced_to_backtest_db": synced_count,
        },
        "fixtures": out,
    }


def settle_hkjc_fixture(
    fixture_id: int,
    fthg: int,
    ftag: int,
    sync_to_matches: bool = True,
) -> Dict[str, Any]:
    with db_session() as conn:
        fx = conn.execute("SELECT * FROM hkjc_fixtures WHERE id = ?", (fixture_id,)).fetchone()
        if not fx:
            raise ValueError("Fixture not found")
        fx_d = dict(fx)
        latest = conn.execute(
            "SELECT * FROM hkjc_odds_snapshots WHERE fixture_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1",
            (fixture_id,),
        ).fetchone()
        latest_d = dict(latest) if latest else {}

        conn.execute(
            "UPDATE hkjc_fixtures SET fthg = ?, ftag = ?, status = 'FINISHED', synced_to_matches = ? WHERE id = ?",
            (fthg, ftag, 1 if sync_to_matches else fx_d["synced_to_matches"], fixture_id),
        )

    synced = False
    if sync_to_matches:
        ftr = "H" if fthg > ftag else ("A" if ftag > fthg else "D")
        had_h = latest_d.get("had_h")
        had_d = latest_d.get("had_d")
        had_a = latest_d.get("had_a")
        hil_o = latest_d.get("hil_over") if (latest_d.get("hil_line") in (None, 2.5)) else None
        hil_u = latest_d.get("hil_under") if (latest_d.get("hil_line") in (None, 2.5)) else None
        hdc_line = latest_d.get("hdc_line")
        hdc_h = latest_d.get("hdc_h")
        hdc_a = latest_d.get("hdc_a")
        btts_y = latest_d.get("btts_y")
        btts_n = latest_d.get("btts_n")

        rec = (
            fx_d["league_code"],
            fx_d["season"],
            fx_d["match_date"],
            fx_d["home_team"],
            fx_d["away_team"],
            fthg,
            ftag,
            ftr,
            None, None, None, None, None, None, None, None, None, None, None, None,
            None, None, None, None, None, None, had_h, had_d, had_a, None, None, None,
            None, None, None, None, hil_o, hil_u, None, None,
            hdc_line, None, None, None, None, hdc_h, hdc_a, None, None,
            btts_y, btts_n,
            "hkjc",
        )
        upsert_matches([rec])
        _MODEL_CACHE.clear()
        synced = True

    return {
        "fixture_id": fixture_id,
        "status": "FINISHED",
        "score": f"{fthg}-{ftag}",
        "synced_to_matches": synced,
    }


def delete_hkjc_fixture(fixture_id: int) -> None:
    with db_session() as conn:
        conn.execute("DELETE FROM hkjc_odds_snapshots WHERE fixture_id = ?", (fixture_id,))
        cur = conn.execute("DELETE FROM hkjc_fixtures WHERE id = ?", (fixture_id,))
        if cur.rowcount == 0:
            raise ValueError("Fixture not found")


def export_hkjc_vault_csv() -> str:
    data = list_hkjc_vault()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "MatchCode",
            "League",
            "Season",
            "Date",
            "Kickoff",
            "HomeTeam",
            "AwayTeam",
            "Status",
            "FTHG",
            "FTAG",
            "Snapshots",
            "Open_HDC_Line",
            "Open_HDC_H",
            "Open_HDC_A",
            "Close_HDC_Line",
            "Close_HDC_H",
            "Close_HDC_A",
            "HDC_Line_Shift",
            "HDC_H_Delta",
            "Close_HAD_H",
            "Close_HAD_D",
            "Close_HAD_A",
            "Close_OU25_Over",
            "Close_OU25_Under",
            "Close_BTTS_Y",
            "Close_BTTS_N",
        ]
    )
    for fx in data["fixtures"]:
        op = fx.get("opening") or {}
        cl = fx.get("latest") or {}
        writer.writerow(
            [
                fx.get("match_code") or "",
                fx["league_code"],
                fx["season"],
                fx["match_date"],
                fx.get("kickoff_time") or "",
                fx["home_team"],
                fx["away_team"],
                fx["status"],
                fx["fthg"] if fx["fthg"] is not None else "",
                fx["ftag"] if fx["ftag"] is not None else "",
                fx["snapshot_count"],
                op.get("hdc_line") if op.get("hdc_line") is not None else "",
                op.get("hdc_h") or "",
                op.get("hdc_a") or "",
                cl.get("hdc_line") if cl.get("hdc_line") is not None else "",
                cl.get("hdc_h") or "",
                cl.get("hdc_a") or "",
                fx.get("hdc_line_delta") if fx.get("hdc_line_delta") is not None else "",
                fx.get("hdc_h_delta") if fx.get("hdc_h_delta") is not None else "",
                cl.get("had_h") or "",
                cl.get("had_d") or "",
                cl.get("had_a") or "",
                cl.get("hil_over") or "",
                cl.get("hil_under") or "",
                cl.get("btts_y") or "",
                cl.get("btts_n") or "",
            ]
        )
    return "\ufeff" + buf.getvalue()
