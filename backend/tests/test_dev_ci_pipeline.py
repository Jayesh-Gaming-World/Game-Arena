"""Developer > CI Pipeline: queue states, workflow graph building, job mapping, cache and access."""
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest

from app import dev_ci_pipeline as pipeline
from app import dev_ci_run_map as run_map
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures

ROOT = Path(__file__).resolve().parents[2]
NOW = datetime(2026, 12, 29, 20, 30, tzinfo=timezone.utc)
SHA = "a" * 40

FIXTURE_ROOT = """
name: Fixture
on: push
jobs:
  plan:
    name: plan
    runs-on: ubuntu-24.04
  admission:
    name: ci-admission
    needs: plan
  lint:
    # a gate with no needs
    runs-on: ubuntu-24.04
  suites:
    name: ${{ matrix.check }}
    needs: [plan, admission]
    strategy:
      fail-fast: false
      matrix:
        check: [a, b]
  called:
    name: called
    needs: [plan, admission]
    uses: ./.github/workflows/called.yml
  done:
    needs: [suites, called, lint]
"""

FIXTURE_CALLED = """
name: Called
on: workflow_call
jobs:
  inner-plan:
    name: Inner plan
  inner-matrix:
    name: Inner / ${{ matrix.group }}
    needs: inner-plan
    strategy:
      matrix:
        group: [x, y]
"""


def job(name, status="completed", conclusion="success", start="2026-12-29T20:00:00Z", end="2026-12-29T20:01:05Z", steps=None, jid=1):
    return {"id": jid, "name": name, "status": status, "conclusion": conclusion, "started_at": start,
            "completed_at": end if status == "completed" else None,
            "html_url": f"https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/1/job/{jid}", "steps": steps or []}


def fixture_graph(api_jobs):
    root = run_map.parse_workflow_jobs(FIXTURE_ROOT)
    called = {"called": run_map.parse_workflow_jobs(FIXTURE_CALLED)}
    graph = run_map.build_run_graph(root, called, api_jobs, NOW)
    graph["leaves_copy"] = graph.pop("leaves")
    return graph


def nodes_by_id(graph):
    return {n["id"]: n for n in graph["nodes"]}


def test_fixture_workflow_parses_jobs_needs_matrix_and_uses():
    jobs = run_map.parse_workflow_jobs(FIXTURE_ROOT)
    assert list(jobs) == ["plan", "admission", "lint", "suites", "called", "done"]
    assert jobs["admission"]["needs"] == ["plan"]
    assert jobs["suites"]["needs"] == ["plan", "admission"] and jobs["suites"]["matrix"] is True
    assert jobs["called"]["uses"] == "./.github/workflows/called.yml"
    assert jobs["lint"]["name"] == "lint" and jobs["lint"]["needs"] == []
    assert jobs["done"]["needs"] == ["suites", "called", "lint"]


def test_fixture_workflow_builds_graph_columns_cards_and_edges():
    graph = fixture_graph([])
    nodes = nodes_by_id(graph)
    assert set(nodes) == {"plan", "admission", "lint", "suites", "called.inner-plan", "called.inner-matrix", "done"}
    assert nodes["suites"]["label"] == "Matrix: suites"
    assert nodes["called.inner-matrix"]["label"] == "Matrix: called / inner-matrix"
    assert nodes["called.inner-plan"]["label"] == "called / Inner plan"
    edges = {(e["from"], e["to"]) for e in graph["node_edges"]}
    assert edges == {
        ("plan", "admission"), ("plan", "suites"), ("admission", "suites"),
        ("plan", "called.inner-plan"), ("admission", "called.inner-plan"),
        ("called.inner-plan", "called.inner-matrix"),
        ("suites", "done"), ("called.inner-matrix", "done"), ("lint", "done"),
    }
    column = {n: c["column"] for c in graph["cards"] for n in c["nodes"]}
    assert column["plan"] == 0 and column["lint"] == 0
    assert column["admission"] == 1
    assert column["suites"] == 2 and column["called.inner-plan"] == 2
    assert column["called.inner-matrix"] == 3
    assert column["done"] == 4
    # Workflow jobs with no API job are pending, never invented.
    assert all(n["state"] == "pending" for n in graph["nodes"])


