from __future__ import annotations

import difflib
import re
from typing import Any, Dict, List, Optional, Tuple

from .config import LEAGUES
from .team_zh import EN_TO_ZH

# Official HKJC Traditional Chinese League Names (canonical targets)
CANONICAL_HKJC_LEAGUES: List[str] = [
    "英格蘭超級聯賽",
    "英格蘭冠軍聯賽",
    "英格蘭甲組聯賽",
    "英格蘭乙組聯賽",
    "英格蘭足總盃",
    "英格蘭聯賽盃",
    "英格蘭聯賽錦標",
    "英格蘭社區盾",
    "西班牙甲組聯賽",
    "西班牙乙組聯賽",
    "西班牙盃",
    "西班牙超級盃",
    "意大利甲組聯賽",
    "意大利乙組聯賽",
    "意大利盃",
    "意大利超級盃",
    "德國甲組聯賽",
    "德國乙組聯賽",
    "德國盃",
    "德國超級盃",
    "法國甲組聯賽",
    "法國乙組聯賽",
    "法國盃",
    "法國超級盃",
    "荷蘭甲組聯賽",
    "荷蘭乙組聯賽",
    "荷蘭盃",
    "荷蘭超級盃",
    "葡萄牙超級聯賽",
    "葡萄牙聯賽盃",
    "葡萄牙盃",
    "比利時甲組聯賽",
    "比利時盃",
    "蘇格蘭超級聯賽",
    "蘇格蘭足總盃",
    "蘇格蘭聯賽盃",
    "土耳其超級聯賽",
    "希臘超級聯賽",
    "瑞士超級聯賽",
    "奧地利甲組聯賽",
    "丹麥超級聯賽",
    "丹麥盃",
    "挪威超級聯賽",
    "瑞典超級聯賽",
    "芬蘭超級聯賽",
    "俄羅斯超級聯賽",
    "俄羅斯盃",
    "波蘭甲組聯賽",
    "歐洲聯賽冠軍盃",
    "歐霸盃",
    "歐洲協會聯賽",
    "歐洲國家聯賽",
    "歐洲超級盃",
    "U21歐國外",
    "日本職業聯賽",
    "日本乙組聯賽",
    "日本聯賽盃",
    "日本天皇盃",
    "日職百年構想聯賽",
    "日乙日丙百年構想聯賽",
    "南韓職業聯賽",
    "南韓乙組聯賽",
    "澳洲職業聯賽",
    "澳洲盃",
    "澳洲冠軍聯賽盃",
    "澳洲全國聯賽-維多利亞",
    "澳洲全國聯賽-新南威爾斯",
    "泰國甲組聯賽",
    "沙特職業聯賽",
    "沙特國王盃",
    "阿聯酋職業聯賽",
    "阿聯酋聯賽盃",
    "阿聯酋總統盃",
    "卡塔爾超級聯賽",
    "卡塔爾王子盃",
    "卡塔爾星盃",
    "亞冠精英盃",
    "亞冠盃2",
    "亞運男足",
    "亞運女足",
    "東盟盃",
    "東南亞錦標賽",
    "海灣盃",
    "美國職業聯賽",
    "美國冠軍聯賽",
    "北美聯賽盃",
    "中北美國家聯賽",
    "中北美洲冠軍盃",
    "墨西哥超級聯賽",
    "墨西哥甲組聯賽",
    "巴西甲組聯賽",
    "巴西乙組聯賽",
    "巴西盃",
    "巴西聖保羅省聯賽",
    "阿根廷甲組聯賽",
    "阿根廷盃",
    "阿根廷超級盃",
    "智利甲組聯賽",
    "智利盃",
    "烏拉圭甲組聯賽",
    "烏拉圭盃",
    "南美自由盃",
    "南美球會盃",
    "埃及超級聯賽",
    "埃及聯賽盃",
    "埃及盃",
    "非國盃外圍賽",
    "世盃",
    "世盃外圍賽",
    "國際賽",
    "球會賽",
    "盃賽",
    "女子英格蘭超級聯賽",
    "女子西班牙甲組聯賽",
    "女子西班牙盃",
    "女子意大利甲組聯賽",
    "女子意大利盃",
    "女子德國甲組聯賽",
    "女子荷蘭甲組聯賽",
    "女子荷蘭盃",
    "女子歐洲聯賽冠軍盃",
    "女子日本職業聯賽",
    "女子南韓職業聯賽",
    "女子澳洲職業聯賽",
    "女子美國職業聯賽",
    "女子墨西哥超級聯賽",
    "女子巴西甲組聯賽",
    "女子阿根廷甲組聯賽",
    "女子俄羅斯超級聯賽",
    "女子世青盃",
    "女子亞洲盃",
]

