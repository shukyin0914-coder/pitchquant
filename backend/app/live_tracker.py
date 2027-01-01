from __future__ import annotations

import json
import re
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from typing import Any, Dict, List, Optional, Tuple

import httpx

from .ab_engine import fit_ab_intelligence_context, normalize_ab_code, predict_fixture_with_ab_engine
from .database import db_session
from .hkjc_zh_cleaner import clean_hkjc_league, clean_hkjc_team
from .pattern_matrix import normalize_hkjc_line
from .team_zh import ZH_TO_EN

# Map HKJC Traditional Chinese league names -> ESPN public soccer scoreboard slugs
HKJC_LEAGUE_TO_ESPN: Dict[str, List[str]] = {
    "英格蘭超級聯賽": ["eng.1"],
    "英格蘭冠軍聯賽": ["eng.2"],
    "英格蘭甲組聯賽": ["eng.3"],
    "英格蘭乙組聯賽": ["eng.4"],
    "英格蘭足總盃": ["eng.fa"],
    "英格蘭聯賽盃": ["eng.league_cup"],
    "英格蘭聯賽錦標": ["eng.trophy"],
    "西班牙甲組聯賽": ["esp.1"],
    "西班牙乙組聯賽": ["esp.2"],
    "西班牙盃": ["esp.copa_del_rey"],
    "西班牙超級盃": ["esp.super_cup"],
    "意大利甲組聯賽": ["ita.1"],
    "意大利乙組聯賽": ["ita.2"],
    "意大利盃": ["ita.coppa_italia"],
    "意大利超級盃": ["ita.super_cup"],
    "德國甲組聯賽": ["ger.1"],
    "德國乙組聯賽": ["ger.2"],
    "德國盃": ["ger.dfb_pokal"],
    "法國甲組聯賽": ["fra.1"],
    "法國乙組聯賽": ["fra.2"],
    "法國盃": ["fra.coupe_de_france"],
    "荷蘭甲組聯賽": ["ned.1"],
    "荷蘭乙組聯賽": ["ned.2"],
    "荷蘭盃": ["ned.cup"],
    "葡萄牙超級聯賽": ["por.1"],
    "葡萄牙盃": ["por.taca.portugal"],
    "葡萄牙聯賽盃": ["por.league_cup", "por.taca.portugal"],
    "比利時甲組聯賽": ["bel.1"],
    "蘇格蘭超級聯賽": ["sco.1"],
    "土耳其超級聯賽": ["tur.1"],
    "希臘超級聯賽": ["gre.1"],
    "瑞士超級聯賽": ["sui.1"],
    "奧地利甲組聯賽": ["aut.1"],
    "丹麥超級聯賽": ["den.1"],
    "挪威超級聯賽": ["nor.1"],
    "瑞典超級聯賽": ["swe.1"],
    "歐洲聯賽冠軍盃": ["uefa.champions"],
    "歐霸盃": ["uefa.europa"],
    "歐洲協會聯賽": ["uefa.europa.conf"],
    "歐洲國家聯賽": ["uefa.nations"],
    "日本職業聯賽": ["jpn.1"],
    "澳洲職業聯賽": ["aus.1"],
    "泰國甲組聯賽": ["tha.1"],
    "沙特職業聯賽": ["ksa.1"],
    "美國職業聯賽": ["usa.1"],
    "墨西哥超級聯賽": ["mex.1"],
    "巴西甲組聯賽": ["bra.1"],
    "阿根廷甲組聯賽": ["arg.1"],
    "亞冠精英盃": ["afc.champions"],
    "國際賽": ["fifa.friendly"],
    "女子英格蘭超級聯賽": ["eng.w.1"],
}

# Rich ESPN English full-name aliases supplementing team_zh.ZH_TO_EN
_EXTRA_ZH_TO_EN: Dict[str, List[str]] = {
    "曼聯": ["manchester united", "man utd"],
    "曼城": ["manchester city", "man city"],
    "熱刺": ["tottenham hotspur", "tottenham"],
    "般尼茅夫": ["afc bournemouth", "bournemouth"],
    "白禮頓": ["brighton & hove albion", "brighton"],
    "韋斯咸": ["west ham united", "west ham"],
    "列斯聯": ["leeds united", "leeds"],
    "狼隊": ["wolverhampton wanderers", "wolves"],
    "諾定咸森林": ["nottingham forest"],
    "紐卡素": ["newcastle united", "newcastle"],
    "葉士域治": ["ipswich town", "ipswich"],
    "愛華頓": ["everton"],
    "新特蘭": ["sunderland"],
    "富咸": ["fulham"],
    "賓福特": ["brentford"],
    "阿士東維拉": ["aston villa"],
    "阿仙奴": ["arsenal"],
    "利物浦": ["liverpool"],
    "車路士": ["chelsea"],
    "水晶宮": ["crystal palace"],
    "李斯特城": ["leicester city", "leicester"],
    "修咸頓": ["southampton"],
    "般尼": ["burnley"],
    "西布朗": ["west bromwich albion", "west brom"],
    "錫菲聯": ["sheffield united"],
    "錫周三": ["sheffield wednesday"],
    "昆士柏流浪": ["queens park rangers", "qpr"],
    "布力般流浪": ["blackburn rovers", "blackburn"],
    "保頓": ["bolton wanderers", "bolton"],
    "普雷斯頓": ["preston north end", "preston"],
    "史篤城": ["stoke city", "stoke"],
    "史雲斯": ["swansea city", "swansea"],
    "卡迪夫城": ["cardiff city", "cardiff"],
    "諾域治": ["norwich city", "norwich"],
    "侯城": ["hull city", "hull"],
    "米杜士堡": ["middlesbrough"],
    "米禾爾": ["millwall"],
    "高雲地利": ["coventry city", "coventry"],
    "打比郡": ["derby county", "derby"],
    "牛津聯": ["oxford united", "oxford"],
    "普利茅夫": ["plymouth argyle", "plymouth"],
    "樸茨茅夫": ["portsmouth"],
    "屈福特": ["watford"],
    "伯明翰": ["birmingham city", "birmingham"],
    "布里斯托城": ["bristol city"],
    "查爾頓": ["charlton athletic", "charlton"],
    "域斯咸": ["wrexham"],
    "林肯城": ["lincoln city", "lincoln"],
    "雷丁": ["reading"],
    "哈特斯菲爾德": ["huddersfield town", "huddersfield"],
    "韋根": ["wigan athletic", "wigan"],
    "黑池": ["blackpool"],
    "史托港": ["stockport county", "stockport"],
    "韋甘比": ["wycombe wanderers", "wycombe"],
    "彼德堡": ["peterborough united", "peterborough"],
    "巴恩斯利": ["barnsley"],
    "羅瑟咸": ["rotherham united", "rotherham"],
    "曼斯菲": ["mansfield town", "mansfield"],
    "奧連特": ["leyton orient"],
    "馬德里體育會": ["atletico madrid", "atletico de madrid"],
    "畢爾包": ["athletic club", "athletic bilbao"],
    "巴塞隆拿": ["barcelona", "fc barcelona"],
    "皇家馬德里": ["real madrid"],
    "皇家蘇斯達": ["real sociedad"],
    "貝迪斯": ["real betis", "betis"],
    "切爾達": ["celta vigo", "celta"],
    "愛斯賓奴": ["espanyol", "rcd espanyol"],
    "華歷簡奴": ["rayo vallecano", "vallecano"],
    "艾拉維斯": ["deportivo alaves", "alaves"],
    "阿特蘭大": ["atalanta"],
    "亞特蘭大": ["atalanta"],
    "國際米蘭": ["inter milan", "internazionale", "inter"],
    "AC米蘭": ["ac milan", "milan"],
    "祖雲達斯": ["juventus"],
    "拿玻里": ["napoli"],
    "羅馬": ["as roma", "roma"],
    "拉素": ["lazio"],
    "費倫天拿": ["fiorentina"],
    "博洛尼亞": ["bologna"],
    "拜仁慕尼黑": ["bayern munich", "fc bayern munich"],
    "多蒙特": ["borussia dortmund", "dortmund"],
    "利華古遜": ["bayer leverkusen", "leverkusen"],
    "法蘭克福": ["eintracht frankfurt", "frankfurt"],
    "慕遜加柏": ["borussia monchengladbach", "monchengladbach"],
    "史特加": ["vfb stuttgart", "stuttgart"],
    "雲達不來梅": ["werder bremen"],
    "巴黎聖日耳門": ["paris saint-germain", "psg"],
    "士砵亭": ["sporting cp", "sporting lisbon", "sporting clube de portugal"],
    "波圖": ["fc porto", "porto"],
    "賓菲加": ["sl benfica", "benfica"],
    "布拉加": ["sporting braga", "sc braga", "braga"],
    "法馬利奧": ["famalicao", "fc famalicao"],
    "AC卡薩比亞": ["casa pia", "casa pia ac"],
    "甘馬雷斯": ["vitoria guimaraes", "vitoria sc", "guimaraes"],
    "辛達卡拉": ["santa clara", "cd santa clara"],
    "基維辛迪": ["gil vicente"],
    "阿洛卡": ["arouca", "fc arouca"],
    "艾馬多拉": ["estrela amadora", "estrela da amadora", "estrela"],
    "里奧阿維": ["rio ave"],
    "摩里倫斯": ["moreirense"],
    "伊斯托里爾": ["estoril", "estoril praia"],
    "艾華卡拉": ["alverca", "fc alverca"],
    "燕豪芬": ["psv eindhoven", "psv"],
    "飛燕諾": ["feyenoord"],
    "阿積士": ["ajax"],
    "些路迪": ["celtic"],
    "格拉斯哥流浪": ["rangers"],
    "希拉爾": ["al hilal"],
    "阿爾納沙": ["al nassr"],
    "伊蒂哈德": ["al ittihad"],
    "吉達艾阿里": ["al ahli"],
    "費薩里FC": ["al faisaly", "al-faisaly", "al faisaly fc"],
    "艾利雅德": ["al riyadh", "al-riyadh", "al riyadh sc"],
    "伊蒂法克": ["al ettifaq", "ettifaq"],
    "艾費哈": ["al feiha", "al fayha", "al-fayha"],
    "艾塔亞文": ["al taawoun", "al-taawoun", "taawoun"],
    "艾沙比": ["al shabab", "al-shabab"],
    "艾卡迪沙": ["al qadsiah", "al qadisiyah", "al-qadsiah"],
    "艾法特": ["al fateh", "al-fateh"],
    "艾哈森": ["al hazem", "al hazm", "al-hazem"],
    "艾科多": ["al okhdood", "al akhdoud", "al-okhdood"],
    "艾維達": ["al wehda", "al-wehda"],
    "達馬克": ["damac", "damac fc"],
    "艾卡利": ["al khaleej", "al-khaleej"],
    "艾胡魯德": ["al kholood", "al-kholood"],
    "奧魯巴": ["al orobah", "al-orobah"],
    "尼奧姆SC": ["neom sc", "neom"],
    "武里南聯": ["buriram united"],
    "曼谷聯": ["bangkok united"],
    "巴吞聯": ["bg pathum united", "pathum united"],
    "拉查布里": ["ratchaburi"],
    "泰港": ["port fc", "port"],
    "蒙通聯": ["muangthong united"],
    "南奔勇士": ["lamphun warrior", "lamphun warriors"],
    "西悉尼流浪者": ["western sydney wanderers"],
    "紐卡素噴射機": ["newcastle jets"],
    "FC悉尼": ["sydney fc"],
    "墨爾本城": ["melbourne city"],
    "墨爾本勝利": ["melbourne victory"],
    "阿德萊德聯": ["adelaide united"],
    "布里斯班獅吼": ["brisbane roar"],
    "中岸水手": ["central coast mariners"],
    "珀斯光輝": ["perth glory"],
    "威靈頓鳳凰": ["wellington phoenix"],
    "奧克蘭FC": ["auckland fc"],
    "FC麥克阿瑟": ["macarthur fc"],
    "金字塔FC": ["pyramids fc", "pyramids"],
    "扎馬雷克": ["zamalek"],
    "艾阿里": ["al ahly"],
    "埃及石油": ["enppi"],
    "埃及國家銀行": ["national bank of egypt", "bank al ahly"],
    "華迪戴加": ["wadi degla"],
    "阿拉伯建築": ["arab contractors", "al mokawloon"],
}

