"""Developer-managed runtime configuration. Never serialize a credential."""
import asyncio
import base64
from contextvars import ContextVar
import hashlib
import os
import re
import secrets
from typing import Annotated, Literal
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


EXTERNAL = frozenset({"DEV_SECRETS_MASTER_KEY", "CRON_SECRET"})
DEFAULT_NAMES = EXTERNAL | {
    "DEV_MODE_EMAILS", "DEV_AC_RELOAD_EMAILS", "GOOGLE_CLIENT_ID", "FACEBOOK_APP_ID",
    "MAINTAINER_APPS_CI_TOKEN", "GIT_WORKFLOW_WEBHOOK_SECRET", "FEEDBACK_MCP_PUBLIC_ORIGIN",
    "FEEDBACK_MCP_TOKEN_SECRET", "FEEDBACK_MCP_WRITERS", "FEEDBACK_READ_TOKEN",
    "FEEDBACK_REVIEW_TOKEN", "GITHUB_MCP_CLIENT_ID", "GITHUB_MCP_CLIENT_SECRET",
}


def _managed(name):
    return name not in EXTERNAL and config.is_editable(name)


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

        # All existing encrypted rows stay protected. "sealed" is the protected
        # value column. Disabled defaults must not be re-enabled on a cold start.
        if not conn.execute("""
            SELECT 1 FROM pg_attribute WHERE attrelid='dev_secret_values'::regclass
            AND attname='is_protected' AND NOT attisdropped
        """).fetchone():
            conn.execute("LOCK TABLE dev_secret_values IN ACCESS EXCLUSIVE MODE")
            if not conn.execute("""
                SELECT 1 FROM pg_attribute WHERE attrelid='dev_secret_values'::regclass
                AND attname='is_protected' AND NOT attisdropped
            """).fetchone():
                conn.execute("""
                    ALTER TABLE dev_secret_values
                    ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT FALSE,
                    ADD COLUMN is_protected BOOLEAN NOT NULL DEFAULT TRUE,
                    ADD COLUMN unprotected_value TEXT,
                    ALTER COLUMN sealed DROP NOT NULL, ALTER COLUMN key_id DROP NOT NULL,
                    ADD CONSTRAINT dev_secret_storage CHECK (
                        (sealed IS NULL) = (key_id IS NULL) AND
                        CASE WHEN is_protected THEN unprotected_value IS NULL ELSE sealed IS NULL END
                    )
                """)
                conn.execute("UPDATE dev_secret_values SET listed=TRUE WHERE name=ANY(%s)",
                             (sorted(DEFAULT_NAMES),))
        # Serialize seeding, imports and edits. A removed name must stay disabled.
        conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
        conn.execute("""
            INSERT INTO dev_secret_values(environment, name, version, listed)
            SELECT %s, unnest(%s::text[]), 0, TRUE ON CONFLICT DO NOTHING
        """, (_environment(), sorted(DEFAULT_NAMES)))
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
    ids = {bytes(row["key_id"]) for row in rows if row["key_id"] is not None}
    if not ids:
        return primary
    for key in (primary, _key("DEV_SECRETS_NEXT_KEY")):
        if key and ids == {hashlib.sha256(key).digest()}:
            return key
    return None  # Mixed or unknown key IDs must never accept a write.


def _aad(env, name, version):
    return f"game-arena:v1:{env}:{name}:{version}".encode()


def _seal(key, data, aad):
    nonce = secrets.token_bytes(12)
    return nonce + AESGCM(key).encrypt(nonce, data, aad)


def _write(conn, env, key, name, data, version, actor, action, protected=True):
    sealed = key_id = plain = None
    if protected:
        sealed = _seal(key, data, _aad(env, name, version))
        key_id = hashlib.sha256(key).digest()
    else:
        plain = data.decode()
    conn.execute("""
        UPDATE dev_secret_values SET version=%s, is_protected=%s, sealed=%s, key_id=%s, unprotected_value=%s
        WHERE environment=%s AND name=%s AND listed
    """, (version, protected, sealed, key_id, plain, env, name))
    conn.execute("""
        INSERT INTO dev_secret_history(environment,name,version,actor,action) VALUES (%s,%s,%s,%s,%s)
    """, (env, name, version, actor, action))


def _import_environment(conn, only=None):
    """Import listed application settings only. Custom names are manual only."""
    key = _key()
    if not key:
        return
    env = _environment()
    rows = conn.execute("""
        SELECT name, version, listed, key_id, is_protected, unprotected_value IS NOT NULL AS has_plain FROM dev_secret_values WHERE environment=%s
    """, (env,)).fetchall()
    key = _active_key(rows)
    if not key:
        return
    for row in rows:
        name = row["name"]
        if not row["listed"] or row["has_plain"] or row["key_id"] is not None or (only and only != name):
            continue
        if name not in config.DYNAMIC or not _managed(name):
            continue
        value = os.getenv(name)
        if value and value.strip():
            _write(conn, env, key, name, value.encode(), row["version"] + 1, "system", "import", row["is_protected"])