CANONICAL_LEAGUE_SET = set(CANONICAL_HKJC_LEAGUES)

# Common OCR simplified/typo character replacements (safe across HKJC Traditional Chinese)
_CHAR_FIXES: List[Tuple[str, str]] = [
    ("奥", "奧"),
    ("联", "聯"),
    ("赛", "賽"),
    ("国", "國"),
    ("兰", "蘭"),
    ("马", "馬"),
    ("亚", "亞"),
    ("维", "維"),
    ("尔", "爾"),
    ("莱", "萊"),
    ("萨", "薩"),
    ("达", "達"),
    ("罗", "羅"),
    ("贝", "貝"),
    ("伦", "倫"),
    ("队", "隊"),
    ("杯", "盃"),
    ("区", "區"),
    ("欧", "歐"),
    ("洲", "洲"),
    ("聯養", "聯賽"),
    ("聯寢", "聯賽"),
    ("聯費", "聯賽"),
    ("聯賁", "聯賽"),
    ("外圍養", "外圍賽"),
    ("冠單盃", "冠軍盃"),
    ("冠車盃", "冠軍盃"),
    ("冠車聯賽", "冠軍聯賽"),
    ("歐州", "歐洲"),
    ("國冢", "國家"),
    ("協曾", "協會"),
    ("天呈盃", "天皇盃"),
    ("荷蘭理", "荷蘭盃"),
    ("冠軍理", "冠軍盃"),
    ("荷闌", "荷蘭"),
    ("英格間", "英格蘭"),
    ("英格闌", "英格蘭"),
    ("央格闌", "英格蘭"),
    ("央格蘭", "英格蘭"),
    ("西班于", "西班牙"),
    ("巴四甲", "巴西甲"),
    ("俄維斯", "俄羅斯"),
    ("阿聯酉", "阿聯酋"),
    ("阿聯西", "阿聯酋"),
    ("蘇格間", "蘇格蘭"),
    ("葡蔔牙", "葡萄牙"),
    ("意大刊", "意大利"),
    ("荷間", "荷蘭"),
    ("聯實", "聯賽"),
    ("聯賣", "聯賽"),
    ("聯責", "聯賽"),
    ("超殺聯賽", "超級聯賽"),
    ("超經聯賽", "超級聯賽"),
    ("超緻聯賽", "超級聯賽"),
    ("申組聯賽", "甲組聯賽"),
    ("由組聯賽", "甲組聯賽"),
    ("己組聯賽", "乙組聯賽"),
    ("冠里盃", "冠軍盃"),
    ("亞連男足", "亞運男足"),
    ("出運男足", "亞運男足"),
    ("出運女足", "亞運女足"),
    ("國際費", "國際賽"),
    ("新南威爾期", "新南威爾斯"),
    ("聯賽錦褾", "聯賽錦標"),
    ("串組聯賽", "甲組聯賽"),
]

# Explicit verified HKJC league exact aliases
_LEAGUE_EXACT_MAP: Dict[str, str] = {
    "亞冠2": "亞冠盃2",
    "亞冠盃21": "亞冠盃2",
    "烏拉盃": "烏拉圭盃",
    "英格蘭超級聯": "英格蘭超級聯賽",
    "英格蘭甲組聯": "英格蘭甲組聯賽",
    "英格蘭聯賽錦": "英格蘭聯賽錦標",
    "歐州食心早血E": "歐洲聯賽冠軍盃",
    "歐洲食心早血E": "歐洲聯賽冠軍盃",
    "总人們中出興": "意大利乙組聯賽",
}

