"""Database and other blocking work must stay off the event loop (#245).

One stalled query on the loop stops every request, WebSocket and game tick on the instance.
"""
import ast
import asyncio
import hashlib
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

import httpx
import psycopg
import pytest

from app import auth, presence
from app.db import get_connection, init_db
from app.main import app

APP_DIR = Path(presence.__file__).parent
ORIGIN = "https://arena.example"
PEER = "10.9.0.1"
HEALTH_LIMIT_SECONDS = 0.5


def _clear():
    with get_connection() as connection:
        connection.execute(
            "TRUNCATE presence_writes, active_player_sessions, game_play_segments, login_limits, sessions, "
            "user_identities, users, mcp_oauth_clients, mcp_oauth_states, mcp_oauth_codes, "
            "mcp_oauth_refresh_tokens RESTART IDENTITY CASCADE"
        )


@pytest.fixture
def database(disposable_database, monkeypatch):
    for name, value in {
        "GITHUB_MCP_CLIENT_ID": "gh-client", "GITHUB_MCP_CLIENT_SECRET": "gh-secret",
        "FEEDBACK_MCP_TOKEN_SECRET": "t" * 40, "FEEDBACK_MCP_WRITERS": "synthetic-writer",
        "FEEDBACK_MCP_PUBLIC_ORIGIN": ORIGIN,
    }.items():
        monkeypatch.setenv(name, value)
    init_db()
    _clear()
    yield
    _clear()


def _run(scenario):
    """Run an async scenario against the real application, all on one event loop."""
    async def main():
        async with app.router.lifespan_context(app):
            await app.state.services_ready.wait()
            return await scenario()

    return asyncio.run(main())


async def _call(method, path, peer=PEER, **kwargs):
    transport = httpx.ASGITransport(app=app, client=(peer, 1234))
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        return await client.request(method, path, **kwargs)


def _beat(session_id=None, peer=PEER, **kwargs):
    body = {"session_id": session_id or str(uuid.uuid4()), "activity_state": "hanging_out"}
    return _call("POST", "/api/presence/heartbeat", peer, json=body, **kwargs)


def _client_key(peer=PEER):
    return hashlib.sha256(f"presence:{peer}".encode()).hexdigest()


@contextmanager
def _held(statement, params=()):
    """Hold a database lock, always letting go so a blocked loop cannot hang the suite."""
    connection = get_connection()
    try:
        # The server ends the holder by itself if the event loop is stuck behind it.
        connection.execute("SET idle_in_transaction_session_timeout = '15s'")
        connection.commit()
        connection.execute(statement, params)
        yield
    finally:
        connection.close()


def _waiting():
    with get_connection() as connection:
        return connection.execute(
            "SELECT COUNT(*) AS count FROM pg_locks WHERE NOT granted "
            "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
        ).fetchone()["count"]


async def _until_waiting(count=1):
    """Wait for the server to report blocked queries, failing if the event loop stops meanwhile."""
    started = tick = time.monotonic()
    while await asyncio.to_thread(_waiting) < count:
        await asyncio.sleep(0.02)
        now = time.monotonic()
        assert now - tick < 3, f"The event loop stopped for {now - tick:.1f}s"
        assert now - started < 10, "The request never reached the held lock"
        tick = now


async def _health_seconds():
    started = time.monotonic()
    assert (await _call("GET", "/health")).status_code == 200
    return time.monotonic() - started


def _blocked_response(request, statement, params=()):
    """Check that /health answers while request() waits on the lock, then return its response."""
    async def scenario():
        with _held(statement, params):
            blocked = asyncio.create_task(request())
            await _until_waiting()
            health = await _health_seconds()
            assert health < HEALTH_LIMIT_SECONDS
            assert not blocked.done(), "The lock was not held"
        return await asyncio.wait_for(blocked, 10)

    return _run(scenario)


ADVISORY = "SELECT pg_advisory_xact_lock(2, hashtext(%s))"


@pytest.mark.parametrize("path", ["heartbeat", "leave"])
def test_health_answers_while_presence_waits_on_a_lock(database, path):
    response = _blocked_response(
        lambda: _call("POST", f"/api/presence/{path}", json={"session_id": str(uuid.uuid4())}),
        ADVISORY, (_client_key(),),
    )
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert response.headers["cache-control"] == "private, no-store"