def test_jobs_api_maps_states_durations_and_matrix_counts():
    api = [
        job("plan", jid=1),
        job("ci-admission", start="2026-12-29T20:01:05Z", end="2026-12-29T20:01:08Z", jid=2),
        job("lint", "completed", "skipped", jid=3),
        job("a", jid=4),
        job("b", "in_progress", None, start="2026-12-29T20:28:00Z", jid=5),
        job("called / Inner plan", jid=6),
        job("called / Inner / x", "completed", "failure", jid=7, steps=[
            {"name": "Run tests", "conclusion": "failure", "number": 4}]),
        job("called / Inner / y", "queued", None, start=None, jid=8),
    ]
    graph = fixture_graph(api)
    nodes = nodes_by_id(graph)
    assert nodes["plan"]["state"] == "passed" and nodes["plan"]["duration_seconds"] == 65
    assert nodes["admission"]["duration_seconds"] == 3
    assert nodes["lint"]["state"] == "skipped" and nodes["lint"]["duration_seconds"] is None
    suites = nodes["suites"]
    assert suites["total"] == 2 and suites["completed"] == 1
    assert suites["state"] == "running"
    assert nodes["b" if "b" in nodes else "suites"]["entries"][1]["duration_seconds"] == 120  # running: now - started_at
    inner = nodes["called.inner-matrix"]
    assert inner["total"] == 2 and inner["completed"] == 1 and inner["state"] == "failed"
    assert [e["name"] for e in inner["entries"]] == ["Inner / x", "Inner / y"]
    assert inner["entries"][0]["failed_step"] == {
        "name": "Run tests", "number": 4,
        "log_url": "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/1/job/7#step:4:1",
    }
    assert inner["entries"][1]["state"] == "queued"
    assert nodes["done"]["state"] == "pending"
    summary = run_map.summarize(graph["leaves_copy"])
    assert summary["passed"] == 4 and summary["running"] == 1 and summary["failed"] == 1
    assert summary["skipped"] == 1 and summary["waiting"] == 1


def test_skipped_reusable_caller_marks_inner_jobs_skipped_without_extra_boxes():
    api = [
        job("plan", "completed", "skipped", jid=1),
        job("called", "completed", "skipped", jid=2),
        job("lint", jid=3),
    ]
    graph = fixture_graph(api)
    nodes = nodes_by_id(graph)
    assert not any(n.startswith("other:") for n in nodes)
    assert nodes["called.inner-plan"]["state"] == "skipped"
    assert nodes["called.inner-matrix"]["state"] == "skipped"
    # The skipped caller job still counts once in the run summary.
    summary = run_map.summarize(graph["leaves_copy"])
    assert summary["skipped"] == 2 and summary["passed"] == 1


def test_unstarted_reusable_caller_leaves_inner_jobs_pending():
    graph = fixture_graph([job("called", "queued", None, start=None, jid=2)])
    nodes = nodes_by_id(graph)
    assert nodes["called.inner-plan"]["state"] == "pending"
    assert nodes["called.inner-matrix"]["state"] == "pending"
    assert not any(n.startswith("other:") for n in nodes)


def test_gate_fail_fast_jobs_missing_from_the_workflow_file_are_not_lobby_matrix_legs():
    api = [job("plan", jid=1), job("a", jid=2), job("b", "queued", None, start=None, jid=3),
           job("gate-fail-fast (watchdog)", "completed", "skipped", jid=4)]
    graph = fixture_graph(api)
    nodes = nodes_by_id(graph)
    assert [e["name"] for e in nodes["suites"]["entries"]] == ["a", "b"]
    assert nodes["suites"]["total"] == 2
    assert nodes["other:gate-fail-fast (watchdog)"]["state"] == "skipped"


def test_real_lobby_workflow_matches_github_run_graph_shape():
    root = run_map.parse_workflow_jobs((ROOT / ".github/workflows/lobby-smoke.yml").read_text())
    called = {c: run_map.parse_workflow_jobs((ROOT / root[c]["uses"][2:]).read_text()) for c in root if root[c].get("uses")}
    graph = run_map.build_run_graph(root, called, [], NOW)
    column = {n: c["column"] for c in graph["cards"] for n in c["nodes"]}
    assert {n for n, col in column.items() if col == 0} == {"plan", "enforce-rules", "security", "game-performance", "watchdog"}
    assert column["plan"] < column["ci-admission"] < column["production-alias"] < column["notify-green"]
    assert column["notify-green"] == max(column.values())
    assert not {"browser", "lobby", "multiplayer.multiplayer-plan"} & set(column)