# Keep ONLY non-distinguishing club boilerplate in _STOP_WORDS so same-city rivals
# (Man Utd vs Man City, AC Milan vs Inter Milan, Bristol City vs Bristol Rovers,
# Real Madrid vs Atletico Madrid) NEVER collide!
_STOP_WORDS = {
    "fc", "afc", "sc", "cf", "cd", "ca", "rcd", "ud", "sd", "sv", "vfb", "vfl", "tsv", "fk", "sk",
    "club", "de", "la", "el", "the", "football", "calcio", "saint", "st",
}

_RIVAL_CONFLICT_PAIRS = (
    ({"united", "utd"}, {"city", "rovers", "wednesday"}),
    ({"city"}, {"united", "utd", "rovers", "wanderers"}),
    ({"ac"}, {"inter", "internazionale"}),
    ({"inter", "internazionale"}, {"ac"}),
    ({"real"}, {"atletico"}),
    ({"atletico"}, {"real"}),
)

# Short in-memory cache so 30s polling stays fast and polite to ESPN
_ESPN_CACHE: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_CACHE_TTL_SEC = 22.0
# In-memory cache for fitted A/B engine context (keyed by settled count + max id)
_AB_CTX_CACHE: Optional[Tuple[float, int, int, List[Dict[str, Any]], Dict[str, Any]]] = None
_PRE_CTX_CACHE: Dict[Tuple[str, int, int], Dict[str, Any]] = {}
_AB_CTX_TTL_SEC = 120.0


