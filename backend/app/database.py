from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from typing import Any, Dict, Generator, Iterable, List, Optional, Sequence

from .config import DB_PATH


def get_database_url() -> str:
    url = os.getenv("DATABASE_URL", "").strip()
    # Gracefully unwrap copy-pasted Neon snippets like: psql 'postgresql://...' or DATABASE_URL="..."
    if url.startswith("DATABASE_URL="):
        url = url[len("DATABASE_URL=") :].strip()
    if url.startswith("psql "):
        url = url[len("psql ") :].strip()
    if len(url) >= 2 and url[0] == url[-1] and url[0] in {"'", '"'}:
        url = url[1:-1].strip()
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    return url


def is_postgres() -> bool:
    return get_database_url().startswith("postgresql://")


class _HybridRow(dict):
    """Dict-like row that also supports positional indexing row[0] like sqlite3.Row."""

    def __init__(self, cols: Sequence[str], vals: Sequence[Any]) -> None:
        super().__init__(zip(cols, vals))
        self._vals = tuple(vals)

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return self._vals[key]
        return super().__getitem__(key)


class _PGCursorWrapper:
    def __init__(self, cur: Any, lastrowid: Optional[int] = None) -> None:
        self._cur = cur
        self.lastrowid = lastrowid
        self.rowcount = cur.rowcount

    def _cols(self) -> List[str]:
        return [d[0] for d in (self._cur.description or [])]

    def fetchone(self) -> Optional[_HybridRow]:
        row = self._cur.fetchone()
        if row is None:
            return None
        return _HybridRow(self._cols(), row)

    def fetchall(self) -> List[_HybridRow]:
        rows = self._cur.fetchall()
        cols = self._cols()
        return [_HybridRow(cols, r) for r in rows]


class _PGConnWrapper:
    """Thin adapter making psycopg2 match sqlite3's execute/executemany/executescript interface."""

    def __init__(self, raw_conn: Any) -> None:
        self._conn = raw_conn

    @staticmethod
    def _translate_sql(sql: str) -> str:
        return sql.replace("?", "%s")

    def execute(self, sql: str, params: Sequence[Any] = ()) -> _PGCursorWrapper:
        cur = self._conn.cursor()
        q = self._translate_sql(sql).strip()
        upper = q.upper()
        want_id = (
            upper.startswith("INSERT INTO")
            and "RETURNING" not in upper
            and "ON CONFLICT" not in upper
        )
        if want_id:
            q_exec = q.rstrip(";") + " RETURNING id"
            cur.execute(q_exec, tuple(params) if params else None)
            row = cur.fetchone()
            last_id = int(row[0]) if row else None
            return _PGCursorWrapper(cur, lastrowid=last_id)
        cur.execute(q, tuple(params) if params else None)
        return _PGCursorWrapper(cur)

    def executemany(self, sql: str, seq_of_params: Iterable[Sequence[Any]]) -> _PGCursorWrapper:
        from psycopg2.extras import execute_batch

        cur = self._conn.cursor()
        q = self._translate_sql(sql)
        execute_batch(cur, q, [tuple(p) for p in seq_of_params], page_size=200)
        return _PGCursorWrapper(cur)

    def executescript(self, script: str) -> None:
        cur = self._conn.cursor()
        for stmt in script.split(";"):
            s = stmt.strip()
            if s:
                cur.execute(s)

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        self._conn.close()


def get_connection() -> Any:
    if is_postgres():
        import time as _time
        import psycopg2
        from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

        url = get_database_url()

        def _connect(conn_url: str) -> Any:
            return psycopg2.connect(conn_url, connect_timeout=10)

        last_exc: Optional[Exception] = None
        for attempt in range(2):
            try:
                raw = _connect(url)
                return _PGConnWrapper(raw)
            except psycopg2.OperationalError as exc:
                if "channel_binding" in str(exc).lower() and "channel_binding" in url:
                    parsed = urlparse(url)
                    qs = [(k, v) for k, v in parse_qsl(parsed.query) if k.lower() != "channel_binding"]
                    url = urlunparse(parsed._replace(query=urlencode(qs)))
                    try:
                        raw = _connect(url)
                        return _PGConnWrapper(raw)
                    except psycopg2.OperationalError as exc2:
                        last_exc = exc2
                else:
                    last_exc = exc
                if attempt == 0:
                    _time.sleep(0.4)
        raise last_exc  # type: ignore[misc]

    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


