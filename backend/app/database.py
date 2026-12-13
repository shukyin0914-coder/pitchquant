from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from typing import Any, Dict, Generator, List, Optional

from .config import DB_PATH


def get_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


@contextmanager
def db_session() -> Generator[sqlite3.Connection, None, None]:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with db_session() as conn:
        conn.executescript(
            """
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
                -- 1X2 Odds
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
                -- Over/Under 2.5 Odds
                b365_over25 REAL,
                b365_under25 REAL,
                p_over25 REAL,
                p_under25 REAL,
                avg_over25 REAL,
                avg_under25 REAL,
                max_over25 REAL,
                max_under25 REAL,
                -- Asian Handicap Line & Odds (line is for Home Team)
                ah_line REAL,
                b365_ahh REAL,
                b365_aha REAL,
                p_ahh REAL,
                p_aha REAL,
                avg_ahh REAL,
                avg_aha REAL,
                max_ahh REAL,
                max_aha REAL,
                -- Optional BTTS Odds (for custom / HKJC CSV imports)
                btts_yes REAL,
                btts_no REAL,
                source TEXT DEFAULT 'football-data.co.uk',
                created_at TEXT DEFAULT (datetime('now')),
                UNIQUE(league_code, match_date, home_team, away_team)
            );

            CREATE INDEX IF NOT EXISTS idx_matches_league_date
                ON matches(league_code, match_date);

            CREATE INDEX IF NOT EXISTS idx_matches_league_season
                ON matches(league_code, season);

            CREATE INDEX IF NOT EXISTS idx_matches_teams
                ON matches(league_code, home_team, away_team);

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

            CREATE INDEX IF NOT EXISTS idx_hkjc_fixtures_date
                ON hkjc_fixtures(match_date DESC);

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

            CREATE INDEX IF NOT EXISTS idx_hkjc_snapshots_fixture
                ON hkjc_odds_snapshots(fixture_id, captured_at ASC);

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

            CREATE INDEX IF NOT EXISTS idx_pattern_league
                ON hkjc_pattern_records(league);

            CREATE INDEX IF NOT EXISTS idx_pattern_lines
                ON hkjc_pattern_records(home_line, away_line);
            """
        )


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
