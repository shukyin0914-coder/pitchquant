from __future__ import annotations

import os
from pathlib import Path
from typing import Dict, List

BASE_DIR = Path(__file__).resolve().parent.parent
if os.getenv("VERCEL") or os.getenv("PITCHQUANT_DATA_DIR"):
    DATA_DIR = Path(os.getenv("PITCHQUANT_DATA_DIR", "/tmp/pitchquant_data"))
else:
    DATA_DIR = BASE_DIR / "data"
try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    DATA_DIR = Path("/tmp/pitchquant_data")
    DATA_DIR.mkdir(parents=True, exist_ok=True)
SCREENSHOTS_DIR = DATA_DIR / "screenshots"
try:
    SCREENSHOTS_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    pass

_env_db = os.getenv("PITCHQUANT_DB_PATH", "").strip()
if _env_db:
    DB_PATH = Path(_env_db)
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
else:
    DB_PATH = DATA_DIR / "pitchquant.db"

_env_static = os.getenv("STATIC_DIR", "").strip()
STATIC_DIR = Path(_env_static) if _env_static else (BASE_DIR.parent / "frontend" / "dist")

LEAGUES: Dict[str, Dict[str, str]] = {
    "E0": {
        "code": "E0",
        "name": "Premier League",
        "zh_name": "英格蘭超級聯賽 (英超)",
        "short_zh": "英超",
        "country": "England",
        "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿",
        "tier": "top5",
    },
    "SP1": {
        "code": "SP1",
        "name": "La Liga",
        "zh_name": "西班牙甲組聯賽 (西甲)",
        "short_zh": "西甲",
        "country": "Spain",
        "flag": "🇪🇸",
        "tier": "top5",
    },
    "I1": {
        "code": "I1",
        "name": "Serie A",
        "zh_name": "意大利甲組聯賽 (意甲)",
        "short_zh": "意甲",
        "country": "Italy",
        "flag": "🇮🇹",
        "tier": "top5",
    },
    "D1": {
        "code": "D1",
        "name": "Bundesliga",
        "zh_name": "德國甲組聯賽 (德甲)",
        "short_zh": "德甲",
        "country": "Germany",
        "flag": "🇩🇪",
        "tier": "top5",
    },
    "F1": {
        "code": "F1",
        "name": "Ligue 1",
        "zh_name": "法國甲組聯賽 (法甲)",
        "short_zh": "法甲",
        "country": "France",
        "flag": "🇫🇷",
        "tier": "top5",
    },
    "E1": {
        "code": "E1",
        "name": "Championship",
        "zh_name": "英格蘭冠軍聯賽 (英冠)",
        "short_zh": "英冠",
        "country": "England",
        "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿",
        "tier": "extra",
    },
    "N1": {
        "code": "N1",
        "name": "Eredivisie",
        "zh_name": "荷蘭甲組聯賽 (荷甲)",
        "short_zh": "荷甲",
        "country": "Netherlands",
        "flag": "🇳🇱",
        "tier": "extra",
    },
    "P1": {
        "code": "P1",
        "name": "Primeira Liga",
        "zh_name": "葡萄牙超級聯賽 (葡超)",
        "short_zh": "葡超",
        "country": "Portugal",
        "flag": "🇵🇹",
        "tier": "extra",
    },
}

DEFAULT_LEAGUES: List[str] = ["E0", "SP1", "I1", "D1", "F1"]

AVAILABLE_SEASONS: List[Dict[str, str]] = [
    {"code": "1819", "label": "2018/19"},
    {"code": "1920", "label": "2019/20"},
    {"code": "2021", "label": "2020/21"},
    {"code": "2122", "label": "2021/22"},
    {"code": "2223", "label": "2022/23"},
    {"code": "2324", "label": "2023/24"},
    {"code": "2425", "label": "2024/25"},
    {"code": "2526", "label": "2025/26"},
    {"code": "2627", "label": "2026/27"},
]

DEFAULT_SEASONS: List[str] = ["1920", "2021", "2122", "2223", "2324", "2425", "2526", "2627"]

SEASON_LABELS: Dict[str, str] = {s["code"]: s["label"] for s in AVAILABLE_SEASONS}

FOOTBALL_DATA_URL = "https://www.football-data.co.uk/mmz4281/{season}/{league}.csv"