@pytest.mark.parametrize("path, table, kwargs, status", [
    ("register", "login_limits", {"json": {"redirect_uris": ["https://app.example/callback"]}}, 201),
    ("consent", "mcp_oauth_states", {"data": {"consent": "unknown", "decision": "allow"}}, 400),
    ("token", "mcp_oauth_codes",
     {"data": {"grant_type": "authorization_code", "client_id": "unknown", "code": "unknown"}}, 400),
    ("token", "mcp_oauth_refresh_tokens",
     {"data": {"grant_type": "refresh_token", "client_id": "unknown", "refresh_token": "unknown"}}, 400),
])
def test_health_answers_while_oauth_waits_on_a_lock(database, path, table, kwargs, status):
    response = _blocked_response(
        lambda: _call("POST", f"/oauth/{path}", **kwargs), f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE",
    )
    assert response.status_code == status
    assert response.headers["cache-control"].startswith("no-store")


def test_one_stuck_client_does_not_hold_up_other_clients(database):
    """More waiting heartbeats than any thread limit, all behind one client's lock."""
    async def scenario():
        session_id = str(uuid.uuid4())
        with _held(ADVISORY, (_client_key(),)):
            stuck = [asyncio.create_task(_beat(session_id)) for _ in range(50)]
            await _until_waiting()
            health = await _health_seconds()
            other = await asyncio.wait_for(_beat(peer="10.9.0.2"), 5)
            # They queue on the loop, so only one of them holds a thread and a connection.
            assert await asyncio.to_thread(_waiting) == 1
            assert not any(task.done() for task in stuck)
        return health, other, await asyncio.wait_for(asyncio.gather(*stuck), 30)

    health, other, stuck = _run(scenario)
    assert health < HEALTH_LIMIT_SECONDS
    assert other.status_code == 200
    assert {response.status_code for response in stuck} == {200}


def test_many_stuck_clients_leave_threads_for_other_requests(database):
    """With every client stuck, heartbeats keep to their own few threads and finish afterwards."""
    async def scenario():
        with _held("LOCK TABLE presence_writes IN ACCESS EXCLUSIVE MODE"):
            stuck = [asyncio.create_task(_beat(peer=f"10.9.1.{n}")) for n in range(60)]
            await _until_waiting(presence.WRITE_THREADS)
            health = await _health_seconds()
            # A handler that needs a thread and the database still works.
            wallet = await asyncio.wait_for(
                _call("GET", "/api/wallet", headers={"X-Guest-Id": "guest-0000000245"}), 5)
            assert await asyncio.to_thread(_waiting) == presence.WRITE_THREADS
            assert not any(task.done() for task in stuck)
        return health, wallet, await asyncio.wait_for(asyncio.gather(*stuck), 30)

    health, wallet, stuck = _run(scenario)
    assert health < HEALTH_LIMIT_SECONDS
    assert wallet.status_code == 200
    assert {response.status_code for response in stuck} == {200}
    assert not presence._client_turns


def test_leave_cannot_overtake_an_earlier_heartbeat(database, monkeypatch):
    """Closing a tab sends a heartbeat and then a leave; the tab must not stay listed."""
    def slow_lookup(_authorization):
        time.sleep(0.3)
        return None

    monkeypatch.setattr(presence, "user_from_authorization", slow_lookup)
    session_id = str(uuid.uuid4())

    async def scenario():
        beat = asyncio.create_task(_beat(session_id))
        await asyncio.sleep(0.1)
        left = await _call("POST", "/api/presence/leave", json={"session_id": session_id})
        return await beat, left

    assert [response.status_code for response in _run(scenario)] == [200, 200]
    with get_connection() as connection:
        assert connection.execute(
            "SELECT 1 FROM active_player_sessions WHERE session_id = %s", (session_id,)
        ).fetchone() is None


def test_concurrent_heartbeats_keep_their_own_session_cookie(database):
    """The signed-in player comes from a context variable, which must follow its own request."""
    players = {}
    with get_connection() as connection:
        for n in range(12):
            user = connection.execute(
                "INSERT INTO users (display_name) VALUES (%s) RETURNING id", (f"Player {n}",)
            ).fetchone()["id"]
            connection.execute(
                "INSERT INTO sessions (token_hash, user_id, provider, expires_at) "
                "VALUES (%s, %s, 'google', NOW() + INTERVAL '1 hour')",
                (auth._hash_token(f"synthetic-{n}"), user),
            )
            players[str(uuid.uuid4())] = (n, user)

    async def scenario():
        return await asyncio.gather(*(
            _beat(session_id, peer=f"10.9.2.{n}", headers={
                "Cookie": f"mb_session=synthetic-{n}", "Origin": "https://testserver"})
            for session_id, (n, _user) in players.items()
        ))

    assert {response.status_code for response in _run(scenario)} == {200}
    with get_connection() as connection:
        rows = connection.execute("SELECT session_id, user_id FROM active_player_sessions").fetchall()
    assert {row["session_id"]: row["user_id"] for row in rows} == {
        session_id: user for session_id, (_n, user) in players.items()
    }


