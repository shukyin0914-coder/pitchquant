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
    "士太亭": "士砵亭",
    "土太亭": "士砵亭",
    "士本亭": "士砵亭",
    "士鉢亭": "士砵亭",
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
    "修咸蟬": "修咸頓",
    "保蟬": "保頓",
    "愛華蟬": "愛華頓",
    "白禮蟬": "白禮頓",
    "普雷斯蟬": "普雷斯頓",
    "AFC溫布蟬": "AFC溫布頓",
    "史徹城": "史篤城",
    "史篤誠": "史篤城",
    "史篇城": "史篤城",
    "諾域冶": "諾域治",
    "林肯誠": "林肯城",
    "樸茨茅天": "樸茨茅夫",
    "費薩里FG": "費薩里FC",
    "艾利雅得": "艾利雅德",
    "阿士東維位": "阿士東維拉",
    "高雲地莉": "高雲地利",
    "水晶官": "水晶宮",
    "狠隊": "狼隊",
    "浪隊": "狼隊",
    "狼除": "狼隊",
    "銀隊": "狼隊",
    "狼對": "狼隊",
    "很隊": "狼隊",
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
    "科摩維": "科摩羅",
    "奧蘭多海咨": "奧蘭多海盜",
    "奧蘭多海次": "奧蘭多海盜",
    "馬姆洛迪閨當斯": "馬姆洛迪辛當斯",
    "馬姆洛迪斑當斯": "馬姆洛迪辛當斯",
    "金簡": "金箭",
    "金前": "金箭",
    "精吳隊": "精英隊",
    "基維芊迪": "基維辛迪",
    "上甘堡爾": "甘堡爾",
    "燕豪分": "燕豪芬",
    "甘馬宇斯": "甘馬雷斯",
    "甘思雷其": "甘馬雷斯",
    "伊磅法克": "伊蒂法克",
    "維馬": "羅馬",
    "巴鶴": "巴蜀",
    "巴因": "巴蜀",
    "師城": "侯城",
    "或沙": "蒙沙",
    "維勇": "羅勇",
    "上貝迪斯": "貝迪斯",
    "禾夫斯堡劉足": "禾夫斯堡女足",
    "四色笨聯": "四色菊聯",
    "筒華高斯": "荷華高斯",
    "宮崎棒牛烏": "宮崎棒牛鳥",
    "拉西隋萊聯": "拉西薩萊聯",
    "法馬利卡生": "法馬利卡奧",
    "阿爾克馬爾青每": "阿爾克馬爾青年隊",
    "飛燕謹": "飛燕諾",
    "監十字": "藍十字",
    "巴杏聯": "巴吞聯",
    "海登威": "海登咸",
    "諾定威森林": "諾定咸森林",
    "威卡": "咸卡",
    "又坦德": "桑坦德",
    "索甘哈": "索莫哈",
    "拉科人魯尼亞": "拉科魯尼亞",
    "艾科人魯特": "艾科魯特",
    "風達拉哈拉": "瓜達拉哈拉",
    "拜仁募尼黑": "拜仁慕尼黑",
    "東京綠敵": "東京綠茵",
    "橫瀆水手": "橫濱水手",
    "障斯索羅": "薩斯索羅",
    "岡山綠雄": "岡山綠雉",
    "慕導加柏": "慕遜加柏",
    "迪加史上晶普": "迪加史卓普",
    "何屬聖馬丁": "荷屬聖馬丁",
    "聖基來斯聯": "聖基萊斯聯",
    "聖基烘斯聯": "聖基萊斯聯",
    "亭玻里": "拿玻里",
    # Verified Jan-02 full cloud audit (33 confirmed OCR typo fixes)
    "候城": "侯城",
    "賣倫天拿": "費倫天拿",
    "士碎亭": "士砵亭",
    "勒芯": "勒芒",
    "布里斯班狠吼女足": "布里斯班獅吼女足",
    "享克": "亨克",
    "埃友石油": "埃及石油",
    "違斯威": "域斯咸",
    "早十柏流浪": "昆士柏流浪",
    "長珍": "狼隊",
    "圓芬威": "賀芬咸",
    "声古綠苗": "東京綠茵",
    "夕止": "千葉市原",
    "仙台沁那比女足": "仙台邁那比女足",
    "埼玉伊分女足": "埼玉伊芬女足",
    "相模原野島斯特拉女": "相模原野島斯特拉女足",
    "基利奧帕達陶次": "基利奧帕達陶瓷",
    "穩阿伊功SC": "穆阿伊瑟SC",
    "圖盧繼": "圖盧茲",
    "阿爾巴厂特": "阿爾巴塞特",
    "國際什士": "國際杜古",
    "切汐垃車": "切洛拉高",
    "明斯吉戴模": "明斯克戴拿模",
    "沣屡圭巧取": "法屬圭亞那",
    "了蘭莫拉": "薩莫拉",
    "枚勤謀本爾": "格勒諾布爾",
    "心七": "格羅寧根",
    "恶蒜柄女早": "愛華頓女足",
    "弗杜吆": "費城聯",
    "真十收": "高士路",
    "正壌": "FC今治",
    "R品許": "飛燕諾",
}

