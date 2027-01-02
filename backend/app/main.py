from __future__ import annotations

import asyncio
import hashlib
import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .auth import (
    clear_session_cookie,
    create_session_token,
    extract_token_from_request,
    is_auth_enabled,
    set_session_cookie,
    verify_credentials,
    verify_session_token,
)
from .config import AVAILABLE_SEASONS, DEFAULT_LEAGUES, DEFAULT_SEASONS, LEAGUES, SCREENSHOTS_DIR, SEASON_LABELS, STATIC_DIR
from .database import db_session, init_db, is_postgres
from .live_tracker import (
    clear_live_tickets_by_owner,
    create_live_ticket_from_ocr,
    delete_live_leg,
    delete_live_ticket,
    list_live_tickets_with_scores,
    update_live_ticket_owner,
)
from .hkjc_vault import (
    delete_hkjc_fixture,
    export_hkjc_vault_csv,
    list_hkjc_vault,
    record_hkjc_snapshot,
    settle_hkjc_fixture,
)
from .hkjc_zh_cleaner import are_same_hkjc_match, is_corrupted_ocr_team
from .ingestion import import_custom_csv, sync_football_data
from .local_ocr import is_local_ocr_available, parse_hkjc_from_ocr_payload, parse_hkjc_screenshot_locally
from .pattern_matrix import (
    analyze_upcoming_fixtures,
    apply_user_zh_team_fix,
    audit_duplicate_pattern_records,
    batch_update_pattern_records,
    cleanup_duplicate_pattern_records,
    compute_pattern_matrix,
    create_pattern_record,
    delete_pattern_record,
    delete_prediction_log,
    export_full_backup_json,
    export_pattern_matrix_csv,
    get_parlay5_recommendations,
    get_pattern_record_compare,
    get_prediction_scoreboard,
    ignore_zh_suspect_team,
    list_pattern_records,
    lookup_line_odds,
    parse_hkjc_screenshot_with_gemini,
    parse_upcoming_screenshot_with_gemini,
    restore_full_backup_json,
    run_auto_maintenance,
    seed_initial_7_screenshots,
    settle_pattern_record,
    sync_learned_aliases_from_db,
    update_pattern_record,
    upsert_pattern_records,
)
from .simulator import (
    create_simulation_batch,
    delete_simulation_batch,
    delete_simulation_pick,
    get_simulator_overview,
    run_db_correlation_validation,
    verify_simulation_pick,
)
from .team_zh import EN_TO_ZH
from .models.analytics import (
    _MODEL_CACHE,
    _TRENDS_CACHE,
    clear_overview_cache,
    compute_league_trends,
    compute_team_profile,
    get_database_overview,
    predict_match_analysis,
)
from .models.backtest import run_walkforward_backtest
from .models.dixon_coles import settle_bet_pnl


async def _auto_sync_if_empty() -> None:
    try:
        with db_session() as conn:
            cnt = conn.execute("SELECT COUNT(*) FROM matches").fetchone()[0]
        if cnt == 0:
            await sync_football_data()
            _MODEL_CACHE.clear()
    except Exception:
        pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    if (
        not os.getenv("VERCEL")
        and os.getenv("AUTO_SYNC_ON_EMPTY", "false").strip().lower() in {"1", "true", "yes"}
    ):
        asyncio.create_task(_auto_sync_if_empty())
    yield


app = FastAPI(
    title="PitchQuant API",
    description="Quantitative Football Analytics, Value Bet Recommendations & Multi-Year Walk-Forward Backtesting Engine",
    version="1.1.0",
    lifespan=lifespan,
)

# Register auth middleware BEFORE CORSMiddleware so CORSMiddleware stays outermost (ensuring 401s include CORS headers)
@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path
    if (
        is_auth_enabled()
        and path.startswith("/api/")
        and not path.startswith("/api/auth/")
        and path != "/api/health"
        and path != "/api/patterns/cron-maintenance"
        and request.method != "OPTIONS"
    ):
        token = extract_token_from_request(request)
        if not verify_session_token(token):
            return JSONResponse(
                status_code=401,
                content={"detail": "請先登入 (Authentication required)"},
            )
    return await call_next(request)


_DEFAULT_ALLOWED_ORIGINS = [
    "https://pitchquant-tau.vercel.app",
    "http://localhost:5173",
    "http://localhost:3000",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:3000",
]
_ENV_ORIGINS = [
    o.strip()
    for o in os.getenv("ALLOWED_ORIGINS", "").split(",")
    if o.strip() and o.strip() != "*"
]
_ALLOWED_ORIGINS = list(dict.fromkeys(_DEFAULT_ALLOWED_ORIGINS + _ENV_ORIGINS))

app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_origin_regex=r"^https://pitchquant[a-z0-9\-]*\.vercel\.app$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _safe_error_detail(exc: Exception) -> str:
    msg = str(exc)
    # Strip any accidental API key query params before returning to client
    msg = re.sub(r"([?&]key=)[^&\s\"']+", r"\1***", msg, flags=re.IGNORECASE)
    return msg[:300]


MAX_IMAGE_UPLOAD_BYTES = 12 * 1024 * 1024  # 12 MB
MAX_CSV_UPLOAD_BYTES = 15 * 1024 * 1024    # 15 MB


# -------------------- Pydantic Schemas --------------------


class SyncRequest(BaseModel):
    leagues: Optional[List[str]] = None
    seasons: Optional[List[str]] = None
    recent_days: Optional[int] = None


class Odds1X2(BaseModel):
    home: Optional[float] = None
    draw: Optional[float] = None
    away: Optional[float] = None


class OddsOU(BaseModel):
    over: Optional[float] = None
    under: Optional[float] = None


class OddsAH(BaseModel):
    home: Optional[float] = None
    away: Optional[float] = None


class OddsBTTS(BaseModel):
    yes: Optional[float] = None
    no: Optional[float] = None