def test_real_browser_workflow_matches_github_run_graph_shape():
    root = run_map.parse_workflow_jobs((ROOT / ".github/workflows/browser-tests.yml").read_text())
    called = {c: run_map.parse_workflow_jobs((ROOT / root[c]["uses"][2:]).read_text()) for c in root if root[c].get("uses")}
    graph = run_map.build_run_graph(root, called, [], NOW)
    column = {n: c["column"] for c in graph["cards"] for n in c["nodes"]}
    assert {n for n, col in column.items() if col == 0} == {"resolve-ref"}
    shared = [c for c in graph["cards"] if set(c["nodes"]) == {"browser", "preview.preview"}]
    assert len(shared) == 1
    labels = {n["id"]: n["label"] for n in graph["nodes"]}
    assert labels["lobby"] == "Matrix: lobby"
    assert labels["multiplayer.multiplayer-suites"] == "Matrix: multiplayer / multiplayer-suites"
    assert column["multiplayer.multiplayer-plan"] < column["multiplayer.multiplayer-build"] < column["multiplayer.multiplayer-suites"] < column["multiplayer.two-players"]
    assert column["resolve-ref"] < column["plan"]
    assert column["notify-browser-failure"] == max(column.values())


def pull(number, draft=False, labels=(), body="", sha=SHA):
    return {"number": number, "title": f"PR {number}", "draft": draft, "body": body,
            "labels": [{"name": l} for l in labels], "head": {"sha": sha, "ref": f"b{number}"},
            "user": {"login": "jayeshVenkat"}, "updated_at": "2026-12-29T20:00:00Z"}


BODY = "Feedback: `#12`\nLifecycle-Owner: jayeshVenkat (grok-bot)\nRules: abc\n\n<!-- Lifecycle-Owner: nobody (human) -->\n"


def test_lifecycle_owner_parsed_from_body_ignoring_comments():
    assert pipeline.lifecycle_owner(BODY, "jayeshVenkat") == "jayeshvenkat (grok-bot)"
    assert pipeline.lifecycle_owner("no header", "jayeshVenkat") is None
    assert pipeline.lifecycle_owner(None, "jayeshVenkat") is None




class TestQueueState:
    def test_admitted_label_wins(self):
        assert pipeline.queue_state(pull(1, draft=True, labels=["ci:admitted"]), "dirty", {"ci-conflict"}) == "admitted"

    def test_conflicting_from_mergeable_state_or_note(self):
        assert pipeline.queue_state(pull(1, draft=True), "dirty", set()) == "conflicting"
        assert pipeline.queue_state(pull(1), "clean", {"ci-conflict"}) == "conflicting"

    def test_ci_stopped_needs_main_and_review_changes_notes(self):
        assert pipeline.queue_state(pull(1, draft=True), "clean", {"ci-stopped"}) == "ci_stopped"
        assert pipeline.queue_state(pull(1, draft=True), "clean", {"ci-needs-main"}) == "needs_main"
        assert pipeline.queue_state(pull(1), "clean", {"ci-review-changes"}) == "review_changes"

    def test_draft_and_ready_waiting(self):
        assert pipeline.queue_state(pull(1, draft=True), "clean", set()) == "draft"
        assert pipeline.queue_state(pull(1, draft=False), "clean", set()) == "ready_waiting"
        assert pipeline.queue_state(pull(1, draft=False), None, set()) == "ready_waiting"


def test_notes_only_count_for_the_current_head():
    comments = [
        {"issue_url": "https://api.github.com/repos/x/y/issues/5", "body": f"<!-- ci-stopped:{SHA} --> stopped"},
        {"issue_url": "https://api.github.com/repos/x/y/issues/6", "body": f"<!-- ci-stopped:{'b' * 40} --> old head"},
    ]
    notes = pipeline.notes_by_pr(comments)
    rows = [pipeline._row(pull(5), "clean", notes.get(5, set())), pipeline._row(pull(6), "clean", notes.get(6, set()))]
    assert rows[0]["state"] == "ci_stopped"
    assert rows[1]["state"] == "ready_waiting"


