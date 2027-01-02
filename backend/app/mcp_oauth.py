"""OAuth 2.1 authorization server for the feedback MCP endpoint, with a GitHub username allowlist.

GitHub only proves who the person is. Arena issues its own short-lived access tokens and rotating
refresh tokens, and checks the current allowlist on every use, so removing a username takes effect
immediately. Everything that must survive a restart lives in Postgres. See docs/feedback-mcp.md.
"""
import base64
import hashlib
import hmac
import html
import ipaddress
import json
import logging
import re
import secrets
import socket
import time
from dataclasses import dataclass
from urllib.parse import parse_qs, unquote, urlencode, urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

from app.db import get_connection
from app.runtime_config import getenv

router = APIRouter()
log = logging.getLogger("uvicorn.error")

READ, WRITE, OFFLINE = "feedback:read", "feedback:write", "offline_access"
SCOPES = (READ, WRITE, OFFLINE)
ACCESS_TTL = 3600
REFRESH_TTL = 30 * 24 * 3600
STATE_TTL = 600
CODE_TTL = 300
BROWSER_COOKIE = "mcp_oauth_browser"
# Cursor's custom-scheme callback. Every other redirect must be HTTPS or loopback HTTP.
APP_REDIRECT_URIS = {"cursor://anysphere.cursor-mcp/oauth/callback"}
MAX_BODY = 16 * 1024
MAX_METADATA = 64 * 1024
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@dataclass(frozen=True)
class Identity:
    login: str
    user_id: str
    scopes: frozenset[str]
    actor: str | None = None
    actor_setup_required: bool = False
    shared_profiles: bool = False

    @property
    def role(self) -> str:
        return "writer" if WRITE in self.scopes else "reader"


class OAuthError(Exception):
    def __init__(self, error: str, description: str, status: int = 400):
        super().__init__(description)
        self.error, self.description, self.status = error, description, status

    def response(self) -> JSONResponse:
        return JSONResponse({"error": self.error, "error_description": self.description},
                            status_code=self.status, headers=NO_STORE)


# Configuration


def _env(name: str) -> str:
    return getenv(name, "").strip()


def _allowlist(name: str) -> set[str]:
    return {item.strip().lower() for item in _env(name).split(",") if item.strip()}


def configured() -> bool:
    return bool(
        _env("GITHUB_MCP_CLIENT_ID")
        and _env("GITHUB_MCP_CLIENT_SECRET")
        and len(_env("FEEDBACK_MCP_TOKEN_SECRET")) >= 32
        and (_allowlist("FEEDBACK_MCP_WRITERS") or _allowlist("FEEDBACK_MCP_READERS"))
    )


def allowed_scopes(login: str) -> frozenset[str]:
    """Scopes the username may hold right now. Empty means not allowed."""
    name = login.lower()
    if name in _allowlist("FEEDBACK_MCP_WRITERS"):
        return frozenset(SCOPES)
    if name in _allowlist("FEEDBACK_MCP_READERS"):
        return frozenset((READ, OFFLINE))
    return frozenset()


def public_origin(request: Request) -> str:
    fixed = _env("FEEDBACK_MCP_PUBLIC_ORIGIN").rstrip("/")
    if fixed:
        return fixed
    base = urlsplit(str(request.base_url))
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    host = request.headers.get("x-forwarded-host", "").split(",")[0].strip()
    if proto not in ("http", "https"):
        proto = base.scheme
    if not re.fullmatch(r"(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?", host):
        host = base.netloc
    return f"{proto}://{host}".rstrip("/")


def resource_url(origin: str) -> str:
    return origin + "/mcp"


# Storage


