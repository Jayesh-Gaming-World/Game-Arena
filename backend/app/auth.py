import hashlib
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import httpx
import jwt
from contextlib import contextmanager
from contextvars import ContextVar
from collections.abc import Iterator

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from jwt import PyJWKClient
from pydantic import BaseModel, Field

from app import gamer_id as gamer_ids
from app.api_security import limit_login
from app.db import get_connection
from app.runtime_config import getenv
from app.schemas import clean_player_name

Provider = Literal["google", "facebook", "apple"]
SESSION_DAYS = 30
SESSION_COOKIE = "mb_session"
# The web app gets this instead of a token. The real session stays in the HttpOnly cookie.
WEB_SESSION_MARKER = "cookie-session"
IDENTITY_LOCK_NAMESPACE = 277
# Session token from the HttpOnly cookie on this request, used when no bearer token is sent.
session_cookie_token: ContextVar[str | None] = ContextVar("session_cookie_token", default=None)
APPLE_JWKS = PyJWKClient("https://appleid.apple.com/auth/keys")

router = APIRouter()


class ProviderConfig(BaseModel):
    enabled: bool
    client_id: str = ""


class AuthProviders(BaseModel):
    google: ProviderConfig
    facebook: ProviderConfig
    apple: ProviderConfig


class LoginRequest(BaseModel):
    provider: Provider
    id_token: str | None = None
    access_token: str | None = None


def progress_scope(user_id: int) -> str:
    # A stable queue partition, never used to authorize a request.
    return hashlib.sha256(f"progress:{user_id}".encode()).hexdigest()


class PlayerProfile(BaseModel):
    progress_scope: str
    display_name: str
    provider: Provider
    games_played: int
    best_score: int
    average_score: float
    # Shows the Developer tools. Every /api/dev route checks this again on the server.
    is_dev: bool = False
    can_reload_ac: bool = False
    # The chosen public name (also in display_name). None until the player picks one.
    gamer_id: str | None = None
    needs_gamer_id: bool = False
    gamer_id_changes_remaining: int = gamer_ids.MAX_CHANGES
    gamer_id_next_change_at: str | None = None


class LoginResponse(BaseModel):
    token: str
    player: PlayerProfile
    # True when this sign-in created the account (first time joining).
    new_account: bool = False
    # Guest AC moved into the account by this sign-in. Only ever non-zero for a brand-new account.
    guest_ac_transferred: int = 0


class NameUpdate(BaseModel):
    display_name: str = Field(min_length=1, max_length=24)


def _env(name: str) -> str:
    return getenv(name, "").strip()


def google_client_id() -> str:
    return _env("GOOGLE_CLIENT_ID")


def facebook_app_id() -> str:
    return _env("FACEBOOK_APP_ID")


def facebook_app_secret() -> str:
    return _env("FACEBOOK_APP_SECRET")


def apple_client_id() -> str:
    return _env("APPLE_CLIENT_ID")


def provider_config() -> AuthProviders:
    google_id = google_client_id()
    facebook_id = facebook_app_id()
    apple_id = apple_client_id()
    return AuthProviders(
        google=ProviderConfig(enabled=bool(google_id), client_id=google_id),
        facebook=ProviderConfig(
            enabled=bool(facebook_id and facebook_app_secret()),
            client_id=facebook_id,
        ),
        apple=ProviderConfig(enabled=bool(apple_id), client_id=apple_id),
    )


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


EMAIL_MAX_LENGTH = 254


def _normalize_email(value: Any) -> str | None:
    """Trim and lowercase an OAuth email, or None when it is missing or not email-shaped."""
    if not isinstance(value, str):
        return None
    email = value.strip().lower()
    if not email or len(email) > EMAIL_MAX_LENGTH or any(char.isspace() for char in email):
        return None
    local, separator, domain = email.partition("@")
    if not separator or not local or not domain or "@" in domain:
        return None
    return email


def _claim_is_true(value: Any) -> bool:
    """OIDC email_verified arrives as a bool or as the string "true" (Google tokeninfo)."""
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("true", "1")


def _safe_display_name(value: str | None) -> str:
    cleaned = "".join(char for char in (value or "") if char.isalnum() or char in " _-")
    cleaned = " ".join(cleaned.split())[:24]
    return cleaned or "Player"


