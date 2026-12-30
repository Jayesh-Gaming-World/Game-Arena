"""Select the disposable database before pytest imports any application code."""
import os
import re


BASE_DATABASE = "arena_test"
# pytest-xdist names workers gw0, gw1, ...; "master" appears only in some modes.
WORKER_PATTERN = re.compile(r"gw[0-9]{1,3}|master")


def select_test_database():
    url = os.environ.get("TEST_DATABASE_URL", "")
    # Accept only literal local URLs. Query parameters can override libpq targets.
    match = re.fullmatch(
        r"postgres(?:ql)?://[A-Za-z0-9_-]+(?::[A-Za-z0-9._~-]+)?"
        r"@127\.0\.0\.1:([1-9][0-9]{0,4})/arena_test",
        url,
    )
    if not match or int(match[1]) > 65535:
        raise RuntimeError(
            "Tests truncate tables. Set TEST_DATABASE_URL to a disposable "
            "postgres://user:password@127.0.0.1:port/arena_test database."
        )
    for key in ("PGHOSTADDR", "PGSERVICE", "PGOPTIONS"):
        os.environ.pop(key, None)
    os.environ["DATABASE_URL"] = worker_database_url(url)


def worker_database_url(url: str) -> str:
    """Give each pytest-xdist worker its own database on the same server.

    Without xdist (PYTEST_XDIST_WORKER unset) the validated base URL is used
    unchanged, so single-process runs behave exactly as before. Under xdist,
    worker `gwN` uses `arena_test_gwN`, created on first use from the
    validated `arena_test` database. Tests never share tables across workers,
    so parallel truncation and DDL cannot collide or deadlock.
    """
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    if worker is None:
        return url
    if not WORKER_PATTERN.fullmatch(worker):
        raise RuntimeError(f"Unexpected pytest-xdist worker id: {worker!r}")
    name = f"{BASE_DATABASE}_{worker}"
    ensure_database(url, name)
    return url[: -len(BASE_DATABASE)] + name


def ensure_database(base_url: str, name: str) -> None:
    import psycopg
    from psycopg import sql

    with psycopg.connect(base_url, autocommit=True) as connection:
        # Serialize creation across workers starting at the same moment.
        connection.execute("SELECT pg_advisory_lock(hashtext(%s))", (name,))
        try:
            exists = connection.execute(
                "SELECT 1 FROM pg_database WHERE datname = %s", (name,)
            ).fetchone()
            if not exists:
                connection.execute(
                    sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name))
                )
        finally:
            connection.execute("SELECT pg_advisory_unlock(hashtext(%s))", (name,))


select_test_database()

# The shell preflight runs before pytest is installed.
if __name__ != "__main__":
    import pytest

    @pytest.fixture
    def disposable_database():
        select_test_database()

    @pytest.fixture(autouse=True)
    def default_contributor_fixture(monkeypatch):
        """Provide test contributors independently of which tests ran before.
        Application startup itself never inserts hardcoded contributor accounts.
        Tests of an unseeded database remove this environment variable.
        """
        monkeypatch.setenv(
            "APPROVED_CONTRIBUTORS_SEED",
            "jayeshVenkat:owner,vsundramurthy:contributor,y3shw8nth:contributor",
        )
