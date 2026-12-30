"""CI control-plane readback, operator intent and leased bot work orders.

GitHub is the execution authority. Nothing in this module mutates GitHub.
All progress metrics are explicitly reported by the authenticated queue owner
and are hidden when stale or when the reported head does not match GitHub.
"""
from datetime import timedelta
import os
import re

from fastapi import APIRouter, Header, HTTPException, Response
from pydantic import BaseModel, ConfigDict
from psycopg.types.json import Jsonb

from app.auth import require_developer
from app.approved_maintainers import is_approved_maintainer
from app.contributors import is_approved_contributor
from app.db import get_connection
from app.dev_git_workflow import github_snapshot
from app.mcp_oauth import READ, WRITE, Identity

router = APIRouter(prefix="/api/dev/ci-queue", tags=["ci-queue"])
TIERS = ("main", "critical", "high", "standard", "paused")
ROLES = ("contributor", "team_member", "owner")
LEASE_SECONDS = 600
OBSERVATION_TTL = timedelta(minutes=2)
RUNNER_CAPACITY = 20
LOCK_KEY = 285
MAX_ENTRIES = 400
MAX_ORDERS = 200
MAX_DECISIONS = 100


class CIQueueError(ValueError):
    pass


def init_ci_queue() -> None:
    with get_connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(%s, 1)", (LOCK_KEY,))
        conn.execute("""
            CREATE TABLE IF NOT EXISTS bot_heartbeats (
                owner_login TEXT NOT NULL, owner_id TEXT NOT NULL, bot_slug TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('owner','team_member','contributor')),
                is_queue_owner BOOLEAN NOT NULL DEFAULT FALSE,
                accepting_tasks BOOLEAN NOT NULL,
                current_focus TEXT,
                last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                PRIMARY KEY (owner_login, bot_slug)
            )
        """)
        conn.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS ci_queue_one_owner
            ON bot_heartbeats (is_queue_owner) WHERE is_queue_owner
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_overrides (
                pr_number INTEGER PRIMARY KEY CHECK (pr_number > 0),
                tier TEXT NOT NULL CHECK (tier IN ('critical','high','standard','paused')),
                position DOUBLE PRECISION NOT NULL,
                reason TEXT NOT NULL, actor TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_work_orders (
                id BIGSERIAL PRIMARY KEY,
                pr_number INTEGER NOT NULL CHECK (pr_number > 0),
                action TEXT NOT NULL, payload JSONB NOT NULL, reason TEXT NOT NULL,
                target_bot_slug TEXT, target_owner_id TEXT, required_role TEXT NOT NULL DEFAULT 'team_member'
                  CHECK (required_role IN ('owner','team_member','contributor')),
                status TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','claimed','applied','failed')),
                generation BIGINT NOT NULL DEFAULT 0,
                claimed_owner_id TEXT, claimed_owner_login TEXT, claimed_bot_slug TEXT,
                lease_expires_at TIMESTAMPTZ, result_reason TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)
        conn.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS ci_queue_one_pending_order
            ON ci_queue_work_orders(pr_number) WHERE status='pending'
        """)
        conn.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS ci_queue_one_claimed_order
            ON ci_queue_work_orders(pr_number) WHERE status='claimed'
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_decisions (
                id BIGSERIAL PRIMARY KEY, pr_number INTEGER, action TEXT NOT NULL,
                reason TEXT NOT NULL, actor TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_observations (
                singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
                runner_active INTEGER CHECK (runner_active >= 0),
                observed_at TIMESTAMPTZ,
                entries JSONB NOT NULL DEFAULT '[]'::jsonb
            )
        """)
        conn.execute("INSERT INTO ci_queue_observations(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING")
        # Freeze denominator on a given ref, even across gaps in publications.
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_check_expectations (
                entry_key TEXT NOT NULL, head_sha TEXT NOT NULL, expected_checks INTEGER NOT NULL,
                PRIMARY KEY(entry_key, head_sha)
            )
        """)


def _require_scope(identity: Identity, scope: str) -> None:
    if scope not in identity.scopes:
        raise CIQueueError("Insufficient scope.")
    if not is_approved_contributor(identity.login):
        raise CIQueueError("Contributor approval is required.")


def queue_role(identity: Identity, *, connection=None) -> str:
    if is_approved_maintainer(identity, connection=connection):
        return "owner"
    configured = {s.strip().lower() for s in os.environ.get("CI_QUEUE_TEAM_LOGINS", "").split(",") if s.strip()}
    if WRITE in identity.scopes and identity.login.lower() in configured and is_approved_contributor(identity.login):
        return "team_member"
    return "contributor"


def _integer(value, field, minimum=1, maximum=2_147_483_647):
    if type(value) is not int or not minimum <= value <= maximum:
        raise CIQueueError(f"Invalid {field}.")
    return value


def _slug(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", value):
        raise CIQueueError("Invalid bot slug.")
    return value


def _text(value, field, maximum, *, optional=False):
    if optional and value is None:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > maximum or any(ord(c) < 32 for c in value):
        raise CIQueueError(f"Invalid {field}.")
    return value.strip()


def _lock(conn):
    conn.execute("SELECT pg_advisory_xact_lock(%s, 2)", (LOCK_KEY,))


def _decision(conn, pr_number, action, reason, actor):
    return conn.execute("""
        INSERT INTO ci_queue_decisions(pr_number,action,reason,actor)
        VALUES(%s,%s,%s,%s) RETURNING *
    """, (pr_number, action, reason, actor)).fetchone()


def _heartbeat_status(row, now):
    age = max(timedelta(), now - row["last_heartbeat_at"])
    return "live" if age < timedelta(minutes=10) else "idle" if age <= timedelta(minutes=60) else "offline"


def _bots(conn, now):
    rows = conn.execute("""
        SELECT b.bot_slug,b.owner_login,b.role,b.is_queue_owner,b.accepting_tasks,
               b.current_focus,b.last_heartbeat_at
        FROM bot_heartbeats b
        JOIN approved_contributors a ON a.github_login_lower=b.owner_login AND a.status='active'
        ORDER BY b.is_queue_owner DESC,b.last_heartbeat_at DESC,b.owner_login,b.bot_slug
    """).fetchall()
    return [{**row,"status":_heartbeat_status(row,now)} for row in rows]


def _registered_bot(conn, identity, slug, *, queue_owner=False):
    row = conn.execute("""
        SELECT *,clock_timestamp() AS now FROM bot_heartbeats
        WHERE owner_login=%s AND owner_id=%s AND bot_slug=%s
    """, (identity.login.lower(),identity.user_id,slug)).fetchone()
    if not row:
        raise CIQueueError("Register this bot heartbeat before taking queue actions.")
    if _heartbeat_status(row,row["now"]) != "live":
        raise CIQueueError("Refresh the bot heartbeat before taking queue actions.")
    if queue_owner and (not row["is_queue_owner"] or not is_approved_maintainer(identity, connection=conn)):
        raise CIQueueError("Only the designated queue owner can publish observations.")
    return row


def heartbeat(identity, args):
    _require_scope(identity, WRITE)
    slug = _slug(args.get("bot_slug"))
    focus = _text(args.get("current_focus"),"current_focus",240,optional=True)
    accepting = args.get("accepting_tasks")
    requested_owner = args.get("is_queue_owner")
    if type(accepting) is not bool or (requested_owner is not None and type(requested_owner) is not bool):
        raise CIQueueError("Heartbeat flags must be booleans.")
    role = queue_role(identity)
    if requested_owner and role != "owner":
        raise CIQueueError("Only the repository maintainer can designate a queue owner.")
    with get_connection() as conn:
        _lock(conn)
        if requested_owner is None:
            previous = conn.execute("SELECT is_queue_owner FROM bot_heartbeats WHERE owner_login=%s AND owner_id=%s AND bot_slug=%s",
                                    (identity.login.lower(),identity.user_id,slug)).fetchone()
            requested_owner = bool(previous and previous["is_queue_owner"] and role=="owner")
        if requested_owner:
            if not is_approved_maintainer(identity, connection=conn):
                raise CIQueueError("Active Owner authorization is required.")
            current = conn.execute("""
                SELECT b.*, clock_timestamp() AS now, a.role AS current_role,
                       a.status AS contributor_status, a.mcp_github_user_id AS bound_id
                FROM bot_heartbeats b
                LEFT JOIN approved_contributors a ON a.github_login_lower=b.owner_login
                WHERE b.is_queue_owner
            """).fetchone()
            if (current and (current["owner_id"], current["bot_slug"]) != (identity.user_id, slug)
                    and _heartbeat_status(current, current["now"]) == "live"
                    and current["contributor_status"] == "active" and current["current_role"] == "owner"
                    and current["bound_id"] in (None, current["owner_id"])):
                raise CIQueueError("Another active Owner holds the CI queue; release or wait for its heartbeat to expire.")
            conn.execute("UPDATE bot_heartbeats SET is_queue_owner=FALSE WHERE is_queue_owner")
        row = conn.execute("""
            INSERT INTO bot_heartbeats(owner_login,owner_id,bot_slug,role,is_queue_owner,
              accepting_tasks,current_focus)
            VALUES(%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT(owner_login,bot_slug) DO UPDATE SET
              role=EXCLUDED.role,is_queue_owner=EXCLUDED.is_queue_owner,
              accepting_tasks=EXCLUDED.accepting_tasks,current_focus=EXCLUDED.current_focus,
              last_heartbeat_at=clock_timestamp()
            WHERE bot_heartbeats.owner_id=EXCLUDED.owner_id
            RETURNING bot_slug,owner_login,role,is_queue_owner,accepting_tasks,current_focus,last_heartbeat_at
        """, (identity.login.lower(),identity.user_id,slug,role,requested_owner,accepting,focus)).fetchone()
        if not row:
            raise CIQueueError("Bot slug is already associated with a different account identity.")
        return {**row,"status":"live"}


def _order(row):
    return {k: row[k] for k in ("id","pr_number","action","payload","reason","target_bot_slug",
        "required_role","status","generation","claimed_owner_login","claimed_bot_slug",
        "lease_expires_at","result_reason","created_at","updated_at")}


def _visible_orders(conn, role=None, identity=None, status=None, slug=None):
    query = """SELECT * FROM ci_queue_work_orders WHERE TRUE"""
    params = []
    if status:
        if status not in ("pending","claimed","applied","failed"):
            raise CIQueueError("Invalid work order status.")
        query += " AND status=%s"
        params.append(status)
    if role is not None:
        roles = list(ROLES[:ROLES.index(role)+1])
        query += " AND (required_role=ANY(%s) OR claimed_owner_id=%s)"
        params.extend([roles,identity.user_id])
        if role == "contributor":
            # Never expose other bot targets to an ordinary contributor.
            query += """ AND (claimed_owner_id=%s OR
              (target_bot_slug IS NOT NULL AND EXISTS (
                SELECT 1 FROM bot_heartbeats b WHERE b.owner_id=%s AND b.bot_slug=target_bot_slug)))"""
            params.extend([identity.user_id,identity.user_id])
    if slug:
        query += " AND (target_bot_slug IS NULL OR target_bot_slug=%s OR claimed_bot_slug=%s)"
        params.extend([slug,slug])
    rows = conn.execute(query+" ORDER BY (status IN ('pending','claimed')) DESC,updated_at DESC,id DESC LIMIT %s",
                        (*params,MAX_ORDERS)).fetchall()
    return [_order(row) for row in rows]


def list_work_orders(identity,args):
    _require_scope(identity,READ)
    slug = _slug(args["bot_slug"]) if args.get("bot_slug") is not None else None
    with get_connection() as conn:
        return {"work_orders":_visible_orders(conn,queue_role(identity),identity,args.get("status"),slug)}


def claim_work_order(identity,args):
    _require_scope(identity,WRITE)
    role = queue_role(identity)
    if role == "contributor":
        raise CIQueueError("Only trusted queue operators may claim work orders.")
    slug = _slug(args.get("bot_slug"))
    wanted = args.get("work_order_id")
    if wanted is not None:
        _integer(wanted,"work_order_id",maximum=9_223_372_036_854_775_807)
    with get_connection() as conn:
        _lock(conn)
        role = queue_role(identity, connection=conn)
        if role == "contributor":
            raise CIQueueError("Only trusted queue operators may claim work orders.")
        bot = _registered_bot(conn,identity,slug)
        if not bot["accepting_tasks"]:
            raise CIQueueError("This bot is not accepting tasks.")
        roles = list(ROLES[:ROLES.index(role)+1])
        row = conn.execute("""
            SELECT o.* FROM ci_queue_work_orders o
            WHERE (o.status='pending' OR
                   (o.status='claimed' AND o.lease_expires_at<=clock_timestamp()))
              AND o.required_role=ANY(%s)
              AND (o.target_bot_slug IS NULL OR (o.target_bot_slug=%s AND o.target_owner_id=%s))
              AND (%s::BIGINT IS NULL OR o.id=%s)
              AND NOT EXISTS(SELECT 1 FROM ci_queue_work_orders previous
                   WHERE previous.pr_number=o.pr_number AND previous.id<>o.id
                         AND previous.status='claimed')
                          ORDER BY o.id FOR UPDATE SKIP LOCKED LIMIT 1
        """,(roles,slug,identity.user_id,wanted,wanted)).fetchone()
        if not row:
            return {"claimed":False,"work_order":None}
        claimed = conn.execute("""
            UPDATE ci_queue_work_orders SET status='claimed',generation=generation+1,
              claimed_owner_id=%s,claimed_owner_login=%s,claimed_bot_slug=%s,
              lease_expires_at=clock_timestamp()+(%s*interval '1 second'),
              updated_at=clock_timestamp()
            WHERE id=%s RETURNING *
        """,(identity.user_id,identity.login.lower(),slug,LEASE_SECONDS,row["id"])).fetchone()
        _decision(conn,row["pr_number"],"claim","Work order claimed; verify external state before applying.",f"{identity.login.lower()}:{slug}")
        return {"claimed":True,"work_order":_order(claimed)}


def finish_work_order(identity,args):
    _require_scope(identity,WRITE)
    slug = _slug(args.get("bot_slug"))
    order_id = _integer(args.get("work_order_id"),"work_order_id",maximum=9_223_372_036_854_775_807)
    generation = _integer(args.get("generation"),"generation",maximum=9_223_372_036_854_775_807)
    status=args.get("status")
    if status not in ("applied","failed"):
        raise CIQueueError("Finish status must be applied or failed.")
    reason = _text(args.get("reason"),"reason",1000)
    role = queue_role(identity)
    if role == "contributor":
        raise CIQueueError("Only trusted queue operators may finish work orders.")
    with get_connection() as conn:
        _lock(conn)
        role = queue_role(identity, connection=conn)
        if role == "contributor":
            raise CIQueueError("Only trusted queue operators may finish work orders.")
        _registered_bot(conn,identity,slug)
        row = conn.execute("""
            UPDATE ci_queue_work_orders SET status=%s,result_reason=%s,updated_at=clock_timestamp()
            WHERE id=%s AND status='claimed' AND claimed_owner_id=%s
              AND claimed_owner_login=%s AND claimed_bot_slug=%s AND generation=%s
              AND required_role=ANY(%s) AND lease_expires_at>clock_timestamp()
            RETURNING *
        """,(status,reason,order_id,identity.user_id,identity.login.lower(),slug,generation,
             list(ROLES[:ROLES.index(role)+1]))).fetchone()
        if not row:
            raise CIQueueError("Work order lease, role or generation does not match.")
        _decision(conn,row["pr_number"],status,reason,f"{identity.login.lower()}:{slug}")
        return {"work_order":_order(row)}


def record_decision(identity,args):
    _require_scope(identity,WRITE)
    if queue_role(identity) not in ("owner","team_member"):
        raise CIQueueError("Only a trusted queue operator may record decisions.")
    slug = _slug(args.get("bot_slug"))
    pr_number=args.get("pr_number")
    if pr_number is not None:
        _integer(pr_number,"pr_number")
    action=_text(args.get("action"),"action",80)
    reason=_text(args.get("reason"),"reason",1000)
    with get_connection() as conn:
        if queue_role(identity, connection=conn) not in ("owner","team_member"):
            raise CIQueueError("Only a trusted queue operator may record decisions.")
        _registered_bot(conn,identity,slug)
        return {"decision":_decision(conn,pr_number,action,reason,f"{identity.login.lower()}:{slug}")}


def _sha(value):
    if not isinstance(value,str) or not re.fullmatch(r"[0-9a-fA-F]{40}", value):
        raise CIQueueError("Observation must include its exact head SHA.")
    return value.lower()


def _observation_entry(raw):
    if not isinstance(raw,dict):
        raise CIQueueError("Invalid queue observation entry.")
    pr=raw.get("pr_number")
    if pr is not None:
        _integer(pr,"pr_number")
    sha=_sha(raw.get("head_sha"))
    tier=raw.get("tier","main" if pr is None else "standard")
    if tier not in TIERS or (tier=="main") != (pr is None):
        raise CIQueueError("Invalid observed tier.")
    dependencies=raw.get("depends_on",[])
    if not isinstance(dependencies,list) or len(dependencies)>50:
        raise CIQueueError("Invalid dependencies.")
    dependencies=[_integer(dep,"depends_on") for dep in dependencies]
    if pr in dependencies or len(set(dependencies))!=len(dependencies):
        raise CIQueueError("Dependencies may not duplicate or reference their own PR.")
    counts={}
    for name in ("expected_checks","completed_checks","active_checks"):
        value=raw.get(name)
        counts[name]=None if value is None else _integer(value,name,minimum=0,maximum=10_000)
    expected=counts["expected_checks"]
    completed=counts["completed_checks"]
    active=counts["active_checks"]
    if expected is None:
        if completed is not None or active is not None:
            raise CIQueueError("Counts require an expected-check denominator.")
    elif (completed or 0)+(active or 0)>expected:
        raise CIQueueError("Observed check counts exceed the denominator.")
    return {"pr_number":pr,"head_sha":sha,"tier":tier,"depends_on":dependencies,
            "title":_text(raw.get("title"),"title",240,optional=True),
            "owner_login":_text(raw.get("owner_login"),"owner_login",64,optional=True),
            "actor":_text(raw.get("actor"),"actor",64,optional=True),**counts}


def _validate_dependencies(entries):
    graph={entry["pr_number"]:entry["depends_on"] for entry in entries if entry["pr_number"] is not None}
    visiting=set()
    done=set()
    def visit(pr):
        if pr in visiting:
            raise CIQueueError("Cyclic PR dependencies.")
        if pr in done:
            return
        visiting.add(pr)
        for dep in graph.get(pr,[]):
            visit(dep)
        visiting.remove(pr)
        done.add(pr)
    for pr in graph:
        visit(pr)


def publish_queue_observation(identity,args):
    _require_scope(identity,WRITE)
    if queue_role(identity)!="owner":
        raise CIQueueError("Only the repository maintainer can publish queue observations.")
    slug=_slug(args.get("bot_slug"))
    entries=args.get("entries")
    if not isinstance(entries,list) or len(entries)>MAX_ENTRIES:
        raise CIQueueError("Invalid queue observation entries.")
    entries=[_observation_entry(raw) for raw in entries]
    if len({e["pr_number"] for e in entries})!=len(entries):
        raise CIQueueError("Duplicate observed queue entry.")
    _validate_dependencies(entries)
    runners=args.get("runner_active")
    if runners is not None:
        _integer(runners,"runner_active",minimum=0,maximum=RUNNER_CAPACITY)
    with get_connection() as conn:
        _lock(conn)
        _registered_bot(conn,identity,slug,queue_owner=True)
        for entry in entries:
            expected=entry["expected_checks"]
            key="main" if entry["pr_number"] is None else str(entry["pr_number"])
            previous=conn.execute("""
                SELECT expected_checks FROM ci_queue_check_expectations
                WHERE entry_key=%s AND head_sha=%s
            """,(key,entry["head_sha"])).fetchone()
            if previous:
                if expected is not None and previous["expected_checks"]!=expected:
                    raise CIQueueError("Expected checks cannot change for an observed head.")
                entry["expected_checks"]=previous["expected_checks"]
            elif expected is not None:
                conn.execute("""
                    INSERT INTO ci_queue_check_expectations(entry_key,head_sha,expected_checks)
                    VALUES(%s,%s,%s)
                """,(key,entry["head_sha"],expected))
        conn.execute("""
            UPDATE ci_queue_observations SET runner_active=%s,entries=%s,observed_at=clock_timestamp()
            WHERE singleton
        """,(runners,Jsonb(entries)))
        return {"published":True,"entries":len(entries)}


def _base_tier(pull):
    # Priority labels are observations, not permission claims. Never act on
    # them here; only the authorized GitHub workflow/queue owner may apply them.
    if pull.priority in ("critical","high"):
        return pull.priority
    if pull.state=="ready":
        return "high"
    return "standard"


def _queue_entries(conn,snapshot,now,observation):
    observed_at=observation["observed_at"]
    fresh=bool(observed_at and now-observed_at <= OBSERVATION_TTL)
    observed={e["pr_number"]:e for e in observation["entries"]} if fresh else {}
    overrides={r["pr_number"]:r for r in conn.execute("SELECT * FROM ci_queue_overrides").fetchall()}
    rows=[]
    main=observed.get(None)
    if main is not None:
        rows.append({**main,"title":main["title"] or "main","position":0,"source":"queue-owner"})
    for pull in snapshot.pulls:
        if pull.state not in ("ready","draft"):
            continue
        pr=pull.number
        override=overrides.get(pr)
        published=observed.get(pr)
        # Stale/unavailable GitHub data cannot confirm the current candidate.
        match=(snapshot.status=="ok" and pull.head_sha and published
               and published["head_sha"]==pull.head_sha)
        row={"pr_number":pr,"head_sha":pull.head_sha,"title":pull.title or f"PR #{pr}",
             "owner_login":pull.login,"actor":pull.actor,"tier":override["tier"] if override else _base_tier(pull),
             "position":override["position"] if override else pr*1000,
             "depends_on":published["depends_on"] if match else [],
             "expected_checks":published["expected_checks"] if match else None,
             "completed_checks":published["completed_checks"] if match else None,
             "active_checks":published["active_checks"] if match else None,
             "source":"override" if override else ("queue-owner" if match else "github")}
        if override:
            row["override_reason"]=override["reason"]
        elif match:
            row["tier"]=published["tier"]
        rows.append(row)
    rows.sort(key=lambda row:(TIERS.index(row["tier"]),row["position"],row["pr_number"] or 0))
    return rows


def _state(identity=None):
    # The existing bounded GitHub cache, never a network request within a
    # database write lock. The cache itself indicates stale/unavailable data.
    snapshot=github_snapshot()
    with get_connection() as conn:
        now=conn.execute("SELECT clock_timestamp() AS now").fetchone()["now"]
        obs=conn.execute("SELECT * FROM ci_queue_observations WHERE singleton").fetchone()
        entries=_queue_entries(conn,snapshot,now,obs)
        fresh=bool(obs["observed_at"] and now-obs["observed_at"]<=OBSERVATION_TTL)
        role=queue_role(identity) if identity is not None else None
        decisions=conn.execute("""
            SELECT id,pr_number,action,reason,actor,created_at FROM ci_queue_decisions
            ORDER BY id DESC LIMIT %s
        """,(MAX_DECISIONS,)).fetchall()
        # FastAPI serializes datetime values; the MCP wrapper uses JSON-safe dates.
        return {"server_time":now,"github_status":snapshot.status,"github_observed_at":snapshot.observed_at,
                "github_complete":snapshot.complete,"runner_active":obs["runner_active"] if fresh else None,
                "runner_capacity":RUNNER_CAPACITY,"observed_at":obs["observed_at"],
                "observation_stale":not fresh,"bots":_bots(conn,now),"entries":entries,
                "work_orders":_visible_orders(conn,role,identity),"decisions":decisions}


def queue_state(identity):
    _require_scope(identity,READ)
    return _state(identity)


class OverrideRequest(BaseModel):
    model_config=ConfigDict(extra="forbid")
    tier: str | None = None
    move: str | None = None
    reason: str
    reset: bool = False
    target_bot_slug: str | None = None


def _override(pr_number,args,actor):
    _integer(pr_number,"pr_number")
    reason=_text(args.get("reason"),"reason",500)
    slug=_slug(args["target_bot_slug"]) if args.get("target_bot_slug") is not None else None
    tier=args.get("tier")
    move=args.get("move")
    reset=args.get("reset",False)
    if type(reset) is not bool or (reset and (tier is not None or move is not None)):
        raise CIQueueError("Reset cannot be combined with tier or move.")
    if not reset and tier is None and move is None:
        raise CIQueueError("Choose a tier, move or reset.")
    if tier is not None and tier not in TIERS[1:]:
        raise CIQueueError("Invalid tier.")
    if move is not None and move not in ("up","down"):
        raise CIQueueError("Invalid move direction.")
    snapshot=github_snapshot()
    if snapshot.status!="ok" or not any(p.number==pr_number and p.state in ("draft","ready") for p in snapshot.pulls):
        raise CIQueueError("Refresh GitHub state and verify the PR is open before changing its queue intent.")
    with get_connection() as conn:
        _lock(conn)
        now=conn.execute("SELECT clock_timestamp() AS now").fetchone()["now"]
        obs=conn.execute("SELECT * FROM ci_queue_observations WHERE singleton").fetchone()
        rows=_queue_entries(conn,snapshot,now,obs)
        current=next(r for r in rows if r["pr_number"]==pr_number)
        target_id=None
        if slug is not None:
            targets=conn.execute("""
                SELECT b.owner_id FROM bot_heartbeats b JOIN approved_contributors a
                  ON a.github_login_lower=b.owner_login AND a.status='active'
                WHERE b.bot_slug=%s AND b.role IN ('owner','team_member')
            """,(slug,)).fetchall()
            if len(targets)!=1:
                raise CIQueueError("Target must identify a unique registered trusted bot.")
            target_id=targets[0]["owner_id"]
        if reset:
            conn.execute("DELETE FROM ci_queue_overrides WHERE pr_number=%s",(pr_number,))
            payload={"reset":True}
            action="reset"
        else:
            target=tier or current["tier"]
            peers=[r for r in rows if r["tier"]==target and r["pr_number"]!=pr_number]
            position=current["position"] if target==current["tier"] else (max((r["position"] for r in peers),default=0)+1000)
            if move:
                peers=sorted(peers+[{**current,"tier":target,"position":position}],
                             key=lambda r:(r["position"],r["pr_number"]))
                index=next(i for i,r in enumerate(peers) if r["pr_number"]==pr_number)
                other=index+(-1 if move=="up" else 1)
                if not 0<=other<len(peers):
                    raise CIQueueError("This PR is already at the edge of its tier.")
                peers[index],peers[other]=peers[other],peers[index]
                # Use the midpoint of the intended surrounding peers. No
                # neighboring rank/override is changed by this action.
                left=peers[other-1]["position"] if other>0 else None
                right=peers[other+1]["position"] if other+1<len(peers) else None
                if left is None:
                    position=right-1000
                elif right is None:
                    position=left+1000
                else:
                    position=left+(right-left)/2
                    if not left<position<right:
                        raise CIQueueError("No rank space remains between these peers; move to a different tier first.")
            conn.execute("""
                INSERT INTO ci_queue_overrides(pr_number,tier,position,reason,actor)
                VALUES(%s,%s,%s,%s,%s)
                ON CONFLICT(pr_number) DO UPDATE SET tier=EXCLUDED.tier,position=EXCLUDED.position,
                  reason=EXCLUDED.reason,actor=EXCLUDED.actor,updated_at=clock_timestamp()
            """,(pr_number,target,position,reason,actor))
            payload={"tier":target,"position":position,"move":move}
            action="override"
        # One *pending* order per PR; keep the in-flight generation immutable.
        # A newer override while one order is claimed becomes its successor,
        # and cannot be claimed until the predecessor has been settled.
        order=conn.execute("""
            INSERT INTO ci_queue_work_orders(pr_number,action,payload,reason,target_bot_slug,target_owner_id)
            VALUES(%s,%s,%s,%s,%s,%s)
            ON CONFLICT(pr_number) WHERE status='pending' DO UPDATE SET
              action=EXCLUDED.action,payload=EXCLUDED.payload,reason=EXCLUDED.reason,
              target_bot_slug=EXCLUDED.target_bot_slug,target_owner_id=EXCLUDED.target_owner_id,
              updated_at=clock_timestamp()
            RETURNING *
        """,(pr_number,action,Jsonb(payload),reason,slug,target_id)).fetchone()
        _decision(conn,pr_number,action,reason,actor)
        return {"ok":True,"work_order":_order(order)}


@router.get("")
def read_ci_queue(response: Response, authorization: str | None=Header(default=None)):
    require_developer(authorization)
    response.headers["Cache-Control"]="private, no-store"
    return _state()


@router.put("/overrides/{pr_number}")
def set_ci_queue_override(pr_number: int, body: OverrideRequest, response: Response,
                          authorization: str | None=Header(default=None)):
    user=require_developer(authorization)
    response.headers["Cache-Control"]="private, no-store"
    try:
        return _override(pr_number,body.model_dump(),f"developer:{user['id']}")
    except CIQueueError as error:
        raise HTTPException(status_code=422,detail=str(error)) from error
