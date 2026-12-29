import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from time import monotonic

from fastapi import FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders
from starlette.middleware.gzip import GZipMiddleware

from app.static_assets import ArenaStaticFiles
from app.api_security import DEV_MODE, DEV_ORIGINS, permitted_write

from app.account import router as account_router
from app.auth import router as auth_router
from app.auth import user_from_authorization
from app.auth import session_cookie_token
from app.dev_ac_reload import router as dev_ac_reload_router
from app.dev_feedback import router as dev_feedback_router
from app.dev_test_suites import router as dev_test_suites_router
from app.dev_git_workflow import webhook_router as workflow_webhook_router
from app.review_knowledge import router as review_knowledge_router
from app.ci_queue import router as ci_queue_router
from app.game_control import require_game_available, router as game_control_router
from app.game_metrics import router as game_metrics_router
from app.feedback_mcp import router as feedback_mcp_router
from app.mcp_oauth import router as mcp_oauth_router
from app.presence import router as presence_router
from app.db import check_database_ready, get_connection, init_db
from app.schemas import (
    CricketLeaderboardEntry,
    CricketScoreCreate,
    GAME_SCORE_LIMITS,
    Game,
    LeaderboardEntry,
    ScoreCreate,
    ScoreOut,
    StatsOut,
    normalize_game,
)
from app.boost_prices import router as boost_prices_router
from app.ac_economy import router as ac_economy_router
from app.contributors import router as contributors_router
from app.boosts import router as boosts_router
from app.garage import router as garage_router
from app.wallet import router as wallet_router
from app import game_challenges  # noqa: F401 - registers per-game challenge routes
from app.version import router as version_router
from app.client_errors import router as client_errors_router
from app.retention_cron import router as retention_cron_router
from app.club import router as club_router
from app.hyper_puck_online import hub as hyper_puck_hub
from app.hyper_puck_online import router as hyper_puck_online_router
from tools import feedback_router

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
RATE_LIMIT = 20
RATE_WINDOW_SECONDS = 60
SERVICE_GATE_WAIT_SECONDS = 10
CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


def initialize_services() -> None:
    init_db()
    hyper_puck_hub.startup()


async def prepare_services(ready: asyncio.Event, stop: asyncio.Event) -> None:
    while not stop.is_set():
        try:
            await asyncio.to_thread(initialize_services)
        except Exception:
            logging.getLogger("uvicorn.error").error("Arena services unavailable, retrying in 10s")
            try:
                await asyncio.wait_for(stop.wait(), timeout=10)
            except asyncio.TimeoutError:
                continue
        else:
            ready.set()
            return


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    ready = application.state.services_ready = asyncio.Event()
    stop = asyncio.Event()
    task = asyncio.create_task(prepare_services(ready, stop))
    try:
        yield
    finally:
        # A running database thread cannot be cancelled. Finish it before hub shutdown.
        stop.set()
        await task
        if ready.is_set():
            hyper_puck_hub.shutdown()


