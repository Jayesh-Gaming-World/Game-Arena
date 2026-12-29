"""Read-only list_lessons Feedback MCP tool."""
import json
import os
import subprocess
from pathlib import Path

import httpx
import pytest

from app import db, lesson_catalog, mcp_oauth
from test_feedback_mcp import (  # noqa: F401
    ORIGIN, call, client, github, rpc, sign_in,
)

ROOT = Path(__file__).resolve().parents[2]
FIELDS = {"feedback_id", "learning", "tags", "scope", "game", "pr", "updated_at", "matched"}


@pytest.fixture(autouse=True)
def clear_lessons_cache(monkeypatch):
    lesson_catalog.clear_cache()
    monkeypatch.delenv("GITHUB_TOKEN", raising=False)
    yield
    lesson_catalog.clear_cache()


@pytest.fixture()
def env(client, github):
    token = sign_in(client, github)[1]["access_token"]

    class Env:
        def add(self, learning="Keep controls visible.", tags=(), scope="arena_shell", game=None,
                message="Private player report", pr=None, table="private_feedback",
                created="2026-12-01 00:00:00+00", updated=None):
            with db.get_connection() as connection:
                row = connection.execute(
                    f"""INSERT INTO {table}
                        (priority, status, id, kind, message, reporter, platform, client_key, source, learning,
                         tags, scope, game, pr_details, implementation, created_at, updated_at)
                        VALUES ('P2', 'open', nextval(pg_get_serial_sequence('feedback','id')), 'bug', %s,
                                'Private Reporter', 'web', 'private-client-key', 'game', %s,
                                %s, %s, %s, %s, 'Private implementation', %s, %s)
                        RETURNING id""",
                    (message, learning, list(tags), scope, game, pr, created, updated),
                ).fetchone()
            lesson_catalog.clear_cache()
            return row["id"]

        def raw(self, **args):
            return call(client, token, "list_lessons", **args)

        def page(self, **args):
            result = self.raw(**args)
            assert result.get("isError") is not True, result
            return result["structuredContent"]

        def ids(self, **args):
            return [row["feedback_id"] for row in self.page(**args)["lessons"]]

        def error(self, **args):
            result = self.raw(**args)
            assert result.get("isError") is True, result
            return result["content"][0]["text"]

    e = Env()
    e.client = client
    e.token = token
    return e


def test_checked_in_map_is_valid_and_covers_repository_areas():
    data = json.loads(lesson_catalog.MAP_PATH.read_text())
    assert lesson_catalog.validate_map(data) is data
    files = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True)
    tracked = files.stdout.splitlines() if files.returncode == 0 else [
        str(p.relative_to(ROOT)) for p in (ROOT / "client" / "src").rglob("*") if p.is_file()
    ]
    mapping, _ = lesson_catalog.load_map()
    areas = set()
    for pattern, regex, entry in mapping["paths"]:
        assert lesson_catalog.compile_glob(pattern)
        areas.update(entry["area"])
        if files.returncode == 0:
            assert any(regex.fullmatch(path) for path in tracked), f"Mapping matches no tracked file: {pattern}"
    assert set(lesson_catalog.AREAS) <= areas
    assert set(data["presets"]) == set(lesson_catalog.PRESETS)


@pytest.mark.parametrize("pattern", ["", "/abs/**", "../secret", "a//b", "a/[bad", "a\\b", "a/b**"])
def test_invalid_mapping_globs_are_rejected(pattern):
    with pytest.raises(ValueError):
        lesson_catalog.compile_glob(pattern)


def test_map_validation_rejects_unknown_tags():
    data = json.loads(lesson_catalog.MAP_PATH.read_text())
    data["paths"]["client/App.tsx"]["area"] = ["unknown-area"]
    with pytest.raises(ValueError):
        lesson_catalog.validate_map(data)
    data = json.loads(lesson_catalog.MAP_PATH.read_text())
    data["presets"]["perf"]["quality"] = ["unknown-goal"]
    with pytest.raises(ValueError):
        lesson_catalog.validate_map(data)


