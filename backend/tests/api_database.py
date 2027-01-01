"""Opt-in API fixtures. Keep app dependencies out of the global database guard."""
from contextlib import contextmanager

import pytest


def pytest_configure(config):
    config.addinivalue_line(
        "markers", "reuse_schema: API tests that reset their rows and do not exercise startup DDL"
    )


@pytest.fixture(scope="session")
def _worker_schema(worker_database):
    from app import db

    if db.database_url() != worker_database:
        raise RuntimeError("Test database changed before worker initialization")
    db.init_db()
    with db.get_connection() as cleanup:
        cleanup.autocommit = True
        cleanup.prepare_threshold = None
        yield worker_database, cleanup


@pytest.fixture
def api_database(disposable_database, request, monkeypatch):
    """Prepare test data before opening a fresh TestClient on each test.

    Imported client fixtures default to full startup. Only marked suites
    reuse a worker schema and a cleanup-only connection. Application
    requests still use independent connections and real commits.
    """
    from app import db, main

    @contextmanager
    def prepare(*, seed_contributors=False):
        if not request.node.get_closest_marker("reuse_schema"):
            db.init_db()
            with db.get_connection() as connection:
                yield connection
            return

        url, cleanup = request.getfixturevalue("_worker_schema")
        if db.database_url() != url:
            raise RuntimeError("Test database changed after worker initialization")
        if seed_contributors:
            # Contributor tests intentionally remove the seeded owners.
            from app.contributors import init_contributors
            init_contributors()
        # Skip only the redundant schema pass in the ASGI lifespan.
        # The service gate, hub, per-client cookies and shutdown still run.
        monkeypatch.setattr(main, "init_db", lambda: None)
        with cleanup.transaction():
            yield cleanup

    return prepare
