"""Read-only authorization for the trusted App merge workflow on upstream main."""
import re

import jwt
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app import agent_management, agent_work, pr_lifecycle as jobs, pr_workflow as flow
from app.db import get_connection
from app.pr_repair_provenance import NO_STORE, _allow_read

router = APIRouter()
ISSUER = "https://token.actions.githubusercontent.com"
KEYS = jwt.PyJWKClient(ISSUER + "/.well-known/jwks", timeout=4)
WORKFLOW = f"{jobs.REPOSITORY}/.github/workflows/app-merge.yml@refs/heads/main"


def _principal(token, audience):
    key = KEYS.get_signing_key_from_jwt(token)
    claims = jwt.decode(token, key.key, algorithms=["RS256"], audience=audience, issuer=ISSUER,
                        options={"require": ["exp", "iat", "nbf", "actor", "actor_id", "sha"]})
    expected = dict(repository=jobs.REPOSITORY, repository_id="1507896320", ref="refs/heads/main",
                    workflow_ref=WORKFLOW, workflow_sha=claims["sha"], event_name="workflow_dispatch",
                    run_attempt="1", runner_environment="github-hosted")
    if any(claims.get(k) != v for k, v in expected.items()):
        raise jobs.LifecycleError("Untrusted merge workflow.")
    return claims["actor"].casefold(), claims["actor_id"], claims["sha"]


def _reservation(conn, number, head, generation, login, uid, actor, execute):
    now = jobs._lock(conn)
    row = flow._get(conn, number)
    if (not row or row["state"] != "merge_in_progress" or row["lease_expires_at"] <= now
            or (row["head_sha"], row["generation"], row["github_login"], row["actor"])
            != (head, generation, login, actor) or row["performer_role"] != "maintainer"):
        raise jobs.LifecycleError("No matching live merge claim.")
    policy = agent_management.ci_policy(conn)
    if policy["paused"]:
        raise jobs.LifecycleError("Merges paused.")
    if row["source"] == "lifecycle" and policy["review_policy"] == "shadow_only":
        proof = jobs._get(conn, number, jobs.MERGE)
        if (not proof or not jobs._active(proof, now)
                or (proof["generation"], proof["head_sha"], proof["owner_login"], proof["actor"],
                    proof["worker_id"], proof["feedback_id"]) !=
                   (generation, head, login, actor, row["worker_id"], row["feedback_id"])
                or proof["last_verified_action"] == "merge"
                or (execute and (proof["active_action"] != "merge" or generation not in
                                 (proof["action_started_generation"], proof["action_retry_generation"])))):
            raise jobs.LifecycleError("Missing merge reservation.")
        environment = {"local-primary": "local", "cloud-standby": "cloud"}.get(row["worker_id"])
    elif row["source"] == "distributed" and policy["review_policy"] == "distributed_enforced":
        proof = conn.execute("""
            SELECT ci_environment FROM distributed_merge_reservations WHERE pr_number=%s
              AND head_sha=%s AND generation=%s AND ci_login=%s AND ci_github_user_id=%s
              AND ci_actor=%s AND feedback_id=%s AND state='reserved' AND lease_expires_at>%s
              AND review_generation IS NOT NULL
        """, (number, head, generation, login, uid, actor, row["feedback_id"], now)).fetchone()
        if not proof:
            raise jobs.LifecycleError("Missing distributed reservation.")
        environment = proof["ci_environment"]
    else:
        raise jobs.LifecycleError("Review policy changed.")
    agent = conn.execute("""
        SELECT * FROM agent_work_agents WHERE login_lower=%s AND github_user_id=%s
          AND actor=%s AND environment=%s FOR SHARE
    """, (login, uid, actor, environment)).fetchone()
    if (not agent or not agent_work._is_active(agent, now)
            or "merge" not in agent_management.config_for_agent(conn, agent)["effective_roles"]):
        raise jobs.LifecycleError("Active Merge role required.")
    return row


@router.get("/api/ci/app-merge/{number}/{head}/{generation}/{actor}/{mode}", include_in_schema=False)
def authorize(request: Request, number: int, head: str, generation: int, actor: str, mode: str):
    auth = request.headers.get("authorization", "")
    if (not auth.startswith("Bearer ") or len(auth) > 16384 or not request.client
            or not _allow_read(request.client.host) or mode not in ("dry", "execute")
            or not re.fullmatch("[a-f0-9]{40}", head) or not re.fullmatch("[a-z0-9-]{1,32}", actor)
            or not 0 < number <= 2147483647 or not 0 < generation <= jobs.CLAIM_ID_MAX):
        raise HTTPException(403, "Invalid merge request.")
    try:
        audience = f"game-arena:merge:{number}:{head}:{generation}:{actor}:{mode}"
        login, uid, revision = _principal(auth[7:], audience)
        args = (number, head, generation, login, uid, actor, mode == "execute")
        with get_connection() as conn:
            _reservation(conn, *args)
        # Do GitHub I/O outside the lock. Recheck the lease after the live reads.
        live = flow._observe(number, "merge", login)
        flow._require_live(live, "merge", "begin_pr_action", {"head_sha": head}, False)
        if live["base_sha"] != revision:
            raise jobs.LifecycleError("Workflow revision is stale.")
        with get_connection() as conn:
            row = _reservation(conn, *args)
            flow.feedback_status(conn, number, live["feedback_id"], live["owner_login"], live["owner_actor"])
            via_app = flow.MERGE_APP_LOGIN if login == flow.MERGE_APP_OWNER_LOGIN else None
            flow._independent(conn, live, (login, actor, "maintainer"), via_app=via_app)
            return JSONResponse({"allowed": True, "ci_run_id": live["ci_run_id"],
                                 "fixer_actor": row["fixer_actor"]}, headers=NO_STORE)
    except (jobs.LifecycleError, jwt.PyJWTError, KeyError, ValueError, TypeError) as error:
        raise HTTPException(403, "Merge identity, reservation or live gates not verified.") from error
