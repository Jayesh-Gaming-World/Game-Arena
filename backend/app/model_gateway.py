"""FastAPI service for the Game Arena CLI's single-user local model gateway."""
import argparse
import asyncio
from collections import Counter, defaultdict
from contextlib import aclosing, asynccontextmanager
import json
from hmac import compare_digest
from pathlib import Path
import secrets
import time

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from pydantic import BaseModel, Field, ValidationError
from starlette.datastructures import Headers

from app.gateway_auth import GatewayAuth, GatewayAuthError
from app.gateway_client_key import LocalGatewayKey
from app.gateway_inference import ChatRequest, GatewayInferenceError, _sse, list_models, stream_chat
from app.gateway_openclaw_access import OpenClawModelAccess
from app.gateway_openclaw_sync import OpenClawSync, OpenClawSyncError
from app.gateway_store import values
from app.gateway_router import Router, with_tools

ASSETS = Path(__file__).with_name("gateway_web")
PORT = 8765
COOKIE = "arena_gateway_session"
MAX_BYTES = 2_000_000
WS_AUTH_TIMEOUT = 10
DONE = "[DONE]"


class ModelSelection(BaseModel):
    models: list[str] = Field(max_length=512)


class SocketProtocolError(Exception):
    def __init__(self, code: int):
        self.code = code


async def socket_text(socket: WebSocket) -> str:
    message = await socket.receive()
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(message["code"])
    payload = message.get("text")
    if payload is None:
        raise SocketProtocolError(1003)
    if len(payload.encode()) > MAX_BYTES:
        raise SocketProtocolError(1009)
    return payload


def socket_command(payload: str, command: str) -> dict | None:
    try:
        message = json.loads(payload)
    except (ValueError, RecursionError):
        return None
    return message if isinstance(message, dict) and message.get("type") == command else None