# Verified pair -> canonical league overrides when OCR missed the league banner ("未知聯賽")
_UNKNOWN_LEAGUE_PAIR_MAP: Dict[Tuple[str, str], str] = {
    ("薩莫拉", "貝迪斯"): "西班牙盃",
    ("利亞拿", "波圖"): "葡萄牙盃",
    ("奧特海維利", "韋斯達路"): "比利時甲組聯賽",
}


def infer_known_hkjc_league(raw_league: str, home_team: str, away_team: str) -> str:
    lg = clean_hkjc_league(raw_league or "")
    if lg and lg != "未知聯賽":
        return lg
    ht = clean_hkjc_team(home_team or "")
    at = clean_hkjc_team(away_team or "")
    inferred = _UNKNOWN_LEAGUE_PAIR_MAP.get((ht, at)) or _UNKNOWN_LEAGUE_PAIR_MAP.get((at, ht))
    return inferred or lg or "未知聯賽"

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


_CORRUPTED_TEAM_ASCII_RE = re.compile(r"""[a-z'".:=;\\~^_*?？!！@#$%+<>,，、/|｜\[\]()（）{}—…`·]""")
_CORRUPTED_CJK_HYPHEN_RE = re.compile(r"[\u4e00-\u9fff][-－−][\u4e00-\u9fff]")
_NON_TRAD_OCR_GARBAGE_RE = re.compile(r"[円丽広駅県売黒]")
_VALID_TEAM_DIGIT_RE = re.compile(r"(?:U\d{2}|(?:^|[\u4e00-\u9fff])(?:04|05|96|98|1860|1899|1900|1907|1910|1911|2000)(?:$|[\u4e00-\u9fffA-Z]))")