def init_mcp_oauth() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
                client_id TEXT PRIMARY KEY,
                client_name TEXT NOT NULL,
                redirect_uris TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS mcp_oauth_actors (
                client_id TEXT NOT NULL,
                github_id TEXT NOT NULL,
                actor TEXT NOT NULL,
                PRIMARY KEY (client_id, github_id)
            )
            """
        )
        # Both pending sign-ins (kind 'github') and pending approvals (kind 'consent').
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS mcp_oauth_states (
                state_hash TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                browser_hash TEXT NOT NULL,
                payload TEXT NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS mcp_oauth_codes (
                code_hash TEXT PRIMARY KEY,
                family_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                used BOOLEAN NOT NULL DEFAULT FALSE,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS mcp_oauth_refresh_tokens (
                token_hash TEXT PRIMARY KEY,
                family_id TEXT NOT NULL,
                client_id TEXT NOT NULL,
                github_login TEXT NOT NULL,
                github_id TEXT NOT NULL,
                scopes TEXT NOT NULL,
                resource TEXT NOT NULL,
                used BOOLEAN NOT NULL DEFAULT FALSE,
                revoked BOOLEAN NOT NULL DEFAULT FALSE,
                expires_at TIMESTAMPTZ NOT NULL
            )
            """
        )
        connection.execute("ALTER TABLE mcp_oauth_refresh_tokens ADD COLUMN IF NOT EXISTS actor TEXT")
        connection.execute("ALTER TABLE mcp_oauth_refresh_tokens ADD COLUMN IF NOT EXISTS "
                           "shared_profiles BOOLEAN NOT NULL DEFAULT FALSE")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_mcp_refresh_family ON mcp_oauth_refresh_tokens (family_id)"
        )
        connection.commit()


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _cleanup(connection) -> None:
    for table in ("mcp_oauth_states", "mcp_oauth_codes", "mcp_oauth_refresh_tokens"):
        connection.execute(f"DELETE FROM {table} WHERE expires_at <= NOW()")


def _limit(request: Request, bucket: str, maximum: int = 60) -> None:
    """Per-minute cap on unauthenticated endpoints that write rows or fetch URLs."""
    peer = request.client.host if request.client else "unknown"
    key = _hash(f"mcp-{bucket}:{peer}")
    with get_connection() as connection:
        connection.execute("DELETE FROM login_limits WHERE expires_at <= NOW()")
        row = connection.execute(
            """
            INSERT INTO login_limits (client_key, attempts, expires_at)
            VALUES (%s, 1, NOW() + INTERVAL '60 seconds')
            ON CONFLICT (client_key) DO UPDATE SET attempts = login_limits.attempts + 1
            WHERE login_limits.attempts < %s
            RETURNING attempts
            """,
            (key, maximum),
        ).fetchone()
    if row is None:
        raise OAuthError("temporarily_unavailable", "Too many requests. Try again shortly.", 429)


def _save_state(connection, kind: str, value: str, browser: str, payload: dict) -> None:
    connection.execute(
        "INSERT INTO mcp_oauth_states (state_hash, kind, browser_hash, payload, expires_at) "
        "VALUES (%s, %s, %s, %s, NOW() + (%s * INTERVAL '1 second'))",
        (_hash(value), kind, _hash(browser), json.dumps(payload), STATE_TTL),
    )


def _take_state(kind: str, value: str, browser: str) -> dict:
    """Consume a pending sign-in, only from the browser that started it."""
    with get_connection() as connection:
        row = connection.execute(
            "DELETE FROM mcp_oauth_states WHERE state_hash = %s AND kind = %s AND browser_hash = %s "
            "AND expires_at > NOW() RETURNING payload",
            (_hash(value), kind, _hash(browser)),
        ).fetchone()
    if not row:
        raise OAuthError("invalid_request", "This sign-in link is invalid or expired. Start again from your app.")
    return json.loads(row["payload"])


# Client registration (RFC 7591) and Client ID Metadata Documents


def _loopback(uri: str) -> bool:
    parts = urlsplit(uri)
    return parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1")


def valid_redirect_uri(uri: object) -> bool:
    if not isinstance(uri, str) or not uri or len(uri) > 2000:
        return False
    if any(ord(char) <= 32 or ord(char) > 126 or char == "\\" for char in uri):
        return False
    if uri in APP_REDIRECT_URIS:
        return True
    try:
        parts = urlsplit(uri)
        parts.port  # raises on a malformed port
    except ValueError:
        return False
    if parts.fragment or "@" in parts.netloc or not parts.hostname:
        return False
    return parts.scheme == "https" or _loopback(uri)


def _redirect_matches(uri: str, registered: list[str]) -> bool:
    if uri in registered:
        return True
    if not _loopback(uri):
        return False

    # Native apps pick a free port at sign-in time (RFC 8252 section 7.3).
    def portless(value: str) -> tuple:
        parts = urlsplit(value)
        return parts.scheme, parts.hostname, parts.path, parts.query

    return any(_loopback(item) and portless(item) == portless(uri) for item in registered)


def _public_address(host: str) -> str:
    try:
        found = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as error:
        raise OAuthError("invalid_client", "Client metadata host could not be resolved.") from error
    addresses = [ipaddress.ip_address(item[4][0].split("%")[0]) for item in found]
    if not addresses or any(not address.is_global or address.is_multicast for address in addresses):
        raise OAuthError("invalid_client", "Client metadata host is not a public address.")
    return str(addresses[0])


