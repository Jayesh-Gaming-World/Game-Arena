"""OpenID Connect credentials for the local Game Arena model gateway."""

from __future__ import annotations

import asyncio
import base64
from contextlib import contextmanager, suppress
from dataclasses import dataclass
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import tempfile
import time
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

import httpx
import jwt


ISSUER = "https://auth.openai.com"
AUTHORIZE = f"{ISSUER}/api/accounts/authorize"
TOKEN = f"{ISSUER}/api/accounts/oauth/token"
RESOURCE = "https://api.openai.com/v1"
DISCOVERY = f"{ISSUER}/.well-known/openid-configuration"
JWKS = f"{ISSUER}/.well-known/jwks.json"
DYNAMIC_CLIENT = "dynamic_agent_client"
PLAN_SCOPES = {"resource.invoke", "chatgpt.tokens.use.direct"}
REQUESTED_SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
MAX_STORE_BYTES = 1024 * 1024
ACCOUNT_ID = re.compile(r"oaiapp_[A-Za-z0-9_-]{1,250}")


class GatewayAuthError(Exception):
    """A sign-in or session error safe to show to the local developer."""


class _InvalidGrant(GatewayAuthError):
    pass


@dataclass(frozen=True)
class _SignIn:
    state: str
    nonce: str
    verifier: str
    expires_at: float
    client_id: str
    subject: str | None


def _open_private(path, flags):
    fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    details = os.fstat(fd)
    if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o077:
        os.close(fd)
        raise GatewayAuthError("Gateway credentials and their lock must be private files owned by this user.")
    return fd