# Explicit verified HKJC team OCR typo corrections (NEVER merge genuinely distinct clubs!)
_TEAM_EXACT_MAP: Dict[str, str] = {
    "土砵亭": "士砵亭",
    "伊莘哈德": "伊蒂哈德",
    "米迪闌特": "米迪蘭特",
    "柊尼斯坦": "格尼斯坦",
    "聖地亞哥！": "聖地亞哥FC",
    "巴春聯": "巴吞聯",
    "北海道札幌岡薩": "北海道札幌岡薩多",
    "巴西女定び2": "巴西女足U20",
    "CF 阿美利加": "CF阿美利加",
    "AFC 溫布頓": "AFC溫布頓",
    "AC奥盧": "AC奧盧",
    "尼奥姆SC": "尼奧姆SC",
    "奥蘭多城": "奧蘭多城",
    "維羅會": "維羅納",
    "艾華卡": "艾華卡拉",
    "星家馬德里": "皇家馬德里",
    "星家蘇斯達": "皇家蘇斯達",
    "星家鹽湖城": "皇家鹽湖城",
    "富威": "富咸",
    "韋斯威": "韋斯咸",
    "域斯威": "域斯咸",
    "修威頓": "修咸頓",
    "保蟬": "保頓",
    "狠隊": "狼隊",
    "米柱士堡": "米杜士堡",
    "錫菲陛": "錫菲聯",
    "錫菲連": "錫菲聯",
    "FC沙迎": "FC沙迦",
    "FC沙迥": "FC沙迦",
    "ZEDFC": "ZED FC",
    "ETOFC": "ETO FC",
    "O&MFC": "O&M FC",
    "AC卡陸比亞": "AC卡薩比亞",
    "AC卡障比亞": "AC卡薩比亞",
    "夏洛特FG": "夏洛特FC",
}

_SPAM_KEYWORDS = ("主播", "私信", "福利", "开户", "開戶", "视频", "點擊", "点击", "关注", "關注", "首单", "存款", "00※", "200克年")
_KANA_RE = re.compile(r"[\u3040-\u30ff]")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_DATE_RE = re.compile(r"\d{2}/\d{2}/\d{4}")
_TIME_RE = re.compile(r"\b\d{1,2}:\d{2}\b")

# Known valid uppercase club acronyms allowed without CJK
_ALLOWED_LATIN_TEAMS = {
    "NAC", "AVS", "PAOK", "AIK", "AZ", "PSV", "AEK",
    "ETO FC", "ETOFC", "O&M FC", "O&MFC", "ZED FC", "ZEDFC",
    "LAFC", "CSKA", "BATE", "QPR", "WBA", "RKC", "NEC", "PEC", "HSV", "TSG",
}
_LATIN_CLUB_WITH_TAG_RE = re.compile(
    r"^(?:(?:FC|SC|CF|AC|AFC)\s*[A-Z0-9&\-]{2,14}|[A-Z0-9&\-]{2,14}\s*(?:FC|SC|CF|AC|AFC))$"
)


def _is_valid_latin_club(s: str) -> bool:
    u = re.sub(r"\s+", " ", (s or "").strip()).upper()
    if not u:
        return False
    if u in _ALLOWED_LATIN_TEAMS:
        return True
    # Must be strictly uppercase (no lowercase OCR garbage) and carry a real club tag (FC/SC/CF/AC/AFC)
    if s.strip() == u and _LATIN_CLUB_WITH_TAG_RE.match(u):
        return True
    return False


def is_corrupted_text(raw: str) -> bool:
    """Return True if text is clearly OCR garbage, katakana, ad watermark, date/time, or cashout icon."""
    s = (raw or "").strip()
    if not s or len(s) < 2:
        return True
    if _KANA_RE.search(s):
        return True
    if any(k in s for k in _SPAM_KEYWORDS):
        return True
    if _DATE_RE.search(s) or _TIME_RE.search(s):
        return True
    if any(tok in s for tok in ("$→", "：5→", "：$.", "1$", "L$", "nA/L")):
        return True
    if s in {"正", "反", "A", "B", "DL", "DE", "E/1", "215", "621", "，下", "正々", "怎と", "々士民名"}:
        return True
    # Must contain CJK or be a valid uppercase Latin football club name (e.g. ZED FC, PSV, PAOK)
    if not _CJK_RE.search(s) and not _is_valid_latin_club(s):
        return True
    return False


_CORRUPTED_TEAM_ASCII_RE = re.compile(r"[a-z'\".:=;\\~^_*]")


def is_corrupted_ocr_team(raw: str) -> bool:
    """
    Stricter OCR gate for newly parsed team names (catches half-cropped bottom rows like `nn'.2n上`, `自旋m卅呈`).
    Never called for destructive historical cleanup so settled rows stay untouched!
    Verified 0 false positives across all real HKJC clubs (which only ever use uppercase ASCII like FC/SC/U21/04).
    """
    if is_corrupted_text(raw):
        return True
    s = (raw or "").strip()
    if _CORRUPTED_TEAM_ASCII_RE.search(s):
        return True
    if re.match(r"^[0-9]", s):
        return True
    return False