NEUTRAL_NICKNAME_PREFIX = "Player-"
_NEUTRAL_NICKNAME_ATTEMPTS = 8


def _neutral_display_name() -> str:
    """A friendly public nickname that does not copy the provider profile name."""
    # 4 hex characters: Player-A1B2. Letters, numbers and '-' are valid display names.
    return f"{NEUTRAL_NICKNAME_PREFIX}{secrets.token_hex(2).upper()}"


def _unused_neutral_display_name(connection: Any) -> str:
    """Pick a neutral nickname, retrying a few times if that exact name is already used."""
    candidate = _neutral_display_name()
    for _ in range(_NEUTRAL_NICKNAME_ATTEMPTS):
        taken = connection.execute(
            "SELECT 1 FROM users WHERE display_name = %s OR LOWER(gamer_id) = LOWER(%s) LIMIT 1",
            (candidate, candidate),
        ).fetchone()
        if not taken:
            return candidate
        candidate = _neutral_display_name()
    return candidate


def verify_google(id_token: str) -> dict[str, Any]:
    client_id = google_client_id()
    if not client_id:
        raise HTTPException(status_code=503, detail="Google sign-in is not set up yet.")
    try:
        response = httpx.get(
            "https://oauth2.googleapis.com/tokeninfo",
            params={"id_token": id_token},
            timeout=10,
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as error:
        raise HTTPException(status_code=401, detail="Google sign-in could not be verified.") from error
    if payload.get("aud") != client_id or not payload.get("sub"):
        raise HTTPException(status_code=401, detail="Google sign-in could not be verified.")
    email = _normalize_email(payload.get("email"))
    return {
        "provider_user_id": str(payload["sub"]),
        "display_name": _safe_display_name(str(payload.get("name") or payload.get("given_name") or "")),
        "email": email,
        "email_verified": email is not None and _claim_is_true(payload.get("email_verified", "")),
    }


def verify_facebook(access_token: str) -> dict[str, Any]:
    app_id = facebook_app_id()
    secret = facebook_app_secret()
    if not app_id or not secret:
        raise HTTPException(status_code=503, detail="Facebook sign-in is not set up yet.")
    try:
        debug = httpx.get(
            "https://graph.facebook.com/debug_token",
            params={"input_token": access_token, "access_token": f"{app_id}|{secret}"},
            timeout=10,
        )
        debug.raise_for_status()
        debug_data = debug.json().get("data") or {}
        profile = httpx.get(
            "https://graph.facebook.com/me",
            params={"fields": "id,name,email", "access_token": access_token},
            timeout=10,
        )
        profile.raise_for_status()
        payload = profile.json()
    except (httpx.HTTPError, ValueError) as error:
        raise HTTPException(status_code=401, detail="Facebook sign-in could not be verified.") from error
    if not debug_data.get("is_valid") or str(debug_data.get("app_id")) != app_id or not payload.get("id"):
        raise HTTPException(status_code=401, detail="Facebook sign-in could not be verified.")
    return {
        "provider_user_id": str(payload["id"]),
        "display_name": _safe_display_name(str(payload.get("name") or "")),
        # Facebook lets the person decline the email permission, so this can be missing.
        "email": _normalize_email(payload.get("email")),
        # The Graph API has no email_verified claim, so a Facebook email is never marked verified.
        "email_verified": False,
    }


def verify_apple(id_token: str) -> dict[str, Any]:
    client_id = apple_client_id()
    if not client_id:
        raise HTTPException(status_code=503, detail="Apple sign-in is not set up yet.")
    try:
        signing_key = APPLE_JWKS.get_signing_key_from_jwt(id_token)
        payload = jwt.decode(
            id_token,
            signing_key.key,
            algorithms=["RS256"],
            audience=client_id,
            issuer="https://appleid.apple.com",
        )
    except jwt.PyJWTError as error:
        raise HTTPException(status_code=401, detail="Apple sign-in could not be verified.") from error
    if not payload.get("sub"):
        raise HTTPException(status_code=401, detail="Apple sign-in could not be verified.")
    email = _normalize_email(payload.get("email"))
    return {
        "provider_user_id": str(payload["sub"]),
        "display_name": _safe_display_name(str(payload.get("email") or "").split("@")[0]),
        "email": email,
        "email_verified": email is not None and _claim_is_true(payload.get("email_verified", "")),
    }


def parse_emails(value: str) -> frozenset[str]:
    return frozenset(item.strip().lower() for item in value.split(",") if item.strip())


def master_emails() -> frozenset[str]:
    return parse_emails(os.getenv("DEV_MASTER_EMAILS", ""))


def developer_emails() -> frozenset[str]:
    try:
        managed = parse_emails(_env("DEV_MODE_EMAILS"))
    except HTTPException as exc:
        if exc.status_code != 503:
            raise
        # Never restore a revoked legacy address if the stored list cannot be decrypted.
        managed = frozenset()
    return master_emails() | managed


def is_dev_user(connection: Any, user_id: int, provider: str, *, master_only: bool = False) -> bool:
    """Only verified Google identities qualify, including for external recovery access."""
    allowed = master_emails() if master_only else developer_emails()
    if not allowed or provider != "google":
        return False
    rows = connection.execute(
        """
        SELECT email
        FROM user_identities
        WHERE user_id = %s AND provider = 'google' AND email_verified IS TRUE
        """,
        (user_id,),
    ).fetchall()
    return any((row["email"] or "").strip().lower() in allowed for row in rows)


def ac_reload_emails() -> frozenset[str]:
    """Developer emails allowed to grant AC, from the comma-separated DEV_AC_RELOAD_EMAILS."""
    entries = (entry.strip().lower() for entry in _env("DEV_AC_RELOAD_EMAILS").split(","))
    return frozenset(entry for entry in entries if entry)


def ac_reload_email(connection: Any, user_id: int, provider: str) -> str | None:
    """The verified Google email on both developer lists, or None when this session may not grant AC."""
    allowed = developer_emails() & ac_reload_emails()
    if not allowed or provider != "google":
        return None
    rows = connection.execute(
        """
        SELECT email
        FROM user_identities
        WHERE user_id = %s AND provider = 'google' AND email_verified IS TRUE
        """,
        (user_id,),
    ).fetchall()
    emails = ((row["email"] or "").strip().lower() for row in rows)
    return next((email for email in emails if email in allowed), None)


def can_reload_ac(connection: Any, user_id: int, provider: str) -> bool:
    return ac_reload_email(connection, user_id, provider) is not None


def require_ac_reload_developer(authorization: str | None) -> dict[str, Any]:
    """The signed-in developer who may grant AC, with their email: 401 without a session, 403 otherwise."""
    user = require_developer(authorization)
    with get_connection() as connection:
        email = ac_reload_email(connection, int(user["id"]), str(user["provider"]))
    if email is None:
        raise HTTPException(status_code=403, detail="AC reload access required.")
    return {**user, "email": email}


def require_developer(authorization: str | None) -> dict[str, Any]:
    """The signed-in developer: 401 without a session, 403 for anyone else."""
    # Some Developer pages send the web marker as a bearer. It is not a credential, so read the
    # cookie instead. Any other bearer, even an invalid one, still takes priority over the cookie.
    if _token_from_authorization(authorization) == WEB_SESSION_MARKER:
        authorization = None
    user = user_from_authorization(authorization)
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in to use Developer mode.")
    with get_connection() as connection:
        allowed = is_dev_user(connection, int(user["id"]), str(user["provider"]))
    if not allowed:
        raise HTTPException(status_code=403, detail="Developer access required.")
    return user


def _profile_for_user(connection: Any, user_id: int, provider: str) -> PlayerProfile:
    user = connection.execute(
        "SELECT display_name FROM users WHERE id = %s",
        (user_id,),
    ).fetchone()
    stats = connection.execute(
        """
        SELECT
            COUNT(*) AS games_played,
            COALESCE(MAX(score), 0) AS best_score,
            COALESCE(AVG(score), 0) AS average_score
        FROM scores
        WHERE user_id = %s AND game = 'basketball'
        """,
        (user_id,),
    ).fetchone()
    chosen = connection.execute(
        "SELECT gamer_id, gamer_id_set_at FROM users WHERE id = %s", (user_id,)
    ).fetchone()
    quota = gamer_ids.change_quota(connection, user_id)
    return PlayerProfile(
        progress_scope=progress_scope(user_id),
        display_name=user["display_name"],
        provider=provider,  # type: ignore[arg-type]
        games_played=int(stats["games_played"]),
        best_score=int(stats["best_score"]),
        average_score=round(float(stats["average_score"]), 1),
        is_dev=is_dev_user(connection, user_id, provider),
        can_reload_ac=can_reload_ac(connection, user_id, provider),
        gamer_id=chosen["gamer_id"],
        needs_gamer_id=chosen["gamer_id_set_at"] is None,
        gamer_id_changes_remaining=quota["changes_remaining"],
        gamer_id_next_change_at=quota["next_available_at"],
    )


def _token_from_authorization(authorization: str | None) -> str:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return ""


def wants_remembered_cookie(cookie_remember: str | None) -> bool:
    """The web app sends X-Cookie-Remember: yes only after the person accepts cookies."""
    return (cookie_remember or "").strip().lower() == "yes"


def _request_is_https(request: Request) -> bool:
    """True when the browser reached the site over HTTPS, including behind a TLS-terminating proxy."""
    if request.url.scheme == "https":
        return True
    # Proxies may send a list such as "https,http"; the first value is the browser-facing scheme.
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if forwarded == "https":
        return True
    # Vercel serves every deployment over HTTPS and sets VERCEL=1 in the container.
    return bool(os.environ.get("VERCEL"))


def set_session_cookie(response: Response, request: Request, token: str, remember: bool = True) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        # Without consent the cookie lasts only for this browser session, so the sign-in is not kept for later visits.
        max_age=SESSION_DAYS * 24 * 60 * 60 if remember else None,
        httponly=True,
        samesite="lax",
        secure=_request_is_https(request),
        path="/",
    )


