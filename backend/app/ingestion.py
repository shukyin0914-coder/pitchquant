from __future__ import annotations

import asyncio
import csv
import io
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple

import httpx

from .config import DEFAULT_LEAGUES, DEFAULT_SEASONS, FOOTBALL_DATA_URL, FOOTBALL_DATA_WORLD_URL, LEAGUES
from .database import db_session


def _parse_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = str(val).strip()
    if not s or s.lower() in {"nan", "none", "null", "-", ""}:
        return None
    try:
        v = float(s)
        if v <= 0 and not s.startswith("-"):
            return None
        return v
    except ValueError:
        return None


def _parse_line(val: Any) -> Optional[float]:
    """Parse handicap line (can be 0, negative, or positive)."""
    if val is None:
        return None
    s = str(val).strip()
    if not s or s.lower() in {"nan", "none", "null", ""}:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _parse_int(val: Any) -> Optional[int]:
    if val is None:
        return None
    s = str(val).strip()
    if not s or s.lower() in {"nan", "none", "null", ""}:
        return None
    try:
        return int(float(s))
    except ValueError:
        return None


def _parse_date(val: str) -> Optional[str]:
    if not val:
        return None
    s = val.strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d", "%Y/%m/%d", "%m/%d/%Y"):
        try:
            dt = datetime.strptime(s, fmt)
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def _pick(row: Dict[str, str], *keys: str) -> Optional[str]:
    for k in keys:
        if k in row and row[k] is not None and str(row[k]).strip() != "":
            return str(row[k]).strip()
    return None