class ServiceGate:
    """Serve the lobby during cold starts, without exposing partially initialized services."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        timed_catalog = (
            scope["type"] == "http" and scope.get("method") == "GET"
            and scope["path"] == "/api/games/status"
        )
        wait_ms = 0.0
        response_send = send
        if timed_catalog:
            # Same-origin browser Resource Timing can separate gate wait from
            # catalog query/network time; never include database or user details.
            async def send_timing(message):
                if message["type"] == "http.response.start":
                    MutableHeaders(scope=message).append("Server-Timing", f"arena-service-wait;dur={wait_ms:.1f}")
                await send(message)

            response_send = send_timing
        if scope["type"] in {"http", "websocket"}:
            path = scope["path"]
            public = scope.get("method") in {"GET", "HEAD"} and (
                path in {"/", "/index.html", "/favicon.ico", "/api/version"}
                or path in {"/ready", "/api/ready"}
                or path.startswith(("/assets/", "/_expo/"))
            )
            if not public:
                ready = scope["app"].state.services_ready
                if not ready.is_set():
                    started = monotonic() if timed_catalog else None
                    try:
                        await asyncio.wait_for(ready.wait(), timeout=SERVICE_GATE_WAIT_SECONDS)
                    except asyncio.TimeoutError:
                        if started is not None:
                            wait_ms = (monotonic() - started) * 1000
                        if scope["type"] == "websocket":
                            await send({"type": "websocket.close", "code": 1013})
                        else:
                            response = JSONResponse({"detail": "Services starting"}, status_code=503,
                                                    headers={"Retry-After": "2", "Cache-Control": "no-store"})
                            await response(scope, receive, response_send)
                        return
                    if started is not None:
                        wait_ms = (monotonic() - started) * 1000
        await self.app(scope, receive, response_send)


app = FastAPI(
    title="Game Arena API",
    description="Scores, leaderboard, and feedback for the Game Arena web, Android, and iOS games.",
    version="2.0.0",
    lifespan=lifespan,
    docs_url="/docs" if DEV_MODE else None,
    redoc_url=None,
    openapi_url="/openapi.json" if DEV_MODE else None,
)

app.add_middleware(ServiceGate)
app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,
    allow_methods=["GET", "POST", "PATCH"],
    allow_headers=["Content-Type", "Authorization", "X-Guest-Id", "X-Feedback-Session", "X-Cookie-Remember", "X-Expected-Account"],
    allow_credentials=True,
)

app.include_router(version_router)
app.include_router(client_errors_router)
app.include_router(retention_cron_router)
app.include_router(feedback_router)
app.include_router(mcp_oauth_router)
app.include_router(feedback_mcp_router)
app.include_router(dev_feedback_router)
app.include_router(dev_test_suites_router)
app.include_router(workflow_webhook_router)
app.include_router(review_knowledge_router)
app.include_router(ci_queue_router)
app.include_router(game_control_router)
app.include_router(game_metrics_router)
app.include_router(presence_router)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, error: RequestValidationError) -> Response:
    try:
        return await request_validation_exception_handler(request, error)
    except ValueError:
        # The standard body repeats the rejected input, and NaN, Infinity and unpaired
        # surrogates cannot be written as JSON. Send the same body without that input.
        detail = [{key: item[key] for key in ("type", "loc", "msg")} for item in error.errors()]
        return Response(json.dumps({"detail": detail}), status_code=422, media_type="application/json")


@app.middleware("http")
async def read_session_cookie(request: Request, call_next):
    # These never read cookies (bearer token or PKCE), and MCP clients call them cross-origin.
    cookieless = request.url.path in {"/mcp", "/oauth/register", "/oauth/token"}
    if request.method not in {"GET", "HEAD", "OPTIONS"} and not cookieless and not permitted_write(request):
        return JSONResponse({"detail": "Untrusted request origin"}, status_code=403)
    marker = session_cookie_token.set(request.cookies.get("mb_session"))
    try:
        return await call_next(request)
    finally:
        session_cookie_token.reset(marker)


app.include_router(auth_router)
app.include_router(account_router)
app.include_router(wallet_router)
app.include_router(boosts_router)
app.include_router(garage_router)
app.include_router(boost_prices_router)
app.include_router(dev_ac_reload_router)
app.include_router(ac_economy_router)
app.include_router(contributors_router)
app.include_router(hyper_puck_online_router)
app.include_router(club_router)


# Compress the JavaScript bundle, JSON, and other text responses. The web bundle is over 2 MB
# uncompressed, so this matters on hosts that do not compress for us.
app.add_middleware(GZipMiddleware, minimum_size=500)

HTML_NO_STORE = "no-store, no-cache, must-revalidate"
IMMUTABLE_ASSET = "public, max-age=31536000, immutable"
# Expo export puts content-hashed bundles and assets under these folders, so a URL never changes
# its contents and browsers can keep it for good.
HASHED_ASSET_PREFIXES = ("/_expo/static/", "/assets/")


def _is_hashed_asset(path: str) -> bool:
    return path.startswith(HASHED_ASSET_PREFIXES)


@app.middleware("http")
async def cache_hashed_assets(request: Request, call_next):
    """Let browsers reuse hashed static files without revalidating them on every refresh."""
    response = await call_next(request)
    if request.method in ("GET", "HEAD") and _is_hashed_asset(request.url.path):
        # A release-window miss can become a valid immutable asset moments later.
        if response.status_code >= 400:
            response.headers["Cache-Control"] = "no-store"
        elif response.status_code in (200, 304) and "cache-control" not in response.headers:
            response.headers["Cache-Control"] = IMMUTABLE_ASSET
    return response


def _is_html_entry(request: Request, response) -> bool:
    """True for the web app's HTML entry (/, /index.html, or any served .html page)."""
    path = request.url.path
    if path.startswith("/_expo/static/"):
        return False
    content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
    if content_type in ("text/html", "application/xhtml+xml"):
        return True
    # 304 Not Modified responses carry no content type; judge them by path.
    return path == "/" or path.endswith("/") or path.endswith(".html")


