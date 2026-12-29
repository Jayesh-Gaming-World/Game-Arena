"""Bot action catalog and admin action requests (Feedback #299)."""

import pytest

from app import bot_actions, db
from test_feedback_mcp import client, github, call, rpc, sign_in  # noqa: F401 - shared OAuth fixtures

PR = 321
MAINTAINER_ID = 101
CONTRIBUTOR_ID = 202
TABLES = ("bot_action_request_events", "bot_action_requests", "bot_actions", "bot_action_bots",
          "bot_action_categories")


@pytest.fixture
def catalog(client, github, monkeypatch):
    monkeypatch.setenv("BOT_COLLAB_MAINTAINER_GITHUB_ID", str(MAINTAINER_ID))
    monkeypatch.setenv("FEEDBACK_MCP_WRITERS", "jayeshvenkat, second-writer, vsundramurthy")
    monkeypatch.delenv("BOT_ACTION_ADMIN_LOGINS", raising=False)
    with db.get_connection() as connection:
        connection.execute("TRUNCATE bot_action_request_events, bot_action_requests RESTART IDENTITY CASCADE")
        connection.execute("DELETE FROM bot_actions WHERE NOT builtin")
        connection.execute("DELETE FROM bot_action_bots")
        connection.execute("DELETE FROM bot_action_categories WHERE NOT builtin")

    def token(login, user_id, **overrides):
        github["id"] = user_id
        return sign_in(client, github, login, **overrides)[1]["access_token"]

    return {"admin": token("jayeshvenkat", MAINTAINER_ID),
            "contributor": token("second-writer", CONTRIBUTOR_ID),
            "other": token("vsundramurthy", 303),
            "reader": token("second-writer", CONTRIBUTOR_ID, scope="feedback:read"),
            "token": token}


def ok(client, token, name, **arguments):
    result = call(client, token, name, **arguments)
    assert result["isError"] is False, result
    return result["structuredContent"]


def rejected(client, token, name, **arguments):
    result = call(client, token, name, **arguments)
    assert result["isError"] is True, result
    return result["content"][0]["text"]


def names(client, token):
    return {tool["name"] for tool in rpc(client, token, "tools/list").json()["result"]["tools"]}


def test_tools_are_discoverable_and_admin_tools_hidden_from_contributors(client, catalog):
    contributor = names(client, catalog["contributor"])
    assert {"register_bot", "publish_bot_action", "list_bot_actions", "list_action_categories",
            "list_admin_actions", "request_admin_action",
            "list_admin_action_requests"} <= contributor
    assert not {"add_action_category", "update_admin_action_request"} & contributor
    assert {"add_action_category", "update_admin_action_request"} <= names(client, catalog["admin"])
    assert "request_admin_action" not in names(client, catalog["reader"])
    assert "list_admin_actions" in names(client, catalog["reader"])


def test_seeded_admin_catalog_has_categories_rules_and_approver(client, catalog):
    categories = {c["category"] for c in ok(client, catalog["contributor"], "list_action_categories")["categories"]}
    assert {"general_update_sharing", "vercel_deploys", "ci_queue_priority", "pr_lifecycle",
            "admin_handoffs"} <= categories
    actions = ok(client, catalog["contributor"], "list_admin_actions")["actions"]
    ids = {a["action_id"] for a in actions}
    assert {"set_priority_label", "set_ci_admitted", "mark_ready_or_merge",
            "resolve_merge_conflict", "vercel_deploy", "vercel_rollback", "restart_pr_ci",
            "approve_action_required"} <= ids
    assert "ci_reruns" not in categories
    assert "ci_rerun_infra" not in ids
    assert all(a["approver"] and a["bot_type"] == "admin" for a in actions)


def test_admin_only_handoffs_category_for_bot_to_bot_handoffs(client, catalog):
    actions = ok(client, catalog["contributor"], "list_admin_actions", category="admin_handoffs")["actions"]
    assert {a["action_id"] for a in actions} == {"protected_file_change", "admin_only_handoff"}
    protected = next(a for a in actions if a["action_id"] == "protected_file_change")
    assert "AGENTS.md" in protected["title"] and "instead of asking Jayesh" in protected["rules"]
    request = ok(client, catalog["contributor"], "request_admin_action", action_id="protected_file_change",
                 actor="chatgpt", reason="Activate review knowledge rule in AGENTS.md",
                 details={"file": "AGENTS.md", "feedback": 304}, idempotency_key="handoff-1")["request"]
    assert request["status"] == "pending" and request["category"] == "admin_handoffs"


def test_categories_are_extensible_by_admins_only(client, catalog):
    assert "admin" in rejected(client, catalog["contributor"], "add_action_category",
                               category="release_notes", label="Release notes")
    result = ok(client, catalog["admin"], "add_action_category", category="release_notes", label="Release notes")
    assert "release_notes" in {c["category"] for c in result["categories"]}
    published = ok(client, catalog["contributor"], "publish_bot_action", actor="claude",
                   action_id="claude_release_notes", category="release_notes", title="Release notes",
                   description="Summarize merged changes.")
    assert published["action"]["category"] == "release_notes"