def mock_github(routes, calls):
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path + ("?" + request.url.query.decode() if request.url.query else ""))
        key = request.url.path
        for pattern, response in routes.items():
            if key.endswith(pattern):
                return response(request) if callable(response) else httpx.Response(200, json=response)
        return httpx.Response(404, json={"message": "not found"})
    return httpx.MockTransport(handler)


def queue_routes():
    return {
        "/pulls": [
            pull(10, labels=["ci:admitted"], body=BODY),
            pull(11, draft=True),
            pull(12, draft=False),
            pull(13, draft=True),
        ],
        "/pulls/11": {"mergeable_state": "clean"},
        "/pulls/12": {"mergeable_state": "clean"},
        "/pulls/13": {"mergeable_state": "dirty"},
        "/issues/comments": [],
        "/runs": {"workflow_runs": [{"id": 99, "head_sha": SHA, "status": "completed", "conclusion": "success",
                                   "html_url": "https://github.com/Jayesh-Gaming-World/Game-Arena/actions/runs/99"}]},
    }


def test_build_queue_groups_open_pulls_with_mocked_github():
    calls = []
    with httpx.Client(transport=mock_github(queue_routes(), calls)) as c:
        queue = pipeline.build_queue(c, NOW)
    groups = {g["key"]: [p["number"] for p in g["pulls"]] for g in queue["groups"]}
    assert groups["admitted"] == [10]
    assert groups["draft"] == [11]
    assert groups["ready_waiting"] == [12]
    assert groups["conflicting"] == [13]
    admitted = queue["groups"][0]["pulls"][0]
    assert admitted["lifecycle_owner"] == "jayeshvenkat (grok-bot)" and admitted["head_sha"] == SHA
    assert queue["main"]["run_id"] == 99
    assert not any("/pulls/10" in call for call in calls)  # admitted PRs need no mergeable lookup


def test_endpoints_require_developer_and_cache(client, dev, monkeypatch):
    pipeline.reset_cache()
    assert client.get("/api/dev/ci-pipeline").status_code == 401
    assert client.get("/api/dev/ci-pipeline/main").status_code == 401
    assert client.get("/api/dev/ci-pipeline/pulls/10").status_code == 401
    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    assert client.get("/api/dev/ci-pipeline", headers=player).status_code == 403

    calls = []
    transport = mock_github(queue_routes(), calls)
    real_client = httpx.Client
    monkeypatch.setattr(pipeline.httpx, "Client", lambda **kw: real_client(transport=transport))
    first = client.get("/api/dev/ci-pipeline", headers=dev)
    assert first.status_code == 200, first.text
    assert first.json()["cached"] is False
    count = len(calls)
    second = client.get("/api/dev/ci-pipeline", headers=dev)
    assert second.json()["cached"] is True
    assert len(calls) == count  # served from the server cache, no new GitHub request
    assert "GITHUB_TOKEN" not in second.text
    pipeline.reset_cache()


def test_github_failure_returns_502_without_leaking(client, dev, monkeypatch):
    pipeline.reset_cache()
    transport = httpx.MockTransport(lambda request: httpx.Response(403, json={"message": "rate"}))
    real_client = httpx.Client
    monkeypatch.setattr(pipeline.httpx, "Client", lambda **kw: real_client(transport=transport))
    res = client.get("/api/dev/ci-pipeline", headers=dev)
    assert res.status_code == 502
    assert "rate limit" in res.json()["detail"]
    pipeline.reset_cache()


def test_workflow_files_are_read_at_the_head_sha_and_cached(monkeypatch):
    run_map.reset_cache()
    seen = []

    def handler(request):
        seen.append(str(request.url))
        return httpx.Response(200, text=FIXTURE_ROOT)
    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        gh = run_map.GitHub(c)
        assert run_map._workflow_text(gh, ".github/workflows/lobby-smoke.yml", SHA) == FIXTURE_ROOT
        assert run_map._workflow_text(gh, ".github/workflows/lobby-smoke.yml", SHA) == FIXTURE_ROOT
        assert run_map._workflow_text(gh, ".github/workflows/lobby-smoke.yml", "short") is None
    assert len(seen) == 1
    assert f"ref={SHA}" in seen[0] and "/contents/.github/workflows/lobby-smoke.yml" in seen[0]

