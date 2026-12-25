"""Select the disposable database before pytest imports any application code."""
import os
import re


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
    os.environ["DATABASE_URL"] = url


select_test_database()

# The shell preflight runs before pytest is installed.
if __name__ != "__main__":
    import pytest

    @pytest.fixture
    def disposable_database():
        select_test_database()
