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
    # Top 5 European Leagues
    "E0": {"code": "E0", "name": "Premier League", "zh_name": "英格蘭超級聯賽 (英超)", "short_zh": "英超", "country": "England", "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "tier": "top5", "source_type": "seasonal"},
    "SP1": {"code": "SP1", "name": "La Liga", "zh_name": "西班牙甲組聯賽 (西甲)", "short_zh": "西甲", "country": "Spain", "flag": "🇪🇸", "tier": "top5", "source_type": "seasonal"},
    "I1": {"code": "I1", "name": "Serie A", "zh_name": "意大利甲組聯賽 (意甲)", "short_zh": "意甲", "country": "Italy", "flag": "🇮🇹", "tier": "top5", "source_type": "seasonal"},
    "D1": {"code": "D1", "name": "Bundesliga", "zh_name": "德國甲組聯賽 (德甲)", "short_zh": "德甲", "country": "Germany", "flag": "🇩🇪", "tier": "top5", "source_type": "seasonal"},
    "F1": {"code": "F1", "name": "Ligue 1", "zh_name": "法國甲組聯賽 (法甲)", "short_zh": "法甲", "country": "France", "flag": "🇫🇷", "tier": "top5", "source_type": "seasonal"},
    # Major European Leagues & Tier 2
    "E1": {"code": "E1", "name": "Championship", "zh_name": "英格蘭冠軍聯賽 (英冠)", "short_zh": "英冠", "country": "England", "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "tier": "euro", "source_type": "seasonal"},
    "E2": {"code": "E2", "name": "League One", "zh_name": "英格蘭甲組聯賽 (英甲)", "short_zh": "英甲", "country": "England", "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "tier": "euro", "source_type": "seasonal"},
    "E3": {"code": "E3", "name": "League Two", "zh_name": "英格蘭乙組聯賽 (英乙)", "short_zh": "英乙", "country": "England", "flag": "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "tier": "euro", "source_type": "seasonal"},
    "SP2": {"code": "SP2", "name": "La Liga 2", "zh_name": "西班牙乙組聯賽 (西乙)", "short_zh": "西乙", "country": "Spain", "flag": "🇪🇸", "tier": "euro", "source_type": "seasonal"},
    "I2": {"code": "I2", "name": "Serie B", "zh_name": "意大利乙組聯賽 (意乙)", "short_zh": "意乙", "country": "Italy", "flag": "🇮🇹", "tier": "euro", "source_type": "seasonal"},
    "D2": {"code": "D2", "name": "2. Bundesliga", "zh_name": "德國乙組聯賽 (德乙)", "short_zh": "德乙", "country": "Germany", "flag": "🇩🇪", "tier": "euro", "source_type": "seasonal"},
    "F2": {"code": "F2", "name": "Ligue 2", "zh_name": "法國乙組聯賽 (法乙)", "short_zh": "法乙", "country": "France", "flag": "🇫🇷", "tier": "euro", "source_type": "seasonal"},
    "N1": {"code": "N1", "name": "Eredivisie", "zh_name": "荷蘭甲組聯賽 (荷甲)", "short_zh": "荷甲", "country": "Netherlands", "flag": "🇳🇱", "tier": "euro", "source_type": "seasonal"},
    "P1": {"code": "P1", "name": "Primeira Liga", "zh_name": "葡萄牙超級聯賽 (葡超)", "short_zh": "葡超", "country": "Portugal", "flag": "🇵🇹", "tier": "euro", "source_type": "seasonal"},
    "B1": {"code": "B1", "name": "Jupiler Pro League", "zh_name": "比利時甲組聯賽 (比甲)", "short_zh": "比甲", "country": "Belgium", "flag": "🇧🇪", "tier": "euro", "source_type": "seasonal"},
    "SC0": {"code": "SC0", "name": "Scottish Premiership", "zh_name": "蘇格蘭超級聯賽 (蘇超)", "short_zh": "蘇超", "country": "Scotland", "flag": "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "tier": "euro", "source_type": "seasonal"},
    "T1": {"code": "T1", "name": "Super Lig", "zh_name": "土耳其超級聯賽 (土超)", "short_zh": "土超", "country": "Turkey", "flag": "🇹🇷", "tier": "euro", "source_type": "seasonal"},
    "G1": {"code": "G1", "name": "Super League Greece", "zh_name": "希臘超級聯賽 (希超)", "short_zh": "希超", "country": "Greece", "flag": "🇬🇷", "tier": "euro", "source_type": "seasonal"},
    # Global Leagues (football-data.co.uk/new/{code}.csv)
    "JPN": {"code": "JPN", "name": "J1 League", "zh_name": "日本職業聯賽 (日職)", "short_zh": "日職", "country": "Japan", "flag": "🇯🇵", "tier": "world", "source_type": "world"},
    "USA": {"code": "USA", "name": "MLS", "zh_name": "美國職業聯賽 (美職)", "short_zh": "美職", "country": "USA", "flag": "🇺🇸", "tier": "world", "source_type": "world"},
    "BRA": {"code": "BRA", "name": "Brasileirao Serie A", "zh_name": "巴西甲組聯賽 (巴甲)", "short_zh": "巴甲", "country": "Brazil", "flag": "🇧🇷", "tier": "world", "source_type": "world"},
    "ARG": {"code": "ARG", "name": "Liga Profesional", "zh_name": "阿根廷甲組聯賽 (阿甲)", "short_zh": "阿甲", "country": "Argentina", "flag": "🇦🇷", "tier": "world", "source_type": "world"},
    "MEX": {"code": "MEX", "name": "Liga MX", "zh_name": "墨西哥超級聯賽 (墨超)", "short_zh": "墨超", "country": "Mexico", "flag": "🇲🇽", "tier": "world", "source_type": "world"},
    "AUT": {"code": "AUT", "name": "Austrian Bundesliga", "zh_name": "奧地利甲組聯賽 (奧甲)", "short_zh": "奧甲", "country": "Austria", "flag": "🇦🇹", "tier": "world", "source_type": "world"},
    "SWZ": {"code": "SWZ", "name": "Swiss Super League", "zh_name": "瑞士超級聯賽 (瑞超)", "short_zh": "瑞超", "country": "Switzerland", "flag": "🇨🇭", "tier": "world", "source_type": "world"},
    "DNK": {"code": "DNK", "name": "Danish Superliga", "zh_name": "丹麥超級聯賽 (丹超)", "short_zh": "丹超", "country": "Denmark", "flag": "🇩🇰", "tier": "world", "source_type": "world"},
    "NOR": {"code": "NOR", "name": "Eliteserien", "zh_name": "挪威超級聯賽 (挪超)", "short_zh": "挪超", "country": "Norway", "flag": "🇳🇴", "tier": "world", "source_type": "world"},
    "SWE": {"code": "SWE", "name": "Allsvenskan", "zh_name": "瑞典超級聯賽 (瑞典超)", "short_zh": "瑞典超", "country": "Sweden", "flag": "🇸🇪", "tier": "world", "source_type": "world"},
    "POL": {"code": "POL", "name": "Ekstraklasa", "zh_name": "波蘭甲組聯賽 (波甲)", "short_zh": "波甲", "country": "Poland", "flag": "🇵🇱", "tier": "world", "source_type": "world"},
    "CHN": {"code": "CHN", "name": "Chinese Super League", "zh_name": "中國超級聯賽 (中超)", "short_zh": "中超", "country": "China", "flag": "🇨🇳", "tier": "world", "source_type": "world"},
}

DEFAULT_LEAGUES: List[str] = [
    "E0", "SP1", "I1", "D1", "F1",
    "E1", "N1", "P1", "B1", "SC0", "T1",
    "D2", "SP2", "I2", "F2",
    "JPN", "USA", "BRA", "ARG", "MEX", "DNK", "NOR", "SWE", "SWZ", "AUT",
]

AVAILABLE_SEASONS: List[Dict[str, str]] = [
    {"code": "1920", "label": "2019/20"},
    {"code": "2021", "label": "2020/21"},
    {"code": "2122", "label": "2021/22"},
    {"code": "2223", "label": "2022/23"},
    {"code": "2324", "label": "2023/24"},
    {"code": "2425", "label": "2024/25"},
    {"code": "2526", "label": "2025/26"},
    {"code": "2627", "label": "2026/27"},
]

DEFAULT_SEASONS: List[str] = ["2122", "2223", "2324", "2425", "2526", "2627"]

SEASON_LABELS: Dict[str, str] = {s["code"]: s["label"] for s in AVAILABLE_SEASONS}

FOOTBALL_DATA_URL = "https://www.football-data.co.uk/mmz4281/{season}/{league}.csv"
FOOTBALL_DATA_WORLD_URL = "https://www.football-data.co.uk/new/{league}.csv"
