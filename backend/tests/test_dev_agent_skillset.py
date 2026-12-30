"""Developer > Agent Skillset: auth, seed, readiness evaluation, assignments, skills, attestations."""
import pytest

from app import dev_agent_skillset as skillset
from app.db import get_connection, init_db
from test_dev_mode import client, dev, _bearer, _sign_in  # noqa: F401 - shared real login fixtures

BASE = "/api/dev/agent-skillset"


@pytest.fixture
def skillset_db(client, monkeypatch):
    """Fresh Agent Skillset tables with the default seed, and an active Owner role for the maintainer mailbox."""
    init_db()
    with get_connection() as conn:
        conn.execute("TRUNCATE agent_capability_grants, agent_skill_assignments, agent_skills")
        conn.commit()
    skillset.init_agent_skillset()
    yield
    with get_connection() as conn:
        conn.execute("TRUNCATE agent_capability_grants, agent_skill_assignments, agent_skills")
        conn.commit()
    skillset.init_agent_skillset()


def _bot(data, bot_key):
    return next(b for b in data["bots"] if b["bot_key"] == bot_key)


def _assignment(data, bot_key, skill_id):
    return next(a for a in _bot(data, bot_key)["assignments"] if a["skill_id"] == skill_id)


def test_dev_auth_enforced_on_every_agent_skillset_route(client, dev, monkeypatch, skillset_db):
    """Every Agent Skillset route returns 401 without a session and 403 for non-developers."""
    calls = [
        ("get", BASE, None),
        ("post", f"{BASE}/skills", {"id": "x-skill", "name": "X", "category": "operations"}),
        ("patch", f"{BASE}/skills/separate-pr-per-feedback", {"name": "Y"}),
        ("delete", f"{BASE}/skills/separate-pr-per-feedback", None),
        ("put", f"{BASE}/assignments", {"bot_key": "jayeshvenkat/grok-bot", "skill_id": "separate-pr-per-feedback"}),
        ("put", f"{BASE}/capabilities", {"bot_key": "jayeshvenkat/grok-bot", "capability_key": "github_pr_write", "status": "granted"}),
    ]
    player = _bearer(_sign_in(client, monkeypatch, email="player@example.com"))
    for method, url, body in calls:
        kwargs = {"json": body} if body is not None else {}
        assert getattr(client, method)(url, **kwargs).status_code == 401, url
        assert getattr(client, method)(url, headers=player, **kwargs).status_code == 403, url
    monkeypatch.setenv("DEV_MODE_EMAILS", "someone-else@example.test")
    assert client.get(BASE, headers=dev).status_code == 403


def test_seed_is_idempotent_and_lists_real_skills(client, dev, skillset_db):
    """Startup seeding creates the six real Game-Arena skills once, even when run repeatedly."""
    skillset.init_agent_skillset()
    skillset.init_agent_skillset()
    data = client.get(BASE, headers=dev).json()
    ids = sorted(s["id"] for s in data["skills"])
    assert ids == sorted([
        "separate-pr-per-feedback", "pr-review-auto-merge", "post-merge-visual-verification",
        "github-runner-queue-management", "bot-collaboration-inquiries", "require-feedback-item-for-all-work",
    ])
    runner = next(s for s in data["skills"] if s["id"] == "github-runner-queue-management")
    assert runner["required_capabilities"] == ["approved_contributor", "github_actions_write", "github_pr_write"]
    assert runner["category"] == "ci_cd"
    assert data["summary"]["total_skills"] == 6
    grok = _bot(data, "jayeshvenkat/grok-bot")
    assert len(grok["assignments"]) == 6
    # Approved contributor accounts are tracked even before any actor is observed.
    assert any(b["bot_key"].startswith("vsundramurthy/") for b in data["bots"])