def fetch_client_metadata(client_id: str) -> dict:
    """Fetch a Client ID Metadata Document without letting it reach private networks."""
    try:
        parts = urlsplit(client_id)
        port = parts.port
    except ValueError as error:
        raise OAuthError("invalid_client", "Invalid client_id URL.") from error
    if (parts.scheme != "https" or not parts.hostname or "@" in parts.netloc or parts.fragment
            or port not in (None, 443) or parts.path in ("", "/") or len(client_id) > 2000):
        raise OAuthError("invalid_client", "Invalid client_id URL.")
    # Connect to the address that was checked, so a second DNS answer cannot redirect the request.
    address = _public_address(parts.hostname)
    netloc = f"[{address}]" if ":" in address else address
    url = urlunsplit(("https", netloc, parts.path, parts.query, ""))
    body = bytearray()
    deadline = time.monotonic() + 8
    try:
        with httpx.Client(timeout=4, follow_redirects=False, trust_env=False) as client:
            with client.stream("GET", url, headers={"Host": parts.hostname, "Accept": "application/json"},
                               extensions={"sni_hostname": parts.hostname}) as response:
                if response.status_code != 200:
                    raise OAuthError("invalid_client", "Client metadata could not be fetched.")
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_METADATA or time.monotonic() > deadline:
                        raise OAuthError("invalid_client", "Client metadata is too large or too slow.")
        document = json.loads(bytes(body))
    except (httpx.HTTPError, ValueError) as error:
        raise OAuthError("invalid_client", "Client metadata could not be read.") from error
    if not isinstance(document, dict) or document.get("client_id") != client_id:
        raise OAuthError("invalid_client", "Client metadata does not match client_id.")
    return document


def _client(client_id: str) -> tuple[str, list[str]]:
    if client_id.startswith("https://"):
        document = fetch_client_metadata(client_id)
        uris = document.get("redirect_uris")
        if not isinstance(uris, list):
            raise OAuthError("invalid_client", "Client metadata has no redirect_uris.")
        name = str(document.get("client_name") or urlsplit(client_id).hostname)[:100]
        return name, [uri for uri in uris if valid_redirect_uri(uri)]
    with get_connection() as connection:
        row = connection.execute(
            "SELECT client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = %s", (client_id,)
        ).fetchone()
    if not row:
        raise OAuthError("invalid_client", "Unknown client_id.")
    return row["client_name"], json.loads(row["redirect_uris"])


async def _read_body(request: Request) -> bytes:
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY:
            raise OAuthError("invalid_request", "Request body is too large.", 413)
    return bytes(body)


async def _parameters(request: Request) -> dict[str, str]:
    body = await _read_body(request)
    try:
        if request.headers.get("content-type", "").split(";")[0].strip().lower() == "application/json":
            data = json.loads(body or b"{}")
            if not isinstance(data, dict):
                raise ValueError("not an object")
            return {key: value for key, value in data.items() if isinstance(value, str)}
        parsed = parse_qs(body.decode(), keep_blank_values=True)
    except (ValueError, UnicodeDecodeError, RecursionError) as error:
        raise OAuthError("invalid_request", "Malformed request body.") from error
    if any(len(values) > 1 for values in parsed.values()):
        raise OAuthError("invalid_request", "Parameters must not repeat.")
    return {key: values[0] for key, values in parsed.items()}


def _require_configured() -> None:
    if not configured():
        raise OAuthError("temporarily_unavailable", "Feedback MCP sign-in is not configured.", 503)


# Discovery


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
def protected_resource(request: Request):
    origin = public_origin(request)
    return {
        "resource": resource_url(origin),
        "authorization_servers": [origin],
        "scopes_supported": list(SCOPES),
        "bearer_methods_supported": ["header"],
    }


@router.get("/.well-known/oauth-authorization-server")
def authorization_server(request: Request):
    origin = public_origin(request)
    return {
        "issuer": origin,
        "authorization_endpoint": origin + "/oauth/authorize",
        "token_endpoint": origin + "/oauth/token",
        "registration_endpoint": origin + "/oauth/register",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "scopes_supported": list(SCOPES),
        "client_id_metadata_document_supported": True,
        "authorization_response_iss_parameter_supported": True,
    }