def test_bot_type_registration_admin_requires_maintainer(client, catalog):
    assert "admin" in rejected(client, catalog["contributor"], "register_bot", actor="chatgpt", bot_type="admin")
    bot = ok(client, catalog["contributor"], "register_bot", actor="chatgpt", bot_type="contributor")["bot"]
    assert bot["bot_type"] == "contributor"
    assert ok(client, catalog["admin"], "register_bot", actor="grok-bot", bot_type="admin")["bot"]["bot_type"] == "admin"
    bots = {(b["actor"], b["bot_type"]) for b in ok(client, catalog["admin"], "list_bot_actions")["bots"]}
    assert {("chatgpt", "contributor"), ("grok-bot", "admin")} <= bots


def test_contributor_cannot_publish_admin_actions_but_publishes_own(client, catalog):
    assert "admin" in rejected(client, catalog["contributor"], "publish_bot_action", actor="chatgpt",
                               action_id="fake_admin", category="pr_lifecycle", title="x", description="y",
                               bot_type="admin")
    for action_id, title in (("chatgpt_overall_status", "Overall status for chatgpt"),
                             ("chatgpt_pr_status", "Status on a specific PR"),
                             ("chatgpt_admin_action_updates", "Updates on admin actions on my PRs")):
        action = ok(client, catalog["contributor"], "publish_bot_action", actor="chatgpt", action_id=action_id,
                    category="general_update_sharing", title=title, description=title)["action"]
        assert action["bot_type"] == "contributor"
    listed = ok(client, catalog["other"], "list_bot_actions", bot_type="contributor", actor="chatgpt")["actions"]
    assert len(listed) == 3
    rejected(client, catalog["other"], "publish_bot_action", actor="claude", action_id="chatgpt_pr_status",
             category="general_update_sharing", title="hijack", description="hijack")
    rejected(client, catalog["admin"], "publish_bot_action", actor="grok-bot", action_id="set_priority_label",
             category="ci_queue_priority", title="x", description="y")
    admin_action = ok(client, catalog["admin"], "publish_bot_action", actor="grok-bot",
                      action_id="rotate_priority", category="ci_queue_priority", title="Rotate priority",
                      description="Rotate priority:high.")["action"]
    assert admin_action["bot_type"] == "admin"


def test_request_lifecycle_and_audit_trail(client, catalog):
    request = ok(client, catalog["contributor"], "request_admin_action", action_id="set_priority_label",
                 actor="chatgpt", pr=PR, reason="Blocks feedback closure", details={"label": "priority:high"},
                 idempotency_key="req-1")["request"]
    assert request["status"] == "pending" and request["requester_bot_type"] == "contributor"
    assert request["details"] == '{"label": "priority:high"}'
    replay = ok(client, catalog["contributor"], "request_admin_action", action_id="set_priority_label",
                actor="chatgpt", pr=PR, reason="Blocks feedback closure", idempotency_key="req-1")
    assert replay["replayed"] is True and replay["request"]["request_id"] == request["request_id"]
    rid = request["request_id"]
    assert "admin" in rejected(client, catalog["contributor"], "update_admin_action_request", request_id=rid,
                               status="accepted", reason="ok")
    assert "pending" in rejected(client, catalog["admin"], "update_admin_action_request", request_id=rid,
                                 status="done", reason="skip")
    accepted = ok(client, catalog["admin"], "update_admin_action_request", request_id=rid, status="accepted",
                  reason="Dependency confirmed")["request"]
    assert accepted["status"] == "accepted"
    done = ok(client, catalog["admin"], "update_admin_action_request", request_id=rid, status="done",
              reason="Label applied")["request"]
    assert [e["to_status"] for e in done["audit"]] == ["pending", "accepted", "done"]
    assert done["decided_by_login"] == "jayeshvenkat"
    rejected(client, catalog["admin"], "update_admin_action_request", request_id=rid, status="declined", reason="late")
    # Contributor sees updates on actions taken on their PRs; others do not see them.
    mine = ok(client, catalog["contributor"], "list_admin_action_requests", pr=PR)["requests"]
    assert mine[0]["status"] == "done"
    assert ok(client, catalog["other"], "list_admin_action_requests")["requests"] == []
    assert len(ok(client, catalog["admin"], "list_admin_action_requests", status="done")["requests"]) == 1


def test_request_validation(client, catalog):
    rejected(client, catalog["contributor"], "request_admin_action", action_id="nope", actor="chatgpt",
             reason="x", idempotency_key="bad-1")
    rejected(client, catalog["contributor"], "request_admin_action", action_id="vercel_deploy", actor="chatgpt",
             reason="   ", idempotency_key="bad-3")
    rejected(client, catalog["reader"], "request_admin_action", action_id="vercel_deploy", actor="chatgpt",
             reason="x", idempotency_key="bad-4")


