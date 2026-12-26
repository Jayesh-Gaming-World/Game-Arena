"""Feedback #16: bounded database readiness separate from liveness."""
import socket
import threading
import time

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from app import db
from app.main import app

PATHS = ["/ready", "/api/ready"]
SECRET_MARKERS = ("secretpw", "db.internal.example", "5432", "postgres://", "postgresql://", "Traceback", "OperationalError", "SELECT")


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with TestClient(app) as test_client:
        yield test_client


def _assert_generic(response, status_code: int, body: dict) -> None:
    assert response.status_code == status_code
    assert response.json() == body
    assert response.headers.get("cache-control") == "no-store"
    text = response.text
    for marker in SECRET_MARKERS:
        assert marker not in text, marker


@pytest.mark.parametrize("path", PATHS)
def test_ready_when_database_healthy(client: TestClient, path: str) -> None:
    _assert_generic(client.get(path), 200, {"status": "ready"})


@pytest.mark.parametrize("path", PATHS)
def test_unavailable_when_database_refuses_connections(client: TestClient, path: str, monkeypatch) -> None:
    # Make sure startup finished before simulating a later outage.
    assert client.get("/health").status_code == 200
    # Nothing listens on port 1; the URL carries credentials and a host that must never leak.
    monkeypatch.setenv("DATABASE_URL", "postgres://arena:secretpw@127.0.0.1:1/arena_test")
    _assert_generic(client.get(path), 503, {"status": "unavailable"})
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}