def _user_for_token(connection: Any, token: str) -> dict[str, Any] | None:
    return connection.execute(
        """
        SELECT users.id, users.display_name, sessions.provider,
               sessions.created_at AS session_created_at
        FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = %s
          AND sessions.expires_at > NOW()
        """,
        (_hash_token(token),),
    ).fetchone()


def user_from_authorization(authorization: str | None) -> dict[str, Any] | None:
    token = _token_from_authorization(authorization) or (session_cookie_token.get() or "")
    if not token:
        return None
    with get_connection() as connection:
        return _user_for_token(connection, token)


@contextmanager
def session_connection(
    authorization: str | None,
) -> Iterator[tuple[dict[str, Any] | None, Any | None]]:
    """Authenticate and let a following handler reuse this request's connection.

    Finish the read-only auth transaction before the handler starts its own
    transaction, preserving the existing auth/handler boundary. There is no
    pool, global connection or retry: every request opens and closes its own
    connection, and a missing token does not touch the database.
    """
    token = _token_from_authorization(authorization) or (session_cookie_token.get() or "")
    if not token:
        yield None, None
        return
    with get_connection() as connection:
        user = _user_for_token(connection, token)
        connection.commit()
        yield user, connection


def require_user(authorization: str | None) -> dict[str, Any]:
    user = user_from_authorization(authorization)
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in to restore your games.")
    return user