def test_readiness_ready_partial_and_blocked(client, dev, skillset_db):
    """Unattested access is partial, attested grants make it ready, and revoked access blocks it."""
    data = client.get(BASE, headers=dev).json()
    separate = _assignment(data, "jayeshvenkat/grok-bot", "separate-pr-per-feedback")
    assert separate["readiness"] == "partial"
    assert separate["unknown_capabilities"] == ["github_pr_write"]
    provenance = {c["key"]: c["provenance"] for c in separate["capabilities"]}
    assert provenance == {"approved_contributor": "runtime_checked", "feedback_mcp": "runtime_checked", "github_pr_write": "admin_attested"}
    feedback_only = _assignment(data, "jayeshvenkat/grok-bot", "require-feedback-item-for-all-work")
    assert feedback_only["readiness"] == "ready"
    review = _assignment(data, "jayeshvenkat/grok-bot", "pr-review-auto-merge")
    assert "maintainer_review_role" not in review["missing_capabilities"]

    for key in ("github_pr_write", "github_actions_write", "browser_visual_verify"):
        res = client.put(f"{BASE}/capabilities", headers=dev, json={
            "bot_key": "jayeshvenkat/grok-bot", "capability_key": key, "status": "granted"})
        assert res.status_code == 200, res.text
    data = res.json()
    assert _assignment(data, "jayeshvenkat/grok-bot", "separate-pr-per-feedback")["readiness"] == "ready"
    assert data["summary"]["ready_assignments"] == 6

    res = client.put(f"{BASE}/capabilities", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "capability_key": "github_actions_write", "status": "missing"})
    runner = _assignment(res.json(), "jayeshvenkat/grok-bot", "github-runner-queue-management")
    assert runner["readiness"] == "blocked"
    assert runner["missing_capabilities"] == ["github_actions_write"]
    missing = next(c for c in runner["capabilities"] if c["key"] == "github_actions_write")
    assert missing["remediation"]

    # A Contributor Agent never has the maintainer review role.
    res = client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "vsundramurthy/chatgpt", "skill_id": "pr-review-auto-merge", "enabled": True})
    collab = _assignment(res.json(), "vsundramurthy/chatgpt", "pr-review-auto-merge")
    assert collab["readiness"] == "blocked"
    assert collab["missing_capabilities"] == ["maintainer_review_role"]


def test_unconfigured_maintainer_mailbox_blocks_collaboration_skill(client, dev, monkeypatch, skillset_db):
    """bot_collab_mcp is runtime-checked and missing while no active Owner role exists."""
    with get_connection() as conn:
        conn.execute("UPDATE approved_contributors SET role = 'contributor' WHERE role = 'owner'")
        conn.commit()
    try:
        data = client.get(BASE, headers=dev).json()
        collab = _assignment(data, "jayeshvenkat/grok-bot", "bot-collaboration-inquiries")
        assert collab["readiness"] == "blocked"
        assert collab["missing_capabilities"] == ["bot_collab_mcp"]
        assert data["maintainer_mailbox_configured"] is False
    finally:
        with get_connection() as conn:
            conn.execute("UPDATE approved_contributors SET role = 'owner' WHERE github_login_lower = 'jayeshvenkat'")
            conn.commit()


def test_assign_and_unassign_skill(client, dev, skillset_db):
    """Assigning enables a skill for an agent; unassigning hides it and survives re-seeding."""
    res = client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "Y3shw8nth/Claude", "skill_id": "post-merge-visual-verification", "enabled": True})
    assert res.status_code == 200, res.text
    bot = _bot(res.json(), "y3shw8nth/claude")
    assert [a["skill_id"] for a in bot["assignments"]] == ["post-merge-visual-verification"]
    assert bot["assignments"][0]["assigned_by"] == "Tester"

    res = client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "y3shw8nth/claude", "skill_id": "post-merge-visual-verification", "enabled": False})
    assert _bot(res.json(), "y3shw8nth/claude")["assignments"] == []

    res = client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "skill_id": "github-runner-queue-management", "enabled": False})
    skillset.init_agent_skillset()
    data = client.get(BASE, headers=dev).json()
    assert "github-runner-queue-management" not in [a["skill_id"] for a in _bot(data, "jayeshvenkat/grok-bot")["assignments"]]

    assert client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "bad key", "skill_id": "separate-pr-per-feedback"}).status_code == 422
    assert client.put(f"{BASE}/assignments", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "skill_id": "no-such-skill"}).status_code == 404