@contextmanager
def db_session() -> Generator[Any, None, None]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


_SQLITE_SCHEMA = """
CREATE TABLE IF NOT EXISTS matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_code TEXT NOT NULL,
    season TEXT NOT NULL,
    match_date TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    fthg INTEGER NOT NULL,
    ftag INTEGER NOT NULL,
    ftr TEXT NOT NULL,
    hthg INTEGER,
    htag INTEGER,
    hs INTEGER,
    as_ INTEGER,
    hst INTEGER,
    ast INTEGER,
    hc INTEGER,
    ac INTEGER,
    hy INTEGER,
    ay INTEGER,
    hr INTEGER,
    ar INTEGER,
    b365h REAL,
    b365d REAL,
    b365a REAL,
    psh REAL,
    psd REAL,
    psa REAL,
    avgh REAL,
    avgd REAL,
    avga REAL,
    maxh REAL,
    maxd REAL,
    maxa REAL,
    b365_over25 REAL,
    b365_under25 REAL,
    p_over25 REAL,
    p_under25 REAL,
    avg_over25 REAL,
    avg_under25 REAL,
    max_over25 REAL,
    max_under25 REAL,
    ah_line REAL,
    b365_ahh REAL,
    b365_aha REAL,
    p_ahh REAL,
    p_aha REAL,
    avg_ahh REAL,
    avg_aha REAL,
    max_ahh REAL,
    max_aha REAL,
    btts_yes REAL,
    btts_no REAL,
    source TEXT DEFAULT 'football-data.co.uk',
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(league_code, match_date, home_team, away_team)
);

CREATE INDEX IF NOT EXISTS idx_matches_league_date ON matches(league_code, match_date);
CREATE INDEX IF NOT EXISTS idx_matches_league_season ON matches(league_code, season);
CREATE INDEX IF NOT EXISTS idx_matches_teams ON matches(league_code, home_team, away_team);

CREATE TABLE IF NOT EXISTS sync_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    synced_at TEXT DEFAULT (datetime('now')),
    league_code TEXT NOT NULL,
    season TEXT NOT NULL,
    rows_imported INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    message TEXT
);

CREATE TABLE IF NOT EXISTS saved_bets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    match_date TEXT NOT NULL,
    league_code TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    market TEXT NOT NULL,
    selection TEXT NOT NULL,
    line REAL,
    odds REAL NOT NULL,
    model_prob REAL,
    ev_pct REAL,
    stake REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    pnl REAL DEFAULT 0.0,
    notes TEXT
);

CREATE TABLE IF NOT EXISTS hkjc_fixtures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    match_code TEXT,
    league_code TEXT NOT NULL,
    season TEXT NOT NULL,
    match_date TEXT NOT NULL,
    kickoff_time TEXT,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'UPCOMING',
    fthg INTEGER,
    ftag INTEGER,
    synced_to_matches INTEGER NOT NULL DEFAULT 0,
    UNIQUE(league_code, match_date, home_team, away_team)
);

CREATE INDEX IF NOT EXISTS idx_hkjc_fixtures_date ON hkjc_fixtures(match_date DESC);

CREATE TABLE IF NOT EXISTS hkjc_odds_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fixture_id INTEGER NOT NULL,
    captured_at TEXT DEFAULT (datetime('now')),
    stage TEXT NOT NULL DEFAULT 'SNAPSHOT',
    had_h REAL,
    had_d REAL,
    had_a REAL,
    hdc_line REAL,
    hdc_h REAL,
    hdc_a REAL,
    hil_line REAL DEFAULT 2.5,
    hil_over REAL,
    hil_under REAL,
    btts_y REAL,
    btts_n REAL,
    note TEXT,
    FOREIGN KEY(fixture_id) REFERENCES hkjc_fixtures(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_hkjc_snapshots_fixture ON hkjc_odds_snapshots(fixture_id, captured_at ASC);
CREATE INDEX IF NOT EXISTS idx_hkjc_fixtures_status_lg ON hkjc_fixtures(status, league_code, match_date DESC);

CREATE TABLE IF NOT EXISTS hkjc_pattern_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    source_image TEXT,
    match_date TEXT NOT NULL,
    kickoff_time TEXT,
    league TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_line TEXT NOT NULL,
    home_odds REAL NOT NULL,
    away_line TEXT NOT NULL,
    away_odds REAL NOT NULL,
    result TEXT NOT NULL,
    zheng_fan TEXT,
    UNIQUE(match_date, home_team, away_team, home_line)
);

CREATE INDEX IF NOT EXISTS idx_pattern_league ON hkjc_pattern_records(league);
CREATE INDEX IF NOT EXISTS idx_pattern_lines ON hkjc_pattern_records(home_line, away_line);
CREATE INDEX IF NOT EXISTS idx_pattern_res_date_id ON hkjc_pattern_records(result, match_date, id);
CREATE INDEX IF NOT EXISTS idx_pattern_home_team ON hkjc_pattern_records(home_team);
CREATE INDEX IF NOT EXISTS idx_pattern_away_team ON hkjc_pattern_records(away_team);

CREATE TABLE IF NOT EXISTS simulation_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    title TEXT NOT NULL,
    target_date TEXT NOT NULL,
    source_image TEXT,
    notes TEXT
);

CREATE TABLE IF NOT EXISTS simulation_picks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    match_date TEXT NOT NULL,
    kickoff_time TEXT,
    league TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_line TEXT NOT NULL,
    home_odds REAL NOT NULL,
    away_line TEXT NOT NULL,
    away_odds REAL NOT NULL,
    predicted_code TEXT NOT NULL,
    prob_a_pct REAL NOT NULL,
    prob_b_pct REAL NOT NULL,
    predicted_side TEXT NOT NULL,
    predicted_win_prob REAL NOT NULL,
    confidence_tier TEXT NOT NULL,
    prev_home_summary TEXT,
    prev_away_summary TEXT,
    evidence_summary TEXT,
    actual_result TEXT NOT NULL DEFAULT 'PENDING',
    actual_code TEXT,
    is_winner_hit INTEGER,
    is_code_hit INTEGER,
    synced_to_patterns INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(batch_id) REFERENCES simulation_batches(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sim_picks_batch ON simulation_picks(batch_id);

CREATE TABLE IF NOT EXISTS pattern_prediction_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    record_id INTEGER,
    match_date TEXT NOT NULL,
    kickoff_time TEXT,
    league TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    home_line TEXT NOT NULL,
    home_odds REAL NOT NULL,
    away_line TEXT NOT NULL,
    away_odds REAL NOT NULL,
    pred_side TEXT NOT NULL,
    pred_team TEXT,
    pred_source TEXT NOT NULL,
    pred_label TEXT,
    pred_win_prob REAL NOT NULL,
    cycle_code TEXT,
    direct_side TEXT NOT NULL,
    direct_win_prob REAL NOT NULL,
    is_golden_pair INTEGER NOT NULL DEFAULT 0,
    actual_result TEXT NOT NULL DEFAULT 'PENDING',
    actual_code TEXT,
    is_hit INTEGER,
    pnl REAL,
    settled_at TEXT,
    UNIQUE(match_date, home_team, away_team, home_line)
);

CREATE INDEX IF NOT EXISTS idx_pred_logs_date ON pattern_prediction_logs(match_date DESC);
CREATE INDEX IF NOT EXISTS idx_pred_logs_record_id ON pattern_prediction_logs(record_id);
CREATE INDEX IF NOT EXISTS idx_pred_logs_res_date ON pattern_prediction_logs(actual_result, match_date DESC);

CREATE TABLE IF NOT EXISTS live_bet_tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT DEFAULT (datetime('now')),
    owner TEXT NOT NULL DEFAULT 'Leo',
    title TEXT NOT NULL,
    bet_type TEXT,
    source_image TEXT
);

CREATE TABLE IF NOT EXISTS live_bet_legs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL,
    match_code TEXT,
    league TEXT NOT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    bet_side TEXT NOT NULL,
    bet_line TEXT NOT NULL,
    bet_odds REAL NOT NULL,
    kickoff_hk TEXT,
    pre_rates_json TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(ticket_id) REFERENCES live_bet_tickets(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_live_bet_legs_ticket ON live_bet_legs(ticket_id, sort_order ASC);
"""