@app.middleware("http")
async def no_store_html_entry(request: Request, call_next):
    """Never let browsers reuse a cached index.html that points at an old hashed bundle."""
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Content-Security-Policy"] = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
    if request.url.path.startswith(("/api/auth/", "/api/me", "/api/account", "/api/wallet", "/api/feedback", "/api/dev/", "/api/github/workflow-webhook", "/api/presence/", "/api/version/upstream")):
        response.headers["Cache-Control"] = "private, no-store"
    if _is_html_entry(request, response):
        response.headers["Cache-Control"] = HTML_NO_STORE
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _enforce_rate_limit(request: Request) -> None:
    key = _client_key(request)
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(1, hashtext(%s))", (key,))
        connection.execute(
            "DELETE FROM score_posts WHERE posted_at < NOW() - (%s * INTERVAL '1 second')",
            (RATE_WINDOW_SECONDS,),
        )
        recent = connection.execute(
            """
            SELECT COUNT(*) AS count
            FROM score_posts
            WHERE client_key = %s
              AND posted_at >= NOW() - (%s * INTERVAL '1 second')
            """,
            (key, RATE_WINDOW_SECONDS),
        ).fetchone()
        if int(recent["count"]) >= RATE_LIMIT:
            connection.commit()
            raise HTTPException(status_code=429, detail="Too many score submissions. Try again shortly.")
        connection.execute("INSERT INTO score_posts (client_key) VALUES (%s)", (key,))
        connection.commit()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


def _readiness_response() -> JSONResponse:
    """Database readiness: 200 when Postgres answers a bounded SELECT 1, else a generic 503."""
    headers = {"Cache-Control": "no-store"}
    try:
        ready = check_database_ready()
    except Exception:  # noqa: BLE001 - never expose failure details to probes
        ready = False
    if ready:
        return JSONResponse({"status": "ready"}, headers=headers)
    return JSONResponse({"status": "unavailable"}, status_code=503, headers=headers)


@app.get("/ready")
def readiness() -> JSONResponse:
    return _readiness_response()


@app.get("/api/ready")
def api_readiness() -> JSONResponse:
    return _readiness_response()


def _player_for_score(authorization: str | None, fallback_name: str) -> tuple[str, int | None]:
    """Signed-in players are saved under their account name."""
    user = user_from_authorization(authorization)
    if user is None:
        return fallback_name, None
    return str(user["display_name"]), int(user["id"])


def _insert_score(
    *,
    player_name: str,
    score: int,
    platform: str,
    shots_made: int,
    shots_taken: int,
    user_id: int | None,
    game: str,
    overs: int | None = None,
    result: str | None = None,
) -> dict:
    with get_connection() as connection:
        require_game_available(connection, game)
        row = connection.execute(
            f"""
            INSERT INTO scores (player_name, score, platform, shots_made, shots_taken, user_id, game, overs, result)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id, player_name, score, platform, shots_made, shots_taken, game, overs, result,
                      {CREATED_AT} AS created_at
            """,
            (player_name, score, platform, shots_made, shots_taken, user_id, game, overs, result),
        ).fetchone()
        connection.commit()
    return dict(row)