@pytest.mark.parametrize("path,expected", [
    ("client/src/LiteLobby.tsx", "lobby"),
    ("client/src/club/Club.tsx", "multiplayer"),
    ("client/src/CourtHud.tsx", "hud"),
    ("client/src/hyperpuck/controls.ts", "controls"),
    ("backend/app/auth.py", "auth"),
    ("backend/app/presence.py", "presence"),
    ("client/src/shop/ArenaShop.tsx", "shop"),
    (".github/workflows/lobby-smoke.yml", "ci-queue"),
    ("backend/app/pr_lifecycle.py", "lifecycle"),
    ("docs/feedback-mcp.md", "docs"),
    ("README.md", "docs"),
])
def test_paths_map_to_area_tags(path, expected):
    areas = {area for _, entry in lesson_catalog.map_paths([path]) for area in entry["area"]}
    assert expected in areas


def test_glob_segments():
    assert lesson_catalog.compile_glob("client/src/*").fullmatch("client/src/a.ts")
    assert not lesson_catalog.compile_glob("client/src/*").fullmatch("client/src/a/b.ts")
    assert lesson_catalog.compile_glob("**/*.md").fullmatch("README.md")
    assert lesson_catalog.compile_glob("client/src/**").fullmatch("client/src/a/b.ts")


def test_returns_only_lessons_and_allowed_fields(env):
    """Lessons exclude empty learnings and never return the original private report fields."""
    linked = env.add(
        learning="Rule: Keep the shop responsive.",
        tags=["shop"],
        pr="https://github.com/Jayesh-Gaming-World/Game-Arena/pull/237 merged; private note",
    )
    legacy = env.add(learning="Legacy lesson.", tags=["shop"], table="feedback", pr="private unstructured note")
    env.add(learning=None, tags=["shop"])
    env.add(learning="", tags=["shop"])
    env.add(learning="   ", tags=["shop"])
    page = env.page(tags=["shop"])
    assert page["total"] == 2
    assert set(page) == {"lessons", "total", "next_cursor"}
    rows = {row["feedback_id"]: row for row in page["lessons"]}
    assert set(rows) == {linked, legacy}
    assert all(set(row) == FIELDS for row in rows.values())
    assert rows[linked]["pr"] == {
        "number": 237, "url": "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/237"}
    assert rows[legacy]["pr"] is None
    assert rows[linked]["learning"] == "Rule: Keep the shop responsive."
    assert rows[linked]["updated_at"] == "2026-12-01 00:00:00"
    encoded = json.dumps(page)
    for private in ("Private player report", "Private Reporter", "private-client-key",
                    "Private implementation", "private note", "private unstructured note"):
        assert private not in encoded
    assert lesson_catalog.linked_pr("PR #80")["number"] == 80
    assert lesson_catalog.linked_pr("https://github.com/other/repo/pull/80") is None


def test_tag_filters_any_and_all(env):
    both = env.add("Both tags", tags=["hud", "mobile"])
    hud = env.add("Only hud", tags=["hud"])
    env.add("Only shop", tags=["shop"])
    assert set(env.ids(tags=["hud", "mobile"])) == {both, hud}
    assert set(env.ids(tags=["HUD", "mobile"], tags_mode="any")) == {both, hud}
    assert env.ids(tags=["hud", "mobile"], tags_mode="all") == [both]
    assert env.page(tags=["hud"])["lessons"][0]["matched"] == "tag:hud"


def test_scope_game_and_text_filters(env):
    a = env.add("Synchronize RECONNECTS", scope="multiplayer", game="hyper_puck", message="Network trouble")
    b = env.add("Keep the ball visible", scope="single_game", game="basketball", message="Hoops CAMERA issue")
    c = env.add("Shared accessibility rule", scope="all_games", tags=["fast-hoops"])
    env.add(learning=None, scope="multiplayer", game="hyper_puck", message="reconnects")
    assert env.ids(scope="multiplayer") == [a]
    assert env.ids(game="Hyper Puck") == [a]
    assert set(env.ids(game="fast_hoops")) == {b, c}
    assert env.ids(q="reconnects") == [a]
    assert env.ids(q="camera ISSUE") == [b]
    assert env.ids(q="camera", scope="multiplayer") == []
    assert env.ids(q="100%") == []
    assert env.page(scope="multiplayer")["lessons"][0]["matched"] == "scope:multiplayer"
    assert env.page(game="hyper_puck")["lessons"][0]["matched"] == "game:hyper_puck"
    assert env.page(q="camera")["lessons"][0]["matched"] == "q"