def _norm_en(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode("ascii")
    s = s.lower()
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _core_tokens(s: str) -> set[str]:
    toks = [t for t in _norm_en(s).split() if len(t) >= 2 and t not in _STOP_WORDS]
    return set(toks) if toks else set(_norm_en(s).split())


def _zh_to_en_candidates(zh_name: str) -> List[str]:
    clean = clean_hkjc_team(zh_name)
    out: List[str] = []
    if clean in _EXTRA_ZH_TO_EN:
        out.extend(_EXTRA_ZH_TO_EN[clean])
    en_base = ZH_TO_EN.get(clean) or ZH_TO_EN.get(zh_name.strip())
    if en_base:
        out.append(en_base)
    # Deduplicate preserving order
    seen: set[str] = set()
    uniq: List[str] = []
    for c in out:
        nc = _norm_en(c)
        if nc and nc not in seen:
            seen.add(nc)
            uniq.append(nc)
    return uniq


def _team_match_score(zh_team: str, espn_names: List[str]) -> float:
    cands = _zh_to_en_candidates(zh_team)
    espn_norms = [_norm_en(x) for x in espn_names if x]
    if not cands or not espn_norms:
        # Direct ASCII fallback if user entered English name
        nz = _norm_en(zh_team)
        if len(nz) >= 3:
            cands = [nz]
        else:
            return 0.0

    best = 0.0
    all_cand_tokens = set()
    for c in cands:
        all_cand_tokens.update(c.split())

    for c in cands:
        ct = _core_tokens(c)
        c_all = set(c.split())
        for e in espn_norms:
            if c == e:
                return 1.0
            e_all = set(e.split())
            # Guard against same-city rival false positives across ALL aliases of the club
            # (e.g. AC Milan ["ac milan", "milan"] vs Inter Milan; Man Utd vs Man City)
            rival_conflict = any(
                (all_cand_tokens & g1) and (e_all & g2) and not (all_cand_tokens & g2) and not (e_all & g1)
                for g1, g2 in _RIVAL_CONFLICT_PAIRS
            )
            if rival_conflict:
                continue
            if len(c) >= 4 and (c in e or e in c):
                # Avoid short generic city substring collision like "milan" inside "inter milan" when prefix differs
                if len(c_all) == 1 and len(e_all) >= 2 and any(e_all & g for g, _ in _RIVAL_CONFLICT_PAIRS):
                    pass
                else:
                    best = max(best, 0.92)
            et = _core_tokens(e)
            if ct and et:
                inter = ct & et
                if inter:
                    jac = len(inter) / max(len(ct), len(et))
                    overlap = len(inter) / min(len(ct), len(et))
                    best = max(best, 0.55 * jac + 0.35 * overlap)
            ratio = SequenceMatcher(None, c, e).ratio()
            if ratio >= 0.78:
                best = max(best, ratio * 0.90)
    return best


def _parse_split_line(line_str: str) -> Optional[List[float]]:
    """
    Parse HKJC Asian Handicap string from the BET SIDE's perspective into 1 or 2 float sub-lines.
    Examples:
      '0/-0.5'  -> [0.0, -0.5]
      '-0.5/-1' -> [-0.5, -1.0]
      '+0.5/+1' -> [0.5, 1.0]
      '-1'      -> [-1.0]
      '0'       -> [0.0]
    """
    norm = normalize_hkjc_line(line_str)
    if not norm:
        return None
    parts = norm.split("/")
    vals: List[float] = []
    for p in parts:
        try:
            vals.append(float(p))
        except ValueError:
            return None
    if len(vals) == 1:
        return [vals[0], vals[0]]
    if len(vals) == 2:
        return [vals[0], vals[1]]
    return None


def compute_live_ah_status(
    home_goals: Optional[int],
    away_goals: Optional[int],
    bet_side: str,
    bet_line: str,
    match_state: str,
) -> Dict[str, Any]:
    """
    Exact HKJC Asian Handicap live status calculator:
      - WIN       -> 🟢 贏全格
      - HALF_WIN  -> 🟡 贏半格
      - PUSH      -> 🟡 走盤
      - HALF_LOSS -> 🟡 輸半格
      - LOSS      -> 🔴 輸全格
      - PRE       -> ⏳ 未開波
      - UNMATCHED -> ⚪ 暫未配對比分
    """
    if match_state == "UNMATCHED":
        return {"code": "UNMATCHED", "color": "slate", "label": "暫未配對比分", "detail": "免費比分源暫無此場實時數據"}
    if match_state == "PRE" or home_goals is None or away_goals is None:
        return {"code": "PRE", "color": "slate", "label": "未開波", "detail": "等待開賽"}

    sub_lines = _parse_split_line(bet_line)
    if not sub_lines:
        return {"code": "UNMATCHED", "color": "slate", "label": "盤口格式異常", "detail": bet_line}

    side = (bet_side or "").strip().upper()
    team_gd = (home_goals - away_goals) if side == "HOME" else (away_goals - home_goals)

    score_sum = 0
    for ln in sub_lines:
        adj = team_gd + ln
        if adj > 1e-9:
            score_sum += 1
        elif adj < -1e-9:
            score_sum -= 1

    if score_sum == 2:
        return {"code": "WIN", "color": "green", "label": "贏全格", "detail": "目前領先盤口，穩佔全格"}
    if score_sum == 1:
        return {"code": "HALF_WIN", "color": "yellow", "label": "贏半格", "detail": "目前贏半格，再入 1 球即贏全格"}
    if score_sum == 0:
        return {"code": "PUSH", "color": "yellow", "label": "走盤", "detail": "目前平盤退本，再入 1 球即贏"}
    if score_sum == -1:
        return {"code": "HALF_LOSS", "color": "yellow", "label": "輸半格", "detail": "目前輸半格，再入 1 球即可反超"}
    return {"code": "LOSS", "color": "red", "label": "輸全格", "detail": "目前落後盤口"}


def _parse_betslip_bet_line(line: str) -> Optional[Tuple[str, str, float]]:
    """
    Resilient parser for HKJC Asian Handicap bet lines across both betslip & transaction-record OCR:
      - "主 [-0.5/-1] @ 1.80", "客[+0.5/+1]@1.89", "主 [0/-0.5] @ 1.73"
      - OCR corruptions: "@ -> ©/0/O/Q/a/e/6/回/口/missing", "[] -> 【】「」〔〕()",
        "+ -> ＋/十", "- -> −/－/—/–/一", "/ -> ／", "1.80 -> 1,80 / 1. 80 / 1.8O"
    """
    s = (line or "").strip()
    if not s:
        return None
    # Normalize fullwidth & OCR-confused brackets/slashes/signs
    s = (
        s.replace("［", "[").replace("］", "]")
        .replace("（", "(").replace("）", ")")
        .replace("【", "[").replace("】", "]")
        .replace("「", "[").replace("」", "]")
        .replace("〔", "[").replace("〕", "]")
        .replace("／", "/")
        .replace("＋", "+")
        .replace("−", "-").replace("－", "-").replace("—", "-").replace("–", "-")
        .replace("＠", "@")
    )
    # Fix CJK "十"/"一" or letter "O" used as signs/zero right inside numeric handicap tokens
    s = re.sub(r"([\[\(/\s])十(?=\d)", r"\1+", s)
    s = re.sub(r"([\[\(/\s])一(?=\d)", r"\1-", s)
    s = re.sub(r"([\[\(+\-/])O(?=[/\.\]\)\s])", r"\g<1>0", s, flags=re.IGNORECASE)
    # Fix decimal comma / stray space / trailing O in odds (e.g. "1,80", "1. 80", "1.8O")
    s = re.sub(r"(\d)\s*[,\.]\s*(\d)([0-9Oo])", lambda m: f"{m.group(1)}.{m.group(2)}{'0' if m.group(3) in 'Oo' else m.group(3)}", s)

    # Match side + handicap line + optional OCR-mangled '@' + decimal odds
    bet_re = re.compile(
        r"(主|客|土|王|容|各)\s*[\[\(1lI|]?\s*"
        r"([+\-]?\d(?:\.5)?(?:/[+\-]?\d(?:\.5)?)?)\s*"
        r"[\]\)1lI|]*\s*"
        r"(?:[@©®0OoQeagG68回口]\s*)?"
        r"(\d\.\d{2})(?!\d)"
    )
    mb = bet_re.search(s)
    if not mb:
        return None
    side_ch = mb.group(1)
    # Only accept OCR-typo side chars (土/王 -> 主, 容/各 -> 客) when line has explicit bracket/slash/@ signal
    if side_ch in ("土", "王"):
        if not re.search(r"[\[\(/]|@", s):
            return None
        side = "HOME"
    elif side_ch in ("容", "各"):
        if not re.search(r"[\[\(/]|@", s):
            return None
        side = "AWAY"
    else:
        side = "HOME" if side_ch == "主" else "AWAY"

    norm_line = normalize_hkjc_line(mb.group(2))
    if not norm_line:
        return None
    try:
        odds = round(float(mb.group(3)), 2)
    except ValueError:
        return None
    if not (1.05 <= odds <= 15.0):
        return None
    return side, norm_line, odds


def parse_hkjc_betslip_lines(lines: List[str]) -> Dict[str, Any]:
    """
    Parse HKJC mobile bet-slip & transaction-record ("是次交易紀錄") OCR text lines
    (single bet or parlay e.g. 5串6 / 過關5x6 / 3串1).
    Handles both layouts:
      Layout A: FB0909 | 英格蘭超級聯賽 / 阿士東維拉 對 列斯聯 / 讓球 / 主[0/-0.5]@1.82
      Layout B: 過關5x6 / FB1075 / 諾域治 對 林肯城 / 讓球 / 主 [-0.5/-1] @ 1.80
    """
    table_label_re = re.compile(r"^(?:成交詳情|交易詳情|注項詳情|投注類別|參考編號)\s*[\|｜:：]?\s*")
    cleaned_lines: List[str] = []
    for raw in lines:
        s = (raw or "").strip()
        if not s:
            continue
        s = table_label_re.sub("", s).strip()
        s = re.sub(r"\s+", " ", s).strip()
        if s:
            cleaned_lines.append(s)

    bet_type: Optional[str] = None
    for s in cleaned_lines:
        m_bt = re.search(r"過關\s*(\d+)\s*[串xX×]\s*(\d+)", s)
        if m_bt:
            bet_type = f"過關 {m_bt.group(1)}串{m_bt.group(2)}"
            break
        m_bt2 = re.search(r"(?<!\d)(\d{1,2})\s*[串xX×]\s*(\d{1,3})(?!\d)", s)
        if m_bt2:
            n1, n2 = int(m_bt2.group(1)), int(m_bt2.group(2))
            if 2 <= n1 <= 12 and 1 <= n2 <= 500:
                bet_type = f"過關 {n1}串{n2}"
                break

    legs: List[Dict[str, Any]] = []
    cur_code: Optional[str] = None
    cur_league: str = ""
    cur_home: Optional[str] = None
    cur_away: Optional[str] = None
    cur_kickoff: Optional[str] = None

    # Match FB0909 (and common chi_tra typos like EB1075 / F81075) even when glued to Chinese text
    code_re = re.compile(r"(?<![A-Z0-9])([FE][B8]\d{3,5})(?!\d)", re.IGNORECASE)
    # Explicit date+time only (avoids phone status-bar clock false positives like "12:05")
    dt_dmy_re = re.compile(r"\b(\d{1,2})/(\d{1,2})(?:/\d{2,4})?\s+(\d{1,2}:\d{2})\b")
    dt_ymd_re = re.compile(r"\b\d{4}-(\d{2})-(\d{2})\s+(\d{1,2}:\d{2})\b")
    # Also tolerate common chi_tra typos of "對" when flanked by spaces (e.g. "諾域治 封 林肯城")
    fuzzy_vs_re = re.compile(r"^(.{2,18}?)\s+(?:對|对|封|討|射|耐|特|樹|刻|到|[vV][sS]\.?)\s+(.{2,18})$")

    def _extract_kickoff_from_line(text: str) -> Optional[str]:
        m1 = dt_dmy_re.search(text)
        if m1:
            dd, mm, hm = int(m1.group(1)), int(m1.group(2)), m1.group(3)
            if 1 <= mm <= 12 and 1 <= dd <= 31:
                hh, mi = hm.split(":")
                return f"{mm:02d}/{dd:02d} {int(hh):02d}:{mi}"
        m2 = dt_ymd_re.search(text)
        if m2:
            mm, dd, hm = int(m2.group(1)), int(m2.group(2)), m2.group(3)
            if 1 <= mm <= 12 and 1 <= dd <= 31:
                hh, mi = hm.split(":")
                return f"{mm:02d}/{dd:02d} {int(hh):02d}:{mi}"
        return None

    for s in cleaned_lines:
        ko_in_line = _extract_kickoff_from_line(s)
        if ko_in_line:
            cur_kickoff = ko_in_line

        # 1. Header line with match code e.g. "FB0909 | 英格蘭超級聯賽" or standalone "FB1075"
        mc = code_re.search(s)
        if mc:
            raw_code = mc.group(1).upper()
            cur_code = "FB" + raw_code[2:]
            rest = s[mc.end():]
            rest = dt_dmy_re.sub("", rest)
            rest = dt_ymd_re.sub("", rest)
            rest = re.sub(r"^[\s|｜/／:：\-]+", "", rest).strip()
            # If the team line was merged onto the same line as FBxxxx, parse teams immediately
            if rest and ("對" in rest or "对" in rest or re.search(r"\bvs\.?\b", rest, re.IGNORECASE)):
                parts = re.split(r"\s*(?:對|对|[vV][sS]\.?)\s*", rest, maxsplit=1)
                if len(parts) == 2:
                    ht = clean_hkjc_team(parts[0])
                    at = clean_hkjc_team(parts[1])
                    if len(ht) >= 2 and len(at) >= 2 and ht != at:
                        cur_home, cur_away = ht, at
                        continue
            if rest and re.search(r"[\u4e00-\u9fff]", rest):
                lg_cand = clean_hkjc_league(rest)
                if lg_cand and re.search(r"[\u4e00-\u9fff]", lg_cand):
                    cur_league = lg_cand
            continue

        # 2. Bet line e.g. "主 [-0.5/-1] @ 1.80" or "客[+0.5/+1]@1.89" (check before team split so nothing collides)
        parsed_bet = _parse_betslip_bet_line(s)
        if parsed_bet and cur_home and cur_away:
            bet_side, norm_line, odds = parsed_bet
            legs.append(
                {
                    "match_code": cur_code,
                    "league": cur_league or "足球賽事",
                    "home_team": cur_home,
                    "away_team": cur_away,
                    "bet_side": bet_side,
                    "bet_line": norm_line,
                    "bet_odds": odds,
                    "kickoff_hk": cur_kickoff,
                }
            )
            # Reset per-leg fields so next leg starts cleanly (never bleed previous league!)
            cur_code = None
            cur_league = ""
            cur_home = None
            cur_away = None
            cur_kickoff = None
            continue

        # 3. Match teams line e.g. "阿士東維拉 對 列斯聯" or "諾域治 對 林肯城"
        if "對" in s or "对" in s or re.search(r"\bvs\.?\b", s, re.IGNORECASE):
            parts = re.split(r"\s*(?:對|对|[vV][sS]\.?)\s*", s, maxsplit=1)
            if len(parts) == 2:
                ht = clean_hkjc_team(parts[0])
                at = clean_hkjc_team(parts[1])
                if len(ht) >= 2 and len(at) >= 2 and ht != at:
                    cur_home, cur_away = ht, at
                    continue
        else:
            mf = fuzzy_vs_re.match(s)
            if mf:
                ht = clean_hkjc_team(mf.group(1))
                at = clean_hkjc_team(mf.group(2))
                if len(ht) >= 2 and len(at) >= 2 and ht != at and not any(k in ht + at for k in ("過關", "交易", "金額", "結餘", "戶口", "參考", "分享", "讓球")):
                    cur_home, cur_away = ht, at
                    continue
            # If we JUST read an FBxxxx code and have no teams yet, accept a clean 2-chunk space-separated team line
            # (handles rare cases where OCR dropped "對" completely, e.g. "諾域治 林肯城")
            if cur_code and cur_home is None and " " in s and not re.search(r"[\d@＠\[\]\(\)$＄]", s):
                toks = [t for t in s.split(" ") if t]
                if len(toks) == 2:
                    ht = clean_hkjc_team(toks[0])
                    at = clean_hkjc_team(toks[1])
                    if (
                        len(ht) >= 2
                        and len(at) >= 2
                        and ht != at
                        and re.search(r"[\u4e00-\u9fff]", ht)
                        and re.search(r"[\u4e00-\u9fff]", at)
                        and not any(k in ht + at for k in ("過關", "交易", "金額", "結餘", "戶口", "參考", "分享", "讓球", "主頁", "投注", "電子", "資訊"))
                    ):
                        cur_home, cur_away = ht, at
                        continue

        # Standalone league line without FB code (e.g. cropped top header)
        if cur_home is None and any(k in s for k in ("聯賽", "盃", "歐霸", "歐協", "國際賽", "世盃")):
            lg_cand = clean_hkjc_league(s)
            if lg_cand:
                cur_league = lg_cand

    # Deduplicate identical legs within a single betslip parse (guards against OCR double-reading a row)
    dedup_legs: List[Dict[str, Any]] = []
    seen_leg_keys: set[Tuple[str, str, str, str, float]] = set()
    for lg in legs:
        lk = (
            str(lg.get("home_team") or ""),
            str(lg.get("away_team") or ""),
            str(lg.get("bet_side") or ""),
            str(lg.get("bet_line") or ""),
            round(float(lg.get("bet_odds") or 0.0), 2),
        )
        if lk in seen_leg_keys:
            continue
        seen_leg_keys.add(lk)
        dedup_legs.append(lg)

    if not bet_type:
        bet_type = "單場投注" if len(dedup_legs) == 1 else (f"過關 ({len(dedup_legs)} 場)" if len(dedup_legs) > 1 else "投注單")

    return {
        "bet_type": bet_type,
        "legs": dedup_legs,
    }


def _fetch_espn_slug(slug: str, date_param: Optional[str] = None) -> List[Dict[str, Any]]:
    cache_key = f"{slug}:{date_param or 'now'}"
    now = time.monotonic()
    # Prune expired entries periodically so warm Vercel instances never leak memory
    if len(_ESPN_CACHE) > 96:
        stale = [k for k, (ts, _) in _ESPN_CACHE.items() if (now - ts) >= _CACHE_TTL_SEC * 3]
        for k in stale:
            _ESPN_CACHE.pop(k, None)
    cached = _ESPN_CACHE.get(cache_key)
    if cached and (now - cached[0]) < _CACHE_TTL_SEC:
        return cached[1]

    url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{slug}/scoreboard"
    params = {"dates": date_param} if date_param else None
    out: List[Dict[str, Any]] = []
    try:
        resp = httpx.get(url, params=params, timeout=6.0)
        if resp.status_code != 200:
            _ESPN_CACHE[cache_key] = (now, [])
            return []
        data = resp.json()
        for ev in data.get("events") or []:
            comps = ev.get("competitions") or []
            if not comps:
                continue
            comp = comps[0]
            competitors = comp.get("competitors") or []
            home_c = next((c for c in competitors if c.get("homeAway") == "home"), None)
            away_c = next((c for c in competitors if c.get("homeAway") == "away"), None)
            if not home_c or not away_c:
                continue

            status_obj = ev.get("status") or comp.get("status") or {}
            st_type = status_obj.get("type") or {}
            raw_state = str(st_type.get("state") or "pre").lower()
            if raw_state == "in":
                state = "LIVE"
            elif raw_state == "post":
                state = "FT"
            else:
                state = "PRE"

            short_detail = str(st_type.get("shortDetail") or status_obj.get("displayClock") or "").strip()
            display_clock = str(status_obj.get("displayClock") or "").strip()

            h_score = None
            a_score = None
            if state in ("LIVE", "FT"):
                try:
                    h_score = int(str(home_c.get("score", "0")).strip())
                    a_score = int(str(away_c.get("score", "0")).strip())
                except ValueError:
                    pass

            ht_obj = home_c.get("team") or {}
            at_obj = away_c.get("team") or {}
            out.append(
                {
                    "espn_id": str(ev.get("id") or ""),
                    "slug": slug,
                    "start_iso": str(ev.get("date") or ""),
                    "state": state,
                    "clock": display_clock if state == "LIVE" else short_detail,
                    "short_detail": short_detail,
                    "home_names": [
                        str(ht_obj.get("displayName") or ""),
                        str(ht_obj.get("shortDisplayName") or ""),
                        str(ht_obj.get("name") or ""),
                    ],
                    "away_names": [
                        str(at_obj.get("displayName") or ""),
                        str(at_obj.get("shortDisplayName") or ""),
                        str(at_obj.get("name") or ""),
                    ],
                    "home_goals": h_score,
                    "away_goals": a_score,
                }
            )
    except Exception:
        return []

    _ESPN_CACHE[cache_key] = (now, out)
    return out


def fetch_live_events_for_leagues(leagues: List[str]) -> List[Dict[str, Any]]:
    slugs: List[str] = []
    for lg in leagues:
        for sl in HKJC_LEAGUE_TO_ESPN.get(clean_hkjc_league(lg), []):
            if sl not in slugs:
                slugs.append(sl)
    if "all" not in slugs:
        slugs.append("all")

    # Fetch 4-day window (yesterday UTC .. +2 days UTC) in a SINGLE range query per named league!
    # Covers recently finished overnight matches, live today, AND tomorrow / +2d upcoming parlay legs
    # so EVERY ESPN league gets official exact UTC->HKT kickoff date & time!
    now_utc = datetime.now(timezone.utc)
    yest_str = (now_utc - timedelta(days=1)).strftime("%Y%m%d")
    plus2_str = (now_utc + timedelta(days=2)).strftime("%Y%m%d")
    range_param = f"{yest_str}-{plus2_str}"

    tasks: List[Tuple[str, Optional[str]]] = []
    for sl in slugs:
        if sl == "all":
            tasks.append((sl, None))
        else:
            tasks.append((sl, range_param))

    events_by_id: Dict[str, Dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=min(8, max(1, len(tasks)))) as pool:
        futs = [pool.submit(_fetch_espn_slug, sl, dp) for sl, dp in tasks]
        for f in as_completed(futs):
            for ev in f.result():
                eid = ev["espn_id"]
                if eid:
                    # Prefer LIVE/FT over PRE if same event seen across queries
                    prev = events_by_id.get(eid)
                    if not prev or (prev["state"] == "PRE" and ev["state"] != "PRE"):
                        events_by_id[eid] = ev
    return list(events_by_id.values())


def _match_leg_to_event(leg: Dict[str, Any], events: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    ht = str(leg.get("home_team") or "")
    at = str(leg.get("away_team") or "")
    pref_slugs = set(HKJC_LEAGUE_TO_ESPN.get(clean_hkjc_league(str(leg.get("league") or "")), []))

    # Optional date-proximity hint so a 4-day range never confuses quick back-to-back cup/league rematches
    leg_ko_dt: Optional[datetime] = None
    raw_ko = str(leg.get("kickoff_hk") or "").strip()
    if raw_ko:
        sk = _infer_sort_key_from_mmdd(raw_ko)
        leg_ko_dt = _parse_sort_key_hk(sk)

    best_ev: Optional[Dict[str, Any]] = None
    best_score = 0.0
    for ev in events:
        hs = _team_match_score(ht, ev["home_names"])
        as_ = _team_match_score(at, ev["away_names"])
        if hs < 0.45 or as_ < 0.45:
            continue
        score = hs + as_ + (0.15 if (pref_slugs and ev["slug"] in pref_slugs) else 0.0)
        if leg_ko_dt and ev.get("start_iso"):
            try:
                ev_dt = datetime.fromisoformat(str(ev["start_iso"]).replace("Z", "+00:00")).astimezone(
                    timezone(timedelta(hours=8))
                )
                hrs_diff = abs((ev_dt - leg_ko_dt).total_seconds()) / 3600.0
                if hrs_diff <= 6.0:
                    score += 0.12
                elif hrs_diff <= 30.0:
                    score += 0.05
            except Exception:
                pass
        if score > best_score:
            best_score = score
            best_ev = ev
    return best_ev if best_score >= 1.25 else None


def _format_hk_kickoff(start_iso: str) -> Optional[str]:
    if not start_iso:
        return None
    try:
        dt = datetime.fromisoformat(start_iso.replace("Z", "+00:00"))
        hk = dt.astimezone(timezone(timedelta(hours=8)))
        return hk.strftime("%m/%d %H:%M")
    except Exception:
        return None


def _format_hk_sort_key(start_iso: str) -> Optional[str]:
    if not start_iso:
        return None
    try:
        dt = datetime.fromisoformat(start_iso.replace("Z", "+00:00"))
        hk = dt.astimezone(timezone(timedelta(hours=8)))
        return hk.strftime("%Y-%m-%d %H:%M")
    except Exception:
        return None


def _format_db_kickoff(match_date: Optional[str], kickoff_time: Optional[str]) -> Optional[str]:
    md = (match_date or "").strip()
    kt = (kickoff_time or "").strip()
    mm_dd = None
    m_date = re.match(r"^\d{4}-(\d{2})-(\d{2})$", md)
    if m_date:
        mm_dd = f"{m_date.group(1)}/{m_date.group(2)}"
    hh_mm = None
    m_time = re.match(r"^(\d{1,2}):(\d{2})", kt)
    if m_time:
        hh_mm = f"{int(m_time.group(1)):02d}:{m_time.group(2)}"
    if mm_dd and hh_mm:
        return f"{mm_dd} {hh_mm}"
    if hh_mm:
        return hh_mm
    return mm_dd


def _format_db_sort_key(match_date: Optional[str], kickoff_time: Optional[str]) -> Optional[str]:
    md = (match_date or "").strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", md):
        return None
    kt = (kickoff_time or "").strip()
    m_time = re.match(r"^(\d{1,2}):(\d{2})", kt)
    if m_time:
        return f"{md} {int(m_time.group(1)):02d}:{m_time.group(2)}"
    return f"{md} 99:99"


def _infer_sort_key_from_mmdd(kickoff_hk: Optional[str]) -> str:
    if not kickoff_hk:
        return "9999-99-99 99:99"
    m = re.match(r"^(\d{2})/(\d{2})(?:\s+(\d{2}):(\d{2}))?$", kickoff_hk.strip())
    if not m:
        return "9999-99-99 99:99"
    mm, dd = int(m.group(1)), int(m.group(2))
    hh, mi = m.group(3) or "99", m.group(4) or "99"
    now_hk = datetime.now(timezone(timedelta(hours=8)))
    yr = now_hk.year
    # Handle Dec <-> Jan year rollover cleanly
    if now_hk.month == 12 and mm == 1:
        yr += 1
    elif now_hk.month == 1 and mm == 12:
        yr -= 1
    return f"{yr:04d}-{mm:02d}-{dd:02d} {hh}:{mi}"


def _invert_hkjc_line(line_str: str) -> str:
    norm = normalize_hkjc_line(line_str) or "0"
    parts = norm.split("/")
    inv: List[str] = []
    for p in parts:
        p = p.strip()
        if p in ("0", "+0", "-0"):
            inv.append("0")
        elif p.startswith("+"):
            inv.append("-" + p[1:])
        elif p.startswith("-"):
            inv.append("+" + p[1:])
        else:
            inv.append("-" + p)
    return "/".join(inv)


def _get_cached_ab_bundle(conn: Any) -> Optional[Tuple[int, int, List[Dict[str, Any]], Dict[str, Any]]]:
    global _AB_CTX_CACHE
    try:
        meta = conn.execute(
            "SELECT COUNT(*), COALESCE(MAX(id), 0) FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN')"
        ).fetchone()
        cnt = int(meta[0] or 0)
        max_id = int(meta[1] or 0)
    except Exception:
        return None
    if cnt == 0:
        return None

    now = time.monotonic()
    if (
        _AB_CTX_CACHE is not None
        and (now - _AB_CTX_CACHE[0]) < _AB_CTX_TTL_SEC
        and _AB_CTX_CACHE[1] == cnt
        and _AB_CTX_CACHE[2] == max_id
    ):
        return (cnt, max_id, _AB_CTX_CACHE[3], _AB_CTX_CACHE[4])

    decided_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
        ).fetchall()
    ]
    for r in decided_rows:
        r["zheng_fan"] = normalize_ab_code(r.get("zheng_fan"))
    ctx = fit_ab_intelligence_context(decided_rows)
    _AB_CTX_CACHE = (now, cnt, max_id, decided_rows, ctx)
    _PRE_CTX_CACHE.clear()
    return (cnt, max_id, decided_rows, ctx)


