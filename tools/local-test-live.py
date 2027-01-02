"""Serve one browser command from a private database in the test container."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

import psycopg
from psycopg import sql


def serve(port, command):
    base = "postgres://arena_ci:local_ci_only@127.0.0.1:5432/"
    if os.environ.get("TEST_DATABASE_URL") != base + "arena_test" or not Path("/.dockerenv").exists():
        raise SystemExit("Run via tools/test-local.sh with its isolated PostgreSQL instance.")
    database = f"arena_live_{port}"
    with psycopg.connect(base + "postgres", autocommit=True) as connection:
        connection.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    site = f"http://127.0.0.1:{port}"
    build = json.loads(Path("/app/web/build-info.json").read_text())
    server = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--app-dir", "/app/backend",
         "--host", "127.0.0.1", "--port", str(port), "--no-access-log"],
        env={**os.environ, "DATABASE_URL": base + database, "ARENA_LOCAL_DEV": "1"},
    )
    try:
        deadline = time.monotonic() + 60
        while True:
            if server.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError("Test server did not become ready")
            try:
                with urlopen(site + "/api/ready", timeout=2) as response:
                    if json.load(response)["status"] == "ready":
                        break
            except (URLError, TimeoutError):
                pass
            time.sleep(0.25)
        with urlopen(site + "/api/version", timeout=3) as response:
            live = json.load(response)
        if not build.get("revision") or any(live[k] != build[k] for k in ("revision", "id", "dirty")):
            raise RuntimeError("Test server does not match the built revision")
        args = [site if arg == "{site}" else build["revision"] if arg == "{sha}" else arg for arg in command]
        return subprocess.call(["node", *args])
    finally:
        server.terminate()
        server.wait(timeout=15)


if __name__ == "__main__":
    sys.exit(serve(int(sys.argv[1]), sys.argv[2:]))