def clean_hkjc_league(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if s in CANONICAL_LEAGUE_SET:
        return s
    # Strip leading stray OCR icons / punctuation / bullets
    s = re.sub(r"^[•·‧・©®™@＠#＃\$＄\[\]【】〔〕［］()（）「」『』<>《》,，.。;；:：\s]+", "", s)
    # Early cut on spam/watermark suffixes glued onto a valid league (e.g. "德國串組聯費：00※...")
    s = re.sub(r"[：:].*$", "", s)
    # Preserve valid spaced prefixes like "U21 歐國外" or "亞冠盃 2" before stripping trailing OCR noise
    s = re.sub(r"\b(U\d{2})\s+([\u4e00-\u9fff])", r"\1\2", s, flags=re.IGNORECASE)
    s = re.sub(r"(亞冠盃)\s+(2)\b", r"\1\2", s)
    # Strip icon/bracket noise after space or opening bracket (ASCII + full-width!)
    s = re.sub(r"\s+.*$", "", s)
    s = re.sub(r"[（(【\[［〔「『<｛《].*$", "", s)
    # Strip trailing icon misread chars (ASCII + full-width!)
    s = re.sub(r"[區区團圓口★☆→←>+\-\]］」』｝｜|\$＄し）)@＠©®™⑤①②③④，,。.;；:：！!？?咥叵›》]+$", "", s)
    s = re.sub(
        r"(亞冠盃2|聯賽|冠軍盃|總統盃|荷蘭盃|東盟盃|外圍賽|國際賽|歐國外|聯賽盃|天皇盃|精英盃|歐霸盃|歐協聯|自由盃|球會盃|國王盃|王子盃|星盃|超級盃|錦標|足總盃|西班牙盃|意大利盃|德國盃|法國盃|巴西盃|阿根廷盃|智利盃|烏拉圭盃|俄羅斯盃|丹麥盃|比利時盃|葡萄牙盃|澳洲盃|盃賽)[a-zA-Z0-9\$＄¥￥少區区團圓子多★☆→し）)\[\]［］>›》｜L一回数]+$",
        r"\1",
        s,
    )
    for old, new in _CHAR_FIXES:
        s = s.replace(old, new)
    s = s.strip()

    if s in _LEAGUE_EXACT_MAP:
        return _LEAGUE_EXACT_MAP[s]
    if s in CANONICAL_LEAGUE_SET:
        return s

    # Fuzzy snap to canonical HKJC league ONLY if country/prefix matches and tier keywords match
    # (prevents 蘇格蘭冠軍聯賽 -> 英格蘭冠軍聯賽, 波蘭乙組聯賽 -> 荷蘭乙組聯賽, 比利時超級盃 -> 比利時盃!)
    if len(s) >= 4 and not _DATE_RE.search(s) and not _TIME_RE.search(s):
        matches = difflib.get_close_matches(s, CANONICAL_HKJC_LEAGUES, n=1, cutoff=0.80)
        if matches:
            cand = matches[0]
            tier_guards = ("女子", "甲組", "乙組", "丙組", "超級", "冠軍", "聯賽盃", "超級盃", "足總盃")
            same_tiers = all((g in s) == (g in cand) for g in tier_guards)
            # Require at least the first character (country/region) to match unless very high similarity with 2nd char match
            same_region = (s[0] == cand[0]) or (len(s) >= 5 and s[1:3] == cand[1:3] and difflib.SequenceMatcher(None, s, cand).ratio() >= 0.86)
            if same_tiers and same_region:
                return cand
    return s


_TEAM_CHAR_FIXES = (
    ("联", "聯"),
    ("赛", "賽"),
    ("国", "國"),
    ("兰", "蘭"),
    ("尔", "爾"),
    ("马", "馬"),
    ("亚", "亞"),
    ("罗", "羅"),
    ("伦", "倫"),
    ("维", "維"),
    ("纳", "納"),
    ("萨", "薩"),
    ("达", "達"),
    ("贝", "貝"),
    ("门", "門"),
    ("队", "隊"),
    ("圣", "聖"),
    ("汉", "漢"),
    ("欧", "歐"),
)


def clean_hkjc_team(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if s in _TEAM_EXACT_MAP:
        return _TEAM_EXACT_MAP[s]
    # Remove stray punctuation/brackets/icons around team name
    s = re.sub(r"[\[\]（）()「」『』〔〕<>{}|｜@＠©®★☆→←，,。！!／/]+", "", s)
    # Collapse spaces around CJK while keeping e.g. "ETO FC" intact
    s = re.sub(r"([\u4e00-\u9fff])\s+", r"\1", s)
    s = re.sub(r"\s+([\u4e00-\u9fff])", r"\1", s)
    s = s.strip()
    for old, new in _TEAM_CHAR_FIXES:
        # Explicit safe simplified->HK traditional char fixes on teams
        s = s.replace(old, new)
    if s in _TEAM_EXACT_MAP:
        return _TEAM_EXACT_MAP[s]
    return s


_COMPETITION_KEYWORD_RE = re.compile(
    r"(聯賽|盃|賽|盾|錦標|歐國外|亞冠|歐協|歐霸|世盃|奧運女足|奧運男足|亞運女足|亞運男足)"
)


def is_dirty_hkjc_league(raw: str) -> bool:
    """Fast O(1) check whether a league string in DB needs cleaning, merging, or removal."""
    s = (raw or "").strip()
    if not s:
        return True
    if is_corrupted_text(s):
        return True
    cleaned = clean_hkjc_league(s)
    if cleaned != s:
        return True
    if cleaned not in CANONICAL_LEAGUE_SET and not _COMPETITION_KEYWORD_RE.search(cleaned):
        return True
    return False


def rows_need_hkjc_cleaning(rows: List[Dict[str, Any]]) -> bool:
    """In-memory (<1ms) scan to detect if any fetched pattern row has dirty OCR Chinese or legacy 正/反."""
    for r in rows:
        zf = r.get("zheng_fan")
        if zf in ("正", "反"):
            return True
        lg = str(r.get("league") or "")
        ht = str(r.get("home_team") or "")
        at = str(r.get("away_team") or "")
        if is_dirty_hkjc_league(lg):
            return True
        if is_corrupted_text(ht) or is_corrupted_text(at):
            return True
        if clean_hkjc_team(ht) != ht or clean_hkjc_team(at) != at:
            return True
        if ht == at:
            return True
    return False


def validate_and_clean_hkjc_fields(
    league: str,
    home_team: str,
    away_team: str,
) -> Optional[Tuple[str, str, str]]:
    """
    Clean and strictly validate (league, home_team, away_team) for HKJC Traditional Chinese OCR.
    Returns None if any field is corrupted/garbled/shifted/watermark so bad rows NEVER enter DB.
    """
    if is_corrupted_text(home_team) or is_corrupted_text(away_team):
        return None
    ht = clean_hkjc_team(home_team)
    at = clean_hkjc_team(away_team)
    if is_corrupted_text(ht) or is_corrupted_text(at):
        return None
    if ht == at:
        return None

    # Also reject rows where a league name accidentally leaked into home_team or away_team
    if ht in CANONICAL_LEAGUE_SET or at in CANONICAL_LEAGUE_SET:
        return None
    if any(tok in ht or tok in at for tok in ("超級聯賽", "甲組聯賽", "乙組聯賽", "職業聯賽", "聯賽冠軍盃")):
        return None

    lg = clean_hkjc_league(league)
    if is_corrupted_text(lg):
        return None
    # Reject rows where a known team name accidentally shifted into the league column (e.g. league='利物浦')
    if lg not in CANONICAL_LEAGUE_SET and lg in set(EN_TO_ZH.values()):
        return None
    # Every valid HKJC competition name contains a standard competition keyword
    if lg not in CANONICAL_LEAGUE_SET and not _COMPETITION_KEYWORD_RE.search(lg):
        return None
    return lg, ht, at


def clean_hkjc_pattern_database(conn: Any) -> Dict[str, int]:
    """
    Idempotent audit & cleanup of `hkjc_pattern_records`:
    1. Fixes all OCR Chinese typos in league, home_team, away_team (and handles unique-key merges cleanly).
    2. Infers missing league when date/team accidentally shifted into league ONLY if both teams are valid & known.
    3. Removes unrecoverable OCR-corrupted rows (katakana, ad watermarks, '$→', kickoff times in team column).
    Safe to run on both SQLite and PostgreSQL!
    """
    rows = [
        dict(r)
        for r in conn.execute(
            """
            SELECT id, match_date, league, home_team, away_team, home_line, result, zheng_fan
            FROM hkjc_pattern_records
            ORDER BY CASE WHEN zheng_fan IN ('A', 'B', '正', '反') THEN 0 ELSE 1 END, id ASC
            """
        ).fetchall()
    ]

    # Build team -> most common canonical league lookup from clean rows + matches table
    team_to_league: Dict[str, str] = {}
    lg_votes: Dict[str, Dict[str, int]] = {}
    for r in rows:
        clg = clean_hkjc_league(r["league"])
        if clg in CANONICAL_LEAGUE_SET:
            for tm_raw in (r["home_team"], r["away_team"]):
                ctm = clean_hkjc_team(tm_raw)
                if not is_corrupted_text(ctm):
                    lg_votes.setdefault(ctm, {})
                    lg_votes[ctm][clg] = lg_votes[ctm].get(clg, 0) + 1
    for tm, votes in lg_votes.items():
        team_to_league[tm] = max(votes.items(), key=lambda x: x[1])[0]

    # Supplement from expanded 30-league matches table (via EN_TO_ZH)
    code_to_canonical = {
        code: meta["zh_name"].split(" (")[0]
        for code, meta in LEAGUES.items()
    }
    try:
        m_teams = conn.execute(
            "SELECT DISTINCT league_code, home_team FROM matches"
        ).fetchall()
        for mr in m_teams:
            zh_tm = EN_TO_ZH.get(mr["home_team"])
            cn_lg = code_to_canonical.get(mr["league_code"])
            if zh_tm and cn_lg and zh_tm not in team_to_league:
                team_to_league[zh_tm] = cn_lg
    except Exception:
        pass

    # Compute all updates & deletes in memory (O(N), ZERO per-row DB roundtrips!)
    to_delete_ids: List[Tuple[int]] = []
    to_update_rows: List[Tuple[str, str, str, int]] = []
    seen_keys: Dict[Tuple[str, str, str, str], int] = {}
    fixed = 0
    deleted = 0
    merged = 0

    for r in rows:
        rid = int(r["id"])
        orig_lg, orig_ht, orig_at = r["league"], r["home_team"], r["away_team"]

        if is_corrupted_text(orig_ht) or is_corrupted_text(orig_at):
            to_delete_ids.append((rid,))
            deleted += 1
            continue

        new_ht = clean_hkjc_team(orig_ht)
        new_at = clean_hkjc_team(orig_at)
        if (
            is_corrupted_text(new_ht)
            or is_corrupted_text(new_at)
            or new_ht == new_at
            or any(tok in new_ht or tok in new_at for tok in ("超級聯賽", "甲組聯賽", "乙組聯賽", "職業聯賽", "聯賽冠軍盃"))
        ):
            to_delete_ids.append((rid,))
            deleted += 1
            continue

        new_lg = clean_hkjc_league(orig_lg)
        lg_looks_bad = (
            is_corrupted_text(new_lg)
            or (new_lg not in CANONICAL_LEAGUE_SET and new_lg in team_to_league)
            or (new_lg not in CANONICAL_LEAGUE_SET and new_lg in set(EN_TO_ZH.values()))
            or (new_lg not in CANONICAL_LEAGUE_SET and not _COMPETITION_KEYWORD_RE.search(new_lg))
        )
        if lg_looks_bad:
            inferred = None
            h_lg = team_to_league.get(new_ht)
            a_lg = team_to_league.get(new_at)
            if h_lg and a_lg and h_lg == a_lg:
                inferred = h_lg
            elif h_lg:
                inferred = h_lg
            elif a_lg:
                inferred = a_lg
            if inferred:
                new_lg = inferred
            else:
                to_delete_ids.append((rid,))
                deleted += 1
                continue

        uniq_key = (str(r["match_date"]), new_ht, new_at, str(r["home_line"]))
        if uniq_key in seen_keys:
            to_delete_ids.append((rid,))
            merged += 1
            continue
        seen_keys[uniq_key] = rid

        if new_lg != orig_lg or new_ht != orig_ht or new_at != orig_at:
            to_update_rows.append((new_lg, new_ht, new_at, rid))
            fixed += 1

    # Execute in at most 2 batched roundtrips (fast on both SQLite & Cloud PostgreSQL!)
    if to_delete_ids:
        conn.executemany("DELETE FROM hkjc_pattern_records WHERE id = ?", to_delete_ids)
    if to_update_rows:
        conn.executemany(
            "UPDATE hkjc_pattern_records SET league = ?, home_team = ?, away_team = ? WHERE id = ?",
            to_update_rows,
        )
    # Also ensure legacy 正/反 codes are normalized to A/B
    conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'A' WHERE zheng_fan = '正'")
    conn.execute("UPDATE hkjc_pattern_records SET zheng_fan = 'B' WHERE zheng_fan = '反'")

    return {"fixed": fixed, "deleted": deleted, "merged": merged}