def _get_cached_ab_context(conn: Any) -> Optional[Dict[str, Any]]:
    bundle = _get_cached_ab_bundle(conn)
    return bundle[3] if bundle else None


def _get_pre_match_ab_context(
    ab_bundle: Optional[Tuple[int, int, List[Dict[str, Any]], Dict[str, Any]]],
    cutoff_date: Optional[str],
) -> Optional[Dict[str, Any]]:
    """
    Strictly pre-match A/B context using ONLY settled rows with match_date < cutoff_date.
    Guarantees a settled match NEVER leaks its own result or post-match league switch back into its own pre-match rate!
    """
    if not ab_bundle:
        return None
    cnt, max_id, decided_rows, full_ctx = ab_bundle
    md = (cutoff_date or "").strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", md):
        return full_ctx
    # Fast path: if all decided rows are already strictly before md, reuse full_ctx directly!
    if decided_rows and str(decided_rows[-1].get("match_date") or "") < md:
        return full_ctx
    key = (md, cnt, max_id)
    cached = _PRE_CTX_CACHE.get(key)
    if cached is not None:
        return cached
    prior_rows = [r for r in decided_rows if str(r.get("match_date") or "") < md]
    if not prior_rows:
        return full_ctx
    ctx = fit_ab_intelligence_context(prior_rows)
    if len(_PRE_CTX_CACHE) >= 16:
        _PRE_CTX_CACHE.clear()
    _PRE_CTX_CACHE[key] = ctx
    return ctx


