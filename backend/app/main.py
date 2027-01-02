import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from time import monotonic

from fastapi import FastAPI, Request, Response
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
from app.auth import session_cookie_token
from app.dev_ac_reload import router as dev_ac_reload_router
from app.dev_control_routes import register_dev_control_routes
from app.dev_secrets import RuntimeSettings
from app.game_control import router as game_control_router
from app.game_metrics import router as game_metrics_router
from app.presence import router as presence_router
from app.db import check_database_ready, init_db
from app.score_routes import router as score_router
from app.boost_prices import router as boost_prices_router
from app.ac_economy import router as ac_economy_router
from app.contributors import router as contributors_router
from app.maintainer_apps import router as maintainer_apps_router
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

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
SERVICE_GATE_WAIT_SECONDS = 10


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

app.add_middleware(RuntimeSettings)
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
register_dev_control_routes(app)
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
app.include_router(maintainer_apps_router)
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


app.include_router(score_router)


if WEB_DIR.exists():
    app.mount("/", ArenaStaticFiles(directory=WEB_DIR, html=True), name="web")