def _guest_id_for_transfer(value: str | None) -> str | None:
    """The guest ID sent with sign-in, or None when missing or malformed (sign-in still succeeds)."""
    from app.wallet import clean_guest_id  # imported lazily: wallet imports this module

    try:
        return clean_guest_id(value)
    except HTTPException:
        return None


def _find_identity(connection: Any, provider: Provider, provider_user_id: str) -> dict[str, Any] | None:
    return connection.execute(
        """
        SELECT users.id, users.display_name
        FROM user_identities
        JOIN users ON users.id = user_identities.user_id
        WHERE user_identities.provider = %s
          AND user_identities.provider_user_id = %s
        """,
        (provider, provider_user_id),
    ).fetchone()


def _lock_identity_creation(connection: Any, provider: Provider, provider_user_id: str) -> None:
    """Let one request at a time create this account. Postgres releases it with the transaction."""
    connection.execute(
        "SELECT pg_advisory_xact_lock(%s, hashtext(%s))",
        (IDENTITY_LOCK_NAMESPACE, f"{provider}:{provider_user_id}"),
    )


def _upsert_identity(
    provider: Provider,
    identity: dict[str, Any],
    guest_id: str | None = None,
) -> tuple[int, str, bool, int]:
    with get_connection() as connection:
        existing = _find_identity(connection, provider, identity["provider_user_id"])
        if existing is None:
            # A double tap or second tab may be creating this account right now.
            # Wait for it, then look again so only one request creates it.
            _lock_identity_creation(connection, provider, identity["provider_user_id"])
            existing = _find_identity(connection, provider, identity["provider_user_id"])
        email = identity.get("email")
        email_verified = bool(email) and bool(identity.get("email_verified"))
        # The provider profile name is private: it is only returned in the account export.
        oauth_name = str(identity.get("display_name") or "").strip()[:100]
        if oauth_name == "Player":  # The placeholder for a provider that sent no name.
            oauth_name = ""
        if existing:
            if oauth_name:
                connection.execute("UPDATE users SET oauth_name = %s WHERE id = %s", (oauth_name, existing["id"]))
                connection.commit()
            # Backfill or refresh the stored OAuth email. A later sign-in that omits the email
            # (for example Facebook permission declined) keeps the previously stored one.
            if email:
                connection.execute(
                    """
                    UPDATE user_identities
                    SET email = %s, email_verified = %s
                    WHERE provider = %s AND provider_user_id = %s
                    """,
                    (email, email_verified, provider, identity["provider_user_id"]),
                )
                connection.commit()
            # Returning player: the existing account keeps its own saved AC. Guest AC never
            # transfers into an account that already existed before this sign-in.
            return int(existing["id"]), str(existing["display_name"]), False, 0
        # Brand-new accounts get a neutral nickname so the provider's real name
        # is not published on leaderboards by default. The player can rename
        # themselves later in Settings. Returning sign-ins never reach this path.
        created = connection.execute(
            """
            INSERT INTO users (display_name, oauth_name)
            VALUES (%s, %s)
            RETURNING id, display_name
            """,
            (_unused_neutral_display_name(connection), oauth_name or None),
        ).fetchone()
        connection.execute(
            """
            INSERT INTO user_identities (user_id, provider, provider_user_id, email, email_verified)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (created["id"], provider, identity["provider_user_id"], email, email_verified),
        )
        # First-time sign-up: the guest AC earned on this device moves into the new account,
        # in the same transaction that creates it.
        from app.wallet import transfer_guest_ac_to_new_account  # imported lazily: wallet imports this module

        transferred = transfer_guest_ac_to_new_account(connection, int(created["id"]), guest_id)
        connection.commit()
        return int(created["id"]), str(created["display_name"]), True, transferred


def _create_session(user_id: int, provider: Provider) -> str:
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)
    with get_connection() as connection:
        connection.execute(
            """
            INSERT INTO sessions (token_hash, user_id, provider, expires_at)
            VALUES (%s, %s, %s, %s)
            """,
            (_hash_token(token), user_id, provider, expires),
        )
        connection.commit()
    return token


@router.get("/api/auth/providers", response_model=AuthProviders)
def auth_providers() -> AuthProviders:
    return provider_config()


@router.post("/api/auth/login", response_model=LoginResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    x_cookie_remember: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> LoginResponse:
    limit_login(request)
    if payload.provider == "google":
        if not payload.id_token:
            raise HTTPException(status_code=422, detail="Google sign-in needs an ID token.")
        identity = verify_google(payload.id_token)
    elif payload.provider == "facebook":
        if not payload.access_token:
            raise HTTPException(status_code=422, detail="Facebook sign-in needs an access token.")
        identity = verify_facebook(payload.access_token)
    else:
        if not payload.id_token:
            raise HTTPException(status_code=422, detail="Apple sign-in needs an ID token.")
        identity = verify_apple(payload.id_token)

    user_id, _display_name, new_account, guest_ac_transferred = _upsert_identity(
        payload.provider, identity, _guest_id_for_transfer(x_guest_id)
    )
    token = _create_session(user_id, payload.provider)
    with get_connection() as connection:
        profile = _profile_for_user(connection, user_id, payload.provider)
    if request.headers.get("origin") or request.headers.get("sec-fetch-mode"):
        set_session_cookie(response, request, token, remember=wants_remembered_cookie(x_cookie_remember))
        return LoginResponse(
            token=WEB_SESSION_MARKER,
            player=profile,
            new_account=new_account,
            guest_ac_transferred=guest_ac_transferred,
        )
    return LoginResponse(
        token=token,
        player=profile,
        new_account=new_account,
        guest_ac_transferred=guest_ac_transferred,
    )


@router.get("/api/me", response_model=PlayerProfile)
def me(authorization: str | None = Header(default=None)) -> PlayerProfile:
    with session_connection(authorization) as (user, connection):
        if user is None:
            raise HTTPException(status_code=401, detail="Sign in to restore your games.")
        return _profile_for_user(connection, int(user["id"]), str(user["provider"]))


def choose_gamer_id(user_id: int, value: str) -> JSONResponse | None:
    """Apply a Gamer ID choice. Returns the 429 reply once the monthly edits are used up."""
    value = value.strip()
    reason = gamer_ids.problem(value)
    if reason:
        raise HTTPException(status_code=422, detail=reason)
    with get_connection() as connection:
        try:
            gamer_ids.set_gamer_id(connection, user_id, value)
        except gamer_ids.GamerIdTaken as error:
            raise HTTPException(status_code=409, detail=gamer_ids.TAKEN_MESSAGE) from error
        except gamer_ids.ChangeLimitReached as error:
            return JSONResponse(
                status_code=429,
                content={
                    "detail": "You have used all 5 Gamer ID changes for the last 30 days.",
                    **error.quota,
                },
                headers={"Cache-Control": "private, no-store"},
            )
    return None


@router.post("/api/me/name", response_model=PlayerProfile)
def update_name(payload: NameUpdate, authorization: str | None = Header(default=None)):
    """Older clients rename here. After a Gamer ID is chosen, its rules and monthly limit apply."""
    user = require_user(authorization)
    with get_connection() as connection:
        chosen = connection.execute(
            "SELECT gamer_id_set_at FROM users WHERE id = %s", (user["id"],)
        ).fetchone()
    if chosen["gamer_id_set_at"] is not None:
        refused = choose_gamer_id(int(user["id"]), payload.display_name)
        if refused:
            return refused
    else:
        try:
            display_name = clean_player_name(payload.display_name)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        with get_connection() as connection:
            # A nickname may repeat or hold spaces, but never copy another player's Gamer ID.
            if connection.execute(
                "SELECT 1 FROM users WHERE id <> %s AND LOWER(gamer_id) = LOWER(%s)", (user["id"], display_name)
            ).fetchone():
                raise HTTPException(status_code=409, detail=gamer_ids.TAKEN_MESSAGE)
            connection.execute("UPDATE users SET display_name = %s WHERE id = %s", (display_name, user["id"]))
            connection.commit()
    with get_connection() as connection:
        return _profile_for_user(connection, int(user["id"]), str(user["provider"]))


@router.post("/api/auth/logout")
def logout(response: Response, authorization: str | None = Header(default=None)) -> dict[str, str]:
    tokens = {_token_from_authorization(authorization), session_cookie_token.get() or ""} - {""}
    if tokens:
        with get_connection() as connection:
            for token in tokens:
                connection.execute("DELETE FROM sessions WHERE token_hash = %s", (_hash_token(token),))
            connection.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"status": "signed_out"}


@router.post("/api/auth/cookie")
def remember_session_in_cookie(
    request: Request,
    response: Response,
    authorization: str | None = Header(default=None),
    x_cookie_remember: str | None = Header(default=None),
) -> dict[str, str]:
    """Move a session the web app saved earlier in browser storage into the HttpOnly cookie."""
    token = _token_from_authorization(authorization)
    if not token or user_from_authorization(f"Bearer {token}") is None:
        raise HTTPException(status_code=401, detail="That session is not valid.")
    set_session_cookie(response, request, token, remember=wants_remembered_cookie(x_cookie_remember))
    return {"status": "remembered"}


class CookieChoice(BaseModel):
    remember: bool


@router.post("/api/auth/cookie-choice")
def apply_cookie_choice(
    payload: CookieChoice,
    request: Request,
    response: Response,
) -> dict[str, str]:
    """Keep the current web sign-in for 30 days if cookies were accepted, or only for this browser session if not."""
    token = session_cookie_token.get() or ""
    if token and user_from_authorization(None) is not None:
        set_session_cookie(response, request, token, remember=payload.remember)
        return {"status": "remembered" if payload.remember else "visit_only"}
    return {"status": "no_session"}
