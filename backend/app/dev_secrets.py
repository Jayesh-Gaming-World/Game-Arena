"""Maintainer-managed runtime configuration. Never serialize a credential."""
import base64
import hashlib
import json
import os
import re
import secrets
from typing import Annotated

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


def _environment():
    # Hosted deployments must never inherit a developer's local namespace.
    if os.getenv("VERCEL") or os.getenv("VERCEL_ENV"):
        return "production" if os.getenv("VERCEL_ENV") == "production" else "preview"
    env = os.getenv("DEV_SECRETS_ENV", "local")
    if env not in {"local", "production", "preview"}:
        raise HTTPException(503, "Invalid configuration environment.")
    return env


def _key():
    try:
        raw = base64.b64decode(os.getenv("DEV_SECRETS_MASTER_KEY", ""), altchars=b"-_", validate=True)
    except ValueError:
        return None
    return raw if len(raw) == 32 else None


def _maintainer(conn, developer):
    """Require a verified Developer email and its active, pinned maintainer ID."""
    try:
        mapping = json.loads(os.getenv("DEV_SECRETS_MAINTAINER_IDS", "{}"))
    except ValueError:
        return None
    if not isinstance(mapping, dict) or not mapping or developer["provider"] != "google":
        return None
    emails = conn.execute("""
        SELECT lower(trim(email)) AS email FROM user_identities
        WHERE user_id=%s AND provider='google' AND email_verified IS TRUE FOR SHARE
    """, (developer["id"],)).fetchall()
    ids = [mapping[r["email"]] for r in emails
           if r["email"] in auth.developer_emails() and r["email"] in mapping]
    if len(ids) != 1 or not isinstance(ids[0], str) or not re.fullmatch("[1-9][0-9]{0,19}", ids[0]):
        return None
    owners = conn.execute("""
        SELECT github_login_lower FROM approved_contributors
        WHERE mcp_github_user_id=%s AND role='owner' AND status='active' FOR SHARE
    """, (ids[0],)).fetchall()
    return owners[0]["github_login_lower"] if len(owners) == 1 else None


def _authorize(conn, authorization):
    actor = _maintainer(conn, auth.require_developer(authorization))
    if not actor:
        raise HTTPException(403, "Active maintainer access required.")
    return actor


def _aad(env, name, version):
    return f"game-arena:v1:{env}:{name}:{version}".encode()


def read_override(name):
    """Runtime lookup. Credentials stay on the server and out of process environment."""
    if not os.getenv("DEV_SECRETS_MASTER_KEY") or not config.is_editable(name):
        return None
    env = _environment()
    with get_connection() as conn:
        row = conn.execute("""
            SELECT sealed,version FROM dev_secret_values WHERE environment=%s AND name=%s
        """, (env, name)).fetchone()
    if not row:
        return None
    key = _key()
    if key:
        blob = bytes(row["sealed"])
        try:
            return AESGCM(key).decrypt(blob[:12], blob[12:], _aad(env, name, row["version"])).decode()
        except (InvalidTag, ValueError):
            pass
    raise HTTPException(503, "Runtime configuration unavailable.")


@router.get("/access")
def access(authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    with get_connection() as conn:
        return {"allowed": bool(_maintainer(conn, developer))}


@router.get("")
def inventory(authorization: str | None = Header(default=None)):
    with get_connection() as conn:
        _authorize(conn, authorization)
        env, key = _environment(), _key()
        rows = conn.execute("""
            SELECT name,version,key_id FROM dev_secret_values WHERE environment=%s
        """, (env,)).fetchall()
        history = conn.execute("""
            SELECT name,action,actor,at FROM dev_secret_history
            WHERE environment=%s ORDER BY at DESC LIMIT 100
        """, (env,)).fetchall()
    versions = {row["name"]: row["version"] for row in rows}
    writable = bool(key and all(row["key_id"] == hashlib.sha256(key).digest() for row in rows))
    entries = []
    for name in sorted(config.NAMES | versions.keys()):
        sensitive = config.is_sensitive(name)
        version = versions.get(name, 0)
        present = bool(os.getenv(name))
        entries.append(dict(name=name, sensitive=sensitive, configured=bool(version or present),
                            editable=config.is_editable(name), version=version,
                            source="override" if version else "environment" if present else "unset",
                            value=None if sensitive or version else os.getenv(name)))
    return dict(environment=env, writable=writable, entries=entries, history=history)


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=0, lt=2**63-1)
    value: SecretStr = Field(min_length=1, max_length=8192)


@router.put("/{name}")
def save(name: Annotated[str, Path(pattern=NAME)], edit: Edit, authorization: str | None = Header(default=None)):
    with get_connection() as conn:
        actor = _authorize(conn, authorization)
        env, key = _environment(), _key()
        if not key:
            raise HTTPException(503, "Configure the external encryption key before editing.")
        if not config.is_editable(name):
            raise HTTPException(422, "This setting is managed outside Dev Secrets.")
        value = edit.value.get_secret_value()
        if (not value.strip() or "\x00" in value or
                (name in config.DYNAMIC and not re.fullmatch(r"[!-~]+", value))):
            raise HTTPException(422, "Provide a valid nonempty value without invalid control characters.")
        try:
            data = value.encode()
        except UnicodeError:
            raise HTTPException(422, "Invalid setting value.") from None

        # Serialize first writes too. No mixed master keys or lost edits.
        conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
        key_id = hashlib.sha256(key).digest()
        if conn.execute("SELECT 1 FROM dev_secret_values WHERE environment=%s AND key_id<>%s LIMIT 1",
                        (env, key_id)).fetchone():
            raise HTTPException(503, "The configured encryption key does not match this environment.")
        row = conn.execute("SELECT version FROM dev_secret_values WHERE environment=%s AND name=%s",
                           (env, name)).fetchone()
        if edit.version != (row["version"] if row else 0):
            raise HTTPException(409, "Setting changed. Refresh and try again.")
        version = edit.version + 1
        nonce = secrets.token_bytes(12)
        sealed = nonce + AESGCM(key).encrypt(nonce, data, _aad(env, name, version))
        conn.execute("""
            INSERT INTO dev_secret_values(environment,name,version,sealed,key_id) VALUES (%s,%s,%s,%s,%s)
            ON CONFLICT (environment,name) DO UPDATE SET version=EXCLUDED.version,sealed=EXCLUDED.sealed
        """, (env, name, version, sealed, key_id))
        conn.execute("""
            INSERT INTO dev_secret_history(environment,name,version,actor,action) VALUES (%s,%s,%s,%s,%s)
        """, (env, name, version, actor, "edit" if row or os.getenv(name) else "add"))
    return {"name": name, "version": version}