def test_ci_rerun_requests_are_unavailable(client, catalog):
    for who in ("admin", "contributor"):
        assert "request_ci_rerun" not in names(client, catalog[who])
        response = rpc(client, catalog[who], "tools/call", {"name": "request_ci_rerun", "arguments": {}})
        body = response.json()
        assert "error" in body or body["result"]["isError"] is True, body
        rejected(client, catalog[who], "request_admin_action", action_id="ci_rerun_infra", actor="chatgpt",
                 pr=PR, reason="Runner lost communication", idempotency_key="removed-action")
    assert ok(client, catalog["admin"], "list_admin_action_requests")["requests"] == []


def test_admin_action_logged_to_ci_queue_decisions_when_present(client, catalog):
    with db.get_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS ci_queue_decisions (
                id BIGSERIAL PRIMARY KEY, pr_number INTEGER, action TEXT NOT NULL,
                reason TEXT NOT NULL, actor TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp())
        """)
        connection.execute("TRUNCATE ci_queue_decisions")
    try:
        ok(client, catalog["contributor"], "request_admin_action", action_id="set_priority_label",
           actor="chatgpt", pr=PR, reason="Blocks feedback closure", idempotency_key="action-log")
        with db.get_connection() as connection:
            rows = connection.execute("SELECT pr_number, action, reason FROM ci_queue_decisions").fetchall()
        assert rows and rows[0]["pr_number"] == PR and "set_priority_label" in rows[0]["action"]
    finally:
        with db.get_connection() as connection:
            connection.execute("DROP TABLE ci_queue_decisions")


def test_init_is_idempotent_and_reads_do_not_create_tables(client, catalog):
    bot_actions.init_bot_actions()
    bot_actions.init_bot_actions()
    with db.get_connection() as connection:
        count = connection.execute("SELECT COUNT(*) AS n FROM bot_actions WHERE builtin").fetchone()["n"]
    assert count == len(bot_actions.SEED_ADMIN_ACTIONS)


def test_init_removes_legacy_ci_rerun_data_and_keeps_other_requests(client, catalog):
    kept = ok(client, catalog["contributor"], "request_admin_action", action_id="set_priority_label",
              actor="chatgpt", pr=PR, reason="Blocks feedback closure", idempotency_key="kept")["request"]
    with db.get_connection() as connection:
        connection.execute("INSERT INTO bot_action_categories (category_id, label, builtin) "
                           "VALUES ('ci_reruns', 'CI reruns', TRUE)")
        connection.execute("""
            INSERT INTO bot_actions (action_id, bot_type, category_id, title, description, builtin)
            VALUES ('ci_rerun_infra', 'admin', 'ci_reruns', 'Old action', 'Old action', TRUE),
                   ('custom_update', 'contributor', 'ci_reruns', 'Custom update', 'Custom update', FALSE)
        """)
        connection.execute("""
            ALTER TABLE bot_action_requests
                ADD COLUMN head_sha TEXT, ADD COLUMN run_id BIGINT, ADD COLUMN job TEXT,
                ADD COLUMN failure_kind TEXT CHECK (failure_kind IS NULL OR failure_kind IN
                    ('infra', 'test_failure', 'flake', 'unknown'))
        """)
        connection.execute("""
            CREATE UNIQUE INDEX bot_action_one_rerun_per_sha ON bot_action_requests (pr_number, head_sha)
            WHERE action_id = 'ci_rerun_infra' AND status <> 'declined' AND head_sha IS NOT NULL
        """)
        old = connection.execute("""
            INSERT INTO bot_action_requests (action_id, requester_id, requester_login, requester_actor,
                requester_bot_type, pr_number, reason, idempotency_key, failure_kind)
            VALUES ('ci_rerun_infra', '202', 'second-writer', 'chatgpt', 'contributor', 321, 'old', 'old', 'infra')
            RETURNING request_id
        """).fetchone()["request_id"]
        connection.execute("""
            INSERT INTO bot_action_request_events (request_id, to_status, actor_login, actor_bot_type)
            VALUES (%s, 'pending', 'second-writer', 'contributor')
        """, (old,))
    bot_actions.init_bot_actions()
    bot_actions.init_bot_actions()
    with db.get_connection() as connection:
        assert connection.execute("SELECT 1 FROM bot_actions WHERE action_id = 'ci_rerun_infra'").fetchone() is None
        assert connection.execute(
            "SELECT 1 FROM bot_action_categories WHERE category_id = 'ci_reruns'").fetchone() is None
        assert connection.execute(
            "SELECT category_id FROM bot_actions WHERE action_id = 'custom_update'"
        ).fetchone()["category_id"] == "general_update_sharing"
        assert connection.execute(
            "SELECT 1 FROM bot_action_request_events WHERE request_id = %s", (old,)).fetchone() is None
        assert connection.execute(
            "SELECT to_regclass('bot_action_one_rerun_per_sha') AS idx").fetchone()["idx"] is None
        columns = connection.execute("""
            SELECT attname FROM pg_attribute
            WHERE attrelid = 'bot_action_requests'::regclass AND NOT attisdropped
        """).fetchall()
        assert not {"head_sha", "run_id", "job", "failure_kind"} & {c["attname"] for c in columns}
    requests = ok(client, catalog["admin"], "list_admin_action_requests")["requests"]
    assert [r["request_id"] for r in requests] == [kept["request_id"]]
    assert len(requests[0]["audit"]) == 1