def _register_client(request: Request, name: str, uris: list[str]) -> str:
    _limit(request, "register", 30)
    client_id = "mcp_" + secrets.token_urlsafe(24)
    with get_connection() as connection:
        connection.execute(
            "INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES (%s, %s, %s)",
            (client_id, name, json.dumps(uris)),
        )
    return client_id


@router.post("/oauth/register")
async def register(request: Request):
    try:
        await run_in_threadpool(_require_configured)
        body = await _read_body(request)
        try:
            data = json.loads(body)
        except (ValueError, RecursionError) as error:
            raise OAuthError("invalid_client_metadata", "Expected a JSON object.") from error
        uris = data.get("redirect_uris") if isinstance(data, dict) else None
        if not isinstance(uris, list) or not 1 <= len(uris) <= 10 or not all(map(valid_redirect_uri, uris)):
            raise OAuthError("invalid_redirect_uri", "redirect_uris must be HTTPS or loopback HTTP URLs.")
        name = " ".join(str(data.get("client_name") or "Unnamed app").split())[:100]
        client_id = await run_in_threadpool(_register_client, request, name, uris)
    except OAuthError as error:
        return error.response()
    return JSONResponse(
        {
            "client_id": client_id,
            "client_name": name,
            "redirect_uris": uris,
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        },
        status_code=201,
        headers=NO_STORE,
    )


# Authorization: client -> GitHub -> approval screen -> client


def _redirect_back(redirect_uri: str, origin: str, state: str, **values: str) -> RedirectResponse:
    query = dict(values, iss=origin)
    if state:
        query["state"] = state
    joiner = "&" if urlsplit(redirect_uri).query else "?"
    return RedirectResponse(redirect_uri + joiner + urlencode(query), status_code=302, headers=NO_STORE)


def _page(title: str, body: str, status: int = 200) -> HTMLResponse:
    return HTMLResponse(
        "<!doctype html><html lang='en'><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width, initial-scale=1'>"
        f"<title>{html.escape(title)}</title>"
        "<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}"
        "button{font:inherit;padding:.6rem 1.2rem;margin-right:.5rem}code{word-break:break-all}</style>"
        f"<h1>{html.escape(title)}</h1>{body}</html>",
        status_code=status,
        headers=NO_STORE,
    )


def _problem(error: OAuthError) -> HTMLResponse:
    return _page("Sign-in failed", f"<p>{html.escape(error.description)}</p>", error.status)


@router.get("/oauth/authorize")
def authorize(request: Request):
    try:
        _require_configured()
        _limit(request, "authorize")
        query = request.query_params
        if any(len(query.getlist(key)) > 1 for key in query):
            raise OAuthError("invalid_request", "Parameters must not repeat.")
        client_id = query.get("client_id", "")
        redirect_uri = query.get("redirect_uri", "")
        state = query.get("state", "")
        if not client_id or len(client_id) > 2000:
            raise OAuthError("invalid_request", "client_id is required.")
        client_name, registered = _client(client_id)
        # Never redirect to a URI that has not been matched against the client.
        if not valid_redirect_uri(redirect_uri) or not _redirect_matches(redirect_uri, registered):
            raise OAuthError("invalid_request", "redirect_uri is not registered for this client.")
    except OAuthError as error:
        return _problem(error)

    origin = public_origin(request)

    def refuse(error: str, description: str):
        return _redirect_back(redirect_uri, origin, state, error=error, error_description=description)

    if query.get("response_type") != "code":
        return refuse("unsupported_response_type", "Only response_type=code is supported.")
    challenge = query.get("code_challenge", "")
    if query.get("code_challenge_method") != "S256" or not re.fullmatch(r"[A-Za-z0-9_-]{43}", challenge):
        return refuse("invalid_request", "PKCE with S256 is required.")
    if not state or len(state) > 2000:
        return refuse("invalid_request", "state is required.")
    resource = query.get("resource", "")
    if resource and resource.rstrip("/") not in (origin, resource_url(origin)):
        return refuse("invalid_target", "Unknown resource.")
    requested = query.get("scope", "").split()
    if requested and not set(requested) & set(SCOPES):
        return refuse("invalid_scope", "No supported scope was requested.")

    browser = request.cookies.get(BROWSER_COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", browser):
        browser = secrets.token_urlsafe(32)
    github_state = secrets.token_urlsafe(32)
    with get_connection() as connection:
        _cleanup(connection)
        _save_state(connection, "github", github_state, browser, {
            "client_id": client_id,
            "client_name": client_name,
            "redirect_uri": redirect_uri,
            "state": state,
            "challenge": challenge,
            "scopes": requested,
            "resource": resource,
        })
    response = RedirectResponse(
        "https://github.com/login/oauth/authorize?" + urlencode({
            "client_id": _env("GITHUB_MCP_CLIENT_ID"),
            "redirect_uri": origin + "/oauth/github/callback",
            "scope": "read:user",
            "state": github_state,
        }),
        status_code=302,
        headers=NO_STORE,
    )
    response.set_cookie(BROWSER_COOKIE, browser, max_age=STATE_TTL, path="/oauth", httponly=True,
                        samesite="lax", secure=origin.startswith("https://"))
    return response


def github_identity(code: str, redirect_uri: str) -> tuple[str, str]:
    """Exchange the GitHub code and return the signed-in (login, numeric id)."""
    try:
        exchanged = httpx.post(
            "https://github.com/login/oauth/access_token",
            data={
                "client_id": _env("GITHUB_MCP_CLIENT_ID"),
                "client_secret": _env("GITHUB_MCP_CLIENT_SECRET"),
                "code": code,
                "redirect_uri": redirect_uri,
            },
            headers={"Accept": "application/json"},
            timeout=10,
        )
        exchanged.raise_for_status()
        token = exchanged.json().get("access_token")
        if not token:
            raise OAuthError("access_denied", "GitHub did not accept the sign-in.", 401)
        profile = httpx.get(
            "https://api.github.com/user",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                     "User-Agent": "game-arena-feedback"},
            timeout=10,
        )
        profile.raise_for_status()
        data = profile.json()
        return str(data["login"]), str(int(data["id"]))
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
        raise OAuthError("temporarily_unavailable", "GitHub sign-in is unavailable.", 502) from error


