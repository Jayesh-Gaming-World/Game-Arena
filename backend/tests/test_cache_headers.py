import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import WEB_DIR, app

NO_STORE = "no-store, no-cache, must-revalidate"

web_built = (WEB_DIR / "index.html").is_file()
needs_web = pytest.mark.skipif(not web_built, reason="web/ build is missing; run npm run build")


@pytest.fixture()
def client() -> TestClient:
    if not os.environ.get("DATABASE_URL", "").strip():
        raise RuntimeError("DATABASE_URL is required")
    db.init_db()
    with TestClient(app) as test_client:
        yield test_client


def _assert_no_store(response) -> None:
    cache_control = response.headers.get("cache-control", "")
    assert "no-store" in cache_control
    assert cache_control == NO_STORE
    assert response.headers.get("pragma") == "no-cache"


@needs_web
@pytest.mark.parametrize("path", ["/", "/index.html"])
def test_html_entry_is_never_cached(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    _assert_no_store(response)


@needs_web
def test_html_entry_not_modified_is_never_cached(client: TestClient) -> None:
    etag = client.get("/").headers["etag"]
    response = client.get("/", headers={"If-None-Match": etag})
    assert response.status_code == 304
    _assert_no_store(response)


@needs_web
def test_hashed_expo_assets_stay_cacheable(client: TestClient) -> None:
    bundles = sorted(Path(WEB_DIR / "_expo" / "static" / "js" / "web").glob("index-*.js"))
    assert bundles, "expected a hashed Expo web bundle"
    response = client.get("/_expo/static/js/web/" + bundles[0].name)
    assert response.status_code == 200
    assert "no-store" not in response.headers.get("cache-control", "")


def test_api_responses_are_untouched(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert "cache-control" not in response.headers