def parse_football_data_csv(
    csv_text: str,
    league_code: str,
    season: str,
    source: str = "football-data.co.uk",
) -> List[Tuple[Any, ...]]:
    # Strip UTF-8 BOM if present
    cleaned = csv_text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(cleaned))
    records: List[Tuple[Any, ...]] = []

    for raw_row in reader:
        if not raw_row:
            continue
        # Normalize keys (strip whitespace)
        row = {
            (k.strip() if k else ""): (v.strip() if isinstance(v, str) else v)
            for k, v in raw_row.items()
            if k is not None
        }

        home_team = _pick(row, "HomeTeam", "Home", "home_team", "主隊")
        away_team = _pick(row, "AwayTeam", "Away", "away_team", "客隊")
        date_str = _parse_date(_pick(row, "Date", "match_date", "日期") or "")
        fthg = _parse_int(_pick(row, "FTHG", "HG", "fthg", "home_goals"))
        ftag = _parse_int(_pick(row, "FTAG", "AG", "ftag", "away_goals"))

        if not home_team or not away_team or not date_str or fthg is None or ftag is None:
            continue

        ftr = _pick(row, "FTR", "Res", "ftr")
        if ftr not in {"H", "D", "A"}:
            ftr = "H" if fthg > ftag else ("A" if ftag > fthg else "D")

        # Derive season code automatically for multi-season world CSVs (e.g. "2025" -> "2526", "2024/2025" -> "2425")
        row_season = season
        if season == "ALL":
            raw_sn = _pick(row, "Season", "season") or ""
            if "/" in raw_sn:
                parts = raw_sn.split("/")
                if len(parts) == 2 and len(parts[0]) >= 4 and len(parts[1]) >= 2:
                    row_season = parts[0][-2:] + parts[1][-2:]
            elif len(raw_sn) == 4 and raw_sn.isdigit():
                yr = int(raw_sn)
                row_season = f"{yr % 100:02d}{(yr + 1) % 100:02d}"
            else:
                yr = int(date_str[:4])
                row_season = f"{yr % 100:02d}{(yr + 1) % 100:02d}"
            # Keep recent multi-year history (>= 2021-01-01) so database stays fast & relevant
            if date_str < "2021-01-01":
                continue

        # 1X2 odds (support both modern AvgH, closing AvgCH for world CSVs, and legacy BbAvH)
        b365h = _parse_float(_pick(row, "B365H", "B365CH", "b365h"))
        b365d = _parse_float(_pick(row, "B365D", "B365CD", "b365d"))
        b365a = _parse_float(_pick(row, "B365A", "B365CA", "b365a"))
        psh = _parse_float(_pick(row, "PSH", "PSCH", "PH", "psh"))
        psd = _parse_float(_pick(row, "PSD", "PSCD", "PD", "psd"))
        psa = _parse_float(_pick(row, "PSA", "PSCA", "PA", "psa"))
        avgh = _parse_float(_pick(row, "AvgH", "AvgCH", "BbAvH", "avgh", "odds_h"))
        avgd = _parse_float(_pick(row, "AvgD", "AvgCD", "BbAvD", "avgd", "odds_d"))
        avga = _parse_float(_pick(row, "AvgA", "AvgCA", "BbAvA", "avga", "odds_a"))
        maxh = _parse_float(_pick(row, "MaxH", "MaxCH", "BbMxH", "maxh"))
        maxd = _parse_float(_pick(row, "MaxD", "MaxCD", "BbMxD", "maxd"))
        maxa = _parse_float(_pick(row, "MaxA", "MaxCA", "BbMxA", "maxa"))

        # Fallback avg from b365/pinnacle if missing
        if avgh is None:
            vals = [x for x in (b365h, psh) if x is not None]
            avgh = round(sum(vals) / len(vals), 3) if vals else None
        if avgd is None:
            vals = [x for x in (b365d, psd) if x is not None]
            avgd = round(sum(vals) / len(vals), 3) if vals else None
        if avga is None:
            vals = [x for x in (b365a, psa) if x is not None]
            avga = round(sum(vals) / len(vals), 3) if vals else None

        # Over / Under 2.5 odds
        b365_o25 = _parse_float(_pick(row, "B365>2.5", "b365_over25"))
        b365_u25 = _parse_float(_pick(row, "B365<2.5", "b365_under25"))
        p_o25 = _parse_float(_pick(row, "P>2.5", "p_over25"))
        p_u25 = _parse_float(_pick(row, "P<2.5", "p_under25"))
        avg_o25 = _parse_float(_pick(row, "Avg>2.5", "BbAv>2.5", "avg_over25", "over25"))
        avg_u25 = _parse_float(_pick(row, "Avg<2.5", "BbAv<2.5", "avg_under25", "under25"))
        max_o25 = _parse_float(_pick(row, "Max>2.5", "BbMx>2.5", "max_over25"))
        max_u25 = _parse_float(_pick(row, "Max<2.5", "BbMx<2.5", "max_under25"))

        if avg_o25 is None:
            vals = [x for x in (b365_o25, p_o25) if x is not None]
            avg_o25 = round(sum(vals) / len(vals), 3) if vals else None
        if avg_u25 is None:
            vals = [x for x in (b365_u25, p_u25) if x is not None]
            avg_u25 = round(sum(vals) / len(vals), 3) if vals else None

        # Asian Handicap line & odds
        ah_line = _parse_line(_pick(row, "AHh", "BbAHh", "ah_line"))
        b365_ahh = _parse_float(_pick(row, "B365AHH", "b365_ahh"))
        b365_aha = _parse_float(_pick(row, "B365AHA", "b365_aha"))
        p_ahh = _parse_float(_pick(row, "PAHH", "p_ahh"))
        p_aha = _parse_float(_pick(row, "PAHA", "p_aha"))
        avg_ahh = _parse_float(_pick(row, "AvgAHH", "BbAvAHH", "avg_ahh", "ah_home"))
        avg_aha = _parse_float(_pick(row, "AvgAHA", "BbAvAHA", "avg_aha", "ah_away"))
        max_ahh = _parse_float(_pick(row, "MaxAHH", "BbMxAHH", "max_ahh"))
        max_aha = _parse_float(_pick(row, "MaxAHA", "BbMxAHA", "max_aha"))

        if avg_ahh is None:
            vals = [x for x in (b365_ahh, p_ahh) if x is not None]
            avg_ahh = round(sum(vals) / len(vals), 3) if vals else None
        if avg_aha is None:
            vals = [x for x in (b365_aha, p_aha) if x is not None]
            avg_aha = round(sum(vals) / len(vals), 3) if vals else None

        # Optional BTTS odds
        btts_yes = _parse_float(_pick(row, "BTTS_Y", "btts_yes", "B365BTTSY"))
        btts_no = _parse_float(_pick(row, "BTTS_N", "btts_no", "B365BTTSN"))

        records.append(
            (
                league_code,
                row_season,
                date_str,
                home_team,
                away_team,
                fthg,
                ftag,
                ftr,
                _parse_int(_pick(row, "HTHG", "hthg")),
                _parse_int(_pick(row, "HTAG", "htag")),
                _parse_int(_pick(row, "HS", "hs")),
                _parse_int(_pick(row, "AS", "as_")),
                _parse_int(_pick(row, "HST", "hst")),
                _parse_int(_pick(row, "AST", "ast")),
                _parse_int(_pick(row, "HC", "hc")),
                _parse_int(_pick(row, "AC", "ac")),
                _parse_int(_pick(row, "HY", "hy")),
                _parse_int(_pick(row, "AY", "ay")),
                _parse_int(_pick(row, "HR", "hr")),
                _parse_int(_pick(row, "AR", "ar")),
                b365h,
                b365d,
                b365a,
                psh,
                psd,
                psa,
                avgh,
                avgd,
                avga,
                maxh,
                maxd,
                maxa,
                b365_o25,
                b365_u25,
                p_o25,
                p_u25,
                avg_o25,
                avg_u25,
                max_o25,
                max_u25,
                ah_line,
                b365_ahh,
                b365_aha,
                p_ahh,
                p_aha,
                avg_ahh,
                avg_aha,
                max_ahh,
                max_aha,
                btts_yes,
                btts_no,
                source,
            )
        )
    return records