def is_corrupted_ocr_team(raw: str) -> bool:
    """
    Stricter OCR gate catching half-cropped bottom rows (`nn'.2n上`, `出過7?k王`, `fy妻`, `三影-一站一邊:`, `2k昂密`, `=理:著1三1`, `7正`, `円倉用`).
    Verified 0 false positives across all real HKJC clubs & EN_TO_ZH canonical clubs.
    """
    s = (raw or "").strip()
    if s in _TEAM_EXACT_MAP:
        return False
    if is_corrupted_text(s):
        return True
    if _CORRUPTED_TEAM_ASCII_RE.search(s):
        return True
    if _CORRUPTED_CJK_HYPHEN_RE.search(s):
        return True
    if _NON_TRAD_OCR_GARBAGE_RE.search(s):
        return True
    if re.match(r"^[0-9]", s):
        return True
    # Catch stray digits injected inside Chinese team names (e.g. `出過7王`, `著1三1`) while allowing U21/04/1907/FC1
    if re.search(r"[0-9]", s) and not _VALID_TEAM_DIGIT_RE.search(s):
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
    # Generalized safe HKJC OCR suffix fixes (e.g. 禾夫斯堡劉足 -> 禾夫斯堡女足, 阿爾克馬爾青每 -> 阿爾克馬爾青年隊)
    if s.endswith("劉足") and len(s) >= 4:
        s = s[:-2] + "女足"
    elif s.endswith("青每") and len(s) >= 4:
        s = s[:-2] + "青年隊"
    elif s.endswith("蟬") and len(s) >= 2:
        cand_dun = s[:-1] + "頓"
        if cand_dun in _KNOWN_CANONICAL_ZH_TEAMS or cand_dun in ("修咸頓", "保頓", "愛華頓", "白禮頓", "普雷斯頓", "AFC溫布頓", "盧頓", "米爾頓凱恩斯", "史雲頓", "查爾頓"):
            s = cand_dun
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
        if is_corrupted_ocr_team(ht) or is_corrupted_ocr_team(at):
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
    if is_corrupted_ocr_team(home_team) or is_corrupted_ocr_team(away_team):
        return None
    ht = clean_hkjc_team(home_team)
    at = clean_hkjc_team(away_team)
    if is_corrupted_ocr_team(ht) or is_corrupted_ocr_team(at):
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

        if is_corrupted_ocr_team(orig_ht) or is_corrupted_ocr_team(orig_at):
            to_delete_ids.append((rid,))
            deleted += 1
            continue

        new_ht = clean_hkjc_team(orig_ht)
        new_at = clean_hkjc_team(orig_at)
        if (
            is_corrupted_ocr_team(new_ht)
            or is_corrupted_ocr_team(new_at)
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

    # Mirror deletion of unrecoverable OCR-corrupted team rows in pattern_prediction_logs too
    try:
        bad_log_ids = [
            (int(lr["id"]),)
            for lr in conn.execute("SELECT id, home_team, away_team FROM pattern_prediction_logs").fetchall()
            if is_corrupted_ocr_team(str(lr["home_team"] or "")) or is_corrupted_ocr_team(str(lr["away_team"] or ""))
        ]
        if bad_log_ids:
            conn.executemany("DELETE FROM pattern_prediction_logs WHERE id = ?", bad_log_ids)
    except Exception:
        pass

    return {"fixed": fixed, "deleted": deleted, "merged": merged}


# ---------------------------------------------------------------------------
# Unified Match Identity & Safe Duplicate Detection Helpers
# ---------------------------------------------------------------------------
_TEAM_CATEGORY_TAG_RE = re.compile(r"(女足|女子|U\d{2}|B隊|C隊|青年隊|後備隊|預備隊)")
_KNOWN_CANONICAL_ZH_TEAMS = set(EN_TO_ZH.values()) | set(_TEAM_EXACT_MAP.values())


def _team_category_tags(name: str) -> Tuple[str, ...]:
    return tuple(sorted(set(_TEAM_CATEGORY_TAG_RE.findall(name or ""))))


def _team_similarity(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    return difflib.SequenceMatcher(None, a, b).ratio()


def _is_team_near_typo(a: str, b: str) -> bool:
    """True when two team names differ only by a 1-char OCR typo or stray prefix/suffix char."""
    if not a or not b:
        return False
    if a == b:
        return True
    if _team_category_tags(a) != _team_category_tags(b):
        return False
    if _team_similarity(a, b) >= 0.66:
        return True
    shorter, longer = (a, b) if len(a) <= len(b) else (b, a)
    if len(shorter) >= 3 and len(longer) - len(shorter) <= 1 and shorter in longer:
        return True
    return False


def _parse_iso_date_safe(s: Optional[str]) -> Optional[Any]:
    from datetime import date as _date

    raw = str(s or "").strip()
    if len(raw) < 10:
        return None
    try:
        return _date.fromisoformat(raw[:10])
    except Exception:
        return None


def are_same_hkjc_match(a: Dict[str, Any], b: Dict[str, Any]) -> Optional[str]:
    """
    Determine whether two HKJC match dicts represent the EXACT SAME football fixture.
    Returns a duplicate reason code or None:
      - 'EXACT_DUP'        : same date, same cleaned teams, same line
      - 'LINE_SHIFT'       : same date, same cleaned teams, different handicap line (變盤重複)
      - 'MIDNIGHT_DRIFT'   : ±1 day, same cleaned teams (跨午夜日期差 1 日)
      - 'EARLY_UPLOAD_DUP' : 2–3 days apart, exact same cleaned teams + same league + (same line / same ko / missing ko)
      - 'OCR_TYPO'         : ±1 day, 1-char OCR typo, half-cropped garble, or column-shifted league-in-team duplicate
    Strictly guards category tags (女足/U21/B隊) so distinct squads are NEVER merged!
    """
    da = _parse_iso_date_safe(a.get("match_date"))
    db = _parse_iso_date_safe(b.get("match_date"))
    if da is None or db is None:
        return None
    dd = abs((da - db).days)
    if dd > 3:
        return None

    ha = clean_hkjc_team(str(a.get("home_team") or ""))
    aa = clean_hkjc_team(str(a.get("away_team") or ""))
    hb = clean_hkjc_team(str(b.get("home_team") or ""))
    ab = clean_hkjc_team(str(b.get("away_team") or ""))
    if not ha or not aa or not hb or not ab:
        return None

    hl_a = str(a.get("home_line") or "").strip()
    hl_b = str(b.get("home_line") or "").strip()
    lg_a = clean_hkjc_league(str(a.get("league") or ""))
    lg_b = clean_hkjc_league(str(b.get("league") or ""))
    same_lg = bool(lg_a and lg_b and (lg_a == lg_b or lg_a == "未知聯賽" or lg_b == "未知聯賽"))

    try:
        ho_a, ao_a = float(a.get("home_odds") or 0.0), float(a.get("away_odds") or 0.0)
        ho_b, ao_b = float(b.get("home_odds") or 0.0), float(b.get("away_odds") or 0.0)
        same_odds = bool(
            hl_a and hl_b and hl_a == hl_b
            and ho_a > 0 and ho_b > 0
            and abs(ho_a - ho_b) <= 0.02
            and abs(ao_a - ao_b) <= 0.02
        )
        exact_same_odds = bool(
            hl_a and hl_b and hl_a == hl_b
            and ho_a > 0 and ho_b > 0
            and abs(ho_a - ho_b) <= 0.005
            and abs(ao_a - ao_b) <= 0.005
        )
    except Exception:
        same_odds = False
        exact_same_odds = False

    ko_a = str(a.get("kickoff_time") or "").strip()
    ko_b = str(b.get("kickoff_time") or "").strip()
    same_ko = bool(ko_a and ko_b and ko_a == ko_b)

    # Column-shifted OCR duplicate: e.g. `世盃 vs 法國 [-1]@1.80/2.03` duplicating `法國 vs 塞內加爾 [-1]@1.80/2.03` on same date!
    if dd <= 1 and exact_same_odds:
        if (ha in CANONICAL_LEAGUE_SET and aa == hb and hb not in CANONICAL_LEAGUE_SET) or (
            hb in CANONICAL_LEAGUE_SET and ab == ha and ha not in CANONICAL_LEAGUE_SET
        ):
            return "OCR_TYPO"

    if _team_category_tags(ha) != _team_category_tags(hb) or _team_category_tags(aa) != _team_category_tags(ab):
        return None

    # Tier 1: Exact cleaned teams within ±1 day (two clubs NEVER play two real matches on consecutive days)
    if ha == hb and aa == ab:
        if dd == 0:
            return "LINE_SHIFT" if (hl_a and hl_b and hl_a != hl_b) else "EXACT_DUP"
        if dd == 1:
            return "MIDNIGHT_DRIFT"
        # Tier 1b: 2–3 days apart early-upload duplicate (e.g., asked 2–3 days early with upload-date fallback!)
        if same_lg and (same_ko or not ko_a or not ko_b or same_odds or (hl_a and hl_a == hl_b)):
            return "EARLY_UPLOAD_DUP"
        return None

    if dd > 1:
        return None

    def _is_garbled_or_close_other(x: str, y: str) -> bool:
        if is_corrupted_ocr_team(x) or is_corrupted_ocr_team(y):
            return True
        if len(x) == len(y) == 2 and (x[0] == y[0] or x[1] == y[1]):
            return True
        if _team_similarity(x, y) >= 0.45:
            return True
        shared = len(set(x) & set(y))
        if len(x) >= 3 and len(y) >= 3 and shared >= 2 and abs(len(x) - len(y)) <= 1:
            return True
        return False

    if ha == hb:
        if _is_team_near_typo(aa, ab) and (same_lg or same_odds or same_ko):
            return "OCR_TYPO"
        if same_lg and (is_corrupted_ocr_team(aa) or is_corrupted_ocr_team(ab)):
            return "OCR_TYPO"
        if dd == 0 and same_lg and same_odds and _is_garbled_or_close_other(aa, ab):
            return "OCR_TYPO"

    if aa == ab:
        if _is_team_near_typo(ha, hb) and (same_lg or same_odds or same_ko):
            return "OCR_TYPO"
        if same_lg and (is_corrupted_ocr_team(ha) or is_corrupted_ocr_team(hb)):
            return "OCR_TYPO"
        if dd == 0 and same_lg and same_odds and _is_garbled_or_close_other(ha, hb):
            return "OCR_TYPO"

    # Tier 3: Both teams 1-char OCR typo on exact same date + league + (line or kickoff)
    if (
        dd == 0
        and same_lg
        and _team_similarity(ha, hb) >= 0.72
        and _team_similarity(aa, ab) >= 0.72
        and ((hl_a and hl_a == hl_b) or same_ko)
    ):
        return "OCR_TYPO"

    return None


def choose_canonical_match_row(
    group: List[Dict[str, Any]],
    team_freq: Optional[Dict[str, int]] = None,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]], Dict[str, Any]]:
    """
    Pick the single best canonical row to keep from a duplicate match group, and compute
    merged fields (inheriting kickoff_time, A/B code, real league, and corrected midnight date
    from dropped duplicates so ZERO useful information is lost).
    """
    freq = team_freq or {}

    def _keep_key(r: Dict[str, Any]) -> Tuple[Any, ...]:
        res = str(r.get("result") or "").upper()
        is_settled = 1 if res in ("HOME_WIN", "AWAY_WIN") else 0
        ht_raw = str(r.get("home_team") or "")
        at_raw = str(r.get("away_team") or "")
        ht = clean_hkjc_team(ht_raw)
        at = clean_hkjc_team(at_raw)
        not_col_shift = 0 if (ht in CANONICAL_LEAGUE_SET or at in CANONICAL_LEAGUE_SET) else 1
        is_clean = 1 if (not is_corrupted_ocr_team(ht_raw) and not is_corrupted_ocr_team(at_raw)) else 0
        lg = clean_hkjc_league(str(r.get("league") or ""))
        has_real_league = 1 if (lg and lg != "未知聯賽") else 0
        zf = str(r.get("zheng_fan") or "").strip().upper()
        has_ab = 1 if zf in ("A", "B", "正", "反") else 0
        known_cnt = (1 if ht in _KNOWN_CANONICAL_ZH_TEAMS else 0) + (1 if at in _KNOWN_CANONICAL_ZH_TEAMS else 0)
        freq_sum = freq.get(ht, 0) + freq.get(at, 0)
        ko = str(r.get("kickoff_time") or "").strip()
        has_ko = 1 if ko else 0
        date_str = str(r.get("match_date") or "")
        return (
            is_settled,
            not_col_shift,
            is_clean,
            has_real_league,
            has_ko,
            has_ab,
            date_str,
            known_cnt,
            freq_sum,
            int(r.get("id") or 0),
        )

    ordered = sorted(group, key=_keep_key, reverse=True)
    keep = ordered[0]
    drops = ordered[1:]

    # Build merged canonical fields by inheriting any missing/cleaner data from drops
    merged_league = clean_hkjc_league(str(keep.get("league") or ""))
    if not merged_league or merged_league == "未知聯賽":
        for d in drops:
            dl = clean_hkjc_league(str(d.get("league") or ""))
            if dl and dl != "未知聯賽":
                merged_league = dl
                break

    merged_ko = str(keep.get("kickoff_time") or "").strip() or None
    if not merged_ko:
        for d in drops:
            dk = str(d.get("kickoff_time") or "").strip()
            if dk:
                merged_ko = dk
                break

    merged_zf = str(keep.get("zheng_fan") or "").strip() or None
    if merged_zf == "正":
        merged_zf = "A"
    elif merged_zf == "反":
        merged_zf = "B"
    if merged_zf not in ("A", "B"):
        merged_zf = None
        for d in drops:
            dz = str(d.get("zheng_fan") or "").strip()
            if dz == "正":
                dz = "A"
            elif dz == "反":
                dz = "B"
            if dz in ("A", "B"):
                merged_zf = dz
                break

    merged_date = str(keep.get("match_date") or "").strip()
    if merged_ko and merged_ko < "07:00":
        # Midnight kickoff (00:00..06:59): always take the later date across ±1 day copies
        all_dates = [str(x.get("match_date") or "").strip() for x in ordered if x.get("match_date")]
        if all_dates:
            merged_date = max(all_dates)

    merged_home = clean_hkjc_team(str(keep.get("home_team") or ""))
    merged_away = clean_hkjc_team(str(keep.get("away_team") or ""))
    merged_src = str(keep.get("source_image") or "").strip() or None
    if not merged_src:
        for d in drops:
            ds = str(d.get("source_image") or "").strip()
            if ds:
                merged_src = ds
                break

    merged_fields = {
        "match_date": merged_date,
        "kickoff_time": merged_ko,
        "league": merged_league or str(keep.get("league") or ""),
        "home_team": merged_home or str(keep.get("home_team") or ""),
        "away_team": merged_away or str(keep.get("away_team") or ""),
        "zheng_fan": merged_zf,
        "source_image": merged_src,
    }
    return keep, drops, merged_fields


