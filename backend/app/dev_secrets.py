"""Developer-managed runtime configuration. Never serialize a credential."""
import asyncio
import base64
from contextvars import ContextVar
import hashlib
import os
import re
import secrets
from typing import Annotated
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Header, HTTPException, Path
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from app import auth, runtime_config as config
from app.db import get_connection


class SecretRoute(APIRoute):
    """FastAPI's default 422 response includes rejected inputs, including passwords."""
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def redacted(request):
            try:
                return await handle(request)
            except RequestValidationError:
                raise HTTPException(422, "Invalid setting name, value or version.") from None

        return redacted


router = APIRouter(prefix="/api/dev/secrets", route_class=SecretRoute)
NAME = r"^[A-Z][A-Z0-9_]{0,95}$"


def init_dev_secrets():
    with get_connection() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS dev_secret_values (
                environment TEXT NOT NULL, name TEXT NOT NULL, version BIGINT NOT NULL,
                sealed BYTEA NOT NULL, key_id BYTEA NOT NULL,
                PRIMARY KEY (environment, name)
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS dev_secret_history (
                environment TEXT NOT NULL, name TEXT NOT NULL, version BIGINT NOT NULL,
                actor TEXT NOT NULL, action TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (environment, name, version)
            )
        """)

        _import_environment(conn)


def _environment():
    # Hosted deployments must never inherit a developer's local namespace.
    if os.getenv("VERCEL") or os.getenv("VERCEL_ENV"):
        return "production" if os.getenv("VERCEL_ENV") == "production" else "preview"
    env = os.getenv("DEV_SECRETS_ENV", "local")
    if env not in {"local", "production", "preview"}:
        raise HTTPException(503, "Invalid configuration environment.")
    return env


def _key(name="DEV_SECRETS_MASTER_KEY"):
    try:
        raw = base64.b64decode(os.getenv(name, ""), altchars=b"-_", validate=True)
    except ValueError:
        return None
    return raw if len(raw) == 32 else None


def _active_key(rows):
    """Select from the external keys using the same snapshot as the encrypted rows."""
    primary = _key()
    if not primary or not rows:
        return primary
    ids = {bytes(row["key_id"]) for row in rows}
    for key in (primary, _key("DEV_SECRETS_NEXT_KEY")):
        if key and ids == {hashlib.sha256(key).digest()}:
            return key
    return None  # Mixed or unknown key IDs must never accept a write.


def _aad(env, name, version):
    return f"game-arena:v1:{env}:{name}:{version}".encode()


def _seal(key, data, aad):
    nonce = secrets.token_bytes(12)
    return nonce + AESGCM(key).encrypt(nonce, data, aad)


def _write(conn, env, key, name, data, version, actor, action):
    sealed = _seal(key, data, _aad(env, name, version))
    conn.execute("""
        INSERT INTO dev_secret_values(environment,name,version,sealed,key_id) VALUES (%s,%s,%s,%s,%s)
        ON CONFLICT (environment,name) DO UPDATE SET version=EXCLUDED.version,sealed=EXCLUDED.sealed
    """, (env, name, version, sealed, hashlib.sha256(key).digest()))
    conn.execute("""
        INSERT INTO dev_secret_history(environment,name,version,actor,action) VALUES (%s,%s,%s,%s,%s)
    """, (env, name, version, actor, action))


def _import_environment(conn):
    """Seed missing application settings only. Never replace a prior import or edit."""
    key = _key()
    if not key:
        return
    env = _environment()
    conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
    rows = conn.execute("SELECT name,key_id FROM dev_secret_values WHERE environment=%s", (env,)).fetchall()
    key = _active_key(rows)
    if not key:
        return  # The existing key must be restored before any write.
    for name in sorted(config.DYNAMIC - {row["name"] for row in rows}):
        value = os.getenv(name)
        if value and value.strip() and config.is_editable(name):
            _write(conn, env, key, name, value.encode(), 1, "system", "import")


def _decrypt(row, env, name, key):
    if key:
        blob = bytes(row["sealed"])
        try:
            return AESGCM(key).decrypt(blob[:12], blob[12:], _aad(env, name, row["version"])).decode()
        except (InvalidTag, ValueError):
            pass
    raise HTTPException(503, "Runtime configuration unavailable.")


_request_rows = ContextVar("runtime_setting_rows", default=None)


def _load_rows(env):
    with get_connection() as conn:
        rows = conn.execute("""
            SELECT name,sealed,version,key_id FROM dev_secret_values
            WHERE environment=%s AND name=ANY(%s)
        """, (env, sorted(config.DYNAMIC))).fetchall()
    return {r["name"]: r for r in rows}


class RuntimeSettings:
    """Read a consistent encrypted snapshot once for requests using multiple settings."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if (scope["type"] != "http" or not os.getenv("DEV_SECRETS_MASTER_KEY")
                or not scope["path"].startswith(("/mcp", "/oauth/", "/.well-known/", "/api/auth/",
                                                 "/api/feedback", "/api/dev/", "/api/cron/"))):
            return await self.app(scope, receive, send)
        rows = await asyncio.to_thread(_load_rows, _environment())
        token = _request_rows.set(rows)
        try:
            return await self.app(scope, receive, send)
        finally:
            _request_rows.reset(token)