def upsert_matches(records: List[Tuple[Any, ...]]) -> int:
    if not records:
        return 0
    # Deduplicate by conflict key (league_code, match_date, home_team, away_team) so
    # PostgreSQL execute_values ON CONFLICT DO UPDATE never hits CardinalityViolation!
    dedup_map: Dict[Tuple[Any, Any, Any, Any], Tuple[Any, ...]] = {}
    for rec in records:
        dedup_map[(rec[0], rec[2], rec[3], rec[4])] = rec
    records = list(dedup_map.values())
    sql = """
        INSERT INTO matches (
            league_code, season, match_date, home_team, away_team,
            fthg, ftag, ftr, hthg, htag,
            hs, as_, hst, ast, hc, ac, hy, ay, hr, ar,
            b365h, b365d, b365a, psh, psd, psa, avgh, avgd, avga, maxh, maxd, maxa,
            b365_over25, b365_under25, p_over25, p_under25, avg_over25, avg_under25, max_over25, max_under25,
            ah_line, b365_ahh, b365_aha, p_ahh, p_aha, avg_ahh, avg_aha, max_ahh, max_aha,
            btts_yes, btts_no, source
        ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?
        )
        ON CONFLICT(league_code, match_date, home_team, away_team) DO UPDATE SET
            season = excluded.season,
            fthg = excluded.fthg,
            ftag = excluded.ftag,
            ftr = excluded.ftr,
            hthg = COALESCE(excluded.hthg, matches.hthg),
            htag = COALESCE(excluded.htag, matches.htag),
            hs = COALESCE(excluded.hs, matches.hs),
            as_ = COALESCE(excluded.as_, matches.as_),
            hst = COALESCE(excluded.hst, matches.hst),
            ast = COALESCE(excluded.ast, matches.ast),
            hc = COALESCE(excluded.hc, matches.hc),
            ac = COALESCE(excluded.ac, matches.ac),
            b365h = COALESCE(excluded.b365h, matches.b365h),
            b365d = COALESCE(excluded.b365d, matches.b365d),
            b365a = COALESCE(excluded.b365a, matches.b365a),
            psh = COALESCE(excluded.psh, matches.psh),
            psd = COALESCE(excluded.psd, matches.psd),
            psa = COALESCE(excluded.psa, matches.psa),
            avgh = COALESCE(excluded.avgh, matches.avgh),
            avgd = COALESCE(excluded.avgd, matches.avgd),
            avga = COALESCE(excluded.avga, matches.avga),
            maxh = COALESCE(excluded.maxh, matches.maxh),
            maxd = COALESCE(excluded.maxd, matches.maxd),
            maxa = COALESCE(excluded.maxa, matches.maxa),
            b365_over25 = COALESCE(excluded.b365_over25, matches.b365_over25),
            b365_under25 = COALESCE(excluded.b365_under25, matches.b365_under25),
            p_over25 = COALESCE(excluded.p_over25, matches.p_over25),
            p_under25 = COALESCE(excluded.p_under25, matches.p_under25),
            avg_over25 = COALESCE(excluded.avg_over25, matches.avg_over25),
            avg_under25 = COALESCE(excluded.avg_under25, matches.avg_under25),
            max_over25 = COALESCE(excluded.max_over25, matches.max_over25),
            max_under25 = COALESCE(excluded.max_under25, matches.max_under25),
            ah_line = COALESCE(excluded.ah_line, matches.ah_line),
            b365_ahh = COALESCE(excluded.b365_ahh, matches.b365_ahh),
            b365_aha = COALESCE(excluded.b365_aha, matches.b365_aha),
            p_ahh = COALESCE(excluded.p_ahh, matches.p_ahh),
            p_aha = COALESCE(excluded.p_aha, matches.p_aha),
            avg_ahh = COALESCE(excluded.avg_ahh, matches.avg_ahh),
            avg_aha = COALESCE(excluded.avg_aha, matches.avg_aha),
            max_ahh = COALESCE(excluded.max_ahh, matches.max_ahh),
            max_aha = COALESCE(excluded.max_aha, matches.max_aha),
            btts_yes = COALESCE(excluded.btts_yes, matches.btts_yes),
            btts_no = COALESCE(excluded.btts_no, matches.btts_no)
    """
    with db_session() as conn:
        from .database import is_postgres

        if is_postgres():
            from psycopg2.extras import execute_values

            # Single multi-row INSERT ... VALUES %s ON CONFLICT per chunk (10x faster on Neon Postgres!)
            pg_sql = sql.replace(
                """        ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?
        )""",
                "        ) VALUES %s",
            )
            cur = conn._conn.cursor()
            execute_values(cur, pg_sql, records, page_size=250)
        else:
            conn.executemany(sql, records)
    return len(records)