def _leaderboard_rows(game: str, limit: int) -> list[dict]:
    # Rank each account's best attempt, independent of its display name. Legacy guest
    # scores have no stored account/guest ID, so use their exact saved name separately.
    # Keep all score rows for personal history and stats; limit only the ranked view.
    # Sort narrow keys, then fetch the displayed fields only for the winning rows.
    with get_connection() as connection:
        rows = connection.execute(
            f"""
            WITH ranked AS (
                SELECT id, score, created_at,
                       ROW_NUMBER() OVER (
                           PARTITION BY user_id, CASE WHEN user_id IS NULL THEN player_name END
                           ORDER BY score DESC, created_at ASC, id ASC
                       ) AS attempt_rank
                FROM scores
                WHERE game = %s
            ), top_attempts AS (
                SELECT id FROM ranked
                WHERE attempt_rank = 1
                ORDER BY score DESC, created_at ASC, id ASC
                LIMIT %s
            )
            SELECT s.player_name, s.score, s.platform, s.game, s.overs, s.result, {CREATED_AT} AS created_at
            FROM top_attempts JOIN scores s USING (id)
            ORDER BY s.score DESC, s.created_at ASC, s.id ASC
            """,
            (game, limit),
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/scores", response_model=ScoreOut, status_code=201)
def create_score(
    payload: ScoreCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> ScoreOut:
    _enforce_rate_limit(request)
    player_name, user_id = _player_for_score(authorization, payload.player_name)
    row = _insert_score(
        player_name=player_name,
        score=payload.score,
        platform=payload.platform,
        shots_made=payload.shots_made or 0,
        shots_taken=payload.shots_taken or 0,
        user_id=user_id,
        game=payload.game,
    )
    return ScoreOut(**row)


@app.get("/api/leaderboard", response_model=list[LeaderboardEntry])
def leaderboard(
    limit: int = Query(default=10, ge=1, le=50),
    game: str = Query(default="basketball"),
) -> list[LeaderboardEntry]:
    selected = _checked_game(game)
    return [
        LeaderboardEntry(rank=index, **{k: v for k, v in row.items() if k not in ("overs", "result")})
        for index, row in enumerate(_leaderboard_rows(selected, limit), start=1)
    ]


def _checked_game(game: str) -> str:
    selected = normalize_game(game)
    if selected not in GAME_SCORE_LIMITS:
        raise HTTPException(status_code=422, detail="Unknown game")
    return str(selected)


@app.post("/api/cricket/scores", response_model=ScoreOut, status_code=201)
def create_cricket_score(
    payload: CricketScoreCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> ScoreOut:
    _enforce_rate_limit(request)
    player_name, user_id = _player_for_score(authorization, payload.player_name)
    row = _insert_score(
        player_name=player_name,
        score=payload.score,
        platform=payload.platform,
        shots_made=0,
        shots_taken=0,
        user_id=user_id,
        game="cricket",
        overs=payload.overs,
        result=payload.result,
    )
    return ScoreOut(**row)


@app.get("/api/cricket/leaderboard", response_model=list[CricketLeaderboardEntry])
def cricket_leaderboard(limit: int = Query(default=10, ge=1, le=50)) -> list[CricketLeaderboardEntry]:
    return [CricketLeaderboardEntry(rank=index, **row) for index, row in enumerate(_leaderboard_rows("cricket", limit), start=1)]


@app.get("/api/stats", response_model=StatsOut)
def stats(game: str = Query(default="basketball")) -> StatsOut:
    selected = _checked_game(game)
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT
                COUNT(*) AS games_played,
                COALESCE(MAX(score), 0) AS best_score,
                COALESCE(AVG(score), 0) AS average_score
            FROM scores
            WHERE game = %s
            """,
            (selected,),
        ).fetchone()
    return StatsOut(
        games_played=row["games_played"],
        best_score=row["best_score"],
        average_score=round(float(row["average_score"]), 1),
    )


@app.get("/api/scores/{score_id}", response_model=ScoreOut)
def get_score(score_id: int) -> ScoreOut:
    with get_connection() as connection:
        row = connection.execute(
            f"""
            SELECT id, player_name, score, platform, shots_made, shots_taken, game, {CREATED_AT} AS created_at
            FROM scores
            WHERE id = %s
            """,
            (score_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Score not found")
    return ScoreOut(**row)


if WEB_DIR.exists():
    app.mount("/", ArenaStaticFiles(directory=WEB_DIR, html=True), name="web")