@pytest.mark.parametrize("path", PATHS)
def test_unavailable_when_database_url_missing(client: TestClient, path: str, monkeypatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    _assert_generic(client.get(path), 503, {"status": "unavailable"})


@pytest.mark.parametrize("path", PATHS)
def test_unavailable_on_unexpected_exception_without_details(client: TestClient, path: str, monkeypatch) -> None:
    def boom(*args, **kwargs):
        raise psycopg.OperationalError(
            "connection to server at db.internal.example port 5432 failed: postgres://arena:secretpw@db.internal.example/arena"
        )

    monkeypatch.setattr(db.psycopg, "connect", boom)
    _assert_generic(client.get(path), 503, {"status": "unavailable"})

    def explode():
        raise RuntimeError("postgres://arena:secretpw@db.internal.example:5432/arena_test")

    monkeypatch.setattr("app.main.check_database_ready", explode)
    _assert_generic(client.get(path), 503, {"status": "unavailable"})


@pytest.mark.parametrize("path", PATHS)
def test_recovers_after_outage(client: TestClient, path: str, monkeypatch) -> None:
    assert client.get("/health").status_code == 200
    good = db.database_url()
    _assert_generic(client.get(path), 200, {"status": "ready"})
    monkeypatch.setenv("DATABASE_URL", "postgres://arena:secretpw@127.0.0.1:1/arena_test")
    _assert_generic(client.get(path), 503, {"status": "unavailable"})
    monkeypatch.setenv("DATABASE_URL", good)
    _assert_generic(client.get(path), 200, {"status": "ready"})


def _blackhole_server():
    """Accept TCP connections but never speak the Postgres protocol."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(5)
    held: list[socket.socket] = []
    stop = threading.Event()

    def serve():
        server.settimeout(0.2)
        while not stop.is_set():
            try:
                conn, _ = server.accept()
                held.append(conn)
            except socket.timeout:
                continue
            except OSError:
                break

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    return server.getsockname()[1], stop, server, held


@pytest.mark.parametrize("path", PATHS)
def test_hung_database_is_bounded(client: TestClient, path: str, monkeypatch) -> None:
    port, stop, server, held = _blackhole_server()
    try:
        monkeypatch.setenv("DATABASE_URL", f"postgres://arena:secretpw@127.0.0.1:{port}/arena_test")
        started = time.monotonic()
        response = client.get(path)
        elapsed = time.monotonic() - started
        _assert_generic(response, 503, {"status": "unavailable"})
        assert elapsed < 6, elapsed
    finally:
        stop.set()
        server.close()
        for conn in held:
            conn.close()


def _pooler_server(upstream_port: int):
    """Relay to Postgres, but refuse the ``options`` startup parameter like Neon's PgBouncer."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(5)

    def read_exactly(conn, size):
        data = b""
        while len(data) < size:
            chunk = conn.recv(size - len(data))
            if not chunk:
                raise OSError("client closed")
            data += chunk
        return data

    def pipe(source, target):
        try:
            while chunk := source.recv(65536):
                target.sendall(chunk)
        except OSError:
            pass
        finally:
            target.close()

    def handle(client_conn):
        head = read_exactly(client_conn, 4)
        body = read_exactly(client_conn, int.from_bytes(head, "big") - 4)
        if b"options" in body[4:].split(b"\0")[::2]:
            fields = b"SFATAL\0C08P01\0Munsupported startup parameter in options: statement_timeout\0\0"
            client_conn.sendall(b"E" + (len(fields) + 4).to_bytes(4, "big") + fields)
            client_conn.close()
            return
        upstream = socket.create_connection(("127.0.0.1", upstream_port))
        upstream.sendall(head + body)
        threading.Thread(target=pipe, args=(upstream, client_conn), daemon=True).start()
        pipe(client_conn, upstream)

    def serve():
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            threading.Thread(target=handle, args=(conn,), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    return server.getsockname()[1], server


@pytest.mark.parametrize("path", PATHS)
def test_ready_through_pooler_that_rejects_startup_options(client: TestClient, path: str, monkeypatch) -> None:
    """Feedback #78: production returned 503 because the pooled endpoint refused the probe."""
    assert client.get("/health").status_code == 200
    direct = conninfo_to_dict(db.database_url())
    port, server = _pooler_server(int(direct["port"]))
    try:
        pooled = make_conninfo(db.database_url(), port=port, sslmode="disable", gssencmode="disable")
        monkeypatch.setenv("DATABASE_URL", pooled)
        with pytest.raises(psycopg.OperationalError, match="unsupported startup parameter"):
            psycopg.connect(pooled, options="-c statement_timeout=2000")
        _assert_generic(client.get(path), 200, {"status": "ready"})
    finally:
        server.close()


@pytest.mark.parametrize("path", PATHS)
def test_slow_query_is_cancelled_by_statement_timeout(client: TestClient, path: str, monkeypatch) -> None:
    assert client.get("/health").status_code == 200
    monkeypatch.setattr(db, "READINESS_QUERY", "SELECT 1 FROM pg_sleep(10)")
    started = time.monotonic()
    _assert_generic(client.get(path), 503, {"status": "unavailable"})
    assert time.monotonic() - started < 6


def test_failure_log_names_the_error_class_only(monkeypatch, caplog) -> None:
    def boom(*args, **kwargs):
        raise psycopg.OperationalError("postgres://arena:secretpw@db.internal.example:5432/arena")

    monkeypatch.setattr(db.psycopg, "connect", boom)
    with caplog.at_level("WARNING", logger="uvicorn.error"):
        assert db.check_database_ready() is False
    assert "Readiness check failed: OperationalError" in caplog.text
    for marker in ("secretpw", "db.internal.example", "postgres://"):
        assert marker not in caplog.text


def test_readiness_not_blocked_by_startup_gate(disposable_database, monkeypatch) -> None:
    """While services are still starting (DB down at boot), /ready answers promptly with 503."""
    monkeypatch.setattr("app.main.initialize_services", lambda: (_ for _ in ()).throw(RuntimeError("db down")))
    monkeypatch.setenv("DATABASE_URL", "postgres://arena:secretpw@127.0.0.1:1/arena_test")
    with TestClient(app) as test_client:
        assert not app.state.services_ready.is_set()
        started = time.monotonic()
        for path in PATHS:
            _assert_generic(test_client.get(path), 503, {"status": "unavailable"})
        assert time.monotonic() - started < 5