class MatchPredictRequest(BaseModel):
    league_code: str = Field(..., examples=["E0"])
    home_team: str = Field(..., examples=["Arsenal"])
    away_team: str = Field(..., examples=["Liverpool"])
    odds_1x2: Optional[Odds1X2] = None
    odds_ou25: Optional[OddsOU] = None
    ah_line: Optional[float] = None
    odds_ah: Optional[OddsAH] = None
    odds_btts: Optional[OddsBTTS] = None
    bankroll: float = Field(default=10000.0, gt=0)
    kelly_fraction: float = Field(default=0.25, ge=0.05, le=1.0)
    max_stake_pct: float = Field(default=0.05, ge=0.005, le=0.25)
    dc_weight: float = Field(default=0.72, ge=0.0, le=1.0)


class BatchPredictRequest(BaseModel):
    fixtures: List[MatchPredictRequest]
    min_ev_pct: float = Field(default=2.0)


class BacktestRequest(BaseModel):
    leagues: List[str] = Field(default_factory=lambda: list(DEFAULT_LEAGUES))
    seasons: Optional[List[str]] = None
    markets: List[str] = Field(default_factory=lambda: ["1X2", "OU25", "AH"])
    odds_source: str = Field(default="avg")  # avg | b365 | pinnacle | max
    min_ev_pct: float = Field(default=3.0, ge=0.0, le=50.0)
    max_ev_pct: float = Field(default=35.0, ge=1.0, le=100.0)
    min_odds: float = Field(default=1.45, ge=1.05, le=20.0)
    max_odds: float = Field(default=5.50, ge=1.20, le=50.0)
    staking_mode: str = Field(default="quarter_kelly")  # flat | percentage | quarter_kelly | half_kelly | full_kelly
    initial_bankroll: float = Field(default=10000.0, gt=0)
    flat_stake: float = Field(default=100.0, gt=0)
    max_stake_pct: float = Field(default=5.0, ge=0.5, le=25.0)
    dc_weight: float = Field(default=0.72, ge=0.0, le=1.0)
    xi: float = Field(default=0.0018, ge=0.0001, le=0.01)
    refit_interval_days: int = Field(default=21, ge=7, le=90)
    warmup_matches: int = Field(default=120, ge=40, le=500)
    one_bet_per_match: bool = Field(default=True)


class CreateBetRequest(BaseModel):
    match_date: str
    league_code: str
    home_team: str
    away_team: str
    market: str
    selection: str
    line: Optional[float] = None
    odds: float = Field(..., gt=1.0)
    model_prob: Optional[float] = None
    ev_pct: Optional[float] = None
    stake: float = Field(..., gt=0)
    notes: Optional[str] = None


class UpdateBetStatusRequest(BaseModel):
    status: str  # PENDING | WIN | HALF_WIN | PUSH | HALF_LOSS | LOSS
    notes: Optional[str] = None


class LoginRequest(BaseModel):
    username: str
    password: str


class HkjcSnapshotRequest(BaseModel):
    league_code: str = Field(..., examples=["E0"])
    match_date: str = Field(..., examples=["2026-12-14"])
    home_team: str
    away_team: str
    match_code: Optional[str] = None
    kickoff_time: Optional[str] = None
    stage: str = Field(default="SNAPSHOT")  # OPENING | MID | CLOSING | LIVE | SNAPSHOT
    had_h: Optional[float] = None
    had_d: Optional[float] = None
    had_a: Optional[float] = None
    hdc_line: Optional[float] = None
    hdc_h: Optional[float] = None
    hdc_a: Optional[float] = None
    hil_line: Optional[float] = 2.5
    hil_over: Optional[float] = None
    hil_under: Optional[float] = None
    btts_y: Optional[float] = None
    btts_n: Optional[float] = None
    note: Optional[str] = None


class HkjcBatchSnapshotRequest(BaseModel):
    snapshots: List[HkjcSnapshotRequest]


class HkjcSettleRequest(BaseModel):
    fthg: int = Field(..., ge=0, le=20)
    ftag: int = Field(..., ge=0, le=20)
    sync_to_matches: bool = True


class PatternSettleRequest(BaseModel):
    result: str  # HOME_WIN | AWAY_WIN | PUSH | PENDING
    zheng_fan: Optional[str] = None  # 正 | 反 | None


class PatternRecordCreateRequest(BaseModel):
    match_date: str
    kickoff_time: Optional[str] = None
    league: str
    home_team: str
    away_team: str
    home_line: str
    home_odds: float
    away_line: str
    away_odds: float
    result: str = "PENDING"
    zheng_fan: Optional[str] = None


class PatternRecordUpdateRequest(BaseModel):
    match_date: Optional[str] = None
    kickoff_time: Optional[str] = None
    league: Optional[str] = None
    home_team: Optional[str] = None
    away_team: Optional[str] = None
    home_line: Optional[str] = None
    home_odds: Optional[float] = None
    away_line: Optional[str] = None
    away_odds: Optional[float] = None
    result: Optional[str] = None
    zheng_fan: Optional[str] = None


class PatternBatchActionRequest(BaseModel):
    ids: List[int]
    action: str  # SET_A | SET_B | CLEAR_CODE | DELETE


class PatternRestoreBackupRequest(BaseModel):
    backup: Dict[str, Any]
    mode: str = "merge"  # merge | replace


class UpcomingFixtureItem(BaseModel):
    match_date: str
    kickoff_time: Optional[str] = None
    league: str
    home_team: str
    away_team: str
    home_line: str
    home_odds: float
    away_line: str
    away_odds: float


class AnalyzeFixturesRequest(BaseModel):
    fixtures: List[UpcomingFixtureItem]
    save_as_pending: bool = True


class OcrTextBox(BaseModel):
    text: str
    x: float
    y: float
    w: float = 0.0
    h: float = 0.0
    src: Optional[str] = None


class OcrPayloadRequest(BaseModel):
    filename: str = "screenshot.jpg"
    width: int = 0
    height: int = 0
    texts: List[OcrTextBox] = Field(default_factory=list)
    red_grid: List[List[int]] = Field(default_factory=list)
    green_grid: List[List[int]] = Field(default_factory=list)
    save_as_pending: bool = True
    title: Optional[str] = None
    target_date: Optional[str] = None


class OcrBatchPayloadRequest(BaseModel):
    payloads: List[OcrPayloadRequest] = Field(default_factory=list, max_length=12)
    save_as_pending: bool = True


class SimCreateManualRequest(BaseModel):
    title: Optional[str] = None
    target_date: Optional[str] = None
    notes: Optional[str] = None
    fixtures: List[UpcomingFixtureItem]


