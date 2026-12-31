"""Agent registry and work coordination against disposable PostgreSQL."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from threading import Barrier

import pytest

from app import agent_work as work
from app.agent_management import init_agent_management
from app.distributed_review import init_distributed_review
from app.contributors import init_contributors
from app.db import get_connection
from app.mcp_oauth import Identity, READ, WRITE

ALICE = Identity("agent-work-alice", "51001", frozenset((READ, WRITE)))
BOB = Identity("agent-work-bob", "51002", frozenset((READ, WRITE)))
CAROL = Identity("agent-work-carol", "51003", frozenset((READ, WRITE)))
UNKNOWN = Identity("agent-work-unknown", "51004", frozenset((READ, WRITE)))
NAMES = [item.login for item in (ALICE, BOB, CAROL)]
FULL = dict(repo_access=True, workspace_write=True, docker_access=True)
LOCAL = dict(actor="chatgpt", environment="local")
GROK = dict(actor="grok", environment="local")


@pytest.fixture
def work_db(disposable_database):
    init_contributors()
    work.init_agent_work()
    init_agent_management()
    init_distributed_review()
    with get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
        connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", (NAMES,))
        for owner in (ALICE, BOB, CAROL):
            connection.execute("""
                INSERT INTO approved_contributors(github_login, github_login_lower, role, status, added_by)
                VALUES (%s, %s, 'contributor', 'active', 'test')
            """, (owner.login, owner.login))
    try:
        yield
    finally:
        with get_connection() as connection:
            connection.execute("TRUNCATE agent_work_events, agent_work_requests, agent_work_agents, agent_management_config, agent_management_audit RESTART IDENTITY")
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower = ANY(%s)", (NAMES,))


def call(identity, name, agent=None, **args):
    return work.dispatch(name, {**(agent or {}), **args}, identity)


def register(identity=ALICE, agent=LOCAL, **changes):
    return call(identity, "register_agent", agent, **{**FULL, **changes})["agent"]


def request(identity=ALICE, agent=LOCAL, **changes):
    settings = dict(capability="build", title="Independent Docker validation", instructions="Validate an isolated build.",
                    idempotency_key="work1", feedback_id=395, head_sha="a" * 40)
    return call(identity, "create_agent_request", agent, **{**settings, **changes})["request"]


def claim(row, identity=BOB, agent=GROK, invocation="run1"):
    response = call(identity, "claim_agent_request", agent, request_id=row["request_id"], invocation_id=invocation)
    return dict(request_id=row["request_id"], invocation_id=invocation, generation=response["generation"])


def listed(identity, agent):
    return call(identity, "list_agent_requests", agent)["requests"]


def expire(row):
    with get_connection() as connection:
        connection.execute("""
            UPDATE agent_work_requests SET lease_expires_at = clock_timestamp() - INTERVAL '1 second'
            WHERE request_id = %s
        """, (row["request_id"],))


def test_capability_contract_and_registration(work_db):
    assert work.capabilities_for({}) == []
    assert work.capabilities_for(dict(repo_access=True, workspace_write=False, docker_access=True)) == []
    assert work.capabilities_for(dict(repo_access=True, workspace_write=True, docker_access=False)) == []
    first = register(docker_access=False)
    assert first["capabilities"] == []
    assert first["availability"] == "available"
    assert first["login"] == ALICE.login and first["label"] == f"{ALICE.login}(chatgpt)"
    assert "github_user_id" not in first
    # The same identity/actor/environment upserts; a different environment registers separately.
    assert register()["agent_id"] == first["agent_id"]
    cloud = register(agent={**LOCAL, "environment": "cloud"}, docker_access=False)
    assert cloud["agent_id"] != first["agent_id"]
    second = register(BOB, GROK)
    assert second["capabilities"] == ["build", "fix"]
    agents = call(ALICE, "list_agents")
    contract = agents["capability_contract"]
    assert contract["version"] == 2
    assert contract["requirements"] == {"build": list(FULL), "fix": list(FULL)}
    assert contract["labels"] == {"build": "Build & Test", "fix": "Fix"}
    assert work._BY_NAME["create_agent_request"]["properties"]["capability"]["enum"] == ["build", "fix"]
    with pytest.raises(work.AgentWorkError, match="one of build, fix"):
        request(capability="test")
    assert len(agents["agents"]) == 3
    with pytest.raises(work.AgentWorkError, match="Unexpected"):
        call(ALICE, "register_agent", LOCAL, **FULL, capabilities=["fix"])
    with pytest.raises(work.AgentWorkError, match="boolean"):
        register(docker_access="true")
    with pytest.raises(work.AgentWorkError, match="all three"):
        call(ALICE, "agent_heartbeat", LOCAL, docker_access=False)


def test_presence_expiry_and_heartbeat(work_db):
    alice = register()
    with get_connection() as connection:
        connection.execute("UPDATE agent_work_agents SET last_active_at=clock_timestamp() - INTERVAL '3 minutes' "
                           "WHERE agent_id=%s", (alice["agent_id"],))
    assert call(ALICE, "list_agents")["agents"][0]["availability"] == "inactive"
    with pytest.raises(work.AgentWorkError, match="presence"):
        request()
    heartbeat = call(ALICE, "agent_heartbeat", LOCAL)["agent"]
    assert heartbeat["availability"] == "available"
    assert request()["status"] == "pending"
    update = call(ALICE, "agent_heartbeat", LOCAL, **{**FULL, "docker_access": False})["agent"]
    assert update["capabilities"] == []
    with get_connection() as connection:
        events = connection.execute("SELECT event FROM agent_work_events ORDER BY event_id").fetchall()
    assert [e["event"] for e in events] == ["registered", "created", "preflight_updated"]


def test_reported_busy_presence_and_live_claim_cannot_be_overridden(work_db):
    register()
    bob = register(BOB, GROK, availability="busy")
    assert bob["availability"] == "busy"
    assert call(BOB, "agent_heartbeat", GROK)["agent"]["availability"] == "busy"
    row = request(target_agent_id=bob["agent_id"])
    with pytest.raises(work.AgentWorkError, match="reported busy"):
        claim(row)
    with pytest.raises(work.AgentWorkError, match="availability"):
        call(BOB, "agent_heartbeat", GROK, availability="inactive")
    assert call(BOB, "agent_heartbeat", GROK, availability="available")["agent"]["availability"] == "available"
    proof = claim(row)
    assert call(BOB, "agent_heartbeat", GROK, availability="available")["agent"]["availability"] == "busy"
    assert call(BOB, "agent_heartbeat", GROK, availability="busy")["agent"]["availability"] == "busy"
    assert claim(row) == proof  # exact idempotent retry despite self-reported busy
    assert call(BOB, "renew_agent_claim", GROK, **proof)["request"]["status"] == "in_progress"
    call(BOB, "release_agent_request", GROK, **proof, reason="Other work")
    assert call(BOB, "agent_heartbeat", GROK)["agent"]["availability"] == "busy"
    assert register(BOB, GROK)["availability"] == "available"  # next invocation defaults to available
    second = claim(row, invocation="busy-result")
    call(BOB, "agent_heartbeat", GROK, availability="busy")
    assert call(BOB, "submit_agent_result", GROK, **second, result="Passed", outcome="passed")["request"]["status"] == "result_submitted"
    with get_connection() as connection:
        connection.execute("UPDATE agent_work_agents SET last_active_at=clock_timestamp() - INTERVAL '3 minutes' "
                           "WHERE agent_id=%s", (bob["agent_id"],))
    snapshot = {agent["agent_id"]: agent for agent in work.developer_snapshot()["agents"]}
    assert snapshot[bob["agent_id"]]["availability"] == "inactive"


def test_writer_identity_and_revocation(work_db):
    alice = register()
    register(BOB, GROK)
    row = request()
    with pytest.raises(work.AgentWorkError, match="approved Feedback MCP writer"):
        register(UNKNOWN, GROK)
    reader = Identity(ALICE.login, ALICE.user_id, frozenset((READ,)))
    with pytest.raises(work.AgentWorkError, match="approved Feedback MCP writer"):
        call(reader, "list_agents")
    # A different authenticated account cannot access somebody else's registration.
    with pytest.raises(work.AgentWorkError, match="Register"):
        call(BOB, "agent_heartbeat", LOCAL)
    proof = claim(row)
    with get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status = 'revoked' WHERE github_login_lower = %s",
                           (BOB.login,))
    with pytest.raises(work.AgentWorkError, match="approved Feedback MCP writer"):
        call(BOB, "submit_agent_result", GROK, **proof, result="Passed", outcome="passed")
    assert [a["agent_id"] for a in call(ALICE, "list_agents")["agents"]] == [alice["agent_id"]]
    historical = work.developer_snapshot()
    assert any(a["login"] == BOB.login and a["availability"] == "inactive" for a in historical["agents"])
    assert historical["requests"][0]["status"] == "in_progress"
    with get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET mcp_github_user_id='99999' WHERE github_login_lower=%s",
                           (ALICE.login,))
    with pytest.raises(work.AgentWorkError, match="approved Feedback MCP writer"):
        call(ALICE, "list_agents")


def test_request_visibility_routing_and_idempotency(work_db):
    register(docker_access=False)
    bob = register(BOB, GROK)
    register(CAROL, LOCAL)
    work_item = request(target_agent_id=bob["agent_id"])
    assert request(target_agent_id=bob["agent_id"])["request_id"] == work_item["request_id"]
    with pytest.raises(work.AgentWorkError, match="different work"):
        request(target_agent_id=bob["agent_id"], title="Different task")
    assert not listed(CAROL, LOCAL)
    assert {r["request_id"] for r in listed(BOB, GROK)} == {work_item["request_id"]}
    assert len(listed(ALICE, LOCAL)) == 1
    with pytest.raises(work.AgentWorkError, match="not visible"):
        call(CAROL, "get_agent_request", LOCAL, request_id=work_item["request_id"])
    with pytest.raises(work.AgentWorkError, match="not visible"):
        claim(work_item, CAROL, LOCAL)
    with pytest.raises(work.AgentWorkError, match="not claimable"):
        claim(work_item, ALICE, LOCAL)
    with pytest.raises(work.AgentWorkError, match="Target must be"):
        request(target_agent_id=999, idempotency_key="another")
    generic = request(idempotency_key="generic")
    assert {r["request_id"] for r in listed(CAROL, LOCAL)} == {generic["request_id"]}
    call(CAROL, "agent_heartbeat", LOCAL, **{**FULL, "docker_access": False})
    assert not listed(CAROL, LOCAL)
    with pytest.raises(work.AgentWorkError):
        request(head_sha="0000000000000000000000000000000000000000", idempotency_key="bad-sha")


@pytest.mark.parametrize("status", ["pending", "in_progress", "expired", "result_submitted", "closed"])
def test_legacy_request_upgrade_preserves_history_and_claim_proofs(work_db, status):
    register()
    target = register(BOB, GROK)["agent_id"]
    row = request(target_agent_id=target)
    if status != "pending":
        proof = claim(row)
        if status == "expired":
            expire(row)
        if status in ("result_submitted", "closed"):
            call(BOB, "submit_agent_result", GROK, **proof, outcome="passed", result="Suite passed")
        if status == "closed":
            call(ALICE, "close_agent_request", LOCAL, request_id=row["request_id"])

    # Recreate the v1 capability constraint and original wire payload hash.
    payload = {key: row[key] for key in ("title", "instructions", "target_agent_id",
                                          "pr_number", "feedback_id", "head_sha")}
    old_hash = hashlib.sha256(json.dumps({**payload, "capability": "test"}, sort_keys=True).encode()).hexdigest()
    with get_connection() as connection:
        connection.execute("""
            ALTER TABLE agent_work_requests DROP CONSTRAINT agent_work_requests_capability_v2_check,
            ADD CONSTRAINT agent_work_requests_capability_check CHECK (capability IN ('build', 'test', 'fix'))
        """)
        old = connection.execute("""
            UPDATE agent_work_requests SET capability='test', payload_hash=%s RETURNING *
        """, (old_hash,)).fetchone()
    work.init_agent_work()
    work.init_agent_work()
    historical = status in ("result_submitted", "closed")
    expected = "test" if historical else "build"
    with get_connection() as connection:
        assert connection.execute("SELECT * FROM agent_work_requests").fetchall() == [{**old, "capability": expected}]
    replay = request(capability="test", target_agent_id=target)
    assert replay["request_id"] == row["request_id"] and replay["capability"] == expected
    assert replay["capability_label"] == ("Test (retired)" if historical else "Build & Test")
    if not historical:
        assert request(target_agent_id=target) == replay
    for capability in ("build", "test", "fix"):
        with pytest.raises(work.AgentWorkError, match="different work"):
            request(capability=capability, target_agent_id=target, title="Changed")
    if status == "in_progress":
        renewed = call(BOB, "renew_agent_claim", GROK, **proof)["request"]
        assert renewed["generation"] == proof["generation"]
    elif status == "expired":
        assert replay["lease_expired"] and claim(row, invocation="takeover")["generation"] == proof["generation"] + 1
    elif status == "pending":
        assert claim(row)["generation"] == 1
    elif status == "result_submitted":
        assert call(ALICE, "close_agent_request", LOCAL, request_id=row["request_id"])["request"]["outcome"] == "passed"


def test_fenced_claim_lifecycle_and_result(work_db):
    register(docker_access=False)
    bob = register(BOB, GROK)
    register(CAROL, LOCAL)
    row = request()
    proof = claim(row)
    assert claim(row) == proof  # duplicate claim of identical invocation
    assert proof["generation"] == 1
    status = {a["agent_id"]: a["availability"] for a in call(ALICE, "list_agents")["agents"]}
    assert status[bob["agent_id"]] == "busy"
    with pytest.raises(work.AgentWorkError, match="not visible|claimed"):
        claim(row, CAROL, LOCAL)
    different = request(idempotency_key="other")
    with pytest.raises(work.AgentWorkError, match="already holds"):
        claim(different, invocation="different")
    with pytest.raises(work.AgentWorkError, match="generation"):
        call(BOB, "update_agent_request", GROK, **{**proof, "generation": 2}, progress="bad")
    assert call(BOB, "update_agent_request", GROK, **proof, progress="Backend passed")["request"]["progress"] == "Backend passed"
    assert call(BOB, "renew_agent_claim", GROK, **proof)["request"]["status"] == "in_progress"
    with pytest.raises(work.AgentWorkError, match="active claim"):
        call(ALICE, "close_agent_request", LOCAL, request_id=row["request_id"])
    assert call(BOB, "submit_agent_result", GROK, **proof, result="Passed 18 checks", outcome="passed")["request"]["status"] == "result_submitted"
    assert call(BOB, "submit_agent_result", GROK, **proof, result="Passed 18 checks", outcome="passed")["request"]["status"] == "result_submitted"
    with pytest.raises(work.AgentWorkError, match="unexpired"):
        call(BOB, "submit_agent_result", GROK, **proof, result="Conflicting result", outcome="failed")
    with pytest.raises(work.AgentWorkError, match="requesting agent"):
        call(BOB, "close_agent_request", GROK, request_id=row["request_id"])
    closed = call(ALICE, "close_agent_request", LOCAL, request_id=row["request_id"])["request"]
    assert closed["status"] == "closed" and closed["outcome"] == "passed"
    assert closed["closed_at"] is not None
    assert call(ALICE, "close_agent_request", LOCAL, request_id=row["request_id"])["request"] == closed
    assert any(item == closed for item in work.developer_snapshot()["requests"])
    with get_connection() as connection:
        events = connection.execute("SELECT event FROM agent_work_events WHERE request_id=%s ORDER BY event_id",
                                    (row["request_id"],)).fetchall()
    assert [e["event"] for e in events] == ["created", "claimed", "progress", "renewed", "result_submitted", "closed"]


def test_release_expiry_recovery_and_revoked_capability(work_db):
    register()
    register(BOB, GROK)
    register(CAROL, LOCAL)
    row = request()
    first = claim(row)
    call(BOB, "update_agent_request", GROK, **first, progress="Built Docker image")
    call(BOB, "agent_heartbeat", GROK, **{**FULL, "docker_access": False})
    with pytest.raises(work.AgentWorkError, match="qualifying"):
        call(BOB, "renew_agent_claim", GROK, **first)
    with pytest.raises(work.AgentWorkError, match="qualifying"):
        call(BOB, "submit_agent_result", GROK, **first, result="Passed", outcome="passed")
    released = call(BOB, "release_agent_request", GROK, **first, reason="Docker unavailable")["request"]
    assert released["status"] == "pending" and released["executor_agent_id"] is None
    response = call(CAROL, "claim_agent_request", LOCAL, request_id=row["request_id"], invocation_id="run1")
    assert response["recovery"]["reason"] == "Docker unavailable"
    assert response["recovery"]["prior_progress"] == "Built Docker image"
    assert response["recovery"]["prior_generation"] == 1
    assert "invocation_id" not in response["recovery"]
    second = dict(request_id=row["request_id"], invocation_id="run1", generation=response["generation"])
    assert second["generation"] == 2
    call(CAROL, "update_agent_request", LOCAL, **second, progress="Started regression tests")
    expire(row)
    expired = call(ALICE, "get_agent_request", LOCAL, request_id=row["request_id"])["request"]
    assert expired["status"] == "pending" and expired["lease_expired"] and expired["executor_agent_id"] is None
    with pytest.raises(work.AgentWorkError, match="Expired invocation"):
        claim(row, CAROL, LOCAL)
    with pytest.raises(work.AgentWorkError, match="unexpired"):
        call(CAROL, "submit_agent_result", LOCAL, **second, result="Late", outcome="passed")
    call(BOB, "agent_heartbeat", GROK, **FULL)
    with pytest.raises(work.AgentWorkError, match="Expired invocation"):
        claim(row)  # released invocation for BOB cannot become a new claim
    takeover = call(BOB, "claim_agent_request", GROK, request_id=row["request_id"], invocation_id="new-run")
    assert takeover["recovery"]["reason"] == "expired"
    assert takeover["recovery"]["prior_progress"] == "Started regression tests"
    assert takeover["recovery"]["prior_generation"] == 2
    assert takeover == call(BOB, "claim_agent_request", GROK,
                            request_id=row["request_id"], invocation_id="new-run")
    third = dict(request_id=row["request_id"], invocation_id="new-run", generation=takeover["generation"])
    assert third["generation"] == 3
    with pytest.raises(work.AgentWorkError, match="not visible|generation"):
        call(CAROL, "release_agent_request", LOCAL, **second, reason="Stale invocation")
    blocked = call(BOB, "submit_agent_result", GROK, **third, result="Environment changed", outcome="blocked")["request"]
    assert blocked["status"] == "result_submitted" and blocked["outcome"] == "blocked"


def test_concurrent_claims_one_request_and_one_agent(work_db):
    register()
    register(BOB, GROK)
    register(CAROL, LOCAL)
    first = request()
    second = request(idempotency_key="second")
    barrier = Barrier(2)

    def contender(row, identity, agent, invocation):
        barrier.wait(timeout=10)
        try:
            return claim(row, identity, agent, invocation)
        except work.AgentWorkError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(contender, first, BOB, GROK, "a")
        b = pool.submit(contender, first, CAROL, LOCAL, "b")
        assert sum(x is not None for x in (a.result(), b.result())) == 1

    expire(first)
    # The same idle agent cannot claim two different requests concurrently.
    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(contender, first, BOB, GROK, "c")
        b = pool.submit(contender, second, BOB, GROK, "d")
        assert sum(x is not None for x in (a.result(), b.result())) == 1
    assert sum(r["status"] == "in_progress" for r in work.developer_snapshot()["requests"]) == 1


def test_pending_work_precedes_terminal_history_in_bounded_list(work_db):
    register()
    register(BOB, GROK)
    first = request()
    newer = request(idempotency_key="newer")
    call(ALICE, "close_agent_request", LOCAL, request_id=newer["request_id"])
    assert call(ALICE, "list_agent_requests", LOCAL, limit=1)["requests"][0]["request_id"] == first["request_id"]
    assert call(BOB, "list_agent_requests", GROK, limit=1)["requests"][0]["request_id"] == first["request_id"]


def test_close_pending_and_expired_claim(work_db):
    register()
    register(BOB, GROK)
    pending = request()
    assert call(ALICE, "close_agent_request", LOCAL, request_id=pending["request_id"])["request"]["outcome"] is None
    active = request(idempotency_key="next")
    claim(active)
    expire(active)
    closed = call(ALICE, "close_agent_request", LOCAL, request_id=active["request_id"])["request"]
    assert closed["status"] == "closed" and closed["lease_expires_at"] is None and closed["executor_agent_id"] is None


def test_effective_permissions_heartbeat_persistence_and_blocked_reasons(work_db):
    from app import agent_management as management
    register(ALICE, LOCAL)
    bob = register(BOB, GROK)
    carol = register(CAROL, LOCAL)
    assigned = request(target_agent_id=bob["agent_id"], idempotency_key="assigned-bob")
    generic = request(idempotency_key="generic-pool")

    # Deny Build & Test while allowing Fix.
    management.update_agent(bob["agent_id"], roles=["fix"], enabled=True, concurrency_limit=1,
                            revision=0, admin_user_id="123")
    # Re-registration and heartbeat must never overwrite persisted permissions.
    re_reg = register(BOB, GROK)
    assert re_reg["detected_capabilities"] == ["build", "fix"]
    assert re_reg["allowed_capabilities"] == ["fix"]
    assert re_reg["effective_capabilities"] == ["fix"]
    assert re_reg["capabilities"] == ["fix"]
    assert re_reg["config_revision"] == 1
    hb = call(BOB, "agent_heartbeat", GROK, **FULL)["agent"]
    assert hb["allowed_capabilities"] == ["fix"]
    assert hb["effective_capabilities"] == ["fix"]

    # list_agents presents effective capabilities only.
    listed_agents = {a["agent_id"]: a for a in call(ALICE, "list_agents")["agents"]}
    assert listed_agents[bob["agent_id"]]["capabilities"] == ["fix"]
    assert listed_agents[bob["agent_id"]]["detected_capabilities"] == ["build", "fix"]

    # Untargeted Build & Test request is not presented as claimable to BOB; assigned request stays visible with blocked_reason.
    bob_requests = {r["request_id"]: r for r in listed(BOB, GROK)}
    assert generic["request_id"] not in bob_requests
    assert assigned["request_id"] in bob_requests
    assert "denied in Agent Management" in bob_requests[assigned["request_id"]]["blocked_reason"]
    assert generic["request_id"] in {r["request_id"] for r in listed(CAROL, LOCAL)}

    # Targeting BOB for denied capability fails server-side.
    with pytest.raises(work.AgentWorkError, match="effective Build & Test capability"):
        request(target_agent_id=bob["agent_id"], idempotency_key="target-denied-bob")

    # Developer snapshot preserves assigned request with accurate blocked reasons across disable/preflight/revocation.
    snap = work.developer_snapshot()
    assert snap["can_manage_agents"] is True
    snap_reqs = {r["request_id"]: r for r in snap["requests"]}
    assert "denied in Agent Management" in snap_reqs[assigned["request_id"]]["blocked_reason"]
    assert snap_reqs[generic["request_id"]]["blocked_reason"] is None

    # Disabling BOB overrides per-role reason.
    management.update_agent(bob["agent_id"], roles=["build", "fix"], enabled=False, concurrency_limit=1,
                            revision=1, admin_user_id="123")
    snap_disabled = {r["request_id"]: r for r in work.developer_snapshot()["requests"]}
    assert "disabled in Agent Management" in snap_disabled[assigned["request_id"]]["blocked_reason"]

    # Re-enabling with failing preflight keeps effective unavailable and reports preflight reason.
    management.update_agent(bob["agent_id"], roles=["build", "fix"], enabled=True, concurrency_limit=1,
                            revision=2, admin_user_id="123")
    call(BOB, "agent_heartbeat", GROK, **{**FULL, "docker_access": False})
    snap_preflight = {r["request_id"]: r for r in work.developer_snapshot()["requests"]}
    assert "failed preflight checks for Build & Test" in snap_preflight[assigned["request_id"]]["blocked_reason"]
    with pytest.raises(work.AgentWorkError, match="not claimable"):
        claim(assigned, BOB, GROK)

    # Restoring preflight clears blocked_reason and allows claiming.
    call(BOB, "agent_heartbeat", GROK, **FULL)
    snap_ok = {r["request_id"]: r for r in work.developer_snapshot()["requests"]}
    assert snap_ok[assigned["request_id"]]["blocked_reason"] is None
    proof = claim(assigned, BOB, GROK)
    assert proof["generation"] == 1


def test_failing_preflight_remains_unavailable_even_when_allowed_in_management(work_db):
    from app import agent_management as management
    register(ALICE, LOCAL)
    bob = register(BOB, GROK, docker_access=True)
    # Persist an explicit Agent Management row (build) while preflight passes, then fail Docker preflight.
    management.update_agent(bob["agent_id"], roles=["build"], enabled=True, concurrency_limit=1,
                            revision=0, admin_user_id="123")
    call(BOB, "agent_heartbeat", GROK, **{**FULL, "docker_access": False})
    agents = {a["agent_id"]: a for a in call(ALICE, "list_agents")["agents"]}
    assert agents[bob["agent_id"]]["detected_capabilities"] == []
    assert agents[bob["agent_id"]]["allowed_capabilities"] == ["build"]
    assert agents[bob["agent_id"]]["effective_capabilities"] == []
    assert agents[bob["agent_id"]]["capabilities"] == []
    # Neither an untargeted request nor a direct assignment can bypass Docker.
    generic = request(idempotency_key="preflight-pool")
    assert generic["request_id"] not in {r["request_id"] for r in listed(BOB, GROK)}
    with pytest.raises(work.AgentWorkError, match="effective Build & Test capability"):
        request(target_agent_id=bob["agent_id"], idempotency_key="preflight-target")
    with pytest.raises(work.AgentWorkError, match="not visible|not claimable"):
        claim(generic, BOB, GROK)


def test_assigned_request_blocked_reasons_for_inactive_and_revoked_target(work_db):
    register(ALICE, LOCAL)
    bob = register(BOB, GROK)
    assigned = request(target_agent_id=bob["agent_id"], idempotency_key="assigned-inactive-revoked")

    # Expire BOB presence -> assigned request stays visible with inactive blocked_reason.
    with get_connection() as connection:
        connection.execute(
            "UPDATE agent_work_agents SET last_active_at = clock_timestamp() - INTERVAL '5 minutes' WHERE agent_id = %s",
            (bob["agent_id"],),
        )
    snap_inactive = {r["request_id"]: r for r in work.developer_snapshot()["requests"]}
    assert "inactive" in snap_inactive[assigned["request_id"]]["blocked_reason"].lower()

    # Revoke BOB contributor status -> assigned request stays visible with revoked blocked_reason and BOB cannot act.
    with get_connection() as connection:
        connection.execute(
            "UPDATE approved_contributors SET status = 'revoked' WHERE github_login_lower = %s",
            (BOB.login,),
        )
    snap_revoked = work.developer_snapshot()
    bob_view = next(a for a in snap_revoked["agents"] if a["agent_id"] == bob["agent_id"])
    assert bob_view["approved"] is False and bob_view["effective_capabilities"] == []
    req_view = next(r for r in snap_revoked["requests"] if r["request_id"] == assigned["request_id"])
    assert "revoked" in req_view["blocked_reason"].lower()
    with pytest.raises(work.AgentWorkError, match="approved"):
        claim(assigned, BOB, GROK)


def test_revoked_capability_blocks_renewal_but_allows_release_and_result(work_db):
    from app import agent_management as management
    register(ALICE, LOCAL)
    bob = register(BOB, GROK)
    assigned = request(target_agent_id=bob["agent_id"], idempotency_key="live-revoke")
    proof = claim(assigned, BOB, GROK)
    management.update_agent(bob["agent_id"], roles=["fix"], enabled=True, concurrency_limit=1,
                            revision=0, admin_user_id="123")
    with pytest.raises(work.AgentWorkError, match="management policy"):
        call(BOB, "renew_agent_claim", GROK, **proof)
    released = call(BOB, "release_agent_request", GROK, **proof, reason="Permission revoked")["request"]
    assert released["status"] == "pending"
    # Once released, BOB cannot reclaim while Build & Test is denied, and sees blocked_reason.
    assert "denied in Agent Management" in call(BOB, "get_agent_request", GROK, request_id=assigned["request_id"])["request"]["blocked_reason"]
    with pytest.raises(work.AgentWorkError, match="management policy"):
        claim(assigned, BOB, GROK, invocation="run2")