def test_async_handlers_never_connect_from_the_event_loop(database, monkeypatch):
    connect, on_loop, calls = psycopg.connect, [], []

    def recording(*args, **kwargs):
        calls.append(1)
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            pass
        else:
            on_loop.append(1)
        return connect(*args, **kwargs)

    async def scenario():
        monkeypatch.setattr(psycopg, "connect", recording)
        for path, kwargs in (
            ("/api/presence/heartbeat", {"json": {"session_id": str(uuid.uuid4())},
                                         "headers": {"Authorization": "Bearer synthetic"}}),
            ("/api/presence/leave", {"json": {"session_id": str(uuid.uuid4())}}),
            ("/api/dev/test-suites/sync-github", {"headers": {"Authorization": "Bearer synthetic"}}),
            ("/oauth/register", {"json": {"redirect_uris": ["https://app.example/callback"]}}),
            ("/oauth/consent", {"data": {"consent": "unknown"}}),
            ("/oauth/token", {"data": {"grant_type": "refresh_token", "client_id": "x", "refresh_token": "x"}}),
        ):
            before = len(calls)
            await _call("POST", path, **kwargs)
            assert len(calls) > before, f"{path} did not reach the database"
            assert not on_loop, f"{path} opened a database connection on the event loop"

    _run(scenario)


# Source guard: catches new async handlers that no test above exercises.

BLOCKING = {"psycopg.connect", "time.sleep", "httpx.get", "httpx.post", "httpx.request", "httpx.stream",
            "httpx.Client", "socket.getaddrinfo"}


def _calls(function):
    """Dotted names called in the function's own body, not in functions or lambdas it defines."""
    found, pending = [], list(function.body)
    while pending:
        node = pending.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
            continue
        if isinstance(node, ast.Call):
            target = node.func
            if isinstance(target, ast.Name):
                found.append((target.id, node.lineno))
            elif isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name):
                found.append((f"{target.value.id}.{target.attr}", node.lineno))
        pending.extend(ast.iter_child_nodes(node))
    return found


def blocking_calls_on_the_loop(sources):
    """Async functions that call, directly or through plain functions, something that blocks.

    Follows module functions and `app` imports by name. Method calls such as hub.advance() are not followed.
    """
    functions, names = {}, {}
    for module, source in sources.items():
        tree = ast.parse(source)
        names[module] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.level == 0:
                for alias in node.names:
                    names[module][alias.asname or alias.name] = f"{node.module}.{alias.name}"
        for node in tree.body:
            if isinstance(node, ast.FunctionDef):
                functions[f"{module}.{node.name}"] = (module, node)
                names[module][node.name] = f"{module}.{node.name}"

    def resolve(module, name):
        first, _, rest = name.partition(".")
        base = names[module].get(first, first)
        return f"{base}.{rest}" if rest else base

    blocking = set(BLOCKING) | {"app.db.get_connection"}
    changed = True
    while changed:
        changed = False
        for key, (module, node) in functions.items():
            if key not in blocking and any(resolve(module, name) in blocking for name, _line in _calls(node)):
                blocking.add(key)
                changed = True
    return sorted(
        f"{module}:{line} {node.name} calls {name}"
        for module, source in sources.items()
        for node in ast.walk(ast.parse(source)) if isinstance(node, ast.AsyncFunctionDef)
        for name, line in _calls(node) if resolve(module, name) in blocking
    )


def test_no_async_function_in_the_app_calls_the_database_directly():
    sources = {f"app.{path.stem}": path.read_text() for path in sorted(APP_DIR.glob("*.py"))}
    assert blocking_calls_on_the_loop(sources) == [], "Move this work into run_in_threadpool"


@pytest.mark.parametrize("body, blocked", [
    ("with get_connection() as db:\n        pass", True),
    ("helper()", True),
    ("other.lookup()", True),
    ("time.sleep(1)", True),
    ("await run_in_threadpool(helper)", False),
    ("await asyncio.to_thread(get_connection)", False),
    ("await run_in_threadpool(lambda: helper())", False),
])
def test_source_guard_recognises_blocking_calls(body, blocked):
    sources = {
        "app.other": "from app.db import get_connection\ndef lookup():\n    return get_connection()\n",
        "app.sample": (
            "import time\nfrom app import other\nfrom app.db import get_connection\n"
            f"def helper():\n    return other.lookup()\nasync def route():\n    {body}\n"
        ),
    }
    assert bool(blocking_calls_on_the_loop(sources)) is blocked