def create_gateway(port: int, state_path: Path, routes: dict[str, str] | None = None, *,
                   openclaw_cli: Path | None = None) -> FastAPI:
    host = f"127.0.0.1:{port}"
    origin = f"http://{host}"
    auth = GatewayAuth(state_path, origin)
    openclaw_access = OpenClawModelAccess(state_path)
    openclaw_sync = OpenClawSync(openclaw_cli, f"{origin}/v1") if openclaw_cli is not None else None
    sync_lock = asyncio.Lock()
    browser_key = secrets.token_urlsafe(32)
    cli_key = LocalGatewayKey(state_path.with_suffix(".openclaw-key") if openclaw_sync is not None else None)
    cache = (None, 0.0, [])
    model_lock = asyncio.Lock()
    usage = defaultdict(lambda: {"requests": 0, "input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0})
    slots = asyncio.Semaphore(4)
    router = Router(state_path)

    @asynccontextmanager
    async def lifespan(_app):
        task = asyncio.create_task(router.store.serve(lambda job: router.scheduled(job, prepare_chat)))
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    app = FastAPI(lifespan=lifespan, title="Game Arena Model Gateway", docs_url=None, redoc_url=None, openapi_url=None)

    def valid_host(headers: Headers) -> bool:
        return headers.getlist("host") == [host]

    def valid_origin(headers: Headers) -> bool:
        return headers.getlist("origin") in ([], [origin])

    @app.middleware("http")
    async def loopback_only(request: Request, call_next):
        if not valid_host(request.headers):
            return JSONResponse({"detail": "Use the gateway's 127.0.0.1 address."}, status_code=421)
        if not valid_origin(request.headers):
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

    def legacy(authorization: str) -> bool:
        return authorization.isascii() and compare_digest(authorization, f"Bearer {cli_key.value}")

    def valid_bearer(authorization: str) -> bool:
        return legacy(authorization) or router.store.permissions(authorization) is not None

    def api_request(request: Request):
        if not valid_bearer(request.headers.get("authorization", "")):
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
            # Keep API provider namespaces separate from Web task aliases.
            return {k: v for k, v in choices.items() if not router.providers.reserved(k)}

    def reset_session():
        nonlocal cache
        cli_key.rotate()
        cache = (None, 0.0, [])
        usage.clear()
        router.store.session.clear()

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
            "openclaw_models": openclaw_access.available(models),
            "openclaw_sync_enabled": openclaw_sync is not None,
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
        async with sync_lock:
            reset_session()
        return RedirectResponse("/", status_code=303)

    @app.post("/local/disconnect")
    async def disconnect(request: Request):
        browser_request(request)
        try:
            await auth.disconnect()
        finally:
            async with sync_lock:
                reset_session()
        return {"connected": False}

    async def openclaw_selection(eligible):
        models = openclaw_access.available(eligible)
        result = {"models": models}
        if openclaw_sync is not None:
            try:
                await openclaw_sync.sync(models, cli_key.value)
            except OpenClawSyncError as error:
                result["sync"] = {"status": "failed", "message": str(error)}
            else:
                result["sync"] = {"status": "synced"}
        return result

    @app.post("/local/openclaw/models")
    async def select_openclaw_models(request: Request):
        browser_request(request)
        raw = await read_body(request, 32_000)
        try:
            selection = ModelSelection.model_validate_json(raw).models
        except ValidationError:
            raise HTTPException(422, "Send a list of OpenClaw model IDs.") from None
        if len(selection) != len(set(selection)):
            raise HTTPException(422, "Select each model only once.")
        eligible = await available(await auth.access_token())
        if any(model not in eligible for model in selection):
            raise HTTPException(422, "OpenClaw selections must be available gateway models.")
        async with sync_lock:
            try:
                openclaw_access.save(selection)
            except (OSError, ValueError):
                raise HTTPException(503, "Could not save the local OpenClaw selection.") from None
            return await openclaw_selection(eligible)

    @app.post("/local/openclaw/sync")
    async def retry_openclaw_sync(request: Request):
        browser_request(request)
        if openclaw_sync is None:
            raise HTTPException(409, "OpenClaw auto-sync is disabled for this gateway.")
        eligible = await available(await auth.access_token())
        async with sync_lock:
            return await openclaw_selection(eligible)

    @app.post("/local/key")
    async def key(request: Request):
        browser_request(request)
        eligible = await available(await auth.access_token())
        async with sync_lock:
            value = cli_key.rotate()
        return {"key": value, "models": openclaw_access.available(eligible)}

    async def model_list(allowed):
        profiles = router.models()
        if allowed and any(router.providers.reserved(m) and m not in profiles for m in allowed):
            await router.providers.online()
            profiles = router.models()
        ids = []
        if allowed is None or set(allowed) - profiles.keys():
            try:
                ids = list(await available(await auth.access_token()))
            except (GatewayAuthError, GatewayInferenceError):
                if allowed is None or not profiles.keys().intersection(allowed):
                    raise
        if allowed is None:
            return [m for m in ids if m not in profiles]
        return [m for m in allowed if m in profiles or m in ids]

    @app.get("/v1/models")
    async def models(request: Request):
        api_request(request)
        bearer = request.headers["authorization"]
        if legacy(bearer):
            ids = openclaw_access.available(await model_list(None))
        else:
            ids = await model_list(router.store.permissions(bearer))
        return {"object": "list", "data": [
            {"id": model, "object": "model", "created": 0, "owned_by": "game-arena"} for model in ids
        ]}

    def chat_body(raw: bytes | str) -> ChatRequest:
        try:
            return ChatRequest.model_validate_json(raw)
        except ValidationError:
            raise HTTPException(422, "Invalid Chat Completions request.") from None

    async def prepare_chat(body: ChatRequest, bearer=None, *, report=None):
        if not body.stream:
            raise HTTPException(400, "This gateway requires stream=true.")
        provider = router.models().get(body.model)
        if bearer is not None:
            if legacy(bearer):
                if provider:
                    raise HTTPException(403, "This gateway key only permits ChatGPT Web.")
                if body.model not in openclaw_access.selected():
                    raise HTTPException(403, "This model is not enabled in the OpenClaw section.")
            elif body.model not in (router.store.permissions(bearer) or []):
                raise HTTPException(403, "Model not enabled for this app.")
        if not provider and router.providers.reserved(body.model):
            await router.providers.online()
            provider = router.models().get(body.model)
            if not provider or (bearer is not None and legacy(bearer)):
                raise HTTPException(403, "Provider model unavailable.")
        if not provider:
            token = await auth.access_token()
            target = (await available(token)).get(body.model)
            if target is None:
                raise HTTPException(400, "Choose an available model from the gateway's model list.")

        def record(received):
            if not router.store.record(provider or "web", received):
                return
            counters = usage[body.model]
            if report is not None:
                report(provider or "web", received)
            counters["requests"] += 1
            counters["input_tokens"] += received.get("prompt_tokens") or 0
            counters["output_tokens"] += received.get("completion_tokens") or 0
            counters["cached_input_tokens"] += (received.get("prompt_tokens_details") or {}).get("cached_tokens") or 0

        async def frames():
            upstream = (router.providers.stream(provider, body, record) if provider else
                        stream_chat(token, target, body, on_usage=record))
            async with slots, aclosing(upstream) as stream:
                async for frame in stream:
                    yield frame

        return frames()

    async def read_body(request: Request, limit: int = MAX_BYTES) -> bytes:
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > limit:
                raise HTTPException(413, "Request body is too large.")
            raw.extend(chunk)
        return bytes(raw)

    async def chat(request: Request, bearer=None):
        raw = await read_body(request)
        body = chat_body(raw)
        local = json.loads(raw) if bearer is None else {}
        ids = local.get("tool_ids", [])
        if not isinstance(ids, list) or len(ids) > 16 or any(not isinstance(i, str) for i in ids):
            raise HTTPException(422, "Invalid tool selection.")
        # Keep the accounting scope inside this one HTTP request. Both agent and
        # MCP loops can consume the provider usage frames before the UI sees them.
        totals = defaultdict(Counter)
        changed = False

        def report(provider, received):
            nonlocal changed
            totals[provider].update(values(received))
            changed = True

        async def prepare(turn):
            return await prepare_chat(turn, bearer, report=report if bearer is None else None)

        async def metered(stream):
            nonlocal changed
            async with aclosing(stream):
                async for frame in stream:
                    if changed:
                        changed = False
                        yield _sse({"run_usage": totals})
                    yield frame

        if local.get("agent") is not None:
            frames = await router.agents.stream(body, ids, prepare, local["agent"])
        else:
            frames = await with_tools(body, ids, prepare, router.tools, False) if ids else await prepare(body)
        if bearer is None:
            frames = metered(frames)
        return StreamingResponse(frames, media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})

    @app.post("/local/chat")
    async def browser_chat(request: Request):
        browser_request(request)
        return await chat(request)

    @app.post("/v1/chat/completions")
    async def openclaw_chat(request: Request):
        api_request(request)
        return await chat(request, request.headers["authorization"])

    async def socket_reply(socket: WebSocket, payload: str, bearer: str):
        try:
            frames = await prepare_chat(chat_body(payload), bearer)
            try:
                async for frame in frames:
                    # The inference adapter emits one complete SSE data frame at a time.
                    data = frame.removeprefix("data: ").rstrip("\n")
                    if data != DONE:
                        await socket.send_text(data)
            finally:
                await frames.aclose()
        except (HTTPException, GatewayAuthError, GatewayInferenceError) as error:
            if isinstance(error, HTTPException):
                message, code = error.detail, f"http_{error.status_code}"
            elif isinstance(error, GatewayAuthError):
                message, code = str(error), "chatgpt_sign_in_required"
            else:
                message, code = str(error), error.code
            await socket.send_json({"error": {"message": message, "type": "gateway_error", "code": code}})

    async def socket_turn(socket: WebSocket, payload: str, bearer: str):
        reply = asyncio.create_task(socket_reply(socket, payload, bearer))
        incoming = asyncio.create_task(socket_text(socket))
        try:
            finished, _ = await asyncio.wait((reply, incoming), return_when=asyncio.FIRST_COMPLETED)
            if incoming in finished:
                command = socket_command(incoming.result(), "cancel")
                if command is None:
                    raise SocketProtocolError(1008)
            if reply in finished:
                reply.result()
        finally:
            for task in (reply, incoming):
                if not task.done():
                    task.cancel()
            await asyncio.gather(reply, incoming, return_exceptions=True)
        await socket.send_text(DONE)

    @app.websocket("/ws")
    async def websocket_chat(socket: WebSocket):
        if not valid_host(socket.headers) or not valid_origin(socket.headers):
            await socket.close(code=1008)
            return
        bearer = socket.headers.get("authorization")
        if bearer is not None and not valid_bearer(bearer):
            await socket.close(code=1008)
            return
        await socket.accept()
        try:
            if bearer is None:
                raw = await asyncio.wait_for(socket_text(socket), timeout=WS_AUTH_TIMEOUT)
                message = socket_command(raw, "auth")
                supplied = message.get("key") if message else None
                if not isinstance(supplied, str) or len(supplied) > 128:
                    raise SocketProtocolError(1008)
                bearer = f"Bearer {supplied}"
                if not valid_bearer(bearer):
                    raise SocketProtocolError(1008)
            await socket.send_json({"type": "ready"})
            while True:
                payload = await socket_text(socket)
                if not valid_bearer(bearer):
                    raise SocketProtocolError(1008)
                await socket_turn(socket, payload, bearer)
        except WebSocketDisconnect:
            return
        except TimeoutError:
            await socket.close(code=1008)
        except SocketProtocolError as error:
            await socket.close(code=error.code)

    router.install(app, origin, browser_request, read_body, model_list)
    return app


def main():
    import uvicorn

    parser = argparse.ArgumentParser(prog="game-arena gateway", description=__doc__)
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--routes", type=Path, help="JSON file mapping task aliases to available model IDs")
    parser.add_argument("--sync-openclaw", type=Path, metavar="CLI",
                        help="Sync saved selections with this local OpenClaw executable")
    args = parser.parse_args()
    if args.sync_openclaw is not None:
        if not args.sync_openclaw.is_absolute() or not args.sync_openclaw.is_file():
            parser.error("--sync-openclaw needs the absolute path to your local OpenClaw executable.")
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
    uvicorn.run(create_gateway(args.port, state, routes, openclaw_cli=args.sync_openclaw),
                host="127.0.0.1", port=args.port,
                access_log=False, proxy_headers=False, ws="websockets",
                ws_max_size=MAX_BYTES, ws_max_queue=16)


if __name__ == "__main__":
    main()