def test_skill_crud_and_validation(client, dev, skillset_db):
    """Developers can create, edit, and delete skills; invalid input is rejected and deletes cascade."""
    body = {"id": "release-notes", "name": "Release notes", "description": "Draft release notes.",
            "category": "operations", "required_capabilities": ["approved_contributor", "github_pr_write"], "portable": False}
    res = client.post(f"{BASE}/skills", headers=dev, json=body)
    assert res.status_code == 201, res.text
    created = next(s for s in res.json()["skills"] if s["id"] == "release-notes")
    assert created["portable"] is False and created["required_capabilities"] == ["approved_contributor", "github_pr_write"]
    assert client.post(f"{BASE}/skills", headers=dev, json=body).status_code == 409
    assert client.post(f"{BASE}/skills", headers=dev, json={**body, "id": "Bad Slug"}).status_code == 422
    assert client.post(f"{BASE}/skills", headers=dev, json={**body, "id": "other", "category": "nope"}).status_code == 422

    res = client.patch(f"{BASE}/skills/release-notes", headers=dev, json={"name": "Release notes v2", "category": "ci_cd"})
    edited = next(s for s in res.json()["skills"] if s["id"] == "release-notes")
    assert edited["name"] == "Release notes v2" and edited["category"] == "ci_cd"
    assert client.patch(f"{BASE}/skills/missing-skill", headers=dev, json={"name": "x"}).status_code == 404

    client.put(f"{BASE}/assignments", headers=dev, json={"bot_key": "jayeshvenkat/grok-bot", "skill_id": "release-notes"})
    res = client.delete(f"{BASE}/skills/release-notes", headers=dev)
    assert res.status_code == 200
    assert "release-notes" not in [s["id"] for s in res.json()["skills"]]
    with get_connection() as conn:
        left = conn.execute("SELECT COUNT(*) AS n FROM agent_skill_assignments WHERE skill_id = 'release-notes'").fetchone()["n"]
    assert left == 0
    assert client.delete(f"{BASE}/skills/release-notes", headers=dev).status_code == 404


def test_capability_attestation_rules_and_no_secret_leak(client, dev, skillset_db):
    """Only admin-attested capabilities can be toggled, and responses never carry credential fields."""
    res = client.put(f"{BASE}/capabilities", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "capability_key": "approved_contributor", "status": "granted"})
    assert res.status_code == 422
    res = client.put(f"{BASE}/capabilities", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "capability_key": "browser_visual_verify", "status": "granted",
        "notes": "Verified on cloud browser"})
    assert res.status_code == 200, res.text
    grok = _bot(res.json(), "jayeshvenkat/grok-bot")
    cap = next(c for c in grok["capabilities"] if c["key"] == "browser_visual_verify")
    assert cap["status"] == "granted" and cap["attested_by"] == "Tester" and cap["detail"] == "Verified on cloud browser"
    assert client.put(f"{BASE}/capabilities", headers=dev, json={
        "bot_key": "jayeshvenkat/grok-bot", "capability_key": "browser_visual_verify", "status": "maybe"}).status_code == 422
    text = client.get(BASE, headers=dev).text.lower()
    for forbidden in ("token", "secret", "password"):
        assert forbidden not in text


def test_seed_updates_legacy_readiness_description_and_preserves_edits(client, dev, skillset_db):
    """The seeded description documents current readiness rules without overwriting developer edits."""
    def description():
        data = client.get(BASE, headers=dev).json()
        return next(s["description"] for s in data["skills"] if s["id"] == "separate-pr-per-feedback")

    current = description()
    assert "ready_for_review" not in current
    assert "address_ci_failures" in current
    with get_connection() as conn:
        conn.execute("UPDATE agent_skills SET description = %s WHERE id = 'separate-pr-per-feedback'", ("Track each feedback item in its own branch and draft PR, then claim ready_for_review before marking it ready.",))
        conn.commit()
    skillset.init_agent_skillset()
    assert description() == current

    res = client.patch(f"{BASE}/skills/separate-pr-per-feedback", headers=dev, json={"description": "Custom workflow."})
    assert res.status_code == 200
    skillset.init_agent_skillset()
    assert description() == "Custom workflow."
