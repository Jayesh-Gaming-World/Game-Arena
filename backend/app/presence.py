"""Live player presence for the Developer UI's Active Players Online view.

Every open browser tab sends a small heartbeat stored in Postgres (serverless-safe).
Identity always comes from the session cookie or bearer token, never from the client body.
"""
import asyncio
import hashlib
import re
import uuid
from collections.abc import Callable
from typing import Any
from weakref import WeakValueDictionary

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from app.auth import require_developer, user_from_authorization
from app.db import column_exists, get_connection
from app.game_control import STORY_GAME_SLUGS
from app.game_metrics import close_game_play, finish_game_play, observe_game_play
from app.safe_text import storable

router = APIRouter()

ACTIVE_WINDOW_SECONDS = 90
PRUNE_AFTER = "24 hours"
# One tab sends about 3 heartbeats a minute plus activity changes; allow several tabs behind one address.
WRITE_LIMIT = 120
WRITE_WINDOW_SECONDS = 60
MAX_LIVE_SESSIONS_PER_CLIENT = 40
MAX_BODY_BYTES = 4096
# Presence writes wait on database locks. They get their own few threads, so however many are
# waiting, the shared pool that serves /health and every other sync handler stays free.
WRITE_THREADS = 8
_write_threads = CapacityLimiter(WRITE_THREADS)
# One lock per client with a write in progress; entries vanish with their last user.
_client_turns: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()

ACTIVITY_STATES = ("hanging_out", "playing")
GAME_MODES = ("none", "solo", "dual", "1v1")
DEVICE_TYPES = ("desktop", "mobile", "tablet")
ACCOUNT_TYPES = ("google", "facebook", "apple", "guest")

GAME_SLUGS = frozenset({
    "basketball", "bullseye", "galaxy_blitz", "turbo_rush", "penalty_kings", "strike_zone",
    "cricket_smash", "hyper_puck", "hyper_puck_v2", "pool_masters", "spin_clash", "arrow_legends", "mini_golf_paradise",
    *STORY_GAME_SLUGS,
})

_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]")
_MARKUP = re.compile(r"[<>\"'`]")


def clean_text(value: Any, limit: int) -> str | None:
    """Bounded plain text: control and markup characters removed, whitespace collapsed."""
    if not isinstance(value, str):
        return None
    cleaned = " ".join(_MARKUP.sub("", _CONTROL.sub(" ", storable(value))).split())
    cleaned = cleaned[:limit].strip()
    return cleaned or None


def clean_enum(value: Any, allowed: tuple[str, ...], default: str) -> str:
    return value if isinstance(value, str) and value in allowed else default