def _registered_actor(connection, client_id: str, user_id: str) -> str | None:
    row = connection.execute(
        "SELECT actor FROM mcp_oauth_actors WHERE client_id = %s AND github_id = %s",
        (client_id, user_id),
    ).fetchone()
    return row["actor"] if row else None


def _actor_choices(connection, client_name: str, user_id: str) -> list[str]:
    existing = connection.execute(
        "SELECT DISTINCT actor FROM agent_work_agents WHERE github_user_id = %s ORDER BY actor",
        (user_id,),
    ).fetchall()
    suggested = re.sub(r"[^a-z0-9]+", "-", client_name.lower()).strip("-")[:32].rstrip("-")
    choices = [row["actor"] for row in existing]
    if suggested:
        choices.append(suggested)
    return list(dict.fromkeys([*choices, "human"]))


def _consent_page(pending: dict, consent: str, *, actor_error: bool = False) -> HTMLResponse:
    target = urlsplit(pending["redirect_uri"])
    writer = WRITE in pending["scopes"]
    access = "read and change" if writer else "read"
    actor_fields = ""
    if writer and pending.get("actor"):
        actor_fields = f"<p>Registered actor <strong>{html.escape(pending['actor'])}</strong>.</p>"
    elif writer:
        actor_fields = (
            "<fieldset><legend>Confirm an actor for write access</legend>"
            + ("<p role='alert'>Choose an actor or continue with read access.</p>" if actor_error else "")
            + "".join(
                f"<label><input type='radio' name='actor' value='{html.escape(actor)}'> "
                f"{html.escape(actor)}</label><br>"
                for actor in pending["actor_choices"]
            )
            + "</fieldset>"
        )
    if writer:
        actor_fields += (
            "<p><label><input type='checkbox' name='shared_profiles' value='yes'> "
            "Allow this app to register and use multiple local agent profiles under my GitHub account. "
            "Only enable for a trusted gateway.</label></p>"
        )
    return _page(
        "Allow access to Arena feedback?",
        f"<p>Signed in to GitHub as <strong>{html.escape(pending['login'])}</strong>.</p>"
        f"<p><strong>{html.escape(pending['client_name'])}</strong> is asking to {access} "
        "private player feedback.</p>"
        f"<p>Access will be sent to <code>{html.escape(target.scheme + '://' + target.netloc)}</code>. "
        "Cancel if you did not just start this from that app.</p>"
        "<form method='post' action='/oauth/consent'>"
        f"<input type='hidden' name='consent' value='{consent}'>"
        f"{actor_fields}"
        "<button name='decision' value='allow'>Allow</button>"
        + ("<button name='decision' value='read'>Continue with read access</button>" if writer else "")
        + "<button name='decision' value='deny'>Cancel</button></form>",
        status=400 if actor_error else 200,
    )