def test_smart_paths_include_area_game_scope_and_all_games(env):
    shop = env.add("Shop lesson", tags=["shop"])
    game = env.add("Hoops lesson", scope="single_game", game="fast_hoops")
    other_game = env.add("Other game lesson", scope="single_game", game="cricket")
    shared = env.add("Shared lesson", scope="all_games")
    multi = env.add("Multiplayer lesson", scope="multiplayer")
    env.add("Unrelated lesson", tags=["auth"])

    page = env.page(paths=["client/src/shop/ArenaShop.tsx", "client/src/Court.tsx"])
    rows = {r["feedback_id"]: r["matched"] for r in page["lessons"]}
    assert set(rows) == {shop, game, shared}
    assert rows[shop] == "area:shop via client/src/shop/**"
    assert rows[game] == "game:fast_hoops via client/src/Court*"
    assert rows[shared] == "all_games"
    assert other_game not in rows

    page = env.page(paths=["client/src/club/Club.tsx"])
    rows = {r["feedback_id"]: r["matched"] for r in page["lessons"]}
    assert set(rows) == {multi, shared}
    assert rows[multi] == "scope:multiplayer via client/src/club/**"
    assert env.ids(paths=["unknown/file.txt"]) == [shared]


@pytest.fixture()
def github_api(monkeypatch):
    state = {"requests": [], "pages": {}, "status": 200, "raise": False}
    real_client = httpx.Client

    def handler(request):
        state["requests"].append(request)
        if state["raise"]:
            raise httpx.ConnectError("private upstream detail", request=request)
        page = int(request.url.params["page"])
        return httpx.Response(state["status"], json=state["pages"].get(page, []))

    monkeypatch.setattr(lesson_catalog.httpx, "Client",
                        lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    return state


def test_pr_number_reads_github_files_including_renames(env, github_api, monkeypatch):
    shop = env.add("Shop lesson", tags=["shop"])
    lobby = env.add("Lobby lesson", tags=["lobby"])
    env.add("Unrelated", tags=["auth"])
    monkeypatch.setattr(lesson_catalog, "GITHUB_PAGE_SIZE", 1)
    github_api["pages"] = {
        1: [{"filename": "client/src/shop/ArenaShop.tsx"}],
        2: [{"filename": "unknown.txt", "previous_filename": "client/src/LiteLobby.tsx"}],
        3: [],
    }
    monkeypatch.setenv("GITHUB_TOKEN", "test-github-token")
    page = env.page(pr_number=42)
    assert {r["feedback_id"] for r in page["lessons"]} == {shop, lobby}
    requests = github_api["requests"]
    assert len(requests) == 3
    assert all(r.method == "GET" for r in requests)
    assert all(r.url.path == "/repos/Jayesh-Gaming-World/Game-Arena/pulls/42/files" for r in requests)
    assert requests[0].headers["Authorization"] == "Bearer test-github-token"

    # A cached query does not call GitHub again.
    assert env.page(pr_number=42) == page
    assert len(github_api["requests"]) == 3

    monkeypatch.delenv("GITHUB_TOKEN")
    lesson_catalog.clear_cache()
    github_api["pages"] = {1: []}
    env.page(pr_number=42)
    assert "Authorization" not in github_api["requests"][-1].headers


@pytest.mark.parametrize("failure", [404, 403, 500, "network", "unconfigured"])
def test_pr_number_errors_tell_caller_to_pass_paths(env, github_api, monkeypatch, failure):
    if failure == "network":
        github_api["raise"] = True
    elif failure == "unconfigured":
        monkeypatch.setattr(lesson_catalog, "REPOSITORY", "")
    else:
        github_api["status"] = failure
    message = env.error(pr_number=42)
    assert "Pass paths" in message
    assert "private upstream detail" not in message
    assert not lesson_catalog._cache


@pytest.mark.parametrize("preset,tag,scope", [
    ("new_game", "game-feel", "single_game"),
    ("ui_change", "accessibility", "arena_shell"),
    ("multiplayer", "netcode", "multiplayer"),
    ("ci_change", "delivery", "arena_shell"),
    ("perf", "perf-runtime", "single_game"),
])
def test_presets(env, preset, tag, scope):
    wanted = env.add("Wanted lesson", tags=[tag], scope=scope)
    env.add("Unrelated auth lesson", tags=["auth"], scope="arena_shell")
    page = env.page(preset=preset)
    assert [(r["feedback_id"], r["matched"]) for r in page["lessons"]] == [(wanted, f"preset:{preset}")]


def test_manual_filters_narrow_smart_mode_and_presets(env):
    a = env.add("Keep lobby fast", tags=["lobby", "perf-load", "blocker"], scope="arena_shell")
    b = env.add("Keep lobby pretty", tags=["lobby", "visual-polish"], scope="arena_shell")
    c = env.add("Keep every game fast", tags=["perf-load"], scope="all_games", game="cricket")
    assert env.ids(paths=["client/src/LiteLobby.tsx"], tags=["perf-load", "blocker"], tags_mode="all") == [a]
    assert set(env.ids(paths=["client/src/LiteLobby.tsx"], preset="perf", tags=["perf-load"])) == {a, c}
    assert env.ids(preset="perf", scope="all_games") == [c]
    assert env.ids(preset="perf", game="cricket") == [c]
    assert env.ids(preset="ui_change", q="pretty") == [b]


def test_ranking_blockers_then_repeated_then_newest(env):
    old = env.add("Old lesson", tags=["hud"], updated="2026-12-02 00:00:00+00")
    newest = env.add("Newest lesson", tags=["hud"], updated="2026-12-05 00:00:00+00")
    duplicate1 = env.add("Repeated lesson", tags=["hud"], updated="2026-12-01 00:00:00+00")
    duplicate2 = env.add("Repeated lesson", tags=["hud"], updated="2026-12-03 00:00:00+00")
    reviewed = env.add("Reviewed lesson", tags=["hud"], updated="2026-12-01 00:00:00+00")
    blocker = env.add("Blocking lesson", tags=["hud", "blocker"], updated="2026-11-01 00:00:00+00")
    tie = env.add("Newest tied lesson", tags=["hud"], updated="2026-12-05 00:00:00+00")

    from app import review_knowledge
    review_knowledge.init_review_knowledge()
    with db.get_connection() as connection:
        rule = review_knowledge._upsert_rule(connection, "Reviewed lesson")
        for n in (910001, 910002):
            connection.execute(
                """INSERT INTO review_knowledge_rounds
                   (pr_number, review_id, reviewed_sha, reviewer_login, author_login, author_actor, state, submitted_at)
                   VALUES (%s,%s,'sha','reviewer','author','human','APPROVED',NOW())""",
                (n, n),
            )
            connection.execute(
                "INSERT INTO review_knowledge_round_hits (pr_number, review_id, rule_id) VALUES (%s,%s,%s)",
                (n, n, rule),
            )
    try:
        lesson_catalog.clear_cache()
        assert env.ids(tags=["hud"]) == [blocker, reviewed, duplicate2, duplicate1, tie, newest, old]
    finally:
        with db.get_connection() as connection:
            connection.execute("DELETE FROM review_knowledge_round_hits WHERE rule_id=%s", (rule,))
            connection.execute("DELETE FROM review_knowledge_rounds WHERE pr_number IN (910001,910002)")


def test_pagination_default_and_maximum(env):
    created = [env.add(f"Lesson number {i}", tags=["docs"]) for i in range(27)]
    first = env.page(tags=["docs"])
    assert len(first["lessons"]) == 15
    assert first["total"] == 27
    assert first["next_cursor"]
    second = env.page(tags=["docs"], cursor=first["next_cursor"])
    assert len(second["lessons"]) == 12
    assert second["next_cursor"] is None
    combined = [r["feedback_id"] for r in first["lessons"] + second["lessons"]]
    assert combined == list(reversed(created))
    assert len(env.page(tags=["docs"], limit=25)["lessons"]) == 25
    assert env.ids(tags=["docs"], limit=2, offset=25) == combined[25:]
    assert env.page(tags=["docs"], offset=100)["lessons"] == []
    for bad in (0, 26, 50, -1, True, "15", 1.5):
        assert "limit" in env.error(tags=["docs"], limit=bad)
    assert "cursor" in env.error(tags=["hud"], cursor=first["next_cursor"])
    assert "cursor" in env.error(tags=["docs"], cursor="bad")
    assert env.error(tags=["docs"], cursor=first["next_cursor"], offset=0)


@pytest.mark.parametrize("args", [
    {}, {"limit": 5}, {"tags": []}, {"paths": [], "q": "  "}, {"tags_mode": "all"},
])
def test_unfiltered_calls_are_refused(env, monkeypatch, args):
    def fail():
        raise AssertionError("An unfiltered call must not query the database")
    monkeypatch.setattr(lesson_catalog, "_load_rows", fail)
    message = env.error(**args)
    for name in ("pr_number", "paths", "preset", "tags", "scope", "game", "q"):
        assert name in message


@pytest.mark.parametrize("args", [
    {"pr_number": 0}, {"pr_number": True}, {"pr_number": "1"},
    {"paths": ["../secret"]}, {"paths": ["/etc/passwd"]}, {"paths": "client/App.tsx"},
    {"tags": [3]}, {"tags": "hud"}, {"tags": ["hud"], "tags_mode": "none"},
    {"preset": "unknown"}, {"scope": "unknown"}, {"q": "\x00"}, {"q": "x" * 201},
    {"q": "hello", "offset": -1}, {"q": "hello", "unknown": 1},
])
def test_invalid_arguments_are_refused(env, args):
    env.error(**args)


def test_result_cache_hits_expiry_and_normalization(env, monkeypatch):
    first = env.add("Original lesson", tags=["hud", "mobile"])
    second = env.add("Second lesson", tags=["mobile"])
    loads = []
    original = lesson_catalog._load_rows

    def counted():
        loads.append(1)
        return original()

    monkeypatch.setattr(lesson_catalog, "_load_rows", counted)
    clock = [1000.0]
    monkeypatch.setattr(lesson_catalog, "monotonic", lambda: clock[0])

    page = env.page(tags=["hud", "mobile"], limit=1)
    assert len(loads) == 1
    with db.get_connection() as connection:
        connection.execute("UPDATE private_feedback SET learning='Changed lesson' WHERE id=%s", (first,))
    cached = env.page(tags=["MOBILE", "hud", "mobile"], limit=2)
    assert len(loads) == 1
    assert {r["learning"] for r in cached["lessons"]} == {"Original lesson", "Second lesson"}

    clock[0] += lesson_catalog.CACHE_TTL - 1
    env.page(tags=["hud", "mobile"])
    assert len(loads) == 1
    clock[0] += 1
    fresh = env.page(tags=["hud", "mobile"])
    assert len(loads) == 2
    assert {r["feedback_id"]: r["learning"] for r in fresh["lessons"]}[first] == "Changed lesson"
    assert page["lessons"][0]["feedback_id"] == second


def test_feedback_update_records_timestamp_and_invalidates_cache(env):
    report = env.add("Original lesson", tags=["hud"])
    assert env.page(tags=["hud"])["lessons"][0]["updated_at"] == "2026-12-01 00:00:00"
    result = call(env.client, env.token, "triage_feedback", id=report, learning="Updated lesson")
    assert result.get("isError") is not True, result
    row = env.page(tags=["hud"])["lessons"][0]
    assert row["learning"] == "Updated lesson"
    assert row["updated_at"] > "2026-12-01 00:00:00"


def test_map_cache_loads_once_and_reloads_on_change(env, monkeypatch, tmp_path):
    path = tmp_path / "areas.json"
    data = json.loads(lesson_catalog.MAP_PATH.read_text())
    path.write_text(json.dumps(data))
    monkeypatch.setattr(lesson_catalog, "MAP_PATH", path)
    reads = []
    original = Path.read_text

    def counted(self, *args, **kwargs):
        if self == path:
            reads.append(1)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", counted)
    shop = env.add("Shop lesson", tags=["shop"])
    assert env.ids(paths=["custom/file.txt"]) == []
    assert env.ids(paths=["client/src/shop/ArenaShop.tsx"]) == [shop]
    assert len(reads) == 1

    data["paths"]["custom/**"] = {"area": ["shop"], "game": [], "scope": ["arena_shell"]}
    path.write_text(json.dumps(data))
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert env.ids(paths=["custom/file.txt"]) == [shop]
    assert len(reads) == 2


def test_list_lessons_uses_same_read_access_as_list_feedback(client, github):
    _, reader = sign_in(client, github, "readerdev")
    token = reader["access_token"]
    tools = {t["name"]: t for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
    tool = tools["list_lessons"]
    assert tool["annotations"]["readOnlyHint"] is True
    assert tool["annotations"]["destructiveHint"] is False
    assert tool["securitySchemes"] == tools["list_feedback"]["securitySchemes"]
    assert call(client, token, "list_lessons", preset="perf")["isError"] is False

    anonymous = client.post("/mcp", json={
        "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "list_lessons", "arguments": {"preset": "perf"}},
    })
    assert anonymous.status_code == 401

    identity = mcp_oauth.Identity(login="jayeshvenkat", user_id="101", scopes=frozenset({mcp_oauth.WRITE}))
    from app import feedback_mcp
    denied = feedback_mcp._tool_result("list_lessons", {"preset": "perf"}, identity, ORIGIN)
    assert denied["isError"] is True