class GatewayAuth:
    def __init__(self, path: Path, origin: str):
        if not re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}", origin) or int(origin.rsplit(":", 1)[1]) > 65535:
            raise ValueError("The gateway OAuth redirect requires an explicit 127.0.0.1 port.")
        self.path = path
        self.redirect_uri = origin + "/auth/callback"
        self._pending: _SignIn | None = None
        self._lock = asyncio.Lock()
        self._jwks = jwt.PyJWKClient(JWKS, timeout=5)

    def _read(self):
        try:
            fd = _open_private(self.path, os.O_RDONLY)
        except FileNotFoundError:
            return {"host_id": None, "selected": None, "accounts": {}}
        except OSError:
            raise GatewayAuthError("Could not read local gateway credentials.") from None
        try:
            with os.fdopen(fd, "rb") as source:
                raw = source.read(MAX_STORE_BYTES + 1)
            if len(raw) > MAX_STORE_BYTES:
                raise ValueError
            data = json.loads(raw)
            if not isinstance(data, dict) or not isinstance(data.get("accounts"), dict):
                raise ValueError
            for account_id, record in data["accounts"].items():
                if not ACCOUNT_ID.fullmatch(account_id) or not isinstance(record, dict):
                    raise ValueError
            return data
        except (ValueError, OSError):
            raise GatewayAuthError("Local gateway credentials could not be read.") from None

    def _save(self, data):
        temp = None
        try:
            raw = json.dumps(data).encode()
            if len(raw) > MAX_STORE_BYTES:
                raise ValueError
            with tempfile.NamedTemporaryFile(dir=self.path.parent, prefix=".credentials-", delete=False) as out:
                temp = Path(out.name)
                out.write(raw)
                out.flush()
                os.fsync(out.fileno())
            temp.replace(self.path)
        except (OSError, ValueError):
            raise GatewayAuthError("Could not save private gateway credentials.") from None
        finally:
            if temp:
                with suppress(OSError):
                    temp.unlink(missing_ok=True)

    @contextmanager
    def _exclusive_store(self):
        """Keep independently launched gateways from racing a rotating refresh token."""
        try:
            self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            directory = self.path.parent.stat()
            if directory.st_uid != os.getuid() or directory.st_mode & 0o022:
                raise GatewayAuthError("The gateway credential directory must be owned by this user and protected from writes by others.")
            fd = _open_private(self.path.with_suffix(".lock"), os.O_CREAT | os.O_RDWR)
        except OSError:
            raise GatewayAuthError("Could not lock local gateway credentials.") from None
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise GatewayAuthError("Another gateway is updating this account. Try again shortly.") from None
            yield self._read()
        finally:
            os.close(fd)

    @staticmethod
    def _has_plan(record):
        return bool(record.get("access_token")) and PLAN_SCOPES.issubset(record.get("scopes", []))

    @staticmethod
    def _label(client_id, record):
        return f"{record.get('email') or 'ChatGPT'} ({client_id[-8:]})"

    @property
    def account(self):
        data = self._read()
        selected = data.get("selected")
        record = data["accounts"].get(selected, {})
        return self._label(selected, record) if self._has_plan(record) else None

    @property
    def registrations(self):
        data = self._read()
        return [
            {"id": client_id, "label": self._label(client_id, record), "active": client_id == data.get("selected")}
            for client_id, record in data["accounts"].items()
        ]

    async def begin(self, account_id=None, *, new_account=False):
        async with self._lock:
            with self._exclusive_store() as data:
                if not data.get("host_id"):
                    data["host_id"] = f"urn:uuid:{uuid4()}"
                    self._save(data)
                selected = None if new_account else account_id or data.get("selected")
                record = data["accounts"].get(selected, {})
                if selected and not record:
                    raise GatewayAuthError("Select a saved ChatGPT account or add a new one.")

                verifier = secrets.token_urlsafe(64)
                challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
                self._pending = _SignIn(
                    secrets.token_urlsafe(32), secrets.token_urlsafe(32), verifier,
                    time.monotonic() + 600, selected or DYNAMIC_CLIENT, record.get("subject"),
                )
                request = {
                    "client_id": self._pending.client_id,
                    "ext_agent_host_id": data["host_id"],
                    "response_type": "code",
                    "redirect_uri": self.redirect_uri,
                    "scope": REQUESTED_SCOPES,
                    "resource": RESOURCE,
                    "state": self._pending.state,
                    "nonce": self._pending.nonce,
                    "code_challenge_method": "S256",
                    "code_challenge": challenge,
                }
                if not selected:
                    request["agent_name_hint"] = "Game Arena"
                elif record.get("id_token"):
                    request["id_token_hint"] = record["id_token"]
                elif record.get("email"):
                    request["login_hint"] = record["email"]
                if selected and record.get("consent_missing"):
                    request["prompt"] = "consent"
                return AUTHORIZE + "?" + urlencode(request)

    async def _exchange(self, request):
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False) as client:
                response = await client.post(TOKEN, data={**request, "resource": RESOURCE})
            result = response.json()
        except (httpx.HTTPError, ValueError):
            raise GatewayAuthError("Could not complete the ChatGPT token exchange. Try again shortly.") from None
        if not isinstance(result, dict):
            raise GatewayAuthError("OpenAI returned an invalid token response.")
        if response.status_code != 200:
            if result.get("error") == "invalid_grant":
                raise _InvalidGrant("ChatGPT sign-in expired or was revoked. Sign in again.")
            raise GatewayAuthError(f"OpenAI could not complete sign-in (HTTP {response.status_code}).")
        return result

    @staticmethod
    def _session(result, fallback_scopes=""):
        scope = result.get("scope", fallback_scopes)
        expires = result.get("expires_in")
        token_type = result.get("token_type")
        if (
            not isinstance(scope, str) or not isinstance(expires, int) or isinstance(expires, bool)
            or not 0 < expires <= 86400
            or not isinstance(result.get("access_token"), str) or not result["access_token"]
            or not isinstance(token_type, str) or token_type.lower() != "bearer"
        ):
            raise GatewayAuthError("OpenAI returned an invalid ChatGPT session.")
        scopes = scope.split()
        refresh = result.get("refresh_token")
        if PLAN_SCOPES.issubset(scopes) and (not isinstance(refresh, str) or not refresh):
            raise GatewayAuthError("ChatGPT did not return a renewable session. Sign in again.")
        return {
            "access_token": result["access_token"],
            "refresh_token": refresh if isinstance(refresh, str) else None,
            "expires_at": time.time() + expires,
            "scopes": scopes,
            "consent_missing": not PLAN_SCOPES.issubset(scopes),
        }

    async def _verify_identity(self, raw, client_id, expected_nonce):
        def verify():
            header = jwt.get_unverified_header(raw)
            if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str) or not header["kid"]:
                raise jwt.InvalidTokenError("Unsupported signing header")
            return jwt.decode(
                raw, self._jwks.get_signing_key_from_jwt(raw).key,
                algorithms=["RS256"], issuer=ISSUER, audience=client_id,
                options={"require": ["iss", "aud", "exp", "iat", "sub", "nonce"]}, leeway=5,
            )

        if not isinstance(raw, str) or not raw or len(raw) > 65536:
            raise GatewayAuthError("OpenAI did not return a valid identity token.")
        try:
            identity = await asyncio.to_thread(verify)
        except (jwt.PyJWTError, OSError, ValueError):
            raise GatewayAuthError("Could not verify the ChatGPT identity.") from None
        nonce = identity.get("nonce")
        audiences = identity["aud"]
        if (
            not identity["sub"].strip() or not isinstance(nonce, str)
            or not secrets.compare_digest(nonce.encode(), expected_nonce.encode())
            or ("azp" in identity or isinstance(audiences, list) and len(audiences) > 1)
            and identity.get("azp") != client_id
        ):
            raise GatewayAuthError("ChatGPT identity did not match the sign-in request.")
        return identity

    async def finish(self, state, code, client_id=None, error=None):
        async with self._lock:
            pending = self._pending
            if (
                not pending or time.monotonic() >= pending.expires_at
                or not isinstance(state, str) or not secrets.compare_digest(state.encode(), pending.state.encode())
            ):
                raise GatewayAuthError("This sign-in attempt is invalid or expired. Start ChatGPT sign-in again.")
            self._pending = None
            if error or not code:
                raise GatewayAuthError("ChatGPT sign-in was not completed.")
            if pending.client_id == DYNAMIC_CLIENT:
                if not client_id or not ACCOUNT_ID.fullmatch(client_id):
                    raise GatewayAuthError("OpenAI did not return a registered OAuth client.")
            elif client_id and client_id != pending.client_id:
                raise GatewayAuthError("ChatGPT returned a different client for this sign-in.")
            else:
                client_id = pending.client_id

            with self._exclusive_store() as data:
                result = await self._exchange({
                    "grant_type": "authorization_code",
                    "client_id": client_id,
                    "code": code,
                    "code_verifier": pending.verifier,
                    "redirect_uri": self.redirect_uri,
                })
                id_token = result.get("id_token")
                identity = await self._verify_identity(id_token, client_id, pending.nonce)
                existing = data["accounts"].get(client_id)
                if (pending.subject and pending.subject != identity["sub"]) or (
                    existing and existing.get("subject") != identity["sub"]
                ):
                    raise GatewayAuthError("ChatGPT signed in as a different account.")
                session = self._session(result)
                email = identity.get("email")
                data["accounts"][client_id] = {
                    "subject": identity["sub"], "email": email if isinstance(email, str) else None,
                    "id_token": id_token, **session,
                }
                data["selected"] = client_id
                self._save(data)
                if session["consent_missing"]:
                    raise GatewayAuthError("ChatGPT plan usage was not authorized. Reconnect and enable plan usage.")

    @staticmethod
    def _clear_session(record):
        for key in ("access_token", "refresh_token", "id_token", "expires_at", "scopes"):
            record.pop(key, None)

    async def access_token(self):
        async with self._lock:
            with self._exclusive_store() as data:
                selected = data.get("selected")
                record = data["accounts"].get(selected, {})
                if not self._has_plan(record):
                    raise GatewayAuthError("Connect an eligible ChatGPT account before sending prompts.")
                if time.time() < record.get("expires_at", 0) - 60:
                    return record["access_token"]
                try:
                    result = await self._exchange({
                        "grant_type": "refresh_token", "client_id": selected, "refresh_token": record["refresh_token"],
                    })
                except _InvalidGrant:
                    self._clear_session(record)
                    self._save(data)
                    raise
                session = self._session(result, " ".join(record["scopes"]))
                record.update(session)
                self._save(data)
                if session["consent_missing"]:
                    raise GatewayAuthError("ChatGPT plan permission was removed. Reconnect the account.")
                return record["access_token"]

    async def _revoke(self, client_id, refresh):
        async with httpx.AsyncClient(timeout=5, follow_redirects=False, trust_env=False) as client:
            for delay in (0, 0.25):
                if delay:
                    await asyncio.sleep(delay)
                try:
                    response = await client.get(DISCOVERY)
                    response.raise_for_status()
                    document = response.json()
                    target = urlsplit(document["revocation_endpoint"])
                    if (
                        document["issuer"] != ISSUER or target.scheme != "https"
                        or target.netloc != "auth.openai.com" or not target.path or target.fragment
                    ):
                        return False
                    response = await client.post(target.geturl(), data={
                        "token": refresh, "token_type_hint": "refresh_token", "client_id": client_id,
                    })
                    if response.status_code < 500:
                        return response.status_code == 200
                except (httpx.HTTPError, ValueError, KeyError, TypeError):
                    continue
        return False

    async def disconnect(self):
        async with self._lock:
            self._pending = None
            with self._exclusive_store() as data:
                selected = data.get("selected")
                record = data["accounts"].get(selected)
                if not record:
                    return
                refresh = record.get("refresh_token")
                try:
                    revoked = await self._revoke(selected, refresh) if refresh else True
                finally:
                    self._clear_session(record)
                    self._save(data)
                if not revoked:
                    raise GatewayAuthError("Signed out locally. Remote revocation could not be confirmed. Disconnect Game Arena in ChatGPT settings.")