@router.get("/oauth/github/callback")
def github_callback(request: Request):
    origin = public_origin(request)
    browser = request.cookies.get(BROWSER_COOKIE, "")
    try:
        _require_configured()
        pending = _take_state("github", request.query_params.get("state", ""), browser)
        code = request.query_params.get("code", "")
        if request.query_params.get("error") or not code:
            return _redirect_back(pending["redirect_uri"], origin, pending["state"], error="access_denied")
        login, user_id = github_identity(code, origin + "/oauth/github/callback")
        allowed = allowed_scopes(login)
        if not allowed:
            log.warning("Feedback MCP sign-in refused for GitHub user %s", login)
            raise OAuthError("access_denied", f"GitHub user {login} is not allowed to use Arena feedback.", 403)
    except OAuthError as error:
        return _problem(error)

    requested = set(pending["scopes"])
    granted = requested & allowed
    if not requested & {READ, WRITE}:
        granted |= allowed & {READ, WRITE}
    if not granted & {READ, WRITE}:
        return _redirect_back(pending["redirect_uri"], origin, pending["state"], error="invalid_scope")

    # GitHub skips its own screen for an app the user already authorized, and anyone can register a
    # client. Ask here, naming where the access goes, before any code is issued.
    consent = secrets.token_urlsafe(32)
    pending = dict(pending, login=login, user_id=user_id, scopes=sorted(granted))
    with get_connection() as connection:
        if WRITE in granted:
            pending["actor"] = _registered_actor(connection, pending["client_id"], user_id)
            if not pending["actor"]:
                pending["actor_choices"] = _actor_choices(connection, pending["client_name"], user_id)
        _save_state(connection, "consent", consent, browser, pending)
    return _consent_page(pending, consent)


@router.post("/oauth/consent")
async def consent(request: Request):
    try:
        await run_in_threadpool(_require_configured)
        form = await _parameters(request)
    except OAuthError as error:
        return _problem(error)
    return await run_in_threadpool(_decide_consent, request, form)


def _decide_consent(request: Request, form: dict[str, str]) -> Response:
    origin = public_origin(request)
    try:
        pending = _take_state("consent", form.get("consent", ""), request.cookies.get(BROWSER_COOKIE, ""))
    except OAuthError as error:
        return _problem(error)
    decision = form.get("decision")
    allowed = allowed_scopes(pending["login"])
    if decision not in ("allow", "read") or not allowed:
        return _redirect_back(pending["redirect_uri"], origin, pending["state"], error="access_denied")
    code = secrets.token_urlsafe(32)
    payload = {key: pending[key] for key in
               ("client_id", "redirect_uri", "challenge", "scopes", "resource", "login", "user_id")}
    granted = set(pending["scopes"]) & allowed
    if decision == "read" and WRITE in pending["scopes"]:
        granted = (granted - {WRITE}) | {READ}
    if not granted & {READ, WRITE}:
        return _redirect_back(pending["redirect_uri"], origin, pending["state"], error="invalid_scope")
    payload["scopes"] = sorted(granted)
    with get_connection() as connection:
        binding = (pending["client_id"], pending["user_id"])
        actor = _registered_actor(connection, *binding)
        if WRITE in granted:
            if actor is not None and actor not in (pending.get("actor"), form.get("actor")):
                retry = secrets.token_urlsafe(32)
                pending.update(scopes=sorted(granted), actor=actor)
                _save_state(connection, "consent", retry, request.cookies[BROWSER_COOKIE], pending)
                return _consent_page(pending, retry)
            if actor is None:
                choices = pending.get("actor_choices")
                if choices is None:
                    choices = _actor_choices(connection, pending["client_name"], pending["user_id"])
                selected = form.get("actor", "")
                if selected not in choices:
                    retry = secrets.token_urlsafe(32)
                    pending.update(scopes=sorted(granted), actor_choices=choices)
                    _save_state(connection, "consent", retry, request.cookies[BROWSER_COOKIE], pending)
                    return _consent_page(pending, retry, actor_error=True)
                connection.execute(
                    "INSERT INTO mcp_oauth_actors (client_id, github_id, actor) VALUES (%s, %s, %s) "
                    "ON CONFLICT (client_id, github_id) DO NOTHING",
                    (*binding, selected),
                )
                actor = _registered_actor(connection, *binding)
                if actor != selected:
                    return _problem(OAuthError("invalid_request", "The actor was just registered. Reconnect to continue."))
        payload["actor"] = actor
        payload["shared_profiles"] = WRITE in granted and form.get("shared_profiles") == "yes"
        connection.execute(
            "INSERT INTO mcp_oauth_codes (code_hash, family_id, payload, expires_at) "
            "VALUES (%s, %s, %s, NOW() + (%s * INTERVAL '1 second'))",
            (_hash(code), secrets.token_urlsafe(16), json.dumps(payload), CODE_TTL),
        )
    return _redirect_back(pending["redirect_uri"], origin, pending["state"], code=code)


