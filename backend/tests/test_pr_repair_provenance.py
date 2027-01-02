"""Public exact-head CI reader: real HTTP route and a disposable database."""
import pytest

from app import pr_lifecycle, pr_repair_provenance as provenance
from test_dev_mode import client  # noqa: F401 - real application fixture

pytestmark = pytest.mark.reuse_schema

PR = 39201
HEAD = "a" * 40
PATH = f"/api/pr-repair-provenance/{PR}/{HEAD}"
EVIDENCE = {
    "repository": pr_lifecycle.REPOSITORY, "pr_number": PR, "head_sha": HEAD,
    "owner_login": "synthetic-owner", "owner_actor": "synthetic-owner-bot",
    "delegate_login": "synthetic-maintainer", "delegate_github_user_id": "39201",
}


@pytest.fixture(autouse=True)
def isolate_rate_limit(monkeypatch):
    monkeypatch.setattr(provenance, "_rate_window", -1)
    monkeypatch.setattr(provenance, "_rate_total", 0)
    monkeypatch.setattr(provenance, "_rate_clients", {})
    monkeypatch.setattr(provenance, "monotonic", lambda: 120.0)


def test_exact_candidate_public_read_exposes_only_minimal_identity(client, monkeypatch):
    calls = []

    def lookup(number, sha):
        calls.append((number, sha))
        return EVIDENCE | {"claim_token": "secret", "generation": 2, "worker_id": "private"}

    monkeypatch.setattr(pr_lifecycle, "get_repair_provenance", lookup)
    response = client.get(PATH)
    assert response.status_code == 200
    assert response.headers["cache-control"] == provenance.NO_STORE["Cache-Control"]
    assert response.json() == EVIDENCE
    assert calls == [(PR, HEAD)]


def test_unknown_candidate_is_not_cached(client):
    response = client.get(f"/api/pr-repair-provenance/2147483647/{'0' * 40}")
    assert response.status_code == 404
    assert "no-store" in response.headers["cache-control"]


@pytest.mark.parametrize("suffix", [f"0/{HEAD}", f"039201/{HEAD}", f"2147483648/{HEAD}",
                                      f"{PR}/bad", f"{PR}/{'A' * 40}", f"{PR}/{'a' * 41}"])
def test_invalid_scope_never_reaches_database(client, monkeypatch, suffix):
    def forbidden(*_):
        pytest.fail("Malformed provenance scope reached storage")

    monkeypatch.setattr(pr_lifecycle, "get_repair_provenance", forbidden)
    response = client.get(f"/api/pr-repair-provenance/{suffix}")
    assert response.status_code == 404
    assert "no-store" in response.headers["cache-control"]


@pytest.mark.parametrize("evidence", [None, {}, EVIDENCE | {"head_sha": "b" * 40},
                                     EVIDENCE | {"repository": "someone/fork"}, EVIDENCE | {"pr_number": 1}])
def test_missing_or_mismatched_storage_result_denies(client, monkeypatch, evidence):
    monkeypatch.setattr(pr_lifecycle, "get_repair_provenance", lambda *_: evidence)
    response = client.get(PATH)
    assert response.status_code == 404
    assert "no-store" in response.headers["cache-control"]


def test_lookup_limit_bounds_storage_calls_and_recovers(client, monkeypatch):
    calls = []
    monkeypatch.setattr(provenance, "RATE_PER_CLIENT", 2)
    monkeypatch.setattr(pr_lifecycle, "get_repair_provenance", lambda *args: calls.append(args))
    assert client.get(PATH).status_code == 404
    assert client.get(PATH).status_code == 404
    blocked = client.get(PATH, headers={"X-Forwarded-For": "made-up-host"})
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"] == "60"
    assert "no-store" in blocked.headers["cache-control"]
    assert calls == [(PR, HEAD), (PR, HEAD)]
    monkeypatch.setattr(provenance, "monotonic", lambda: 180.0)
    assert client.get(PATH).status_code == 404
    assert len(calls) == 3


def test_process_limit_bounds_memory_across_clients(monkeypatch):
    monkeypatch.setattr(provenance, "RATE_PER_PROCESS", 2)
    assert provenance._allow_read("one")
    assert provenance._allow_read("two")
    assert not provenance._allow_read("three")
    assert set(provenance._rate_clients) == {"one", "two"}
