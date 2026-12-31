"""FastAPI service for the Game Arena CLI's single-user local model gateway."""
import argparse
import asyncio
from collections import defaultdict
import json
from hmac import compare_digest
from pathlib import Path
import secrets
import time

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from pydantic import ValidationError

from app.gateway_auth import GatewayAuth, GatewayAuthError
from app.gateway_inference import ChatRequest, GatewayInferenceError, list_models, stream_chat

ASSETS = Path(__file__).with_name("gateway_web")
PORT = 8765
COOKIE = "arena_gateway_session"
MAX_BYTES = 2_000_000


def create_gateway(port: int, state_path: Path, routes: dict[str, str] | None = None) -> FastAPI:
    host = f"127.0.0.1:{port}"
    origin = f"http://{host}"
    auth = GatewayAuth(state_path, origin)
    browser_key, cli_key = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    cache = (None, 0.0, [])
    model_lock = asyncio.Lock()
    usage = defaultdict(lambda: {"requests": 0, "input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0})
    slots = asyncio.Semaphore(4)
    app = FastAPI(title="Game Arena Model Gateway", docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def loopback_only(request: Request, call_next):
        if request.headers.getlist("host") != [host]:
            return JSONResponse({"detail": "Use the gateway's 127.0.0.1 address."}, status_code=421)
        if request.headers.get("origin") not in (None, origin):
            return JSONResponse({"detail": "Cross-origin requests are disabled."}, status_code=403)
        response = await call_next(request)
        response.headers.update({
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; "
                                       "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        })
        return response

    @app.exception_handler(GatewayAuthError)
    async def auth_error(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=401)

    @app.exception_handler(GatewayInferenceError)
    async def inference_error(_request, error):
        return JSONResponse({"detail": str(error)}, status_code=error.status_code)

    def browser_request(request: Request):
        session = request.cookies.get(COOKIE, "")
        csrf = request.headers.get("x-gateway-csrf", "")
        if (request.headers.get("origin") != origin
                or not compare_digest(session.encode(), browser_key.encode())
                or not compare_digest(csrf.encode(), browser_key.encode())):
            raise HTTPException(403, "Open the Developer page on the local gateway.")

    def api_request(request: Request):
        authorization = request.headers.get("authorization", "")
        if not compare_digest(authorization.encode(), f"Bearer {cli_key}".encode()):
            raise HTTPException(401, "Use the OpenClaw key from the local Developer page.",
                                headers={"WWW-Authenticate": "Bearer"})

    async def available(token: str):
        nonlocal cache
        async with model_lock:
            cached_token, expires, models = cache
            if token != cached_token or time.monotonic() >= expires:
                models = await list_models(token)
                cache = token, time.monotonic() + 60, models
            choices = {model: model for model in models}
            choices.update({name: target for name, target in (routes or {}).items()
                            if target in choices and name not in choices})
            return choices

    def reset_session():
        nonlocal cache, cli_key
        cache = (None, 0.0, [])
        cli_key = secrets.token_urlsafe(32)
        usage.clear()

    @app.get("/")
    async def index():
        return FileResponse(ASSETS / "index.html")

    @app.get("/assets/{name}")
    async def asset(name: str):
        if name not in {"gateway.css", "gateway.js"}:
            raise HTTPException(404)
        return FileResponse(ASSETS / name)

    @app.get("/local/session")
    async def session():
        account = auth.account
        models, model_error = [], None
        if account:
            try:
                models = list(await available(await auth.access_token()))
            except (GatewayAuthError, GatewayInferenceError) as error:
                model_error = str(error)
        response = JSONResponse({
            "csrf": browser_key, "connected": bool(account), "account": account,
            "models": [{"id": model} for model in models], "base_url": f"{origin}/v1",
            "model_error": model_error, "usage": dict(usage),
        })
        response.set_cookie(COOKIE, browser_key, httponly=True, samesite="strict", path="/local")
        return response

    @app.post("/local/connect")
    async def connect(request: Request):
        browser_request(request)
        return {"url": await auth.begin()}

    @app.get("/auth/callback")
    async def callback(state: str = "", code: str = "", client_id: str | None = None, error: str | None = None):
        try:
            await auth.finish(state, code, client_id, error)
        except GatewayAuthError:
            return RedirectResponse("/?error=ChatGPT%20connection%20failed.%20Try%20again.", status_code=303)
        reset_session()
        return RedirectResponse("/", status_code=303)

    @app.post("/local/disconnect")
    async def disconnect(request: Request):
        browser_request(request)
        try:
            await auth.disconnect()
        finally:
            reset_session()
        return {"connected": False}

    @app.post("/local/key")
    async def key(request: Request):
        nonlocal cli_key
        browser_request(request)
        cli_key = secrets.token_urlsafe(32)
        return {"key": cli_key}

    @app.get("/v1/models")
    async def models(request: Request):
        api_request(request)
        ids = await available(await auth.access_token())
        return {"object": "list", "data": [
            {"id": model, "object": "model", "created": 0, "owned_by": "game-arena"} for model in ids
        ]}

    async def chat(request: Request):
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, "Request body is too large.")
            raw.extend(chunk)
        try:
            body = ChatRequest.model_validate_json(bytes(raw))
        except ValidationError:
            raise HTTPException(422, "Invalid Chat Completions request.") from None
        if not body.stream:
            raise HTTPException(400, "This gateway requires stream=true.")
        token = await auth.access_token()
        target = (await available(token)).get(body.model)
        if target is None:
            raise HTTPException(400, "Choose an available model from the gateway's model list.")
        counters = usage[body.model]

        def record(received):
            counters["requests"] += 1
            counters["input_tokens"] += received.get("prompt_tokens") or 0
            counters["output_tokens"] += received.get("completion_tokens") or 0
            counters["cached_input_tokens"] += (received.get("prompt_tokens_details") or {}).get("cached_tokens") or 0

        async def frames():
            async with slots:
                async for frame in stream_chat(token, target, body, on_usage=record):
                    yield frame

        return StreamingResponse(frames(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})

    @app.post("/local/chat")
    async def browser_chat(request: Request):
        browser_request(request)
        return await chat(request)

    @app.post("/v1/chat/completions")
    async def openclaw_chat(request: Request):
        api_request(request)
        return await chat(request)

    return app


def main():
    import uvicorn

    parser = argparse.ArgumentParser(prog="game-arena gateway", description=__doc__)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--routes", type=Path, help="JSON file mapping task aliases to available model IDs")
    args = parser.parse_args()
    if not 1024 <= args.port <= 65535:
        parser.error("Choose a port between 1024 and 65535.")
    routes = {}
    if args.routes:
        try:
            routes = json.loads(args.routes.read_text())
            if (not isinstance(routes, dict) or len(routes) > 50
                    or any(not name or not isinstance(model, str) or not model for name, model in routes.items())):
                raise ValueError
        except (OSError, ValueError):
            parser.error("Routes must be a JSON object with up to 50 nonempty alias and model pairs.")
    state = Path.home() / ".config" / "game-arena" / "chatgpt.json"
    print(f"Game Arena Developer · http://127.0.0.1:{args.port}/", flush=True)
    uvicorn.run(create_gateway(args.port, state, routes), host="127.0.0.1", port=args.port,
                access_log=False, proxy_headers=False)


if __name__ == "__main__":
    main()