def _extract_view_rate(
    bet_side: str,
    cycle_code: Optional[str],
    direct_home: float,
    direct_away: float,
    direct_rec: str,
    ab_cond_map: Optional[Dict[str, Any]],
    loop_tiers_map: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    cond = (ab_cond_map or {}).get(cycle_code) if cycle_code in ("A", "B") else None
    tier_obj = (loop_tiers_map or {}).get(cycle_code) if cycle_code in ("A", "B") else None
    has_tier = bool(
        tier_obj
        and tier_obj.get("tier") not in (None, "NONE")
        and tier_obj.get("side") in ("HOME", "AWAY")
    )
    home_pct = float(cond["home_prob_pct"]) if cond else float(direct_home)
    away_pct = float(cond["away_prob_pct"]) if cond else float(direct_away)
    if has_tier:
        rec_side = str(tier_obj["side"])
        tier_code = str(tier_obj["tier"])
    elif cond:
        rec_side = str(cond.get("recommendation") or "NEUTRAL")
        tier_code = "DIRECT" if rec_side in ("HOME", "AWAY") else "NONE"
    else:
        rec_side = str(direct_rec or "NEUTRAL")
        tier_code = "DIRECT" if rec_side in ("HOME", "AWAY") else "NONE"

    side_u = (bet_side or "").strip().upper()
    bet_prob_pct = home_pct if side_u == "HOME" else away_pct
    rec_prob_pct = home_pct if rec_side == "HOME" else (away_pct if rec_side == "AWAY" else max(home_pct, away_pct))
    aligned: Optional[bool] = None
    if rec_side in ("HOME", "AWAY"):
        aligned = rec_side == side_u

    return {
        "home_prob_pct": round(home_pct, 1),
        "away_prob_pct": round(away_pct, 1),
        "bet_prob_pct": round(bet_prob_pct, 1),
        "rec_side": rec_side,
        "rec_prob_pct": round(rec_prob_pct, 1),
        "aligned": aligned,
        "tier": tier_code,
    }


def _compute_leg_system_rates(
    leg: Dict[str, Any],
    db_rec: Optional[Dict[str, Any]],
    ab_ctx: Optional[Dict[str, Any]],
    frozen_cycle_code: Optional[str] = None,
    current_league_code: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    if not ab_ctx:
        return None

    bet_side = str(leg.get("bet_side") or "HOME").upper()
    has_db_odds = bool(
        db_rec
        and db_rec.get("home_line") is not None
        and db_rec.get("away_line") is not None
        and db_rec.get("home_odds") is not None
        and db_rec.get("away_odds") is not None
    )
    if has_db_odds:
        h_line = normalize_hkjc_line(str(db_rec["home_line"]))
        a_line = normalize_hkjc_line(str(db_rec["away_line"]))
        h_odds = float(db_rec["home_odds"])
        a_odds = float(db_rec["away_odds"])
        odds_source = "db_exact"
    else:
        b_line = normalize_hkjc_line(str(leg.get("bet_line") or "0"))
        b_odds = float(leg.get("bet_odds") or 1.9)
        opp_line = _invert_hkjc_line(b_line)
        opp_odds = round(max(1.20, min(3.80, 3.76 - b_odds)), 2)
        if bet_side == "HOME":
            h_line, h_odds, a_line, a_odds = b_line, b_odds, opp_line, opp_odds
        else:
            h_line, h_odds, a_line, a_odds = opp_line, opp_odds, b_line, b_odds
        odds_source = "betslip_single"

    fx_norm = {
        "match_date": str((db_rec or {}).get("match_date") or datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")),
        "kickoff_time": (db_rec or {}).get("kickoff_time"),
        "league": str(leg.get("league") or (db_rec or {}).get("league") or "足球賽事"),
        "home_team": str(leg.get("home_team") or ""),
        "away_team": str(leg.get("away_team") or ""),
        "home_line": h_line,
        "away_line": a_line,
        "home_odds": h_odds,
        "away_odds": a_odds,
    }
    try:
        pred = predict_fixture_with_ab_engine(fx_norm, ab_ctx, include_league_model=False)
    except Exception:
        return None

    cs = pred.get("league_cycle_state")
    norm_frozen = normalize_ab_code(frozen_cycle_code)
    cycle_code = norm_frozen or (cs.get("current_code") if isinstance(cs, dict) else None)
    sd = pred.get("strict_dir_view") or {}

    strict_info = _extract_view_rate(
        bet_side=bet_side,
        cycle_code=cycle_code,
        direct_home=float(sd.get("home_prob_pct", 50.0)),
        direct_away=float(sd.get("away_prob_pct", 50.0)),
        direct_rec=str(sd.get("recommendation") or "NEUTRAL"),
        ab_cond_map=sd.get("ab_conditional"),
        loop_tiers_map=sd.get("loop_tiers"),
    )
    legacy_info = _extract_view_rate(
        bet_side=bet_side,
        cycle_code=cycle_code,
        direct_home=float(pred.get("home_prob_pct", 50.0)),
        direct_away=float(pred.get("away_prob_pct", 50.0)),
        direct_rec=str(pred.get("recommendation") or "NEUTRAL"),
        ab_cond_map=pred.get("ab_conditional"),
        loop_tiers_map=pred.get("loop_tiers"),
    )
    ai_v = pred.get("ai_hmm_view") or {}
    ai_home = float(ai_v.get("home_prob_pct", 50.0))
    ai_away = float(ai_v.get("away_prob_pct", 50.0))
    ai_rec = str(ai_v.get("recommendation") or "NEUTRAL")
    ai_bet_p = ai_home if bet_side == "HOME" else ai_away
    ai_rec_p = ai_home if ai_rec == "HOME" else (ai_away if ai_rec == "AWAY" else max(ai_home, ai_away))
    ai_aligned: Optional[bool] = (ai_rec == bet_side) if ai_rec in ("HOME", "AWAY") else None
    is_trifecta = bool(
        ai_rec in ("HOME", "AWAY")
        and strict_info["rec_side"] == ai_rec
        and legacy_info["rec_side"] == ai_rec
    )
    ai_info = {
        "home_prob_pct": round(ai_home, 1),
        "away_prob_pct": round(ai_away, 1),
        "bet_prob_pct": round(ai_bet_p, 1),
        "rec_side": ai_rec,
        "rec_prob_pct": round(ai_rec_p, 1),
        "aligned": ai_aligned,
        "tier": "TRIFECTA" if is_trifecta else ("AI_HMM" if ai_rec in ("HOME", "AWAY") else "NONE"),
        "hmm_prob_a_pct": float(ai_v.get("hmm_prob_a_pct", 50.0)),
        "hmm_prob_b_pct": float(ai_v.get("hmm_prob_b_pct", 50.0)),
        "w_strict_pct": float(ai_v.get("w_strict_pct", 60.0)),
    }

    cur_lg_code = normalize_ab_code(current_league_code)
    return {
        "cycle_code": cycle_code,
        "current_league_code": cur_lg_code,
        "league_switched": bool(cycle_code in ("A", "B") and cur_lg_code in ("A", "B") and cur_lg_code != cycle_code),
        "frozen": True,
        "odds_source": odds_source,
        "is_trifecta": is_trifecta,
        "trifecta_aligned": bool(is_trifecta and ai_rec == bet_side),
        "strict_dir": strict_info,
        "legacy": legacy_info,
        "ai_hmm": ai_info,
    }


def _zh_team_sim(a: str, b: str) -> float:
    na = re.sub(r"\s+", "", clean_hkjc_team(a or ""))
    nb = re.sub(r"\s+", "", clean_hkjc_team(b or ""))
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    if min(len(na), len(nb)) >= 3 and (na in nb or nb in na):
        return 0.92
    return SequenceMatcher(None, na, nb).ratio()


def _build_team_league_hints(db_records: List[Dict[str, Any]]) -> Dict[str, str]:
    """Build team -> canonical HKJC league map so betslips without league headers still resolve their real A/B cycle."""
    hints: Dict[str, str] = {}
    for rec in db_records:
        rlg = clean_hkjc_league(str(rec.get("league") or ""))
        if rlg and rlg not in ("足球賽事", "未知聯賽", "盃賽", "球會賽", "國際賽"):
            for tm_k in (rec.get("home_team"), rec.get("away_team")):
                ctm = clean_hkjc_team(str(tm_k or ""))
                if ctm and ctm not in hints:
                    hints[ctm] = rlg
    for _tm_p in (
        "賓菲加", "士砵亭", "波圖", "布拉加", "法馬利奧", "AC卡薩比亞", "甘馬雷斯",
        "辛達卡拉", "基維辛迪", "阿洛卡", "艾馬多拉", "里奧阿維", "摩里倫斯", "伊斯托里爾",
    ):
        hints.setdefault(_tm_p, "葡萄牙超級聯賽")
    return hints


def _match_leg_to_db_record(
    leg: Dict[str, Any], db_records: List[Dict[str, Any]], prefer_settled: bool = True
) -> Optional[Dict[str, Any]]:
    ht = clean_hkjc_team(str(leg.get("home_team") or ""))
    at = clean_hkjc_team(str(leg.get("away_team") or ""))
    if not ht or not at or not db_records:
        return None

    # Parse betslip kickoff MM/DD (and optional HH:MM) so rematches never bind to wrong week
    leg_ko = str(leg.get("kickoff_hk") or "").strip()
    leg_md_dt: Optional[datetime] = None
    leg_ko_hm: Optional[str] = None
    m_ko = re.match(r"^(\d{2})/(\d{2})(?:\s+(\d{2}:\d{2}))?", leg_ko)
    if m_ko:
        sk = _infer_sort_key_from_mmdd(leg_ko)
        leg_md_dt = _parse_sort_key_hk(sk) if sk else None
        if m_ko.group(3):
            leg_ko_hm = m_ko.group(3)

    bet_side = str(leg.get("bet_side") or "").strip().upper()
    leg_line = normalize_hkjc_line(str(leg.get("bet_line") or ""))
    try:
        leg_odds = float(leg.get("bet_odds") or 0.0)
    except Exception:
        leg_odds = 0.0

    best_rec: Optional[Dict[str, Any]] = None
    best_score = 0.0
    for rec in db_records:
        r_ht = clean_hkjc_team(str(rec.get("home_team") or ""))
        r_at = clean_hkjc_team(str(rec.get("away_team") or ""))
        hs = _zh_team_sim(ht, r_ht)
        as_ = _zh_team_sim(at, r_at)

        # Date compatibility check when kickoff_hk is known (allow ±2 days for UTC/HK date shift)
        day_diff: Optional[int] = None
        if leg_md_dt and rec.get("match_date"):
            try:
                rec_dt = datetime.strptime(str(rec["match_date"])[:10], "%Y-%m-%d").replace(
                    tzinfo=timezone(timedelta(hours=8))
                )
                day_diff = abs((leg_md_dt.date() - rec_dt.date()).days)
                if day_diff > 2:
                    continue
            except Exception:
                day_diff = None

        rec_ko_hm: Optional[str] = None
        m_rk = re.search(r"(\d{2}:\d{2})", str(rec.get("kickoff_time") or ""))
        if m_rk:
            rec_ko_hm = m_rk.group(1)
        same_hm = bool(leg_ko_hm and rec_ko_hm and leg_ko_hm == rec_ko_hm)
        hm_conflict = bool(leg_ko_hm and rec_ko_hm and leg_ko_hm != rec_ko_hm)

        # Allow 1-char OCR typo on 3-char club names (e.g. 史篤城 vs 史徹城/史篇城 = 0.667),
        # 1-char OCR typo on 2-char club names (e.g. 狼隊 vs 浪隊 = 0.50) when opponent is exact + line matches,
        # AND same-day exact-side + exact-line + close-odds match when the other team name was heavily garbled by OCR.
        both_good = hs >= 0.70 and as_ >= 0.70
        one_exact_one_typo = (
            (hs >= 0.90 and as_ >= 0.60)
            or (as_ >= 0.90 and hs >= 0.60)
        )
        same_line_exact = False
        diff_o: Optional[float] = None
        if bet_side in ("HOME", "AWAY") and leg_line:
            rec_line_chk = normalize_hkjc_line(
                str(rec.get("home_line" if bet_side == "HOME" else "away_line") or "")
            )
            same_line_exact = bool(rec_line_chk and rec_line_chk == leg_line)
        if bet_side in ("HOME", "AWAY") and leg_odds > 1.0:
            try:
                rec_odds_chk = float(rec.get("home_odds" if bet_side == "HOME" else "away_odds") or 0.0)
                if rec_odds_chk > 1.0:
                    diff_o = abs(rec_odds_chk - leg_odds)
            except Exception:
                diff_o = None

        two_char_typo = same_line_exact and (
            (hs >= 0.90 and len(at) == 2 and len(r_at) == 2 and (at[0] == r_at[0] or at[1] == r_at[1]))
            or (as_ >= 0.90 and len(ht) == 2 and len(r_ht) == 2 and (ht[0] == r_ht[0] or ht[1] == r_ht[1]))
        )
        same_day_one_side_exact = bool(
            (hs >= 0.90 or as_ >= 0.90)
            and same_line_exact
            and day_diff is not None
            and day_diff <= 1
            and not hm_conflict
            and diff_o is not None
            and diff_o <= 0.12
        )
        if not (both_good or one_exact_one_typo or two_char_typo or same_day_one_side_exact):
            continue

        score = hs + as_
        # Strong bonus when bet line & odds agree with the DB record (locks exact fixture even across OCR typos!)
        if same_line_exact:
            score += 0.22
        if diff_o is not None:
            if diff_o <= 0.025:
                score += 0.24
            elif diff_o <= 0.10:
                score += 0.12
        if same_hm:
            score += 0.15

        if rec.get("kickoff_time"):
            score += 0.10
        if rec.get("_src") == "pattern":
            score += 0.10
        res_u = str(rec.get("result") or "").upper()
        if prefer_settled and res_u in ("HOME_WIN", "AWAY_WIN"):
            score += 0.14
        elif not prefer_settled and res_u == "PENDING":
            score += 0.18
        if score > best_score:
            best_score = score
            best_rec = rec
    return best_rec if best_score >= 1.55 else None


def _fetch_recent_pattern_records(conn: Any) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    cutoff = (datetime.now(timezone(timedelta(hours=8))) - timedelta(days=10)).strftime("%Y-%m-%d")
    pattern_rows: List[Dict[str, Any]] = []
    log_rows_out: List[Dict[str, Any]] = []
    try:
        conn.execute("SAVEPOINT sp_rec_pat")
        rows = conn.execute(
            """
            SELECT match_date, kickoff_time, league, home_team, away_team,
                   home_line, home_odds, away_line, away_odds, result, zheng_fan
            FROM hkjc_pattern_records
            WHERE result = 'PENDING' OR match_date >= ?
            ORDER BY match_date DESC, id DESC
            LIMIT 600
            """,
            (cutoff,),
        ).fetchall()
        conn.execute("RELEASE SAVEPOINT sp_rec_pat")
        for r in rows:
            d = dict(r)
            d["_src"] = "pattern"
            pattern_rows.append(d)
    except Exception:
        try:
            conn.execute("ROLLBACK TO SAVEPOINT sp_rec_pat")
            conn.execute("RELEASE SAVEPOINT sp_rec_pat")
        except Exception:
            pass
    try:
        conn.execute("SAVEPOINT sp_rec_log")
        log_rows = conn.execute(
            """
            SELECT match_date, kickoff_time, league, home_team, away_team,
                   home_line, home_odds, away_line, away_odds,
                   actual_result AS result, cycle_code, pred_side, pred_win_prob
            FROM pattern_prediction_logs
            WHERE actual_result = 'PENDING' OR match_date >= ?
            ORDER BY match_date DESC, id DESC
            LIMIT 400
            """,
            (cutoff,),
        ).fetchall()
        conn.execute("RELEASE SAVEPOINT sp_rec_log")
        for r in log_rows:
            d = dict(r)
            d["_src"] = "log"
            log_rows_out.append(d)
    except Exception:
        try:
            conn.execute("ROLLBACK TO SAVEPOINT sp_rec_log")
            conn.execute("RELEASE SAVEPOINT sp_rec_log")
        except Exception:
            pass
    return pattern_rows, log_rows_out


def _enrich_tickets_with_live_scores(
    tickets: List[Dict[str, Any]],
    db_records: Optional[List[Dict[str, Any]]] = None,
    pred_logs: Optional[List[Dict[str, Any]]] = None,
    ab_bundle: Optional[Tuple[int, int, List[Dict[str, Any]], Dict[str, Any]]] = None,
    ab_ctx: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    pattern_pool = db_records or []
    log_pool = pred_logs or []
    combined_pool = pattern_pool + log_pool
    full_ctx = ab_bundle[3] if ab_bundle else ab_ctx
    live_cycle_states = (full_ctx or {}).get("league_cycle_states") or {}
    db_match_by_leg_id: Dict[int, Dict[str, Any]] = {}
    log_match_by_leg_id: Dict[int, Dict[str, Any]] = {}
    all_leagues: List[str] = []

    # Step 1: Clean OCR team typos on the fly (fixes already-saved slips like 士太亭 -> 士砵亭, 愛華蟬 -> 愛華頓!),
    # then cross-match against our own HKJC DB first (fills kickoff time, settled result & real league!)
    team_league_hints = _build_team_league_hints(combined_pool)
    healed_legs_to_persist: List[Tuple[Any, ...]] = []

    for tk in tickets:
        for lg in tk.get("legs") or []:
            lid = int(lg["id"])
            # Clean any OCR team typos (e.g. 士太亭 -> 士砵亭) so live ESPN & DB lookups match immediately!
            if lg.get("home_team"):
                lg["home_team"] = clean_hkjc_team(str(lg["home_team"]))
            if lg.get("away_team"):
                lg["away_team"] = clean_hkjc_team(str(lg["away_team"]))

            db_rec = _match_leg_to_db_record(lg, combined_pool, prefer_settled=True)
            log_rec = _match_leg_to_db_record(lg, log_pool, prefer_settled=False) if log_pool else None
            if db_rec:
                db_match_by_leg_id[lid] = db_rec
                cur_lg = str(lg.get("league") or "").strip()
                db_lg = str(db_rec.get("league") or "").strip()
                if (not cur_lg or cur_lg == "足球賽事") and db_lg and db_lg != "足球賽事":
                    lg["league"] = db_lg
            cur_lg_now = str(lg.get("league") or "").strip()
            if not cur_lg_now or cur_lg_now == "足球賽事":
                h_hint = team_league_hints.get(str(lg.get("home_team") or ""))
                a_hint = team_league_hints.get(str(lg.get("away_team") or ""))
                if h_hint and a_hint and h_hint == a_hint:
                    lg["league"] = h_hint
                elif h_hint or a_hint:
                    lg["league"] = h_hint or a_hint
            if log_rec:
                log_match_by_leg_id[lid] = log_rec
            if lg.get("league"):
                all_leagues.append(str(lg["league"]))

    events = fetch_live_events_for_leagues(all_leagues) if tickets else []
    now_hk = datetime.now(timezone(timedelta(hours=8)))
    fetched_at = now_hk.strftime("%H:%M:%S")

    for tk in tickets:
        win_cnt = half_cnt = loss_cnt = pre_cnt = unmatched_cnt = live_cnt = ft_cnt = 0
        ticket_created_hk = _parse_created_at_hk(tk.get("created_at"))
        for leg in tk.get("legs") or []:
            lid = int(leg["id"])
            db_rec = db_match_by_leg_id.get(lid)
            log_rec = log_match_by_leg_id.get(lid)
            db_kickoff = (
                _format_db_kickoff(db_rec.get("match_date"), db_rec.get("kickoff_time"))
                if db_rec
                else None
            )
            db_sort_key = (
                _format_db_sort_key(db_rec.get("match_date"), db_rec.get("kickoff_time"))
                if db_rec
                else None
            )
            saved_kickoff = (leg.get("kickoff_hk") or "").strip() or None

            # Resolve current live league cycle (for switch warning only; NEVER rewrites frozen pre-match rates!)
            lg_name = str(leg.get("league") or (db_rec or {}).get("league") or "").strip()
            cur_lg_state = live_cycle_states.get(lg_name)
            cur_lg_code = cur_lg_state.get("current_code") if isinstance(cur_lg_state, dict) else None

            # Use permanently frozen pre_rates_json if stored.
            # Auto-heal ONLY broken fallback snapshots (where a prior OCR typo like 史徹城/愛華蟬 caused
            # db_rec=None -> cycle_code=None or odds_source='betslip_single') once real DB odds/league match!
            sr: Optional[Dict[str, Any]] = None
            raw_frozen = leg.get("pre_rates_json")
            if raw_frozen:
                try:
                    parsed_sr = json.loads(raw_frozen) if isinstance(raw_frozen, str) else raw_frozen
                    if isinstance(parsed_sr, dict) and "strict_dir" in parsed_sr and "legacy" in parsed_sr and "ai_hmm" in parsed_sr:
                        sr = dict(parsed_sr)
                        sr["frozen"] = True
                        sr["current_league_code"] = normalize_ab_code(cur_lg_code)
                        sr["league_switched"] = bool(
                            sr.get("cycle_code") in ("A", "B")
                            and sr["current_league_code"] in ("A", "B")
                            and sr["current_league_code"] != sr.get("cycle_code")
                        )
                except Exception:
                    sr = None

            db_res_for_heal = str((db_rec or {}).get("result") or "").upper()
            needs_broken_heal = bool(
                sr is not None
                and (sr.get("cycle_code") not in ("A", "B") or sr.get("odds_source") != "db_exact")
                and (db_rec is not None or (lg_name and lg_name != "足球賽事"))
                and (db_res_for_heal not in ("HOME_WIN", "AWAY_WIN") or bool((log_rec or {}).get("cycle_code")))
            )

            if sr is None or needs_broken_heal:
                leg_md = str((db_rec or {}).get("match_date") or (log_rec or {}).get("match_date") or "")
                frozen_cy = (log_rec or {}).get("cycle_code")
                # For unstarted PENDING matches, use full_ctx (identical to Ask-Image & Parlay5!);
                # only slice < leg_md when the DB record is already settled so it never leaks itself.
                if db_res_for_heal in ("HOME_WIN", "AWAY_WIN"):
                    pre_ctx = _get_pre_match_ab_context(ab_bundle, leg_md) if ab_bundle else full_ctx
                else:
                    pre_ctx = full_ctx
                recomputed_sr = _compute_leg_system_rates(
                    leg,
                    db_rec,
                    pre_ctx,
                    frozen_cycle_code=frozen_cy,
                    current_league_code=cur_lg_code,
                )
                if recomputed_sr is not None:
                    improved = (
                        sr is None
                        or (recomputed_sr.get("cycle_code") in ("A", "B") and sr.get("cycle_code") not in ("A", "B"))
                        or (recomputed_sr.get("odds_source") == "db_exact" and sr.get("odds_source") != "db_exact")
                    )
                    if improved:
                        sr = recomputed_sr
                        if needs_broken_heal:
                            healed_legs_to_persist.append(
                                (
                                    lg_name or str(leg.get("league") or "足球賽事"),
                                    str(leg.get("home_team") or ""),
                                    str(leg.get("away_team") or ""),
                                    db_kickoff or saved_kickoff,
                                    json.dumps(recomputed_sr, ensure_ascii=False),
                                    lid,
                                )
                            )
            leg["system_rates"] = sr

            ev = _match_leg_to_event(leg, events)
            if ev:
                state = ev["state"]
                hg = ev["home_goals"]
                ag = ev["away_goals"]
                ah = compute_live_ah_status(hg, ag, leg["bet_side"], leg["bet_line"], state)
                kickoff_hk = _format_hk_kickoff(ev["start_iso"]) or db_kickoff or saved_kickoff
                kickoff_sort_key = (
                    _format_hk_sort_key(ev["start_iso"])
                    or db_sort_key
                    or _infer_sort_key_from_mmdd(kickoff_hk)
                )
                leg["live"] = {
                    "matched": True,
                    "state": state,  # LIVE | FT | PRE
                    "clock": ev["clock"] or ev["short_detail"],
                    "kickoff_hk": kickoff_hk,
                    "kickoff_sort_key": kickoff_sort_key,
                    "home_goals": hg,
                    "away_goals": ag,
                    "espn_home": ev["home_names"][0],
                    "espn_away": ev["away_names"][0],
                    "ah_status": ah,
                }
                if state == "LIVE":
                    live_cnt += 1
                elif state == "FT":
                    ft_cnt += 1
            else:
                kickoff_hk = db_kickoff or saved_kickoff
                kickoff_sort_key = db_sort_key or _infer_sort_key_from_mmdd(kickoff_hk)
                db_res = str((db_rec or {}).get("result") or "").upper()

                if db_res in ("HOME_WIN", "AWAY_WIN"):
                    # Verify bet handicap line matches DB opening line before grading via DB result
                    side_u = str(leg.get("bet_side") or "").upper()
                    leg_ln = normalize_hkjc_line(str(leg.get("bet_line") or ""))
                    db_ln = normalize_hkjc_line(
                        str((db_rec or {}).get("home_line" if side_u == "HOME" else "away_line") or "")
                    )
                    line_ok = (not leg_ln) or (not db_ln) or (leg_ln == db_ln)
                    if line_ok:
                        # Sync settled result directly from your 待補錄 / 賽事資料庫 (crucial for non-ESPN leagues like Egypt!)
                        won = (side_u == "HOME" and db_res == "HOME_WIN") or (
                            side_u == "AWAY" and db_res == "AWAY_WIN"
                        )
                        ah = (
                            {
                                "code": "WIN",
                                "color": "green",
                                "label": "贏盤 (已補錄)",
                                "detail": "已由待補錄結算確認過盤",
                            }
                            if won
                            else {
                                "code": "LOSS",
                                "color": "red",
                                "label": "輸盤 (已補錄)",
                                "detail": "已由待補錄結算確認未過盤",
                            }
                        )
                    else:
                        ah = {
                            "code": "UNMATCHED",
                            "color": "slate",
                            "label": "已完場·盤口不同",
                            "detail": f"飛單盤口 [{leg_ln}] 與資料庫 [{db_ln}] 不同，請以馬會實單為準",
                        }
                    leg["live"] = {
                        "matched": True,
                        "state": "FT",
                        "clock": "已補錄完場",
                        "kickoff_hk": kickoff_hk,
                        "kickoff_sort_key": kickoff_sort_key,
                        "home_goals": None,
                        "away_goals": None,
                        "espn_home": None,
                        "espn_away": None,
                        "ah_status": ah,
                    }
                    ft_cnt += 1
                else:
                    ko_dt = _parse_sort_key_hk(kickoff_sort_key)
                    # Guard against off-by-1-day OCR date banner miss on non-ESPN leagues (e.g. UAE Pro League):
                    # A newly uploaded pre-match slip (e.g. 12/30 09:23) CANNOT contain a PENDING match whose
                    # kickoff supposedly ended 12+ hours BEFORE the user even bought/uploaded the slip (12/29 20:55)!
                    if ko_dt and ticket_created_hk and ko_dt < ticket_created_hk - timedelta(hours=3):
                        for _ in range(2):
                            ko_dt = ko_dt + timedelta(days=1)
                            if ko_dt >= ticket_created_hk - timedelta(hours=2):
                                break
                        kickoff_hk = ko_dt.strftime("%m/%d %H:%M")
                        kickoff_sort_key = ko_dt.strftime("%Y-%m-%d %H:%M")

                    if ko_dt and now_hk < ko_dt:
                        st_code = "PRE"
                        clk = None
                        ah = {
                            "code": "PRE",
                            "color": "slate",
                            "label": "未開波",
                            "detail": "免費比分源未收錄此聯賽，完場補錄即同步",
                        }
                    elif ko_dt and ko_dt <= now_hk < ko_dt + timedelta(hours=2, minutes=15):
                        st_code = "UNMATCHED"
                        clk = "進行中 (無ESPN源)"
                        ah = {
                            "code": "UNMATCHED",
                            "color": "slate",
                            "label": "進行中·無免費源",
                            "detail": "ESPN 未收錄此聯賽，完場去待補錄填賽果即同步",
                        }
                    elif ko_dt and now_hk >= ko_dt + timedelta(hours=2, minutes=15):
                        st_code = "UNMATCHED"
                        clk = "已完場·待補錄"
                        ah = {
                            "code": "UNMATCHED",
                            "color": "slate",
                            "label": "已完場·待補錄",
                            "detail": "ESPN 未收錄此聯賽，去待補錄填賽果即自動顯示贏輸",
                        }
                    else:
                        st_code = "UNMATCHED"
                        clk = None
                        ah = compute_live_ah_status(None, None, leg["bet_side"], leg["bet_line"], "UNMATCHED")

                    leg["live"] = {
                        "matched": False,
                        "state": st_code,
                        "clock": clk,
                        "kickoff_hk": kickoff_hk,
                        "kickoff_sort_key": kickoff_sort_key,
                        "home_goals": None,
                        "away_goals": None,
                        "espn_home": None,
                        "espn_away": None,
                        "ah_status": ah,
                    }

            c = leg["live"]["ah_status"]["code"]
            if c == "WIN":
                win_cnt += 1
            elif c in ("HALF_WIN", "PUSH", "HALF_LOSS"):
                half_cnt += 1
            elif c == "LOSS":
                loss_cnt += 1
            elif c == "PRE":
                pre_cnt += 1
            else:
                unmatched_cnt += 1

        # Sort legs chronologically by kickoff time (earliest first)
        tk["legs"].sort(
            key=lambda lg: (
                str((lg.get("live") or {}).get("kickoff_sort_key") or "9999-99-99 99:99"),
                int(lg.get("sort_order") or 0),
                int(lg.get("id") or 0),
            )
        )
        tk["earliest_kickoff_sort_key"] = min(
            (str((lg.get("live") or {}).get("kickoff_sort_key") or "9999-99-99 99:99") for lg in tk["legs"]),
            default="9999-99-99 99:99",
        )
        tk["summary"] = {
            "total": len(tk.get("legs") or []),
            "win": win_cnt,
            "half_or_push": half_cnt,
            "loss": loss_cnt,
            "pre": pre_cnt,
            "unmatched": unmatched_cnt,
            "live_in_play": live_cnt,
            "finished": ft_cnt,
        }

    # Sort tickets chronologically by earliest leg kickoff time (nearest kickoff first)
    tickets.sort(key=lambda tk: (str(tk.get("earliest_kickoff_sort_key") or "9999-99-99 99:99"), -int(tk.get("id") or 0)))

    return {
        "fetched_at": fetched_at,
        "tickets": tickets,
        "_healed_legs": healed_legs_to_persist,
    }


def _parse_sort_key_hk(sort_key: Optional[str]) -> Optional[datetime]:
    s = (sort_key or "").strip()
    if not s or s.startswith("9999"):
        return None
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$", s)
    if not m:
        return None
    yr, mo, dy, hh, mi = int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)), int(m.group(5))
    if hh >= 24 or mi >= 60:
        hh, mi = 23, 59
    try:
        return datetime(yr, mo, dy, hh, mi, tzinfo=timezone(timedelta(hours=8)))
    except ValueError:
        return None


def _parse_created_at_hk(created_at: Optional[str]) -> Optional[datetime]:
    s = (created_at or "").strip()
    if not s:
        return None
    try:
        # Stored in UTC as 'YYYY-MM-DD HH:MM:SS' or ISO string
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone(timedelta(hours=8)))
    except Exception:
        return None


def _is_ticket_expired(tk: Dict[str, Any], now_hk: Optional[datetime] = None) -> bool:
    """
    Smart auto-expiry for temporary live bet slips:
      - NEVER expires a ticket with any LIVE or PRE leg, or any upcoming kickoff time.
      - All legs ESPN-confirmed FT: expires 12h after the latest leg's kickoff time.
      - Known kickoff time(s) (incl. non-ESPN leagues): expires 36h after the latest leg's kickoff time.
      - Unknown kickoff time fallback: expires 48h after ticket creation.
    """
    now = now_hk or datetime.now(timezone(timedelta(hours=8)))
    legs = tk.get("legs") or []
    if not legs:
        return True

    states = [str((lg.get("live") or {}).get("state") or "UNMATCHED") for lg in legs]
    if any(st in ("LIVE", "PRE") for st in states):
        return False

    ko_dts = [
        dt
        for dt in (_parse_sort_key_hk((lg.get("live") or {}).get("kickoff_sort_key")) for lg in legs)
        if dt is not None
    ]
    if ko_dts:
        latest_ko = max(ko_dts)
        if latest_ko > now:
            return False
        if all(st == "FT" for st in states):
            return now >= latest_ko + timedelta(hours=12)
        return now >= latest_ko + timedelta(hours=36)

    created_dt = _parse_created_at_hk(tk.get("created_at"))
    if created_dt is not None:
        return now >= created_dt + timedelta(hours=48)
    return False


def _purge_ticket_ids(ticket_ids: List[int]) -> int:
    if not ticket_ids:
        return 0
    placeholders = ",".join("?" for _ in ticket_ids)
    with db_session() as conn:
        conn.execute(f"DELETE FROM live_bet_legs WHERE ticket_id IN ({placeholders})", ticket_ids)
        cur = conn.execute(f"DELETE FROM live_bet_tickets WHERE id IN ({placeholders})", ticket_ids)
        return int(cur.rowcount or len(ticket_ids))


ALLOWED_LIVE_OWNERS = ("Leo", "Hints")


def normalize_live_owner(owner: Optional[str]) -> str:
    s = (owner or "").strip().lower()
    if s == "hints":
        return "Hints"
    return "Leo"


def list_live_tickets_with_scores(owner: Optional[str] = None) -> Dict[str, Any]:
    with db_session() as conn:
        t_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM live_bet_tickets ORDER BY id DESC LIMIT 60"
            ).fetchall()
        ]
        if not t_rows:
            return {
                "fetched_at": datetime.now(timezone(timedelta(hours=8))).strftime("%H:%M:%S"),
                "owner_counts": {"Leo": 0, "Hints": 0, "ALL": 0},
                "auto_cleaned": 0,
                "tickets": [],
            }
        l_rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM live_bet_legs ORDER BY ticket_id DESC, sort_order ASC, id ASC"
            ).fetchall()
        ]
        pattern_records, pred_logs = _fetch_recent_pattern_records(conn)
        ab_bundle = _get_cached_ab_bundle(conn)

    legs_by_ticket: Dict[int, List[Dict[str, Any]]] = {}
    for lr in l_rows:
        legs_by_ticket.setdefault(int(lr["ticket_id"]), []).append(lr)

    owner_filter = (owner or "ALL").strip()
    owner_counts = {"Leo": 0, "Hints": 0, "ALL": 0}
    tickets: List[Dict[str, Any]] = []
    for tr in t_rows:
        tid = int(tr["id"])
        legs = legs_by_ticket.get(tid, [])
        if not legs:
            continue
        norm_owner = normalize_live_owner(tr.get("owner"))
        tr["owner"] = norm_owner
        tr["legs"] = legs
        owner_counts[norm_owner] = owner_counts.get(norm_owner, 0) + 1
        owner_counts["ALL"] += 1
        if owner_filter.upper() == "ALL" or norm_owner.lower() == owner_filter.lower():
            tickets.append(tr)

    out = _enrich_tickets_with_live_scores(
        tickets,
        db_records=pattern_records,
        pred_logs=pred_logs,
        ab_bundle=ab_bundle,
    )

    healed_legs = out.pop("_healed_legs", [])
    if healed_legs:
        try:
            with db_session() as conn_h:
                conn_h.executemany(
                    """
                    UPDATE live_bet_legs
                    SET league = ?, home_team = ?, away_team = ?,
                        kickoff_hk = COALESCE(?, kickoff_hk), pre_rates_json = ?
                    WHERE id = ?
                    """,
                    healed_legs,
                )
        except Exception:
            pass

    # Auto-clean expired finished/old slips so Neon stays lean without breaking multi-day parlays
    now_hk = datetime.now(timezone(timedelta(hours=8)))
    expired_ids: List[int] = []
    active_tickets: List[Dict[str, Any]] = []
    for tk in out["tickets"]:
        if _is_ticket_expired(tk, now_hk=now_hk):
            expired_ids.append(int(tk["id"]))
            own = normalize_live_owner(tk.get("owner"))
            owner_counts[own] = max(0, owner_counts.get(own, 0) - 1)
            owner_counts["ALL"] = max(0, owner_counts.get("ALL", 0) - 1)
        else:
            active_tickets.append(tk)

    auto_cleaned = _purge_ticket_ids(expired_ids) if expired_ids else 0
    out["tickets"] = active_tickets
    out["owner_counts"] = owner_counts
    out["auto_cleaned"] = auto_cleaned
    return out