def test_main_includes_latest_separate_browser_run_from_its_own_revision():
    browser_sha = "b" * 40
    lobby_run = {"id": 99, "name": "Lobby startup", "path": run_map.WORKFLOW_PATH, "head_sha": SHA,
                 "status": "completed", "conclusion": "success"}
    browser_run = {"id": 100, "name": "Browser tests", "path": ".github/workflows/browser-tests.yml",
                   "head_sha": browser_sha, "status": "in_progress", "conclusion": None, "event": "schedule"}
    reads = []

    def workflow(request):
        ref = request.url.params.get("ref")
        path = request.url.path.split("/contents/", 1)[1]
        reads.append((path, ref))
        # The lobby run predates the split; each run must use its own revision.
        if ref == SHA and path == run_map.WORKFLOW_PATH:
            return httpx.Response(200, text="name: Old lobby\non: push\njobs:\n  plan:\n    runs-on: ubuntu-latest\n")
        assert ref == browser_sha
        return httpx.Response(200, text=(ROOT / path).read_text())

    routes = {
        "/actions/workflows/lobby-smoke.yml/runs": lambda request: httpx.Response(200, json={"workflow_runs": [lobby_run]}),
        "/actions/workflows/browser-tests.yml/runs": lambda request: httpx.Response(200, json={"workflow_runs": [browser_run]})
            if request.url.params.get("branch") == "main" else httpx.Response(500),
        "/actions/runs/99/jobs": {"jobs": [job("plan", jid=1)]},
        "/actions/runs/100/jobs": {"jobs": [job("resolve-ref", "in_progress", None, end=None, jid=2)]},
    }

    def handler(request):
        for suffix, value in routes.items():
            if request.url.path.endswith(suffix):
                return value(request) if callable(value) else httpx.Response(200, json=value)
        if "/contents/" in request.url.path:
            return workflow(request)
        return httpx.Response(404)

    run_map.reset_cache()
    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        data = pipeline.build_main_runs(c, NOW)
    assert [n["id"] for n in data["run"]["graph"]["nodes"]] == ["plan"]
    assert len(data["other_runs"]) == 1
    browser = data["other_runs"][0]
    assert browser["run_id"] == 100 and browser["head_sha"] == browser_sha
    assert browser["workflow_path"] == ".github/workflows/browser-tests.yml"
    assert browser["graph_source"] == "workflow"
    nodes = {n["id"]: n for n in browser["graph"]["nodes"]}
    assert {"resolve-ref", "plan", "browser-build", "lobby", "browser", "multiplayer.multiplayer-plan",
            "preview.preview", "notify-browser-failure"} <= set(nodes)
    assert nodes["resolve-ref"]["state"] == "running"
    assert (".github/workflows/browser-tests.yml", browser_sha) in reads


@pytest.mark.parametrize("browser_response", [404, 200, 502])
def test_main_handles_missing_or_unavailable_browser_tests(browser_response):
    lobby_run = {"id": 99, "name": "Lobby startup", "path": run_map.WORKFLOW_PATH, "head_sha": SHA,
                 "status": "completed", "conclusion": "success"}

    def handler(request):
        path = request.url.path
        if path.endswith("/actions/workflows/browser-tests.yml/runs"):
            return httpx.Response(browser_response, json={"workflow_runs": []})
        if path.endswith("/actions/workflows/lobby-smoke.yml/runs"):
            return httpx.Response(200, json={"workflow_runs": [lobby_run]})
        if path.endswith("/actions/runs/99/jobs"):
            return httpx.Response(200, json={"jobs": [job("plan", jid=1)]})
        if "/contents/" in path:
            return httpx.Response(200, text=(ROOT / path.split("/contents/", 1)[1]).read_text())
        return httpx.Response(404)

    run_map.reset_cache()
    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        data = pipeline.build_main_runs(c, NOW)
    assert data["run"]["run_id"] == 99
    assert data["other_runs"] == []
    if browser_response == 502:
        assert data["other_runs_error"]
    else:
        assert not data.get("other_runs_error")