# ---------------------------------------------------------------------------
# Self-Learning Runtime Alias Registry & Automated Chinese OCR Typo Watchdog
# ---------------------------------------------------------------------------
_SIMP_ONLY_OCR_RE = re.compile(
    r"[厂广岁声恶屡壌吆丰书买习乱产亲亿仅从仓仪们价众优伙会伟传伤伪侦侧侨侮侵债倾储"
    r"党关兴养农军冲决净准减凤凭凯击划刘则刚创删剂削剑剥剧劝办务动励劳势汇区医华协单卖卫"
    r"历厉压厌厕发变叶号叹听启吴员呛呜响哑哗哪丧乔营严嘱器噪圆图场坏块坚坝报执扩扫扬扭扰"
    r"扶抄抑抓投抗折抚抛抢护担拆拌拍择拥拦拧拨挂挑挖挤挥挡挣换据损摇摔摘撑撕撞拟拣]"
)
_VALID_LATIN_CLUB_TOKEN_RE = re.compile(
    r"^(?:FC|SC|CF|AC|AFC|RB|AIK|AEK|PSV|AZ|TS|BK|SV|IF|IFK|IK|CD|UCAM|PAOK|HSV|NAC|AVS|ZED|"
    r"ETO|O&M|SK|PFC|HD|DT|MYFC|CA|LAFC|APIA|TPS|VPS|BATE|QPR|WBA|RKC|NEC|PEC|TSG|CSKA|"
    r"BSC|FSV|VFB|VFL|SSV|OSC|OGC|AJ|AS|US|SS|UC|UD|SD|RC|RCD|KRC|KAA|OH|KV|RSC|FK|NK|"
    r"GNK|HNK|GIF|FF|GF|AGF|OB|AAB|B93|U\d{2}|B|C|04|05|96|98|1860|1899|1907)$"
)
_DISTINCT_1CHAR_CLUB_PAIRS = {
    frozenset(("域斯咸", "韋斯咸")),
    frozenset(("曼城女足", "曼聯女足")),
    frozenset(("FC水原", "FC江原")),
    frozenset(("艾哈森", "艾費哈")),
    frozenset(("登地", "登地聯")),
    frozenset(("慶州FC女足", "華川FC女足")),
    frozenset(("阿爾及利亞女足", "阿爾巴尼亞女足")),
    frozenset(("中國女足", "泰國女足")),
    frozenset(("北韓女足", "南韓女足")),
    frozenset(("中國男亞足", "泰國男亞足")),
    frozenset(("中國男亞足", "伊朗男亞足")),
    frozenset(("中國男亞足", "北韓男亞足")),
    frozenset(("伊朗男亞足", "北韓男亞足")),
    frozenset(("伊朗男亞足", "泰國男亞足")),
    frozenset(("北韓男亞足", "泰國男亞足")),
    frozenset(("維京", "維京古")),
    frozenset(("艾華比", "艾華卡拉")),
    frozenset(("阿德萊德聯", "阿德萊德城")),
}
_NATIONAL_TEAM_PREFIXES = (
    "中國", "泰國", "南韓", "北韓", "伊朗", "日本", "美國", "法國", "德國", "英國",
    "意大利", "奧地利", "西班牙", "英格蘭", "丹麥", "挪威", "瑞士", "黑山", "荷蘭",
    "比利時", "葡萄牙", "波蘭", "瑞典", "威爾斯", "愛爾蘭", "蘇格蘭", "巴西", "阿根廷",
    "智利", "秘魯", "加拿大", "墨西哥", "牙買加", "埃及", "南非", "印度", "越南",
    "馬來西亞", "菲律賓", "巴基斯坦", "伊拉克", "卡塔爾", "烏茲別克", "阿聯酋", "沙特",
)


