from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import WEB_DIR, app

NO_STORE = "no-store, no-cache, must-revalidate"

web_built = (WEB_DIR / "index.html").is_file()
needs_web = pytest.mark.skipif(not web_built, reason="web/ build is missing; run npm run build")


@pytest.fixture()
def client(disposable_database) -> TestClient:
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


@needs_web
def test_hashed_expo_assets_are_cached_for_good(client: TestClient) -> None:
    bundles = sorted(Path(WEB_DIR / "_expo" / "static" / "js" / "web").glob("index-*.js"))
    assert bundles, "expected a hashed Expo web bundle"
    response = client.get("/_expo/static/js/web/" + bundles[0].name)
    assert response.status_code == 200
    assert response.headers.get("cache-control") == "public, max-age=31536000, immutable"


@needs_web
def test_hashed_asset_files_are_cached_for_good(client: TestClient) -> None:
    assets = sorted((WEB_DIR / "assets").rglob("*.jpg"))
    assert assets, "expected exported image assets"
    relative = assets[0].relative_to(WEB_DIR).as_posix()
    response = client.get("/" + relative)
    assert response.status_code == 200
    assert response.headers.get("cache-control") == "public, max-age=31536000, immutable"


@needs_web
def test_javascript_bundle_is_gzip_compressed(client: TestClient) -> None:
    bundles = sorted(Path(WEB_DIR / "_expo" / "static" / "js" / "web").glob("index-*.js"))
    assert bundles, "expected a hashed Expo web bundle"
    response = client.get(
        "/_expo/static/js/web/" + bundles[0].name,
        headers={"Accept-Encoding": "gzip"},
    )
    assert response.status_code == 200
    assert response.headers.get("content-encoding") == "gzip"


@needs_web
def test_index_html_paints_dark_before_the_bundle_runs(client: TestClient) -> None:
    html = client.get("/").text
    assert 'id="arena-instant-backdrop"' in html
    assert 'name="theme-color" content="#080b16"' in html
    assert "#080b16" in html.split("<body", 1)[1].split(">", 1)[0]

@needs_web
@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("path", [
    "/_expo/static/js/web/index-release-window-missing.js",
    "/assets/assets/release-window-missing.webp",
])
def test_missing_static_assets_are_not_cacheable(client: TestClient, method: str, path: str) -> None:
    response = client.request(method, path)
    assert response.status_code == 404
    assert response.headers.get("cache-control") == "no-store"