def create_live_ticket_from_ocr(
    lines: List[str],
    filename: str = "betslip.jpg",
    title: Optional[str] = None,
    owner: Optional[str] = "Leo",
) -> Dict[str, Any]:
    parsed = parse_hkjc_betslip_lines(lines)
    legs = parsed["legs"]
    if not legs:
        raise ValueError("未能喺截圖中辨識到馬會讓球投注場次（請確認截圖包含隊名「主 對 客」及「主/客[盤口]@賠率」）")

    norm_owner = normalize_live_owner(owner)
    bet_type = parsed["bet_type"]
    hk_now = datetime.now(timezone(timedelta(hours=8))).strftime("%m/%d %H:%M")
    final_title = (title or "").strip() or f"{bet_type} · {hk_now}"

    with db_session() as conn:
        # Guard against accidental double-tap / duplicate screenshot upload within recent tickets for same owner
        new_sig = sorted(
            (
                str(lg.get("home_team") or ""),
                str(lg.get("away_team") or ""),
                str(lg.get("bet_side") or ""),
                str(lg.get("bet_line") or ""),
                round(float(lg.get("bet_odds") or 0.0), 2),
            )
            for lg in legs
        )
        recent_tickets = conn.execute(
            "SELECT id, created_at FROM live_bet_tickets WHERE owner = ? ORDER BY id DESC LIMIT 10",
            (norm_owner,),
        ).fetchall()
        for rt in recent_tickets:
            ex_legs = conn.execute(
                "SELECT home_team, away_team, bet_side, bet_line, bet_odds FROM live_bet_legs WHERE ticket_id = ?",
                (rt["id"],),
            ).fetchall()
            ex_sig = sorted(
                (
                    str(x["home_team"] or ""),
                    str(x["away_team"] or ""),
                    str(x["bet_side"] or ""),
                    str(x["bet_line"] or ""),
                    round(float(x["bet_odds"] or 0.0), 2),
                )
                for x in ex_legs
            )
            if ex_sig == new_sig:
                # Identical ticket already tracked for this owner -> skip duplicate insert cleanly
                return list_live_tickets_with_scores(owner=norm_owner)

        pattern_records, pred_logs = _fetch_recent_pattern_records(conn)
        combined_records = pattern_records + pred_logs
        team_league_hints = _build_team_league_hints(combined_records)
        ab_bundle = _get_cached_ab_bundle(conn)
        full_ctx = ab_bundle[3] if ab_bundle else None
        cur = conn.execute(
            """
            INSERT INTO live_bet_tickets (owner, title, bet_type, source_image)
            VALUES (?, ?, ?, ?)
            """,
            (norm_owner, final_title, bet_type, filename),
        )
        tid = int(cur.lastrowid)
        for idx, lg in enumerate(legs):
            # Prefer today's PENDING match record (and exact bet_line/bet_odds match) over old settled rematches!
            db_rec = _match_leg_to_db_record(lg, combined_records, prefer_settled=False)
            log_rec = _match_leg_to_db_record(lg, pred_logs, prefer_settled=False) if pred_logs else None
            final_league = lg["league"]
            if (not final_league or final_league == "足球賽事") and db_rec and db_rec.get("league"):
                final_league = str(db_rec["league"])
            if (not final_league or final_league == "足球賽事") and log_rec and log_rec.get("league"):
                final_league = str(log_rec["league"])
            if not final_league or final_league == "足球賽事":
                h_hint = team_league_hints.get(clean_hkjc_team(str(lg.get("home_team") or "")))
                a_hint = team_league_hints.get(clean_hkjc_team(str(lg.get("away_team") or "")))
                if h_hint and a_hint and h_hint == a_hint:
                    final_league = h_hint
                elif h_hint or a_hint:
                    final_league = h_hint or a_hint
            final_kickoff = lg.get("kickoff_hk") or (
                _format_db_kickoff(db_rec.get("match_date"), db_rec.get("kickoff_time"))
                if db_rec
                else None
            )
            # Freeze pre-match New/Old View/AI system rates permanently at slip upload time!
            # For PENDING/unstarted matches, use full_ctx so rates match Ask-Image & Parlay5 100% identically!
            lg_for_rate = {**lg, "league": final_league}
            leg_md = str((db_rec or {}).get("match_date") or (log_rec or {}).get("match_date") or "")
            db_res_up = str((db_rec or {}).get("result") or "").upper()
            if db_res_up in ("HOME_WIN", "AWAY_WIN"):
                pre_ctx = _get_pre_match_ab_context(ab_bundle, leg_md) if ab_bundle else full_ctx
            else:
                pre_ctx = full_ctx
            frozen_cy = (log_rec or {}).get("cycle_code")
            pre_rates = _compute_leg_system_rates(
                lg_for_rate, db_rec, pre_ctx, frozen_cycle_code=frozen_cy
            )
            pre_rates_str = json.dumps(pre_rates, ensure_ascii=False) if pre_rates else None

            conn.execute(
                """
                INSERT INTO live_bet_legs (
                    ticket_id, match_code, league, home_team, away_team,
                    bet_side, bet_line, bet_odds, kickoff_hk, pre_rates_json, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tid,
                    lg.get("match_code"),
                    final_league,
                    lg["home_team"],
                    lg["away_team"],
                    lg["bet_side"],
                    lg["bet_line"],
                    float(lg["bet_odds"]),
                    final_kickoff,
                    pre_rates_str,
                    idx,
                ),
            )

    return list_live_tickets_with_scores(owner=norm_owner)


def update_live_ticket_owner(ticket_id: int, owner: str) -> Dict[str, Any]:
    norm_owner = normalize_live_owner(owner)
    with db_session() as conn:
        cur = conn.execute(
            "UPDATE live_bet_tickets SET owner = ? WHERE id = ?",
            (norm_owner, ticket_id),
        )
        if cur.rowcount == 0:
            raise ValueError("搵唔到呢張追飛紀錄")
    return {"id": ticket_id, "owner": norm_owner}


def delete_live_ticket(ticket_id: int) -> None:
    with db_session() as conn:
        conn.execute("DELETE FROM live_bet_legs WHERE ticket_id = ?", (ticket_id,))
        cur = conn.execute("DELETE FROM live_bet_tickets WHERE id = ?", (ticket_id,))
        if cur.rowcount == 0:
            raise ValueError("搵唔到呢張追飛紀錄")


def delete_live_leg(leg_id: int) -> None:
    with db_session() as conn:
        row = conn.execute("SELECT ticket_id FROM live_bet_legs WHERE id = ?", (leg_id,)).fetchone()
        if not row:
            raise ValueError("搵唔到呢場紀錄")
        tid = int(row["ticket_id"])
        conn.execute("DELETE FROM live_bet_legs WHERE id = ?", (leg_id,))
        rem = conn.execute("SELECT COUNT(*) FROM live_bet_legs WHERE ticket_id = ?", (tid,)).fetchone()[0]
        if int(rem) == 0:
            conn.execute("DELETE FROM live_bet_tickets WHERE id = ?", (tid,))


def clear_live_tickets_by_owner(owner: str) -> int:
    norm_owner = normalize_live_owner(owner)
    with db_session() as conn:
        rows = conn.execute("SELECT id, owner FROM live_bet_tickets").fetchall()
        target_ids = [int(r["id"]) for r in rows if normalize_live_owner(r["owner"]) == norm_owner]
    return _purge_ticket_ids(target_ids)