class SimVerifyPickRequest(BaseModel):
    actual_result: str  # HOME_WIN | AWAY_WIN | PENDING
    actual_code: Optional[str] = None  # A | B | None
    sync_to_patterns: bool = True


# -------------------- Auth & Health Routes --------------------


@app.get("/api/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "PitchQuant API",
        "auth_enabled": is_auth_enabled(),
        "db_engine": "postgres" if is_postgres() else "sqlite",
        "has_gemini_key": bool(os.getenv("GEMINI_API_KEY", "").strip()),
        "has_local_ocr": is_local_ocr_available(),
    }


@app.get("/api/auth/status")
def auth_status(request: Request) -> Dict[str, Any]:
    enabled = is_auth_enabled()
    if not enabled:
        return {"auth_enabled": False, "authenticated": True, "username": "local"}
    token = extract_token_from_request(request)
    user = verify_session_token(token)
    return {"auth_enabled": True, "authenticated": bool(user), "username": user}


@app.post("/api/auth/login")
def auth_login(req: LoginRequest, request: Request, response: Response) -> Dict[str, Any]:
    if not is_auth_enabled():
        return {"authenticated": True, "username": "local", "token": ""}
    if not verify_credentials(req.username, req.password):
        raise HTTPException(status_code=401, detail="帳號或密碼錯誤")
    token = create_session_token(req.username.strip())
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    set_session_cookie(response, token, secure=is_https)
    return {"authenticated": True, "username": req.username.strip(), "token": token}


@app.post("/api/auth/logout")
def auth_logout(response: Response) -> Dict[str, bool]:
    clear_session_cookie(response)
    return {"ok": True}


@app.get("/api/meta")
def get_meta() -> Dict[str, Any]:
    return {
        "leagues": list(LEAGUES.values()),
        "seasons": AVAILABLE_SEASONS,
        "default_leagues": DEFAULT_LEAGUES,
        "default_seasons": DEFAULT_SEASONS,
        "team_zh_map": EN_TO_ZH,
    }


@app.get("/api/overview")
def overview() -> Dict[str, Any]:
    return get_database_overview()


@app.post("/api/data/sync")
async def sync_data(req: SyncRequest) -> Dict[str, Any]:
    res = await sync_football_data(
        leagues=req.leagues,
        seasons=req.seasons,
        recent_days=req.recent_days,
    )
    _MODEL_CACHE.clear()
    _TRENDS_CACHE.clear()
    clear_overview_cache()
    return res


@app.post("/api/data/upload-csv")
async def upload_csv(
    file: UploadFile = File(...),
    league_code: str = Form("E0"),
    season: str = Form("2526"),
) -> Dict[str, Any]:
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(content) > MAX_CSV_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="CSV 檔案過大（上限 15 MB）")
    res = import_custom_csv(content, league_code=league_code.upper(), season=season)
    _MODEL_CACHE.clear()
    clear_overview_cache()
    return res


@app.get("/api/leagues/{league_code}/teams")
def league_teams(league_code: str) -> Dict[str, Any]:
    with db_session() as conn:
        all_rows = conn.execute(
            """
            SELECT DISTINCT team FROM (
                SELECT home_team AS team FROM matches WHERE league_code = ?
                UNION
                SELECT away_team AS team FROM matches WHERE league_code = ?
            ) AS t ORDER BY team ASC
            """,
            (league_code, league_code),
        ).fetchall()

        latest_sn_row = conn.execute(
            "SELECT MAX(season) AS max_sn FROM matches WHERE league_code = ?",
            (league_code,),
        ).fetchone()
        latest_sn = latest_sn_row["max_sn"] if latest_sn_row else None

        active_teams: List[str] = []
        if latest_sn:
            act_rows = conn.execute(
                """
                SELECT DISTINCT team FROM (
                    SELECT home_team AS team FROM matches WHERE league_code = ? AND season = ?
                    UNION
                    SELECT away_team AS team FROM matches WHERE league_code = ? AND season = ?
                ) AS t ORDER BY team ASC
                """,
                (league_code, latest_sn, league_code, latest_sn),
            ).fetchall()
            active_teams = [r["team"] for r in act_rows]

    return {
        "league_code": league_code,
        "latest_season": latest_sn,
        "latest_season_label": SEASON_LABELS.get(latest_sn, latest_sn) if latest_sn else None,
        "active_teams": active_teams,
        "all_teams": [r["team"] for r in all_rows],
    }


@app.get("/api/leagues/{league_code}/trends")
def league_trends(league_code: str) -> Dict[str, Any]:
    return compute_league_trends(league_code)