async def _fetch_one(
    client: httpx.AsyncClient,
    sem: asyncio.Semaphore,
    league: str,
    season: str,
    recent_days: Optional[int] = None,
) -> Dict[str, Any]:
    is_world = LEAGUES.get(league, {}).get("source_type") == "world" or season == "ALL"
    url = (
        FOOTBALL_DATA_WORLD_URL.format(league=league)
        if is_world
        else FOOTBALL_DATA_URL.format(season=season, league=league)
    )
    async with sem:
        try:
            resp = await client.get(url, timeout=10.0)
            if resp.status_code == 404:
                return {
                    "league": league,
                    "season": season,
                    "status": "not_found",
                    "rows": 0,
                    "message": "Season file not published yet (404)",
                }
            resp.raise_for_status()
            # football-data CSVs are usually utf-8-sig or latin-1
            try:
                text = resp.content.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = resp.content.decode("latin-1", errors="replace")

            records = parse_football_data_csv(text, league_code=league, season=season)
            # For huge multi-decade "world" CSVs (3,000-6,000 rows), quick sync only upserts recent matches
            # so Vercel serverless never hits HTTP 504!
            if is_world and recent_days and recent_days > 0:
                from datetime import datetime as _dt, timedelta as _td

                cutoff = (_dt.utcnow() - _td(days=int(recent_days))).strftime("%Y-%m-%d")
                records = [rec for rec in records if str(rec[2]) >= cutoff]

            count = await asyncio.to_thread(upsert_matches, records)
            with db_session() as conn:
                conn.execute(
                    "INSERT INTO sync_logs (league_code, season, rows_imported, status, message) VALUES (?, ?, ?, ?, ?)",
                    (league, season, count, "ok", f"Imported {count} matches"),
                )
            return {
                "league": league,
                "season": season,
                "status": "ok",
                "rows": count,
                "message": f"Imported {count} matches",
            }
        except Exception as exc:
            with db_session() as conn:
                conn.execute(
                    "INSERT INTO sync_logs (league_code, season, rows_imported, status, message) VALUES (?, ?, ?, ?, ?)",
                    (league, season, 0, "error", str(exc)[:240]),
                )
            return {
                "league": league,
                "season": season,
                "status": "error",
                "rows": 0,
                "message": str(exc)[:200],
            }


async def sync_football_data(
    leagues: Optional[List[str]] = None,
    seasons: Optional[List[str]] = None,
    recent_days: Optional[int] = None,
) -> Dict[str, Any]:
    target_leagues = leagues or DEFAULT_LEAGUES
    target_seasons = seasons or DEFAULT_SEASONS

    sem = asyncio.Semaphore(6)
    headers = {
        "User-Agent": "PitchQuant/2.0 (+football quantitative research tool)"
    }
    async with httpx.AsyncClient(headers=headers, follow_redirects=True) as client:
        tasks = []
        for lg in target_leagues:
            if LEAGUES.get(lg, {}).get("source_type") == "world":
                tasks.append(_fetch_one(client, sem, lg, "ALL", recent_days=recent_days))
            else:
                for sn in target_seasons:
                    tasks.append(_fetch_one(client, sem, lg, sn, recent_days=None))
        results = await asyncio.gather(*tasks)

    total_rows = sum(r["rows"] for r in results)
    ok_count = sum(1 for r in results if r["status"] == "ok")
    err_count = sum(1 for r in results if r["status"] == "error")

    return {
        "total_rows_processed": total_rows,
        "files_ok": ok_count,
        "files_error": err_count,
        "files_total": len(results),
        "details": results,
    }


def import_custom_csv(
    csv_bytes: bytes,
    league_code: str,
    season: str,
) -> Dict[str, Any]:
    try:
        text = csv_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = csv_bytes.decode("latin-1", errors="replace")

    records = parse_football_data_csv(
        text,
        league_code=league_code,
        season=season,
        source="csv_import",
    )
    count = upsert_matches(records)
    with db_session() as conn:
        conn.execute(
            "INSERT INTO sync_logs (league_code, season, rows_imported, status, message) VALUES (?, ?, ?, ?, ?)",
            (league_code, season, count, "ok", f"CSV upload: {count} matches"),
        )
    return {
        "league": league_code,
        "season": season,
        "rows_imported": count,
    }