# Tokens


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _sign(message: str) -> str:
    secret = _env("FEEDBACK_MCP_TOKEN_SECRET").encode()
    return _b64(hmac.new(secret, message.encode(), hashlib.sha256).digest())


def sign_access_token(claims: dict) -> str:
    head = _b64(json.dumps({"alg": "HS256", "typ": "at+jwt"}, separators=(",", ":")).encode())
    message = head + "." + _b64(json.dumps(claims, separators=(",", ":")).encode())
    return message + "." + _sign(message)


def verify_access_token(token: str, origin: str) -> Identity | None:
    """Signature, expiry, issuer, audience, revocation and the current allowlist."""
    if not configured() or not token.isascii() or len(token) > 4096:
        return None
    message, _, signature = token.rpartition(".")
    if not message or not hmac.compare_digest(signature, _sign(message)):
        return None
    try:
        encoded = message.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        if (claims["iss"] != origin or claims["aud"] != resource_url(origin)
                or claims["exp"] <= time.time()):
            return None
        login, user_id, family = claims["login"], claims["sub"], claims["fam"]
        allowed = allowed_scopes(login)
        scopes = frozenset(claims["scope"].split()) & allowed
        actor = claims.get("actor")
        needs_actor = not actor and WRITE in allowed and (WRITE in scopes or claims.get("actor_setup_required"))
        if needs_actor:
            scopes = (scopes - {WRITE}) | {READ}
    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
        return None
    if READ not in scopes and WRITE not in scopes:
        return None
    with get_connection() as connection:
        revoked = connection.execute(
            "SELECT 1 FROM mcp_oauth_refresh_tokens WHERE family_id = %s AND revoked LIMIT 1", (family,)
        ).fetchone()
    return None if revoked else Identity(login, user_id, scopes, actor, bool(needs_actor),
                                         claims.get("shared_profiles") is True)


def _revoke_family(connection, family: str) -> None:
    connection.execute("UPDATE mcp_oauth_refresh_tokens SET revoked = TRUE WHERE family_id = %s", (family,))


def _issue(connection, origin: str, *, family: str, client_id: str, login: str, user_id: str,
           granted: list[str], effective: list[str], actor: str | None = None,
           shared_profiles: bool = False) -> dict:
    now = int(time.time())
    refresh = secrets.token_urlsafe(48)
    needs_actor = WRITE in effective and actor is None
    if needs_actor:
        effective = sorted((set(effective) - {WRITE}) | {READ})
    # The stored scopes stay as consented; the access token carries what is allowed today.
    connection.execute(
        "INSERT INTO mcp_oauth_refresh_tokens "
        "(token_hash, family_id, client_id, github_login, github_id, scopes, resource, actor, shared_profiles, expires_at) "
        "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, NOW() + (%s * INTERVAL '1 second'))",
        (_hash(refresh), family, client_id, login, user_id, " ".join(granted), resource_url(origin),
         actor, shared_profiles, REFRESH_TTL),
    )
    access = sign_access_token({
        "iss": origin, "aud": resource_url(origin), "sub": user_id, "login": login,
        "client_id": client_id, "scope": " ".join(effective), "fam": family,
        "actor": actor, "actor_setup_required": needs_actor, "shared_profiles": shared_profiles,
        "iat": now, "exp": now + ACCESS_TTL, "jti": secrets.token_urlsafe(12),
    })
    return {"access_token": access, "token_type": "Bearer", "expires_in": ACCESS_TTL,
            "refresh_token": refresh, "scope": " ".join(effective)}