@app.get("/api/leagues/{league_code}/recent-matches")
def league_recent_matches(league_code: str, limit: int = 25) -> Dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT match_date, season, home_team, away_team, fthg, ftag, ftr,
                   avgh, avgd, avga, avg_over25, avg_under25, ah_line, avg_ahh, avg_aha
            FROM matches
            WHERE league_code = ?
            ORDER BY match_date DESC, id DESC
            LIMIT ?
            """,
            (league_code, max(1, min(limit, 100))),
        ).fetchall()
    return {
        "league_code": league_code,
        "matches": [
            {**dict(r), "season_label": SEASON_LABELS.get(r["season"], r["season"])}
            for r in rows
        ],
    }


@app.get("/api/teams/{league_code}/{team_name}/profile")
def team_profile(league_code: str, team_name: str) -> Dict[str, Any]:
    try:
        return compute_team_profile(league_code, team_name)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/predict/match")
def predict_match(req: MatchPredictRequest) -> Dict[str, Any]:
    if req.home_team == req.away_team:
        raise HTTPException(status_code=400, detail="主隊同客隊唔可以係同一隊 (Home and Away teams must differ)")
    try:
        return predict_match_analysis(
            league_code=req.league_code,
            home_team=req.home_team,
            away_team=req.away_team,
            odds_1x2=req.odds_1x2.model_dump() if req.odds_1x2 else None,
            odds_ou25=req.odds_ou25.model_dump() if req.odds_ou25 else None,
            ah_line=req.ah_line,
            odds_ah=req.odds_ah.model_dump() if req.odds_ah else None,
            odds_btts=req.odds_btts.model_dump() if req.odds_btts else None,
            bankroll=req.bankroll,
            kelly_fraction=req.kelly_fraction,
            max_stake_pct=req.max_stake_pct,
            dc_weight=req.dc_weight,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/predict/batch")
def predict_batch(req: BatchPredictRequest) -> Dict[str, Any]:
    results = []
    all_value_bets = []
    for fx in req.fixtures:
        if fx.home_team == fx.away_team:
            continue
        try:
            pred = predict_match_analysis(
                league_code=fx.league_code,
                home_team=fx.home_team,
                away_team=fx.away_team,
                odds_1x2=fx.odds_1x2.model_dump() if fx.odds_1x2 else None,
                odds_ou25=fx.odds_ou25.model_dump() if fx.odds_ou25 else None,
                ah_line=fx.ah_line,
                odds_ah=fx.odds_ah.model_dump() if fx.odds_ah else None,
                odds_btts=fx.odds_btts.model_dump() if fx.odds_btts else None,
                bankroll=fx.bankroll,
                kelly_fraction=fx.kelly_fraction,
                max_stake_pct=fx.max_stake_pct,
                dc_weight=fx.dc_weight,
            )
            results.append(pred)
            for rec in pred["recommendations"]:
                if rec["ev_pct"] >= req.min_ev_pct:
                    all_value_bets.append(
                        {
                            "league_code": fx.league_code,
                            "home_team": fx.home_team,
                            "away_team": fx.away_team,
                            **rec,
                        }
                    )
        except ValueError:
            continue

    all_value_bets.sort(key=lambda x: x["ev_pct"], reverse=True)
    return {
        "fixtures_analyzed": len(results),
        "value_bets_found": len(all_value_bets),
        "ranked_recommendations": all_value_bets,
        "fixture_details": results,
    }


@app.post("/api/backtest/run")
def backtest_run(req: BacktestRequest) -> Dict[str, Any]:
    if not req.leagues:
        raise HTTPException(status_code=400, detail="請最少選擇一個聯賽")
    if not req.markets:
        raise HTTPException(status_code=400, detail="請最少選擇一個盤口")
    return run_walkforward_backtest(
        leagues=req.leagues,
        seasons=req.seasons if req.seasons else None,
        markets=req.markets,
        odds_source=req.odds_source,
        min_ev=req.min_ev_pct / 100.0,
        max_ev=req.max_ev_pct / 100.0,
        min_odds=req.min_odds,
        max_odds=req.max_odds,
        staking_mode=req.staking_mode,
        initial_bankroll=req.initial_bankroll,
        flat_stake=req.flat_stake,
        max_stake_pct=req.max_stake_pct / 100.0,
        dc_weight=req.dc_weight,
        xi=req.xi,
        refit_interval_days=req.refit_interval_days,
        warmup_matches=req.warmup_matches,
        one_bet_per_match=req.one_bet_per_match,
    )


# -------------------- Personal Bet Tracker --------------------


@app.get("/api/bets")
def list_bets() -> Dict[str, Any]:
    with db_session() as conn:
        rows = conn.execute("SELECT * FROM saved_bets ORDER BY id DESC").fetchall()
    bets = [dict(r) for r in rows]
    settled = [b for b in bets if b["status"] != "PENDING"]
    total_staked = sum(b["stake"] for b in settled)
    total_pnl = sum(b["pnl"] for b in settled)
    wins = sum(1 for b in settled if b["status"] == "WIN")
    hw = sum(1 for b in settled if b["status"] == "HALF_WIN")
    pushes = sum(1 for b in settled if b["status"] == "PUSH")
    decided = len(settled) - pushes

    return {
        "bets": bets,
        "summary": {
            "total_bets": len(bets),
            "pending": len(bets) - len(settled),
            "settled": len(settled),
            "win_rate_pct": round((wins + 0.5 * hw) / max(decided, 1) * 100.0, 1) if decided else 0.0,
            "total_staked": round(total_staked, 2),
            "net_pnl": round(total_pnl, 2),
            "roi_pct": round(total_pnl / max(total_staked, 1e-6) * 100.0, 2) if total_staked else 0.0,
        },
    }


@app.post("/api/bets")
def create_bet(req: CreateBetRequest) -> Dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO saved_bets (
                match_date, league_code, home_team, away_team,
                market, selection, line, odds, model_prob, ev_pct, stake, status, pnl, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0.0, ?)
            """,
            (
                req.match_date,
                req.league_code,
                req.home_team,
                req.away_team,
                req.market,
                req.selection,
                req.line,
                req.odds,
                req.model_prob,
                req.ev_pct,
                req.stake,
                req.notes,
            ),
        )
        bet_id = cur.lastrowid
        row = conn.execute("SELECT * FROM saved_bets WHERE id = ?", (bet_id,)).fetchone()
    return dict(row)