def clean_int(value: Any, low: int, high: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
        return None
    number = int(round(value))
    if number < low or number > high:
        return None
    return number


def clean_float(value: Any, low: float, high: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    # Compare first: float() raises on an integer too large for it.
    if value != value or value < low or value > high:
        return None
    return round(float(value), 2)


def clean_session_id(value: Any) -> str:
    if not isinstance(value, str) or len(value) > 36:
        raise HTTPException(status_code=422, detail="session_id must be a UUID.")
    try:
        return str(uuid.UUID(value))
    except ValueError:
        raise HTTPException(status_code=422, detail="session_id must be a UUID.") from None


def init_presence() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS active_player_sessions (
                session_id TEXT PRIMARY KEY,
                user_id INTEGER REFERENCES users (id) ON DELETE SET NULL,
                display_name TEXT NOT NULL,
                account_type TEXT NOT NULL,
                provider_label TEXT,
                activity_state TEXT NOT NULL,
                activity_label TEXT NOT NULL,
                game_slug TEXT,
                game_mode TEXT NOT NULL,
                device_type TEXT NOT NULL,
                os_name TEXT NOT NULL,
                browser_name TEXT NOT NULL,
                viewport_width INTEGER,
                viewport_height INTEGER,
                screen_width INTEGER,
                screen_height INTEGER,
                pixel_ratio DOUBLE PRECISION,
                cpu_cores INTEGER,
                memory_gb DOUBLE PRECISION,
                touch_points INTEGER,
                network_type TEXT,
                gpu_renderer TEXT,
                client_key TEXT,
                session_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                activity_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        # Skip existing DDL so a second startup cannot queue a conflicting lock
        # while the lookup-index migration is building an index concurrently.
        indexes = connection.execute(
            """
            SELECT to_regclass('idx_active_player_sessions_seen') AS seen,
                   to_regclass('idx_active_player_sessions_client') AS client
            """
        ).fetchone()
        if indexes["seen"] is None:
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_active_player_sessions_seen ON active_player_sessions (last_seen_at)"
            )
        if not column_exists(connection, "active_player_sessions", "client_key"):
            connection.execute(
                "ALTER TABLE active_player_sessions ADD COLUMN IF NOT EXISTS client_key TEXT"
            )
        if indexes["client"] is None:
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_active_player_sessions_client ON active_player_sessions (client_key)"
            )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS presence_writes (
                id BIGSERIAL PRIMARY KEY,
                client_key TEXT NOT NULL,
                written_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_presence_writes_client ON presence_writes (client_key, written_at)"
        )
        connection.commit()


def _client_key(request: Request) -> str:
    peer = request.client.host if request.client and request.client.host else "unknown"
    return hashlib.sha256(("presence:" + peer).encode()).hexdigest()


def _limit_writes(connection: Any, key: str) -> None:
    """Per-client sliding window over heartbeat and leave writes."""
    connection.execute("SELECT pg_advisory_xact_lock(2, hashtext(%s))", (key,))
    connection.execute(
        "DELETE FROM presence_writes WHERE written_at < NOW() - (%s * INTERVAL '1 second')",
        (WRITE_WINDOW_SECONDS,),
    )
    recent = connection.execute(
        """
        SELECT COUNT(*) AS count FROM presence_writes
        WHERE client_key = %s AND written_at >= NOW() - (%s * INTERVAL '1 second')
        """,
        (key, WRITE_WINDOW_SECONDS),
    ).fetchone()
    if int(recent["count"]) >= WRITE_LIMIT:
        connection.commit()
        raise HTTPException(
            status_code=429,
            detail="Too many presence updates. Try again shortly.",
            headers={"Retry-After": str(WRITE_WINDOW_SECONDS)},
        )
    connection.execute("INSERT INTO presence_writes (client_key) VALUES (%s)", (key,))


async def _json_body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Presence payload is too large.")
    if not raw:
        raise HTTPException(status_code=422, detail="Presence payload is required.")
    import json

    try:
        data = json.loads(raw)
    except ValueError:
        raise HTTPException(status_code=422, detail="Presence payload must be JSON.") from None
    if not isinstance(data, dict):
        raise HTTPException(status_code=422, detail="Presence payload must be a JSON object.")
    return data


async def _write(request: Request, work: Callable[..., "PresenceOk"], *args: Any) -> "PresenceOk":
    """Run a presence write in a worker thread, one at a time per client and in arrival order.

    _limit_writes serializes a client in Postgres anyway. Taking turns here first means a stuck
    client holds one thread, and a tab's leave cannot overtake the heartbeat sent just before it.
    """
    key = _client_key(request)
    turn = _client_turns.setdefault(key, asyncio.Lock())
    async with turn:
        return await to_thread.run_sync(work, key, *args, limiter=_write_threads)


def _provider_label(provider: str) -> str:
    return {"google": "Google", "facebook": "Facebook", "apple": "Apple"}.get(provider, provider.title()[:20])


class PresenceOk(BaseModel):
    ok: bool = True


@router.post("/api/presence/heartbeat", response_model=PresenceOk)
async def presence_heartbeat(
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> PresenceOk:
    data = await _json_body(request)
    session_id = clean_session_id(data.get("session_id"))
    return await _write(request, _record_heartbeat, session_id, data, authorization, x_guest_id)


def _record_heartbeat(
    client_key: str,
    session_id: str,
    data: dict[str, Any],
    authorization: str | None,
    x_guest_id: str | None,
) -> PresenceOk:
    user = user_from_authorization(authorization)
    if user is not None:
        user_id: int | None = int(user["id"])
        provider = str(user["provider"])
        account_type = provider if provider in ACCOUNT_TYPES else "guest"
        provider_label: str | None = _provider_label(provider)
        display_name = clean_text(user.get("display_name"), 40) or "Player"
    else:
        user_id = None
        account_type = "guest"
        provider_label = None
        display_name = clean_text(data.get("display_name"), 40) or "Guest"

    activity_state = clean_enum(data.get("activity_state"), ACTIVITY_STATES, "hanging_out")
    game_mode = clean_enum(data.get("game_mode"), GAME_MODES, "none")
    game_slug = data.get("game_slug") if isinstance(data.get("game_slug"), str) and data.get("game_slug") in GAME_SLUGS else None
    if activity_state != "playing":
        game_mode = game_mode if game_slug else "none"
    activity_label = clean_text(data.get("activity_label"), 40) or ("Playing" if activity_state == "playing" else "Lobby")
    device_type = clean_enum(data.get("device_type"), DEVICE_TYPES, "desktop")

    values = {
        "session_id": session_id,
        "user_id": user_id,
        "display_name": display_name,
        "account_type": account_type,
        "provider_label": provider_label,
        "activity_state": activity_state,
        "activity_label": activity_label,
        "game_slug": game_slug,
        "game_mode": game_mode,
        "device_type": device_type,
        "os_name": clean_text(data.get("os_name"), 40) or "Unknown",
        "browser_name": clean_text(data.get("browser_name"), 40) or "Unknown",
        "viewport_width": clean_int(data.get("viewport_width"), 1, 20000),
        "viewport_height": clean_int(data.get("viewport_height"), 1, 20000),
        "screen_width": clean_int(data.get("screen_width"), 1, 20000),
        "screen_height": clean_int(data.get("screen_height"), 1, 20000),
        "pixel_ratio": clean_float(data.get("pixel_ratio"), 0.1, 16),
        "cpu_cores": clean_int(data.get("cpu_cores"), 1, 1024),
        "memory_gb": clean_float(data.get("memory_gb"), 0.1, 4096),
        "touch_points": clean_int(data.get("touch_points"), 0, 100),
        "network_type": clean_text(data.get("network_type"), 16),
        "gpu_renderer": clean_text(data.get("gpu_renderer"), 80),
    }
    values["client_key"] = client_key
    columns = list(values)
    updates = ", ".join(
        f"{column} = EXCLUDED.{column}"
        for column in columns
        if column != "session_id"
    )
    with get_connection() as connection:
        _limit_writes(connection, client_key)
        if user_id is not None and connection.execute(
            "SELECT id FROM users WHERE id = %s FOR KEY SHARE", (user_id,),
        ).fetchone() is None:
            # Account deletion can commit after the session was authenticated.
            # Preserve user-before-presence lock ordering and ignore that stale beat.
            return PresenceOk()
        exists = connection.execute(
            "SELECT 1 FROM active_player_sessions WHERE session_id = %s", (session_id,)
        ).fetchone()
        if exists is None:
            live = connection.execute(
                """
                SELECT COUNT(*) AS count FROM active_player_sessions
                WHERE client_key = %s AND last_seen_at >= NOW() - make_interval(secs => %s)
                """,
                (client_key, ACTIVE_WINDOW_SECONDS),
            ).fetchone()
            if int(live["count"]) >= MAX_LIVE_SESSIONS_PER_CLIENT:
                connection.commit()
                raise HTTPException(
                    status_code=429,
                    detail="Too many active sessions from this client.",
                    headers={"Retry-After": str(ACTIVE_WINDOW_SECONDS)},
                )
        connection.execute(
            f"""
            INSERT INTO active_player_sessions ({", ".join(columns)})
            VALUES ({", ".join("%s" for _ in columns)})
            ON CONFLICT (session_id) DO UPDATE SET
                {updates},
                activity_started_at = CASE
                    WHEN active_player_sessions.activity_state IS DISTINCT FROM EXCLUDED.activity_state
                      OR active_player_sessions.game_slug IS DISTINCT FROM EXCLUDED.game_slug
                      OR active_player_sessions.game_mode IS DISTINCT FROM EXCLUDED.game_mode
                    THEN NOW()
                    ELSE active_player_sessions.activity_started_at
                END,
                last_seen_at = NOW()
            """,
            tuple(values[column] for column in columns),
        )
        if data.get("play_active") is True and activity_state == "playing":
            observe_game_play(connection, session_id, data.get("play_session_id"), game_slug, user_id, x_guest_id, game_mode)
        elif data.get("play_active") is False:
            finish_game_play(connection, session_id, data.get("play_session_id"), user_id, x_guest_id)
        else:
            close_game_play(connection, session_id)
        connection.commit()
    return PresenceOk()


@router.post("/api/presence/leave", response_model=PresenceOk)
async def presence_leave(request: Request) -> PresenceOk:
    data = await _json_body(request)
    session_id = clean_session_id(data.get("session_id"))
    return await _write(request, _record_leave, session_id)


def _record_leave(client_key: str, session_id: str) -> PresenceOk:
    with get_connection() as connection:
        _limit_writes(connection, client_key)
        connection.execute("DELETE FROM active_player_sessions WHERE session_id = %s", (session_id,))
        close_game_play(connection, session_id)
        connection.commit()
    return PresenceOk()


PLAYER_COLUMNS = """
    s.session_id, s.user_id, s.display_name, s.account_type, s.provider_label,
    s.activity_state, s.activity_label, s.game_slug, s.game_mode,
    s.device_type, s.os_name, s.browser_name,
    s.viewport_width, s.viewport_height, s.screen_width, s.screen_height, s.pixel_ratio,
    s.cpu_cores, s.memory_gb, s.touch_points, s.network_type, s.gpu_renderer,
    s.session_started_at, s.activity_started_at, s.last_seen_at,
    GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - s.session_started_at))))::INTEGER AS session_duration_seconds,
    GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - s.activity_started_at))))::INTEGER AS activity_duration_seconds,
    GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - s.last_seen_at))))::INTEGER AS last_seen_seconds_ago,
    -- Private OAuth identity, returned only by this developer-only endpoint. Guests have none.
    CASE WHEN s.user_id IS NULL OR s.account_type = 'guest' THEN NULL
         ELSE NULLIF(BTRIM(u.oauth_name), '') END AS oauth_name,
    CASE WHEN s.user_id IS NULL OR s.account_type = 'guest' THEN NULL
         ELSE (
             SELECT NULLIF(BTRIM(i.email), '')
             FROM user_identities i
             WHERE i.user_id = s.user_id AND NULLIF(BTRIM(i.email), '') IS NOT NULL
             ORDER BY (i.provider = s.account_type) DESC, i.id
             LIMIT 1
         ) END AS email
"""


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


@router.get("/api/dev/active-players")
def dev_active_players(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    with get_connection() as connection:
        connection.execute(
            "DELETE FROM active_player_sessions WHERE last_seen_at < NOW() - INTERVAL '24 hours'"
        )
        rows = connection.execute(
            f"""
            SELECT {PLAYER_COLUMNS}
            FROM active_player_sessions s
            LEFT JOIN users u ON u.id = s.user_id
            WHERE s.last_seen_at >= NOW() - make_interval(secs => %s)
            ORDER BY (s.activity_state = 'playing') DESC, s.last_seen_at DESC
            LIMIT 500
            """,
            (ACTIVE_WINDOW_SECONDS,),
        ).fetchall()
        connection.commit()

    players = []
    for row in rows:
        player = dict(row)
        player["session_started_at"] = _iso(player["session_started_at"])
        player["activity_started_at"] = _iso(player["activity_started_at"])
        player["last_seen_at"] = _iso(player["last_seen_at"])
        players.append(player)

    def count(predicate) -> int:
        return sum(1 for player in players if predicate(player))

    summary = {
        "total_online": len(players),
        "playing": count(lambda p: p["activity_state"] == "playing"),
        "hanging_out": count(lambda p: p["activity_state"] == "hanging_out"),
        "solo": count(lambda p: p["activity_state"] == "playing" and p["game_mode"] == "solo"),
        "dual": count(lambda p: p["activity_state"] == "playing" and p["game_mode"] == "dual"),
        "one_v_one": count(lambda p: p["activity_state"] == "playing" and p["game_mode"] == "1v1"),
        "desktop": count(lambda p: p["device_type"] == "desktop"),
        "mobile": count(lambda p: p["device_type"] == "mobile"),
        "tablet": count(lambda p: p["device_type"] == "tablet"),
    }
    return {"summary": summary, "players": players, "active_window_seconds": ACTIVE_WINDOW_SECONDS}
