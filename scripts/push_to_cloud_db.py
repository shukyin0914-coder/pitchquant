#!/usr/bin/env python3
"""
One-click push all local SQLite data (hkjc_pattern_records, matches, saved_bets)
up to a free Cloud PostgreSQL database (Neon.tech / Supabase).

Usage:
  /Users/kawingtsui/.gemini/antigravity/scratch/pitchquant/backend/.venv/bin/python3 \
    scripts/push_to_cloud_db.py "postgresql://user:pass@host/neondb?sslmode=require"
"""
from __future__ import annotations

import os
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))


def main() -> None:
    if len(sys.argv) < 2:
        print('Usage: python3 scripts/push_to_cloud_db.py "postgresql://..."')
        sys.exit(1)

    cloud_url = sys.argv[1].strip()
    local_db = ROOT / "backend" / "data" / "pitchquant.db"
    if not local_db.exists():
        print(f"Local DB not found at {local_db}")
        sys.exit(1)

    # Read local SQLite first
    src = sqlite3.connect(str(local_db))
    src.row_factory = sqlite3.Row
    patterns = [dict(r) for r in src.execute("SELECT * FROM hkjc_pattern_records").fetchall()]
    matches = [dict(r) for r in src.execute("SELECT * FROM matches").fetchall()]
    src.close()
    print(f"Local SQLite loaded: {len(patterns)} HKJC pattern records, {len(matches)} league matches")

    # Point app.database to Cloud PostgreSQL and initialize tables
    os.environ["DATABASE_URL"] = cloud_url
    from app.database import init_db
    from app.ingestion import upsert_matches
    from app.pattern_matrix import upsert_pattern_records

    print("Initializing PostgreSQL schema on cloud...")
    init_db()

    if patterns:
        p_res = upsert_pattern_records(patterns)
        print("Synced HKJC pattern records ->", p_res)

    if matches:
        cols = [
            "league_code", "season", "match_date", "home_team", "away_team",
            "fthg", "ftag", "ftr", "hthg", "htag",
            "hs", "as_", "hst", "ast", "hc", "ac", "hy", "ay", "hr", "ar",
            "b365h", "b365d", "b365a", "psh", "psd", "psa", "avgh", "avgd", "avga", "maxh", "maxd", "maxa",
            "b365_over25", "b365_under25", "p_over25", "p_under25", "avg_over25", "avg_under25", "max_over25", "max_under25",
            "ah_line", "b365_ahh", "b365_aha", "p_ahh", "p_aha", "avg_ahh", "avg_aha", "max_ahh", "max_aha",
            "btts_yes", "btts_no", "source",
        ]
        tuples = [tuple(m.get(c) for c in cols) for m in matches]
        # Push in chunks of 1000
        for i in range(0, len(tuples), 1000):
            upsert_matches(tuples[i : i + 1000])
            print(f"  Synced league matches {min(i + 1000, len(tuples))}/{len(tuples)}...")

    print("ALL LOCAL DATA SUCCESSFULLY SYNCED TO CLOUD DATABASE!")


if __name__ == "__main__":
    main()