@app.patch("/api/bets/{bet_id}")
def update_bet(bet_id: int, req: UpdateBetStatusRequest) -> Dict[str, Any]:
    status = req.status.upper()
    if status not in {"PENDING", "WIN", "HALF_WIN", "PUSH", "HALF_LOSS", "LOSS"}:
        raise HTTPException(status_code=400, detail="Invalid status")

    with db_session() as conn:
        row = conn.execute("SELECT * FROM saved_bets WHERE id = ?", (bet_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Bet not found")
        pnl = 0.0 if status == "PENDING" else round(settle_bet_pnl(status, float(row["stake"]), float(row["odds"])), 2)
        conn.execute(
            "UPDATE saved_bets SET status = ?, pnl = ?, notes = COALESCE(?, notes) WHERE id = ?",
            (status, pnl, req.notes, bet_id),
        )
        updated = conn.execute("SELECT * FROM saved_bets WHERE id = ?", (bet_id,)).fetchone()
    return dict(updated)


@app.delete("/api/bets/{bet_id}")
def delete_bet(bet_id: int) -> Dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM saved_bets WHERE id = ?", (bet_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Bet not found")
    return {"deleted": bet_id}


# -------------------- HKJC Odds Vault (Start Archiving Today) --------------------


@app.get("/api/hkjc/vault")
def get_hkjc_vault(status: Optional[str] = None, league_code: Optional[str] = None) -> Dict[str, Any]:
    return list_hkjc_vault(status=status, league_code=league_code)


@app.post("/api/hkjc/snapshots")
def add_hkjc_snapshot(req: HkjcSnapshotRequest) -> Dict[str, Any]:
    if req.home_team.strip() == req.away_team.strip():
        raise HTTPException(status_code=400, detail="主隊同客隊唔可以係同一隊")
    return record_hkjc_snapshot(**req.model_dump())


@app.post("/api/hkjc/snapshots/batch")
def add_hkjc_snapshots_batch(req: HkjcBatchSnapshotRequest) -> Dict[str, Any]:
    saved = []
    for item in req.snapshots:
        if item.home_team.strip() == item.away_team.strip():
            continue
        saved.append(record_hkjc_snapshot(**item.model_dump()))
    return {"saved_count": len(saved), "items": saved}


@app.patch("/api/hkjc/fixtures/{fixture_id}/settle")
def settle_hkjc(fixture_id: int, req: HkjcSettleRequest) -> Dict[str, Any]:
    try:
        return settle_hkjc_fixture(
            fixture_id=fixture_id,
            fthg=req.fthg,
            ftag=req.ftag,
            sync_to_matches=req.sync_to_matches,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/hkjc/fixtures/{fixture_id}")
def remove_hkjc_fixture(fixture_id: int) -> Dict[str, Any]:
    try:
        delete_hkjc_fixture(fixture_id)
        return {"deleted": fixture_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/hkjc/vault/export")
def export_hkjc_csv() -> Response:
    csv_text = export_hkjc_vault_csv()
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=pitchquant_hkjc_vault.csv"},
    )


# -------------------- HKJC Screenshot Pattern Matrix (300+ Screenshots) --------------------


@app.get("/api/patterns/matrix")
def get_patterns_matrix(
    league: Optional[str] = None,
    zheng_fan: Optional[str] = None,
    line: Optional[str] = None,
    side: str = "ALL",
    min_count: int = 1,
) -> Dict[str, Any]:
    return compute_pattern_matrix(
        league_filter=league,
        zheng_fan_filter=zheng_fan,
        line_filter=line,
        side_filter=side,
        min_count=max(1, min_count),
    )


@app.get("/api/patterns/ab-breakdown")
def get_patterns_ab_breakdown() -> Dict[str, Any]:
    from .ab_engine import compute_ab_deep_breakdown
    from .hkjc_zh_cleaner import clean_hkjc_pattern_database, rows_need_hkjc_cleaning

    with db_session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
            ).fetchall()
        ]
        if rows_need_hkjc_cleaning(rows):
            clean_hkjc_pattern_database(conn)
            rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
                ).fetchall()
            ]
    return compute_ab_deep_breakdown(rows)


@app.get("/api/patterns/golden-pairs")
def get_patterns_golden_pairs(league: Optional[str] = None) -> Dict[str, Any]:
    from .ab_engine import compute_golden_pairs_board
    from .hkjc_zh_cleaner import clean_hkjc_league, clean_hkjc_pattern_database, rows_need_hkjc_cleaning

    lg_clean = clean_hkjc_league(league) if (league and league != "ALL") else None
    with db_session() as conn:
        rows = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
            ).fetchall()
        ]
        if rows_need_hkjc_cleaning(rows):
            clean_hkjc_pattern_database(conn)
            rows = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM hkjc_pattern_records WHERE result IN ('HOME_WIN', 'AWAY_WIN') ORDER BY match_date ASC, id ASC"
                ).fetchall()
            ]
    return compute_golden_pairs_board(rows, league_filter=lg_clean)


@app.get("/api/patterns/lookup")
def patterns_lookup(
    line: str,
    odds: float,
    league: Optional[str] = None,
    side: str = "ALL",
    code: Optional[str] = None,
    opp_odds: Optional[float] = None,
) -> Dict[str, Any]:
    return lookup_line_odds(
        line=line,
        odds=odds,
        league=league,
        side=side,
        code=code,
        opp_odds=opp_odds,
    )


def _archive_screenshot(img_bytes: bytes, orig_filename: str) -> str:
    """Save a deduplicated copy of uploaded screenshot into backend/data/screenshots/."""
    digest = hashlib.sha256(img_bytes).hexdigest()[:12]
    ext = Path(orig_filename or "screenshot.jpg").suffix.lower()
    if ext not in {".jpg", ".jpeg", ".png", ".webp", ".heic"}:
        ext = ".jpg"
    stem = re.sub(r"[^a-zA-Z0-9_\-]+", "_", Path(orig_filename or "img").stem)[:40] or "img"
    saved_name = f"{digest}_{stem}{ext}"
    try:
        dest = SCREENSHOTS_DIR / saved_name
        if not dest.exists():
            dest.write_bytes(img_bytes)
    except OSError:
        pass
    return saved_name