def _read_value(row, env, name, key):
    if not row["is_protected"]:
        return row["unprotected_value"]
    return _decrypt(row, env, name, key)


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
            SELECT name,sealed,version,key_id,is_protected,unprotected_value FROM dev_secret_values
            WHERE environment=%s AND (sealed IS NOT NULL OR unprotected_value IS NOT NULL) AND name=ANY(%s)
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
                if conn.execute("SELECT 1 FROM dev_secret_values WHERE environment=%s AND (sealed IS NOT NULL OR unprotected_value IS NOT NULL) AND name=%s",
                                (_environment(), name)).fetchone():
                    return ""
        return None
    env = _environment()
    snapshot = _request_rows.get()
    if snapshot is not None and name in config.DYNAMIC:
        row = snapshot.get(name)
        return _read_value(row, env, name, _active_key([row])) if row else None
    with get_connection() as conn:
        row = conn.execute("""
            SELECT sealed,version,key_id,is_protected,unprotected_value FROM dev_secret_values WHERE environment=%s AND (sealed IS NOT NULL OR unprotected_value IS NOT NULL) AND name=%s
        """, (env, name)).fetchone()
    return _read_value(row, env, name, _active_key([row])) if row else None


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
        env = _environment()
        rows = conn.execute("""
            SELECT v.name,v.version,v.key_id,v.sealed,v.listed,v.is_protected,v.unprotected_value,h.action FROM dev_secret_values v
            LEFT JOIN dev_secret_history h USING (environment,name,version)
            WHERE v.environment=%s
        """, (env,)).fetchall()
        listed = {r["name"]: r for r in rows if r["listed"] and (r["name"] in EXTERNAL or _managed(r["name"]))}
        history = conn.execute("""
            SELECT name,action,actor,at FROM dev_secret_history
            WHERE environment=%s AND name=ANY(%s) ORDER BY at DESC LIMIT 100
        """, (env, sorted(listed))).fetchall()
    key = _active_key(rows)
    writable = bool(key)
    entries = []
    for name, row in sorted(listed.items()):
        managed_list = name == "DEV_MODE_EMAILS"
        protected = row["is_protected"]
        sensitive = protected and config.is_sensitive(name) and not (managed_list and master and writable)
        present = name in config.NAMES and bool(os.getenv(name))
        source = "environment" if present else "unset"
        value = None if sensitive else os.getenv(name)
        if (row["sealed"] is not None or row["unprotected_value"] is not None) and _managed(name):
            present = True
            source = "imported" if row["action"] == "import" else "override"
            if not sensitive:
                value = _read_value(row, env, name, key) if writable else None
        entries.append(dict(name=name, sensitive=sensitive, configured=present,
                            is_protected=protected, editable=_managed(name) and (not protected or master),
                            can_change_protection=master and _managed(name) and not _must_protect(name),
                            removable=master and _managed(name), version=row["version"],
                            source=source, value=value))
    result = dict(environment=env, writable=writable, can_manage=True, master=master, entries=entries, history=history)
    if master:
        result["rotation"] = _rotation(env, [r for r in rows if r["sealed"] is not None])
    return result


def _lock_settings(conn, env):
    if not _key():
        raise HTTPException(503, "Configure the external encryption key before editing.")
    conn.execute("LOCK TABLE dev_secret_values IN SHARE ROW EXCLUSIVE MODE")
    rows = conn.execute("SELECT DISTINCT key_id FROM dev_secret_values WHERE environment=%s AND key_id IS NOT NULL",
                        (env,)).fetchall()
    key = _active_key(rows)
    if not key:
        raise HTTPException(503, "The configured encryption key does not match this environment.")
    return key


def _must_protect(name):
    # Credential and permission settings cannot be reclassified as public.
    if name in config.NAMES:
        return config.is_sensitive(name)
    return bool(re.search(r"(SECRET|PASSWORD|PASSWD|TOKEN|CREDENTIAL|PRIVATE|KEY|AUTH|EMAIL)", name))


def _manage(conn, name):
    if not _managed(name):
        raise HTTPException(422, "This setting is managed outside Dev Secrets.")
    env = _environment()
    return env, _lock_settings(conn, env)