def _postgres_schema() -> str:
    return (
        _SQLITE_SCHEMA.replace("INTEGER PRIMARY KEY AUTOINCREMENT", "SERIAL PRIMARY KEY")
        .replace("DEFAULT (datetime('now'))", "DEFAULT (TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))")
        .replace(" REAL", " DOUBLE PRECISION")
    )


def init_db() -> None:
    with db_session() as conn:
        if is_postgres():
            # Fast-path for serverless cold starts: 1 single roundtrip once latest schema + indexes are installed!
            row = conn.execute(
                "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname='idx_pred_logs_record_id'"
            ).fetchone()
            if row and row[0]:
                return
            conn.executescript(_postgres_schema())
            conn.execute("ALTER TABLE live_bet_tickets ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT 'Leo'")
            conn.execute("ALTER TABLE live_bet_legs ADD COLUMN IF NOT EXISTS kickoff_hk TEXT")
            conn.execute("ALTER TABLE live_bet_legs ADD COLUMN IF NOT EXISTS pre_rates_json TEXT")
            conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'A' WHERE zheng_fan = '正'")
            conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'B' WHERE zheng_fan = '反'")
        else:
            conn.executescript(_SQLITE_SCHEMA)
            cols = {r[1] for r in conn.execute("PRAGMA table_info(live_bet_tickets)").fetchall()}
            if "owner" not in cols:
                conn.execute("ALTER TABLE live_bet_tickets ADD COLUMN owner TEXT NOT NULL DEFAULT 'Leo'")
            leg_cols = {r[1] for r in conn.execute("PRAGMA table_info(live_bet_legs)").fetchall()}
            if "kickoff_hk" not in leg_cols:
                conn.execute("ALTER TABLE live_bet_legs ADD COLUMN kickoff_hk TEXT")
            if "pre_rates_json" not in leg_cols:
                conn.execute("ALTER TABLE live_bet_legs ADD COLUMN pre_rates_json TEXT")
            conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'A' WHERE zheng_fan = '正'")
            conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'B' WHERE zheng_fan = '反'")


def query_matches(
    leagues: Optional[List[str]] = None,
    seasons: Optional[List[str]] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    sql = "SELECT * FROM matches WHERE 1=1"
    params: List[Any] = []
    if leagues:
        placeholders = ",".join("?" for _ in leagues)
        sql += f" AND league_code IN ({placeholders})"
        params.extend(leagues)
    if seasons:
        placeholders = ",".join("?" for _ in seasons)
        sql += f" AND season IN ({placeholders})"
        params.extend(seasons)
    if start_date:
        sql += " AND match_date >= ?"
        params.append(start_date)
    if end_date:
        sql += " AND match_date <= ?"
        params.append(end_date)
    sql += " ORDER BY match_date ASC, id ASC"

    with db_session() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]