@app.post("/api/patterns/upload-screenshot")
async def upload_pattern_screenshot(
    file: UploadFile = File(...),
    gemini_api_key: Optional[str] = Form(None),
) -> Dict[str, Any]:
    img_bytes = await file.read()
    if not img_bytes:
        raise HTTPException(status_code=400, detail="圖片檔案為空")
    if len(img_bytes) > MAX_IMAGE_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="圖片檔案過大（上限 12 MB）")
    archived_name = _archive_screenshot(img_bytes, file.filename or "screenshot.jpg")
    key = (gemini_api_key or os.getenv("GEMINI_API_KEY", "")).strip()
    try:
        if key:
            parsed = await parse_hkjc_screenshot_with_gemini(
                image_bytes=img_bytes,
                mime_type=file.content_type or "image/jpeg",
                filename=archived_name,
                api_key=key,
            )
            engine = "gemini"
        elif is_local_ocr_available():
            parsed = parse_hkjc_screenshot_locally(
                image_bytes=img_bytes,
                filename=archived_name,
                expect_annotations=True,
            )
            engine = "apple_vision_local"
        else:
            raise ValueError("伺服器未安裝本機 OCR，請提供 Gemini API Key")
        stats = upsert_pattern_records(parsed)
        return {
            "filename": file.filename,
            "archived_as": archived_name,
            "engine": engine,
            "matches_extracted": len(parsed),
            **stats,
            "records": parsed,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_safe_error_detail(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_safe_error_detail(exc))


@app.post("/api/patterns/reprocess-archive")
async def reprocess_archived_screenshots() -> Dict[str, Any]:
    """Re-run local OCR on all archived screenshots in backend/data/screenshots/."""
    if not is_local_ocr_available():
        raise HTTPException(status_code=400, detail="本機離線 OCR 未就緒")
    exts = {".jpg", ".jpeg", ".png", ".webp", ".heic"}
    files = sorted([p for p in SCREENSHOTS_DIR.iterdir() if p.is_file() and p.suffix.lower() in exts])
    inserted = updated = skipped = errors = 0
    for p in files:
        try:
            parsed = parse_hkjc_screenshot_locally(p.read_bytes(), filename=p.name, expect_annotations=True)
            st = upsert_pattern_records(parsed)
            inserted += st["inserted"]
            updated += st["updated"]
            skipped += st["skipped"]
        except Exception:
            errors += 1
    return {
        "archived_files": len(files),
        "inserted": inserted,
        "updated": updated,
        "skipped": skipped,
        "errors": errors,
    }


@app.post("/api/patterns/clean-chinese")
def clean_patterns_chinese() -> Dict[str, int]:
    from .hkjc_zh_cleaner import clean_hkjc_pattern_database

    with db_session() as conn:
        return clean_hkjc_pattern_database(conn)


@app.post("/api/patterns/seed-sample")
def seed_sample_patterns() -> Dict[str, int]:
    return seed_initial_7_screenshots()


@app.get("/api/patterns/records")
def get_pattern_records_list(
    search: Optional[str] = None,
    league: Optional[str] = None,
    code: Optional[str] = None,
    result_filter: Optional[str] = None,
    line: Optional[str] = None,
    odds: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    sort_by: str = "date_desc",
    page: int = 1,
    page_size: int = 50,
) -> Dict[str, Any]:
    return list_pattern_records(
        search=search,
        league=league,
        code=code,
        result_filter=result_filter,
        line=line,
        odds=odds,
        date_from=date_from,
        date_to=date_to,
        sort_by=sort_by,
        page=page,
        page_size=page_size,
    )


@app.post("/api/patterns/records")
def add_pattern_record(req: PatternRecordCreateRequest) -> Dict[str, Any]:
    try:
        return create_pattern_record(req.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/patterns/records/{record_id}/compare")
def compare_pattern_record(record_id: int, before_only: bool = False) -> Dict[str, Any]:
    try:
        return get_pattern_record_compare(record_id=record_id, before_only=before_only)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.put("/api/patterns/records/{record_id}")
def edit_pattern_record(record_id: int, req: PatternRecordUpdateRequest) -> Dict[str, Any]:
    try:
        return update_pattern_record(record_id, req.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patterns/records/batch")
def batch_pattern_records(req: PatternBatchActionRequest) -> Dict[str, Any]:
    try:
        return batch_update_pattern_records(req.ids, req.action)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/patterns/duplicates")
def get_pattern_duplicates() -> Dict[str, Any]:
    return audit_duplicate_pattern_records()


@app.post("/api/patterns/duplicates/cleanup")
def run_pattern_duplicates_cleanup() -> Dict[str, Any]:
    return cleanup_duplicate_pattern_records()


@app.get("/api/patterns/parlay5")
def get_pattern_parlay5() -> Dict[str, Any]:
    return get_parlay5_recommendations()


@app.delete("/api/patterns/records/{record_id}")
def remove_pattern_record(record_id: int) -> Dict[str, int]:
    try:
        delete_pattern_record(record_id)
        return {"deleted": record_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.patch("/api/patterns/records/{record_id}/settle")
def settle_pattern(record_id: int, req: PatternSettleRequest) -> Dict[str, Any]:
    try:
        return settle_pattern_record(record_id=record_id, result=req.result, zheng_fan=req.zheng_fan)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patterns/analyze-screenshot")
async def analyze_pattern_screenshot(
    file: UploadFile = File(...),
    gemini_api_key: Optional[str] = Form(None),
    save_as_pending: bool = Form(True),
) -> Dict[str, Any]:
    img_bytes = await file.read()
    if not img_bytes:
        raise HTTPException(status_code=400, detail="圖片檔案為空")
    if len(img_bytes) > MAX_IMAGE_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="圖片檔案過大（上限 12 MB）")
    key = (gemini_api_key or os.getenv("GEMINI_API_KEY", "")).strip()
    try:
        if key:
            parsed = await parse_upcoming_screenshot_with_gemini(
                image_bytes=img_bytes,
                mime_type=file.content_type or "image/jpeg",
                filename=file.filename or "upcoming.jpg",
                api_key=key,
            )
            engine = "gemini"
        elif is_local_ocr_available():
            parsed = parse_hkjc_screenshot_locally(
                image_bytes=img_bytes,
                filename=file.filename or "upcoming.jpg",
                expect_annotations=False,
            )
            engine = "apple_vision_local"
        else:
            raise ValueError("伺服器未安裝本機 OCR，請提供 Gemini API Key")
        res = analyze_upcoming_fixtures(parsed, save_as_pending=save_as_pending)
        res["engine"] = engine
        return res
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_safe_error_detail(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_safe_error_detail(exc))


@app.post("/api/patterns/analyze-fixtures")
def analyze_pattern_fixtures(req: AnalyzeFixturesRequest) -> Dict[str, Any]:
    return analyze_upcoming_fixtures(
        [f.model_dump() for f in req.fixtures],
        save_as_pending=req.save_as_pending,
    )


@app.post("/api/patterns/analyze-ocr-payload")
def analyze_pattern_ocr_payload(req: OcrPayloadRequest) -> Dict[str, Any]:
    raw = {
        "width": req.width,
        "height": req.height,
        "texts": [t.model_dump() for t in req.texts],
        "red_grid": req.red_grid,
        "green_grid": req.green_grid,
    }
    parsed = parse_hkjc_from_ocr_payload(
        raw=raw,
        filename=req.filename or "upcoming.jpg",
        expect_annotations=False,
    )
    res = analyze_upcoming_fixtures(parsed, save_as_pending=req.save_as_pending)
    res["engine"] = "browser_tesseract"
    return res


@app.post("/api/patterns/analyze-ocr-batch")
def analyze_pattern_ocr_batch(req: OcrBatchPayloadRequest) -> Dict[str, Any]:
    if not req.payloads:
        raise HTTPException(status_code=400, detail="請先揀選最少 1 張截圖")
    merged: List[Dict[str, Any]] = []
    per_image_counts: List[Dict[str, Any]] = []
    for p in req.payloads:
        raw = {
            "width": p.width,
            "height": p.height,
            "texts": [t.model_dump() for t in p.texts],
            "red_grid": p.red_grid,
            "green_grid": p.green_grid,
        }
        parsed = parse_hkjc_from_ocr_payload(
            raw=raw,
            filename=p.filename or "upcoming.jpg",
            expect_annotations=False,
        )
        added_here = 0
        for fx in parsed:
            dup_idx: Optional[int] = None
            for idx_m, prev_fx in enumerate(merged):
                if are_same_hkjc_match(prev_fx, fx):
                    dup_idx = idx_m
                    break
            if dup_idx is not None:
                prev_fx = merged[dup_idx]
                # Merge the cleaner / more complete copy across overlapping scroll screenshots
                prev_ko = str(prev_fx.get("kickoff_time") or "").strip()
                new_ko = str(fx.get("kickoff_time") or "").strip()
                if not prev_ko and new_ko:
                    prev_fx["kickoff_time"] = new_ko
                    prev_fx["match_date"] = fx["match_date"]
                elif prev_ko and prev_ko < "07:00" and str(fx.get("match_date") or "") > str(prev_fx.get("match_date") or ""):
                    prev_fx["match_date"] = fx["match_date"]
                if (not prev_fx.get("league") or prev_fx.get("league") == "未知聯賽") and fx.get("league") and fx.get("league") != "未知聯賽":
                    prev_fx["league"] = fx["league"]
                if is_corrupted_ocr_team(str(prev_fx.get("home_team") or "")) and not is_corrupted_ocr_team(str(fx.get("home_team") or "")):
                    prev_fx["home_team"] = fx["home_team"]
                if is_corrupted_ocr_team(str(prev_fx.get("away_team") or "")) and not is_corrupted_ocr_team(str(fx.get("away_team") or "")):
                    prev_fx["away_team"] = fx["away_team"]
                continue
            merged.append(fx)
            added_here += 1
        per_image_counts.append(
            {"filename": p.filename, "extracted": len(parsed), "unique_added": added_here}
        )
    res = analyze_upcoming_fixtures(merged, save_as_pending=req.save_as_pending)
    res["engine"] = "browser_tesseract_batch"
    res["images_processed"] = len(req.payloads)
    res["per_image_counts"] = per_image_counts
    return res


@app.post("/api/patterns/upload-ocr-payload")
def upload_pattern_ocr_payload(req: OcrPayloadRequest) -> Dict[str, Any]:
    raw = {
        "width": req.width,
        "height": req.height,
        "texts": [t.model_dump() for t in req.texts],
        "red_grid": req.red_grid,
        "green_grid": req.green_grid,
    }
    parsed = parse_hkjc_from_ocr_payload(
        raw=raw,
        filename=req.filename or "screenshot.jpg",
        expect_annotations=True,
    )
    stats = upsert_pattern_records(parsed)
    return {
        "filename": req.filename,
        "engine": "browser_tesseract",
        "matches_extracted": len(parsed),
        **stats,
        "records": parsed,
    }


@app.get("/api/patterns/export")
def export_patterns_csv() -> Response:
    csv_text = export_pattern_matrix_csv()
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=pitchquant_pattern_matrix.csv"},
    )


@app.get("/api/patterns/backup")
def download_full_backup() -> Response:
    import json as _json
    from datetime import datetime

    snap = export_full_backup_json()
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    content = _json.dumps(snap, ensure_ascii=False, indent=2).encode("utf-8")
    return Response(
        content=content,
        media_type="application/json; charset=utf-8",
        headers={"Content-Disposition": f"attachment; filename=pitchquant_backup_{ts}.json"},
    )


@app.post("/api/patterns/restore")
def restore_full_backup(req: PatternRestoreBackupRequest) -> Dict[str, Any]:
    try:
        return restore_full_backup_json(req.backup, mode=req.mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/patterns/scoreboard")
def get_patterns_scoreboard(
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    league: Optional[str] = None,
    source: Optional[str] = None,
    view_mode: str = "unified",
    exclude_away_fav: bool = False,
) -> Dict[str, Any]:
    return get_prediction_scoreboard(
        date_from=date_from,
        date_to=date_to,
        league=league,
        source=source,
        view_mode=view_mode,
        exclude_away_fav=exclude_away_fav,
    )


class ZhTeamFixRequest(BaseModel):
    wrong_name: str
    correct_name: str


class ZhTeamIgnoreRequest(BaseModel):
    team_name: str


@app.get("/api/patterns/cron-maintenance")
def patterns_cron_maintenance(request: Request) -> Dict[str, Any]:
    """Scheduled daily Vercel Cron endpoint (04:00 HKT) for automated duplicate & Chinese OCR cleanup."""
    cron_secret = os.getenv("CRON_SECRET", "").strip()
    if cron_secret:
        auth_hdr = request.headers.get("Authorization", "").strip()
        if auth_hdr != f"Bearer {cron_secret}" and not verify_session_token(extract_token_from_request(request)):
            raise HTTPException(status_code=401, detail="Unauthorized cron trigger")
    res = run_auto_maintenance(force=True, auto_fix=True, trigger="vercel_cron")
    return {
        "ok": True,
        "auto_cleaned_now": res["auto_cleaned_now"],
        "auto_fixed_count": res["auto_fixed_count"],
        "suspected_zh_count": res["suspected_zh_count"],
        "last_run_hk": res["last_run_hk"],
    }


@app.get("/api/patterns/health-check")
def patterns_health_check(auto_fix: bool = True) -> Dict[str, Any]:
    return run_auto_maintenance(force=False, auto_fix=auto_fix, interval_hours=12.0, trigger="app_open")


@app.post("/api/patterns/health-check/run")
def patterns_health_check_run() -> Dict[str, Any]:
    return run_auto_maintenance(force=True, auto_fix=True, trigger="manual_check")


@app.post("/api/patterns/zh-fix")
def patterns_zh_fix(req: ZhTeamFixRequest) -> Dict[str, Any]:
    try:
        return apply_user_zh_team_fix(req.wrong_name, req.correct_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patterns/zh-ignore")
def patterns_zh_ignore(req: ZhTeamIgnoreRequest) -> Dict[str, Any]:
    try:
        return ignore_zh_suspect_team(req.team_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/patterns/scoreboard/{log_id}")
def remove_pattern_scoreboard_item(log_id: int) -> Dict[str, int]:
    try:
        delete_prediction_log(log_id)
        return {"deleted": log_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


class LiveBetSlipOcrRequest(BaseModel):
    filename: str = "betslip.jpg"
    lines: List[str]
    title: Optional[str] = None
    owner: str = "Leo"


class LiveBetOwnerRequest(BaseModel):
    owner: str = "Leo"


@app.get("/api/live-bets")
def get_live_bets(owner: Optional[str] = None) -> Dict[str, Any]:
    return list_live_tickets_with_scores(owner=owner)


@app.post("/api/live-bets/from-ocr")
def add_live_bet_from_ocr(req: LiveBetSlipOcrRequest) -> Dict[str, Any]:
    try:
        return create_live_ticket_from_ocr(
            lines=req.lines,
            filename=req.filename,
            title=req.title,
            owner=req.owner,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.patch("/api/live-bets/{ticket_id}/owner")
def change_live_bet_owner(ticket_id: int, req: LiveBetOwnerRequest) -> Dict[str, Any]:
    try:
        return update_live_ticket_owner(ticket_id, req.owner)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/live-bets")
def clear_live_bets(owner: str = "Leo") -> Dict[str, Any]:
    deleted = clear_live_tickets_by_owner(owner)
    return {"owner": owner, "deleted_tickets": deleted}


@app.delete("/api/live-bets/{ticket_id}")
def remove_live_bet_ticket(ticket_id: int) -> Dict[str, int]:
    try:
        delete_live_ticket(ticket_id)
        return {"deleted": ticket_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/live-bets/legs/{leg_id}")
def remove_live_bet_leg(leg_id: int) -> Dict[str, int]:
    try:
        delete_live_leg(leg_id)
        return {"deleted": leg_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


# -------------------- Future-Day Odds Correlation Simulator --------------------


@app.get("/api/simulator/overview")
def simulator_overview() -> Dict[str, Any]:
    return get_simulator_overview()


@app.post("/api/simulator/create-manual")
def simulator_create_manual(req: SimCreateManualRequest) -> Dict[str, Any]:
    try:
        return create_simulation_batch(
            fixtures=[f.model_dump() for f in req.fixtures],
            title=req.title,
            target_date=req.target_date,
            notes=req.notes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/simulator/create-from-ocr")
def simulator_create_from_ocr(req: OcrPayloadRequest) -> Dict[str, Any]:
    raw = {
        "width": req.width,
        "height": req.height,
        "texts": [t.model_dump() for t in req.texts],
        "red_grid": req.red_grid,
        "green_grid": req.green_grid,
    }
    parsed = parse_hkjc_from_ocr_payload(
        raw=raw,
        filename=req.filename or "sim_upcoming.jpg",
        expect_annotations=False,
    )
    if not parsed:
        raise HTTPException(status_code=400, detail="未能喺截圖中識別到完整賽事（請確認截圖包含球隊及讓球賠率）")
    try:
        return create_simulation_batch(
            fixtures=parsed,
            title=req.title,
            target_date=req.target_date,
            source_image=req.filename,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/simulator/create-from-screenshot")
async def simulator_create_from_screenshot(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    target_date: Optional[str] = Form(None),
    gemini_api_key: Optional[str] = Form(None),
) -> Dict[str, Any]:
    img_bytes = await file.read()
    if not img_bytes:
        raise HTTPException(status_code=400, detail="圖片檔案為空")
    if len(img_bytes) > MAX_IMAGE_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="圖片檔案過大（上限 12 MB）")
    key = (gemini_api_key or os.getenv("GEMINI_API_KEY", "")).strip()
    try:
        if key:
            parsed = await parse_upcoming_screenshot_with_gemini(
                image_bytes=img_bytes,
                mime_type=file.content_type or "image/jpeg",
                filename=file.filename or "sim_upcoming.jpg",
                api_key=key,
            )
        elif is_local_ocr_available():
            parsed = parse_hkjc_screenshot_locally(
                image_bytes=img_bytes,
                filename=file.filename or "sim_upcoming.jpg",
                expect_annotations=False,
            )
        else:
            raise ValueError("請使用瀏覽器讀圖端點或提供 API Key")
        if not parsed:
            raise ValueError("未能喺截圖中識別到完整賽事")
        return create_simulation_batch(
            fixtures=parsed,
            title=title,
            target_date=target_date,
            source_image=file.filename,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=_safe_error_detail(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=_safe_error_detail(exc))


@app.patch("/api/simulator/picks/{pick_id}/verify")
def simulator_verify_pick(pick_id: int, req: SimVerifyPickRequest) -> Dict[str, Any]:
    try:
        return verify_simulation_pick(
            pick_id=pick_id,
            actual_result=req.actual_result,
            actual_code=req.actual_code,
            sync_to_patterns=req.sync_to_patterns,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.delete("/api/simulator/batches/{batch_id}")
def simulator_delete_batch(batch_id: int) -> Dict[str, int]:
    try:
        delete_simulation_batch(batch_id)
        return {"deleted": batch_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.delete("/api/simulator/picks/{pick_id}")
def simulator_delete_pick(pick_id: int) -> Dict[str, int]:
    try:
        delete_simulation_pick(pick_id)
        return {"deleted": pick_id}
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/simulator/historical-validation")
def simulator_historical_validation() -> Dict[str, Any]:
    return run_db_correlation_validation()


# -------------------- Static Frontend SPA (Production / Cloud) --------------------

if STATIC_DIR.exists() and (STATIC_DIR / "index.html").exists():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        candidate = (STATIC_DIR / full_path).resolve()
        try:
            candidate.relative_to(STATIC_DIR.resolve())
            if candidate.is_file():
                return FileResponse(str(candidate))
        except ValueError:
            pass
        return FileResponse(str(STATIC_DIR / "index.html"))