class Registration(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    is_protected: bool = True


def register_name(conn, name, protected, master, actor):
    env, key = _manage(conn, name)
    if not protected and _must_protect(name):
        raise HTTPException(422, "This name requires protection.")
    existing = conn.execute("""
        SELECT listed, is_protected, version, sealed IS NOT NULL AS has_value
        FROM dev_secret_values WHERE environment=%s AND name=%s
    """, (env, name)).fetchone()
    if existing and existing["listed"]:
        raise HTTPException(409, "Variable already listed.")
    if existing and not master:
        raise HTTPException(403, "Only a master developer can restore a removed name.")
    if existing and existing["is_protected"] != protected:
        raise HTTPException(409, "Restore with the original protection level.")
    if existing and existing["has_value"]:
        # Re-list a pre-migration value without changing its authenticated version.
        conn.execute("UPDATE dev_secret_values SET listed=TRUE WHERE environment=%s AND name=%s", (env, name))
    else:
        version = existing["version"] + 1 if existing else 0
        conn.execute("""
            INSERT INTO dev_secret_values(environment,name,version,listed,is_protected) VALUES (%s,%s,%s,TRUE,%s)
            ON CONFLICT (environment,name) DO UPDATE SET listed=TRUE,version=EXCLUDED.version
        """, (env, name, version, protected))
        conn.execute("""
            INSERT INTO dev_secret_history(environment,name,version,actor,action)
            VALUES (%s,%s,%s,%s,'register')
        """, (env, name, version, actor))
    _import_environment(conn, only=name)
    return setting_status(conn, name)


def setting_status(conn, name):
    row = conn.execute("""
        SELECT name, version, is_protected, (sealed IS NOT NULL OR unprotected_value IS NOT NULL) AS configured
        FROM dev_secret_values WHERE environment=%s AND name=%s AND listed
    """, (_environment(), name)).fetchone()
    if not row or not _managed(name):
        raise HTTPException(404, "Managed setting not found.")
    return row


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
            SELECT name,version,sealed,key_id FROM dev_secret_values WHERE environment=%s AND sealed IS NOT NULL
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


@router.post("/{name}")
def add_name(name: Annotated[str, Path(pattern=NAME)], registration: Registration,
             authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    with get_connection() as conn:
        master = auth.is_dev_user(conn, developer["id"], developer["provider"], master_only=True)
        return register_name(conn, name, registration.is_protected, master, f"developer:{developer['id']}")


class Removal(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=0, lt=2**63-1)
    confirm: Literal[True]


def _retain_rotation_marker(conn, env, key):
    # Until promotion, the last sealed row identifies the staged key for new writes.
    # The caller holds the settings lock. Rejecting here rolls back the entire edit.
    if key != _key() and not conn.execute(
        "SELECT 1 FROM dev_secret_values WHERE environment=%s AND sealed IS NOT NULL LIMIT 1", (env,)
    ).fetchone():
        raise HTTPException(409, "Promote the rotated key before clearing the last encrypted value.")


@router.delete("/{name}")
def remove_name(name: Annotated[str, Path(pattern=NAME)], removal: Removal,
                authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    with get_connection() as conn:
        if not auth.is_dev_user(conn, developer["id"], developer["provider"], master_only=True):
            raise HTTPException(403, "Master developer access required.")
        env, key = _manage(conn, name)
        removed = conn.execute("""
            UPDATE dev_secret_values SET listed=FALSE, unprotected_value=NULL, sealed=NULL, key_id=NULL, version=version+1
            WHERE environment=%s AND name=%s AND listed AND version=%s RETURNING name
        """, (env, name, removal.version)).fetchone()
        if not removed:
            raise HTTPException(409, "Setting changed. Refresh and try again.")
        _retain_rotation_marker(conn, env, key)
        conn.execute("""
            INSERT INTO dev_secret_history(environment,name,version,actor,action)
            VALUES (%s,%s,%s,%s,'remove')
        """, (env, name, removal.version + 1, f"developer:{developer['id']}"))
    return {"name": name}


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: int = Field(ge=0, lt=2**63-1)
    value: SecretStr = Field(max_length=8192)
    is_protected: bool | None = None


def edit_setting(conn, name, edit, master, actor):
    env, key = _manage(conn, name)
    row = setting_status(conn, name)
    protected = row["is_protected"] if edit.is_protected is None else edit.is_protected
    if not master and (row["is_protected"] or protected or _must_protect(name)):
        raise HTTPException(403, "Master developer access required.")
    if not protected and _must_protect(name):
        raise HTTPException(422, "This setting requires protection.")
    if edit.version != row["version"]:
        raise HTTPException(409, "Setting changed. Refresh and try again.")
    value = edit.value.get_secret_value()
    _validate(name, value)
    if name == "DEV_MODE_EMAILS":
        value = ",".join(sorted(auth.parse_emails(value)))
    try:
        data = value.encode()
    except UnicodeError:
        raise HTTPException(422, "Invalid setting value.") from None
    version = edit.version + 1
    action = "edit" if row["configured"] or os.getenv(name) else "add"
    if protected != row["is_protected"]:
        action = "protect" if protected else "unprotect"
    _write(conn, env, key, name, data, version, actor, action, protected)
    if not protected:
        _retain_rotation_marker(conn, env, key)
    return {"name": name, "version": version}


@router.put("/{name}")
def save(name: Annotated[str, Path(pattern=NAME)], edit: Edit, authorization: str | None = Header(default=None)):
    developer = auth.require_developer(authorization)
    with get_connection() as conn:
        master = auth.is_dev_user(conn, developer["id"], developer["provider"], master_only=True)
        return edit_setting(conn, name, edit, master, f"developer:{developer['id']}")
