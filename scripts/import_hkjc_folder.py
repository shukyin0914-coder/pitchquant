#!/usr/bin/env python3
"""
Batch import a Mac folder of 300+ HKJC annotated screenshots directly into PitchQuant's SQLite DB.

Usage:
  /Users/kawingtsui/.gemini/antigravity/scratch/pitchquant/backend/.venv/bin/python3 \
    scripts/import_hkjc_folder.py /path/to/screenshots --api-key YOUR_GEMINI_API_KEY
"""
from __future__ import annotations

import argparse
import asyncio
import mimetypes
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

from app.database import init_db
from app.pattern_matrix import parse_hkjc_screenshot_with_gemini, upsert_pattern_records


async def process_folder(folder: Path, api_key: str, concurrency: int) -> None:
    init_db()
    exts = {".jpg", ".jpeg", ".png", ".webp", ".heic"}
    files = sorted([p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in exts])
    if not files:
        print(f"No image files found in {folder}")
        return

    print(f"Found {len(files)} screenshots in {folder}. Starting batch Vision OCR (concurrency={concurrency})...")
    sem = asyncio.Semaphore(concurrency)
    total_inserted = total_updated = total_errors = 0

    async def worker(idx: int, path: Path) -> None:
        nonlocal total_inserted, total_updated, total_errors
        async with sem:
            mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
            try:
                parsed = await parse_hkjc_screenshot_with_gemini(
                    image_bytes=path.read_bytes(),
                    mime_type=mime,
                    filename=path.name,
                    api_key=api_key,
                )
                stats = upsert_pattern_records(parsed)
                total_inserted += stats["inserted"]
                total_updated += stats["updated"]
                print(
                    f"[{idx}/{len(files)}] {path.name}: {len(parsed)} matches "
                    f"(+{stats['inserted']} new, ~{stats['updated']} updated)"
                )
            except Exception as exc:
                total_errors += 1
                print(f"[{idx}/{len(files)}] ERROR {path.name}: {exc}")

    await asyncio.gather(*(worker(i, p) for i, p in enumerate(files, start=1)))
    print(
        f"\nDone! Files: {len(files)} | New matches: {total_inserted} | "
        f"Updated/Deduped: {total_updated} | Errors: {total_errors}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Batch import HKJC screenshots into PitchQuant")
    parser.add_argument("folder", type=Path, help="Folder containing HKJC screenshots")
    parser.add_argument("--api-key", required=True, help="Google Gemini API Key")
    parser.add_argument("--concurrency", type=int, default=4, help="Parallel requests (default 4)")
    args = parser.parse_args()
    asyncio.run(process_folder(args.folder, args.api_key, max(1, args.concurrency)))


if __name__ == "__main__":
    main()
