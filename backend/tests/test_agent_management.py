"""Agent configuration, live permission and audited optimistic concurrency."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app import agent_management as management, agent_work, distributed_review
from app.contributors import init_contributors
from app.db import get_connection
from app.mcp_oauth import Identity, READ, WRITE

OWNER = Identity("agent-mgmt-owner", "873101", frozenset((READ,WRITE)))
CONTRIBUTOR = Identity("agent-mgmt-contributor", "873102", frozenset((READ,WRITE)))
ACTOR = {"actor":"sample-agent","environment":"local"}
CHECKS = {"repo_access":True,"workspace_write":True,"docker_access":True}


@pytest.fixture
def management_db(disposable_database):
    init_contributors()
    agent_work.init_agent_work()
    management.init_agent_management()
    distributed_review.init_distributed_review()
    # Re-running startup is safe; it must preserve configuration, not reset it.
    management.init_agent_management()
    names = [OWNER.login,CONTRIBUTOR.login]
    with get_connection() as connection:
        connection.execute("TRUNCATE agent_work_events,agent_work_requests,agent_work_agents RESTART IDENTITY")
        connection.execute("TRUNCATE agent_management_config,agent_management_audit RESTART IDENTITY")
        connection.execute("TRUNCATE distributed_review_claims,distributed_review_events,distributed_review_github_attempts RESTART IDENTITY")
        connection.execute("UPDATE agent_management_ci SET paused=FALSE,max_running=3,revision=0,review_policy='shadow_only',review_policy_activated_at=NULL WHERE singleton")
        connection.execute("DELETE FROM approved_contributors WHERE github_login_lower=ANY(%s)",(names,))
        for identity,role in [(OWNER,"owner"),(CONTRIBUTOR,"contributor")]:
            connection.execute("""INSERT INTO approved_contributors(github_login,github_login_lower,role,status,added_by)
                                VALUES (%s,%s,%s,'active','test')""",(identity.login,identity.login,role))
    try:
        agents = {identity.login: agent_work.dispatch("register_agent",{**ACTOR,**CHECKS},identity)["agent"]
                  for identity in (OWNER,CONTRIBUTOR)}
        yield agents
    finally:
        with get_connection() as connection:
            connection.execute("TRUNCATE agent_work_events,agent_work_requests,agent_work_agents RESTART IDENTITY")
            connection.execute("TRUNCATE agent_management_config,agent_management_audit RESTART IDENTITY")
            connection.execute("TRUNCATE distributed_review_claims,distributed_review_events,distributed_review_github_attempts RESTART IDENTITY")
            connection.execute("UPDATE agent_management_ci SET paused=FALSE,max_running=3,revision=0,review_policy='shadow_only',review_policy_activated_at=NULL WHERE singleton")
            connection.execute("DELETE FROM approved_contributors WHERE github_login_lower=ANY(%s)",(names,))


def configure(agents, identity=OWNER, **overrides):
    options = {"roles":["build","review"],"enabled":True,"concurrency_limit":3,
               "revision":0,"admin_user_id":"123"}
    options.update(overrides)
    return management.update_agent(agents[identity.login]["agent_id"],**options)


def find_agent(snapshot,identity):
    return next(row for row in snapshot["agents"] if row["login"]==identity.login)


def test_defaults_do_not_grant_elevated_roles_and_policy_persists(management_db):
    snapshot=management.developer_snapshot()
    owner=find_agent(snapshot,OWNER)
    assert owner["roles"]==owner["effective_roles"]==["build","fix"]
    assert owner["maintainer"] and owner["enabled"] and owner["config_revision"]==0
    with get_connection() as connection, pytest.raises(management.AgentManagementError,match="enabled, qualified review"):
        management.require_role(connection,OWNER,ACTOR["actor"],ACTOR["environment"],"review")
    saved=configure(management_db)
    assert find_agent(saved,OWNER)["roles"]==["build","review"]
    assert find_agent(saved,OWNER)["config_revision"]==1
    assert saved["audit"][0]["event"]=="agent_configured"
    assert saved["audit"][0]["actor_user_id"]=="123"
    assert saved["audit"][0]["old"]["roles"]==["build","fix"]
    assert saved["audit"][0]["new"]["roles"]==["build","review"]
    management.init_agent_management()
    with get_connection() as connection:
        row=management.require_role(connection,OWNER,ACTOR["actor"],ACTOR["environment"],"review")
        assert row["agent_id"]==owner["agent_id"] and row["concurrency_limit"]==3
    policy=management.dispatch("get_agent_management_policy",ACTOR,OWNER)
    assert policy["agent"]["effective_roles"]==["build","review"]
    assert "audit" not in policy and "github_user_id" not in policy["agent"]
    assert policy["ci"]=={"paused":False,"max_running":3,"revision":0,"review_policy":"shadow_only","review_policy_activated_at":None}


@pytest.mark.parametrize(("legacy", "expected"), [
    (["test"], []),
    (["test", "fix"], ["fix"]),
    (["build"], ["build"]),
    (["build", "test", "review"], ["build", "review"]),
])
def test_upgrade_keeps_explicit_permissions_without_promoting_test_only(management_db, legacy, expected):
    work = agent_work.dispatch("create_agent_request", {
        **ACTOR, "capability": "build", "target_agent_id": management_db[OWNER.login]["agent_id"],
        "title": "Build", "instructions": "Run suite", "idempotency_key": "upgrade",
    }, CONTRIBUTOR)["request"]
    args = {**ACTOR, "request_id": work["request_id"], "invocation_id": "existing"}
    lease = agent_work.dispatch("claim_agent_request", args, OWNER)
    proof = {**args, "generation": lease["generation"]}
    with get_connection() as connection:
        connection.execute("""
            ALTER TABLE agent_management_config DROP CONSTRAINT agent_management_config_roles_v2_check,
            ADD CONSTRAINT agent_management_config_roles_check
                CHECK (roles <@ ARRAY['build','test','fix','ci','review','merge']::TEXT[])
        """)
        connection.execute("""
            INSERT INTO agent_management_config
              (github_user_id, login_lower, actor, environment, roles, enabled, concurrency_limit, revision)
            VALUES (%s, %s, %s, %s, %s, TRUE, 4, 8)
        """, (OWNER.user_id, OWNER.login, ACTOR["actor"], ACTOR["environment"], legacy))
    management.init_agent_management()
    management.init_agent_management()
    snapshot = management.developer_snapshot()
    assert snapshot["role_labels"]["build"] == "Build & Test" and "test" not in snapshot["roles"]
    policy = management.dispatch("get_agent_management_policy", ACTOR, OWNER)
    for worker in (find_agent(snapshot, OWNER), policy["agent"]):
        assert worker["roles"] == worker["effective_roles"] == expected
        assert worker["capabilities"] == [name for name in expected if name in ("build", "fix")]
        assert worker["concurrency_limit"] == 4 and worker["enabled"]
        assert worker["config_revision"] == (9 if "test" in legacy else 8)
    if "test" in legacy:
        with pytest.raises(management.AgentManagementConflict):
            configure(management_db, revision=8)
    if "build" not in expected:
        with get_connection() as connection, pytest.raises(management.AgentManagementError, match="qualified build"):
            management.require_role(connection, OWNER, ACTOR["actor"], ACTOR["environment"], "build")
        with pytest.raises(agent_work.AgentWorkError, match="management policy"):
            agent_work.dispatch("renew_agent_claim", proof, OWNER)
        agent_work.dispatch("release_agent_request", {**proof, "reason": "Build permission missing"}, OWNER)
        with pytest.raises(agent_work.AgentWorkError, match="management policy"):
            agent_work.dispatch("claim_agent_request", {**args, "invocation_id": "other"}, OWNER)
    else:
        renewed = agent_work.dispatch("renew_agent_claim", proof, OWNER)["request"]
        assert renewed["generation"] == lease["generation"]


@pytest.mark.parametrize("failed", list(CHECKS))
def test_build_requires_all_checks_without_affecting_saved_roles(management_db, failed):
    agent_work.dispatch("agent_heartbeat", {**ACTOR, **CHECKS, failed: False}, OWNER)
    with pytest.raises(management.AgentManagementError, match="unqualified"):
        configure(management_db, roles=["build"])
    agent_work.dispatch("agent_heartbeat", {**ACTOR, **CHECKS}, OWNER)
    configure(management_db, roles=["build"])
    agent_work.dispatch("agent_heartbeat", {**ACTOR, **CHECKS, failed: False}, OWNER)
    worker = management.dispatch("get_agent_management_policy", ACTOR, OWNER)["agent"]
    assert worker["roles"] == ["build"] and worker["effective_roles"] == worker["capabilities"] == []
    with get_connection() as connection, pytest.raises(management.AgentManagementError, match="qualified build"):
        management.require_role(connection, OWNER, ACTOR["actor"], ACTOR["environment"], "build")
    restored = agent_work.dispatch("agent_heartbeat", {**ACTOR, **CHECKS}, OWNER)["agent"]
    assert restored["capabilities"] == ["build"]


def test_invalid_role_not_granted_and_demoted_or_disabled_fail_closed(management_db):
    with pytest.raises(management.AgentManagementError,match="unqualified"):
        configure(management_db,CONTRIBUTOR)
    with pytest.raises(management.AgentManagementError,match="known role"):
        configure(management_db,roles=["test"])
    with pytest.raises(management.AgentManagementError,match="duplicates"):
        configure(management_db,roles=["build","build"])
    configure(management_db)
    configure(management_db,enabled=False,revision=1)
    with get_connection() as connection, pytest.raises(management.AgentManagementError,match="enabled, qualified review"):
        management.require_role(connection,OWNER,ACTOR["actor"],ACTOR["environment"],"review")
    configure(management_db,revision=2)
    with get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET role='contributor' WHERE github_login_lower=%s",(OWNER.login,))
    assert find_agent(management.developer_snapshot(),OWNER)["effective_roles"]==["build"]
    with get_connection() as connection, pytest.raises(management.AgentManagementError,match="active maintainer"):
        management.require_role(connection,OWNER,ACTOR["actor"],ACTOR["environment"],"review")
    with get_connection() as connection:
        connection.execute("UPDATE approved_contributors SET status='revoked' WHERE github_login_lower=%s",(OWNER.login,))
    assert find_agent(management.developer_snapshot(),OWNER)["effective_roles"]==[]
    with pytest.raises(management.AgentManagementError,match="Revoked"):
        configure(management_db,revision=3)


def test_inactive_or_wrong_principal_cannot_claim_role(management_db):
    configure(management_db)
    with get_connection() as connection:
        connection.execute("UPDATE agent_work_agents SET last_active_at=clock_timestamp()-INTERVAL '4 minutes' WHERE login_lower=%s",(OWNER.login,))
    with get_connection() as connection, pytest.raises(management.InactiveAgent,match="Refresh agent presence") as failure:
        management.require_role(connection,OWNER,ACTOR["actor"],ACTOR["environment"],"review")
    assert failure.value.last_active_at is not None
    fake=Identity(OWNER.login,"999999999",OWNER.scopes)
    with get_connection() as connection, pytest.raises(management.AgentManagementError):
        management.require_role(connection,fake,ACTOR["actor"],ACTOR["environment"],"review")
    with pytest.raises(management.AgentManagementError,match="Unexpected"):
        management.dispatch("get_agent_management_policy",{**ACTOR,"roles":["review"]},OWNER)
    with pytest.raises(management.AgentManagementError):
        management.dispatch("get_agent_management_policy",ACTOR,Identity(OWNER.login,OWNER.user_id,frozenset((READ,))))


def test_competing_edits_only_one_revision_and_noop_is_not_audited(management_db):
    barrier=Barrier(2)
    def edit(value):
        barrier.wait()
        try:
            configure(management_db,concurrency_limit=value)
            return "saved"
        except management.AgentManagementConflict:
            return "conflict"
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(edit,[2,4]))==["conflict","saved"]
    current=management.developer_snapshot()
    assert len(current["audit"])==1
    agent=find_agent(current,OWNER)
    saved=configure(management_db,revision=1,concurrency_limit=agent["concurrency_limit"])
    assert len(saved["audit"])==1 and find_agent(saved,OWNER)["config_revision"]==1


def test_ci_pause_limit_revision_and_audit(management_db):
    saved=management.update_ci_policy(paused=True,max_running=2,revision=0,admin_user_id="123")
    assert saved["ci"]=={"paused":True,"max_running":2,"revision":1,"review_policy":"shadow_only","review_policy_activated_at":None}
    audit=saved["audit"][0]
    assert audit["event"]=="ci_configured" and audit["agent_id"] is None
    assert audit["old"]["paused"] is False and audit["new"]["paused"] is True
    with pytest.raises(management.AgentManagementConflict):
        management.update_ci_policy(paused=False,max_running=3,revision=0,admin_user_id="123")
    with pytest.raises(management.AgentManagementError):
        management.update_ci_policy(paused=False,max_running=16,revision=1,admin_user_id="123")
    assert management.developer_snapshot()["ci"]["paused"] is True


def test_new_a2a_claim_checks_management_but_active_claim_can_finish(management_db):
    # Contributor's registration is capable of testing; targeting while disabled
    # is rejected, an already-assigned request stays visible with a blocked reason
    # and cannot be claimed or renewed when revoked, while an existing fenced
    # claim can still report progress and submit its result.
    target_id = management_db[CONTRIBUTOR.login]["agent_id"]
    request=agent_work.dispatch("create_agent_request",{**ACTOR,"title":"Validate branch","instructions":"Run isolated tests",
                  "capability":"build","target_agent_id":target_id,
                  "idempotency_key":"policy-claim"},OWNER)["request"]
    configure(management_db,CONTRIBUTOR,roles=["build"],enabled=False)
    with pytest.raises(agent_work.AgentWorkError,match="effective Build & Test capability"):
        agent_work.dispatch("create_agent_request",{**ACTOR,"title":"New targeted work","instructions":"Should reject",
                      "capability":"build","target_agent_id":target_id,
                      "idempotency_key":"policy-target-denied"},OWNER)
    args={**ACTOR,"request_id":request["request_id"],"invocation_id":"policy-run"}
    with pytest.raises(agent_work.AgentWorkError,match="management policy"):
        agent_work.dispatch("claim_agent_request",args,CONTRIBUTOR)
    configure(management_db,CONTRIBUTOR,roles=["build"],enabled=True,revision=1)
    claim=agent_work.dispatch("claim_agent_request",args,CONTRIBUTOR)
    proof={**args,"generation":claim["generation"]}
    configure(management_db,CONTRIBUTOR,roles=[],enabled=False,revision=2)
    with pytest.raises(agent_work.AgentWorkError,match="management policy"):
        agent_work.dispatch("renew_agent_claim",proof,CONTRIBUTOR)
    result=agent_work.dispatch("update_agent_request",{**proof,"progress":"Isolated tests running"},CONTRIBUTOR)
    assert result["request"]["progress"]=="Isolated tests running"
    result=agent_work.dispatch("submit_agent_result",{**proof,"result":"Passed","outcome":"passed"},CONTRIBUTOR)
    assert result["request"]["status"]=="result_submitted"


def test_review_policy_activation_and_rollback(management_db):
    activated = management.update_ci_policy(
        paused=False, max_running=3, revision=0, admin_user_id="123", review_policy="distributed_enforced"
    )
    assert activated["ci"]["review_policy"] == "distributed_enforced"
    assert activated["ci"]["review_policy_activated_at"] is not None
    assert activated["ci"]["revision"] == 1
    rolled_back = management.update_ci_policy(
        paused=False, max_running=3, revision=1, admin_user_id="123", review_policy="shadow_only"
    )
    assert rolled_back["ci"]["review_policy"] == "shadow_only"
    assert rolled_back["ci"]["review_policy_activated_at"] is None
    assert rolled_back["ci"]["revision"] == 2
    with pytest.raises(management.AgentManagementError, match="review_policy"):
        management.update_ci_policy(paused=False, max_running=3, revision=2, admin_user_id="123", review_policy="bogus")