def read_override(name):
    """Runtime lookup. Credentials stay on the server and out of process environment."""
    if not config.is_editable(name):
        return None
    if not os.getenv("DEV_SECRETS_MASTER_KEY"):
        if name == "DEV_MODE_EMAILS" and os.getenv(name):
            # The legacy environment list is a bootstrap source only until the first import.
            with get_connection() as conn:
                if conn.execute("SELECT 1 FROM dev_secret_values WHERE environment=%s AND name=%s",
                                (_environment(), name)).fetchone():
                    return ""
        return None
    env = _environment()
    snapshot = _request_rows.get()
    if snapshot is not None and name in config.DYNAMIC:
        row = snapshot.get(name)
        return _decrypt(row, env, name, _active_key([row])) if row else None
    with get_connection() as conn:
        row = conn.execute("""
            SELECT sealed,version,key_id FROM dev_secret_values WHERE environment=%s AND name=%s
        """, (env, name)).fetchone()
    return _decrypt(row, env, name, _active_key([row])) if row else None


def _validate(name, value):
    if name == "DEV_MODE_EMAILS" and value == "":
        return  # An explicit empty override revokes all managed access.
    if not value.strip() or "\x00" in value:
        raise HTTPException(422, "Provide a nonempty setting.")
    if name not in config.DYNAMIC:
        return
    email_list = name in {"DEV_MODE_EMAILS", "DEV_AC_RELOAD_EMAILS"}
    if email_list or name in {"FEEDBACK_MCP_READERS", "FEEDBACK_MCP_WRITERS", "CI_QUEUE_TEAM_LOGINS"}:
        pattern = (r"[^@,\s]+@[^@,\s]+" if email_list
                   else r"[A-Za-z0-9][A-Za-z0-9-]{0,38}")
        if not all(re.fullmatch(pattern, item.strip()) for item in value.split(",")):
            raise HTTPException(422, "Provide a comma-separated list of valid accounts.")
        return
    if not re.fullmatch(r"[!-~]+", value):
        raise HTTPException(422, "This setting requires a single value without whitespace.")
    if name == "RETENTION_CLOSED_REPORT_DAYS" and not re.fullmatch(r"[1-9][0-9]{0,5}", value):
        raise HTTPException(422, "Provide a positive whole number of days.")
    if name in {"FEEDBACK_MCP_TOKEN_SECRET", "FEEDBACK_READ_TOKEN"} and len(value) < 32:
        raise HTTPException(422, "Use at least 32 characters.")
    if name == "FEEDBACK_MCP_PUBLIC_ORIGIN":
        try:
            url = urlsplit(value)
            valid = (url.hostname and url.username is None and url.port != 0 and url.path in ("", "/")
                     and not url.query and not url.fragment and chr(92) not in value
                     and (url.scheme == "https" or
                          (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"})))
        except ValueError:
            valid = False
        if not valid:
            raise HTTPException(422, "Provide an HTTPS origin or a loopback HTTP origin.")


@router.get("/access")
def access(authorization: str | None = Header(default=None)):
    auth.require_developer(authorization)
    return {"allowed": True}


@router.get("")
def inventory(authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    with get_connection() as conn:
        master = auth.is_dev_user(conn, developer["id"], developer["provider"], master_only=True)
        env, key = _environment(), _key()
        rows = conn.execute("""
            SELECT v.name,v.version,v.key_id,v.sealed,h.action FROM dev_secret_values v
            LEFT JOIN dev_secret_history h USING (environment,name,version)
            WHERE v.environment=%s
        """, (env,)).fetchall()
        history = conn.execute("""
            SELECT name,action,actor,at FROM dev_secret_history
            WHERE environment=%s ORDER BY at DESC LIMIT 100
        """, (env,)).fetchall()
    stored = {r["name"]: r for r in rows if config.is_editable(r["name"])}
    key = _active_key(rows)
    writable = bool(key)
    entries = []
    for name in sorted(config.NAMES | stored.keys()):
        managed_list = name == "DEV_MODE_EMAILS"
        sensitive = config.is_sensitive(name) and not (managed_list and master and writable)
        row = stored.get(name)
        present = bool(os.getenv(name))
        source = "environment" if present else "unset"
        value = None if sensitive else os.getenv(name)
        if row:
            source = "imported" if row["action"] == "import" else "override"
            if not sensitive:
                value = _decrypt(row, env, name, key) if writable else None
        entries.append(dict(name=name, sensitive=sensitive, configured=bool(row or present),
                            editable=config.is_editable(name) and (not managed_list or master),
                            version=row["version"] if row else 0,
                            source=source, value=value))
    result = dict(environment=env, writable=writable, entries=entries, history=history)
    if master:
        result["rotation"] = _rotation(env, rows)
    return result


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=0, lt=2**63-1)
    value: SecretStr = Field(max_length=8192)


@router.put("/{name}")
def save(name: Annotated[str, Path(pattern=NAME)], edit: Edit, authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    actor = f"developer:{developer['id']}"
    with get_connection() as conn:
        env, key = _environment(), _key()
        if name == "DEV_MODE_EMAILS" and not auth.is_dev_user(
                conn, developer["id"], developer["provider"], master_only=True):
            raise HTTPException(403, "Master developer access required.")
        if not key:
            raise HTTPException(503, "Configure the external encryption key before editing.")
        if not config.is_editable(name):
            raise HTTPException(422, "This setting is managed outside Dev Secrets.")
        value = edit.value.get_secret_value()
        _validate(name, value)
        if name == "DEV_MODE_EMAILS":
            value = ",".join(sorted(auth.parse_emails(value)))
        try:
            data = value.encode()
        except UnicodeError:
            raise HTTPException(422, "Invalid setting value.") from None

        # Serialize first writes too. No mixed master keys or lost edits.
        conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
        keys = conn.execute("SELECT DISTINCT key_id FROM dev_secret_values WHERE environment=%s",
                            (env,)).fetchall()
        key = _active_key(keys)
        if not key:
            raise HTTPException(503, "The configured encryption key does not match this environment.")
        row = conn.execute("SELECT version FROM dev_secret_values WHERE environment=%s AND name=%s",
                           (env, name)).fetchone()
        if edit.version != (row["version"] if row else 0):
            raise HTTPException(409, "Setting changed. Refresh and try again.")
        version = edit.version + 1
        _write(conn, env, key, name, data, version, actor, "edit" if row or os.getenv(name) else "add")
    return {"name": name, "version": version}


def _rotation(env, rows):
    current = _active_key(rows)
    staged = _key("DEV_SECRETS_NEXT_KEY")
    token = None
    if not current:
        status = "blocked"
    elif not rows:
        status = "empty"
    elif not os.getenv("DEV_SECRETS_NEXT_KEY"):
        status = "needs_key"
    elif not staged or staged == _key():
        status = "blocked"
    elif current == staged:
        status = "complete"
    else:
        status = "ready"
        # Bind confirmation to this environment, staged key and exact inventory.
        digest = hashlib.sha256(env.encode() + hashlib.sha256(staged).digest())
        for row in sorted(rows, key=lambda r: r["name"]):
            digest.update(_aad(env, row["name"], row["version"]))
            digest.update(hashlib.sha256(row["sealed"]).digest())
        token = digest.hexdigest()
    return {"status": status, "token": token}


class Rotation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    token: str = Field(pattern=r"^[0-9a-f]{64}$")


@router.post("/rotate")
def rotate(request: Rotation, authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    env = _environment()
    with get_connection() as conn:
        if not auth.is_dev_user(conn, developer["id"], developer["provider"], master_only=True):
            raise HTTPException(403, "Master developer access required.")
        # Same lock as edits and startup import. Plain SELECTs can still read the old snapshot.
        conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
        rows = conn.execute("""
            SELECT name,version,sealed,key_id FROM dev_secret_values WHERE environment=%s
        """, (env,)).fetchall()
        expected = _rotation(env, rows)["token"]
        if not expected or not secrets.compare_digest(expected, request.token):
            raise HTTPException(409, "Rotation unavailable or settings changed. Refresh before retrying.")
        old, new = _key(), _key("DEV_SECRETS_NEXT_KEY")
        new_id = hashlib.sha256(new).digest()
        try:
            for row in rows:
                name = row["name"]
                data = _decrypt(row, env, name, old).encode()
                sealed = _seal(new, data, _aad(env, name, row["version"]))
                saved = conn.execute("""
                    UPDATE dev_secret_values SET sealed=%s,key_id=%s
                    WHERE environment=%s AND name=%s RETURNING sealed,version,key_id
                """, (sealed, new_id, env, name)).fetchone()
                if (not saved or saved["key_id"] != new_id or
                        not secrets.compare_digest(data, _decrypt(saved, env, name, new).encode())):
                    raise ValueError()
        except (HTTPException, ValueError):
            raise HTTPException(409, "Rotation verification failed. No values were changed.") from None
        conn.execute("""
            INSERT INTO dev_secret_history(environment,name,version,actor,action)
            SELECT %s,'DEV_SECRETS_MASTER_KEY',COALESCE(MAX(version),0)+1,%s,'rotate'
            FROM dev_secret_history WHERE environment=%s AND name='DEV_SECRETS_MASTER_KEY'
        """, (env, f"developer:{developer['id']}", env))
    return {"count": len(rows)}