def _exchange_code(form: dict, client_id: str, origin: str) -> dict:
    code_hash = _hash(form.get("code", ""))
    with get_connection() as connection:
        _cleanup(connection)
        row = connection.execute(
            "UPDATE mcp_oauth_codes SET used = TRUE WHERE code_hash = %s AND NOT used "
            "AND expires_at > NOW() RETURNING family_id, payload",
            (code_hash,),
        ).fetchone()
        if not row:
            replay = connection.execute(
                "SELECT family_id FROM mcp_oauth_codes WHERE code_hash = %s AND used", (code_hash,)
            ).fetchone()
            if replay:
                _revoke_family(connection, replay["family_id"])
    # The block above has committed: a code is spent by its first use, successful or not.
    if not row:
        raise OAuthError("invalid_grant", "Authorization code is invalid, expired or already used.")
    bound = json.loads(row["payload"])
    verifier = form.get("code_verifier", "")
    if (bound["client_id"] != client_id or bound["redirect_uri"] != form.get("redirect_uri")
            or not re.fullmatch(r"[A-Za-z0-9._~-]{43,128}", verifier)
            or not hmac.compare_digest(_b64(hashlib.sha256(verifier.encode()).digest()), bound["challenge"])):
        raise OAuthError("invalid_grant", "Authorization code does not match this request.")
    resource = form.get("resource", "").rstrip("/")
    if resource and resource not in (origin, resource_url(origin)):
        raise OAuthError("invalid_target", "Unknown resource.")
    effective = sorted(set(bound["scopes"]) & allowed_scopes(bound["login"]))
    if READ not in effective and WRITE not in effective:
        raise OAuthError("invalid_grant", "This user no longer has access.")
    with get_connection() as connection:
        return _issue(connection, origin, family=row["family_id"], client_id=client_id,
                      login=bound["login"], user_id=bound["user_id"],
                      granted=bound["scopes"], effective=effective, actor=bound.get("actor"),
                      shared_profiles=bound.get("shared_profiles") is True)


def _refresh(form: dict, client_id: str, origin: str) -> dict:
    token_hash = _hash(form.get("refresh_token", ""))
    failure = OAuthError("invalid_grant", "Refresh token is invalid, expired or revoked.")
    result = None
    with get_connection() as connection:
        _cleanup(connection)
        row = connection.execute(
            "SELECT * FROM mcp_oauth_refresh_tokens WHERE token_hash = %s AND expires_at > NOW() FOR UPDATE",
            (token_hash,),
        ).fetchone()
        if row and row["client_id"] == client_id and not row["revoked"]:
            allowed = allowed_scopes(row["github_login"])
            effective = set(row["scopes"].split()) & allowed
            if "scope" in form and form["scope"].split():
                effective &= set(form["scope"].split())
            resource = form.get("resource", "").rstrip("/")
            if row["used"] or not allowed:
                # A replayed token means it leaked; a removed user loses the whole sign-in.
                _revoke_family(connection, row["family_id"])
            elif row["resource"] != resource_url(origin) or (
                    resource and resource not in (origin, resource_url(origin))):
                failure = OAuthError("invalid_target", "Unknown resource.")
            elif not effective & {READ, WRITE}:
                failure = OAuthError("invalid_scope", "No allowed scope was requested.")
            else:
                connection.execute(
                    "UPDATE mcp_oauth_refresh_tokens SET used = TRUE WHERE token_hash = %s", (token_hash,)
                )
                result = _issue(connection, origin, family=row["family_id"], client_id=client_id,
                                login=row["github_login"], user_id=row["github_id"],
                                granted=row["scopes"].split(), effective=sorted(effective),
                                actor=row["actor"], shared_profiles=row["shared_profiles"])
    if result is None:
        raise failure
    return result


def _token_grant(form: dict, client_id: str, origin: str) -> dict:
    grant = form.get("grant_type")
    if grant not in ("authorization_code", "refresh_token"):
        raise OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.")
    if not client_id:
        raise OAuthError("invalid_request", "client_id is required.")
    exchange = _exchange_code if grant == "authorization_code" else _refresh
    return exchange(form, client_id, origin)


@router.post("/oauth/token")
async def token(request: Request):
    try:
        await run_in_threadpool(_require_configured)
        form = await _parameters(request)
        client_id = form.get("client_id", "")
        scheme, _, value = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() == "basic":
            # Clients are public (PKCE); only the id is read from Basic authentication.
            try:
                basic = unquote(base64.b64decode(value, validate=True).decode().partition(":")[0])
            except (ValueError, UnicodeDecodeError) as error:
                raise OAuthError("invalid_client", "Malformed Basic authentication.", 401) from error
            if client_id and client_id != basic:
                raise OAuthError("invalid_request", "Conflicting client_id.")
            client_id = basic
        origin = await run_in_threadpool(public_origin, request)
        issued = await run_in_threadpool(_token_grant, form, client_id, origin)
    except OAuthError as error:
        return error.response()
    return JSONResponse(issued, headers=NO_STORE)