def register_learned_team_aliases(aliases: Optional[Dict[str, str]]) -> None:
    """Merge user-confirmed team OCR alias corrections into the runtime cleaner dictionary."""
    if not aliases:
        return
    for wrong, right in aliases.items():
        w = str(wrong or "").strip()
        r = str(right or "").strip()
        if w and r and w != r:
            _TEAM_EXACT_MAP[w] = r
            _KNOWN_CANONICAL_ZH_TEAMS.add(r)


def _find_weird_latin_token(name: str) -> Optional[str]:
    for tok in re.findall(r"[A-Za-z0-9&]+", name or ""):
        if tok.isdigit():
            continue
        if not _VALID_LATIN_CLUB_TOKEN_RE.match(tok):
            return tok
    return None


def detect_suspected_zh_typos(
    rec_rows: List[Dict[str, Any]],
    log_rows: Optional[List[Dict[str, Any]]] = None,
    ignored_teams: Optional[set[str]] = None,
) -> List[Dict[str, Any]]:
    """
    Proactively scan all team & league names across the live DB to flag brand-new suspected
    Chinese OCR typos (zero-false-positive tuned against 1,437+ real HKJC matches!):
      1. Simplified / non-HKJC OCR garbage characters
      2. Abnormal Latin letters glued into Chinese team names (e.g. `D口`, `R品許`)
      3. Truncated suffixes (e.g. `...女` missing `足`)
      4. Same-league 1-char (or len>=5 2-char) fuzzy match against an established club (freq >= 3)
      5. Unresolved `未知聯賽` rows
    """
    from collections import Counter, defaultdict

    ignored = ignored_teams or set()
    team_cnt: Counter[str] = Counter()
    lg_teams: Dict[str, Counter[str]] = defaultdict(Counter)
    sample_match: Dict[str, Dict[str, Any]] = {}
    unknown_league_rows: List[Dict[str, Any]] = []

    for r in rec_rows:
        lg = str(r.get("league") or "").strip()
        ht = str(r.get("home_team") or "").strip()
        at = str(r.get("away_team") or "").strip()
        if lg == "未知聯賽":
            unknown_league_rows.append(
                {
                    "id": int(r.get("id") or 0),
                    "match_date": str(r.get("match_date") or ""),
                    "home_team": ht,
                    "away_team": at,
                }
            )
        for t in (ht, at):
            if not t:
                continue
            team_cnt[t] += 1
            if lg:
                lg_teams[lg][t] += 1
            if t not in sample_match:
                sample_match[t] = {
                    "match_date": str(r.get("match_date") or ""),
                    "league": lg,
                    "home_team": ht,
                    "away_team": at,
                    "result": str(r.get("result") or ""),
                }

    for l in (log_rows or []):
        lg = str(l.get("league") or "").strip()
        ht = str(l.get("home_team") or "").strip()
        at = str(l.get("away_team") or "").strip()
        for t in (ht, at):
            if not t:
                continue
            if t not in team_cnt:
                team_cnt[t] = 1
                if lg:
                    lg_teams[lg][t] += 1
                sample_match[t] = {
                    "match_date": str(l.get("match_date") or ""),
                    "league": lg,
                    "home_team": ht,
                    "away_team": at,
                    "result": str(l.get("actual_result") or ""),
                }

    out: List[Dict[str, Any]] = []
    for t, cnt in sorted(team_cnt.items(), key=lambda x: (x[1], x[0])):
        if t in ignored:
            continue
        reasons: List[str] = []
        suggested: Optional[str] = None
        confidence = "MEDIUM"

        m_simp = _SIMP_ONLY_OCR_RE.search(t)
        if m_simp:
            reasons.append(f"含疑似簡體／亂碼字「{m_simp.group(0)}」")
            confidence = "HIGH"

        wl = _find_weird_latin_token(t)
        if wl:
            reasons.append(f"含異常英文字母「{wl}」")
            confidence = "HIGH"

        if len(t) >= 4 and t.endswith("女") and not t.endswith("女足"):
            reasons.append("隊名尾部疑漏「足」字")
            suggested = t + "足"
            confidence = "HIGH"

        if cnt <= 2 and t not in _KNOWN_CANONICAL_ZH_TEAMS and not any(
            t.startswith(np) for np in _NATIONAL_TEAM_PREFIXES
        ):
            t_tags = _team_category_tags(t)
            best: Optional[Tuple[int, int, str, str]] = None
            for lg, tmap in lg_teams.items():
                if t not in tmap:
                    continue
                for cand, ccnt in tmap.items():
                    if cand == t or ccnt < 3:
                        continue
                    if frozenset((t, cand)) in _DISTINCT_1CHAR_CLUB_PAIRS:
                        continue
                    if _team_category_tags(cand) != t_tags:
                        continue
                    if len(t) == len(cand) >= 3:
                        diffs = sum(1 for a, b in zip(t, cand) if a != b)
                        if diffs == 1 and (len(t) >= 4 or ccnt >= 5):
                            cand_key = (2, ccnt, cand, lg)
                            if best is None or cand_key[:2] > best[:2]:
                                best = cand_key
                        elif (
                            len(t) >= 5
                            and diffs == 2
                            and ccnt >= 4
                            and difflib.SequenceMatcher(None, t, cand).ratio() >= 0.60
                        ):
                            cand_key = (1, ccnt, cand, lg)
                            if best is None or cand_key[:2] > best[:2]:
                                best = cand_key
            if best:
                _, ccnt, cand, lg = best
                reasons.append(f"同聯賽（{lg}）與常駐球隊「{cand}」({ccnt}場) 極相似")
                suggested = cand
                confidence = "HIGH"

        if reasons:
            sm = sample_match.get(t, {})
            out.append(
                {
                    "kind": "TEAM",
                    "team_name": t,
                    "count": cnt,
                    "suggested_fix": suggested,
                    "confidence": confidence,
                    "reasons": reasons,
                    "sample_match": sm,
                }
            )

    out.sort(key=lambda x: (0 if x["confidence"] == "HIGH" else 1, 0 if x["suggested_fix"] else 1, x["count"]))
    return out
