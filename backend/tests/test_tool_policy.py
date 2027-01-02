import pytest
from app.db import get_connection
from test_feedback_mcp import client, github, rpc, sign_in, call
from test_dev_cookie_session_web import _web_sign_in

BASE = "/api/dev/agent-management/tool-policy"
API = "/mcp/tool-policy"


@pytest.fixture(autouse=True)
def reset_policy(client):
    def reset():
        with get_connection() as conn:
            conn.execute("TRUNCATE agent_tool_policy_history, agent_tool_confirmations")
            conn.execute("""UPDATE agent_tool_policy SET revision=0,
                         policies='{"contributor":{}, "maintainer":{}}'""")
    reset()
    yield
    reset()


def test_two_editors_and_contributor_ceiling(client, github, monkeypatch):
    assert client.get(BASE).status_code == 401
    owner = sign_in(client, github)[1]["access_token"]
    github["id"] = 202
    user = sign_in(client, github, login="second-writer")[1]["access_token"]
    auth = {"Authorization": "Bearer " + owner}
    limited = {"Authorization": "Bearer " + user}
    data = client.post(API, headers=auth).json()
    assert data["can_edit"] and len(data["groups"]) == 6
    change = dict(revision=0, policies={"maintainer": {}, "contributor": {
        "arena": "read", "arena.who_am_i": "ask", "arena.list_feedback": "disabled",
        "files": "read", "terminal": "disabled"}})
    assert client.post(API, headers=limited, json=change).status_code == 403
    assert client.post(API, json=change).status_code == 403
    assert client.post(API, headers=auth, json={**change, "role": "maintainer"}).status_code == 422
    saved = client.post(API, headers=auth, json=change)
    assert saved.status_code == 200, saved.text
    assert saved.json()["revision"] == 1
    assert client.post(API, headers=auth, json=change).status_code == 409
    assert client.post(API, headers=limited).json()["history"] == []
    assert not call(client, owner, "who_am_i")["isError"]
    names = {t["name"] for t in rpc(client, user, "tools/list").json()["result"]["tools"]}
    assert "list_feedback" not in names and "create_feedback" not in names
    for name in ("list_feedback", "create_feedback", "who_am_i"):
        assert call(client, user, name)["isError"]
    receipt = client.post(API+"/confirm", headers=limited, json={
        "revision": 1, "name": "who_am_i", "arguments": {}}).json()["receipt"]
    params = {"name": "who_am_i", "_meta": {"arena/confirmation": receipt}}
    assert not rpc(client, user, "tools/call", params).json()["result"]["isError"]
    assert rpc(client, user, "tools/call", params).json()["result"]["isError"]
    monkeypatch.setenv("DEV_MODE_EMAILS", "dev@example.com")
    _web_sign_in(client, monkeypatch)
    assert client.get(BASE).json()["policies"] == change["policies"]
    change["revision"] = 1
    change["policies"]["contributor"] = {}
    response = client.put(BASE, headers={"Origin": "https://testserver"}, json=change)
    assert response.status_code == 200, response.text
    client.cookies.clear()
    result = client.post(API, headers=auth).json()
    assert result["revision"] == 2 and len(result["history"]) == 2
    assert not call(client, user, "who_am_i")["isError"]
