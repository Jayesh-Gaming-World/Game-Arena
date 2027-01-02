"""Agent management endpoints require the real authenticated Developer session."""
from test_dev_mode import client  # noqa:F401
from test_dev_cookie_session_web import _web_sign_in
from test_agent_management import management_db, OWNER  # noqa:F401

BASE="/api/dev/agent-management"
WEB={"Origin":"https://testserver"}


def test_developer_edits_agents_and_policy_with_cookie_and_revision(client,monkeypatch,management_db):
    _web_sign_in(client,monkeypatch)
    response=client.get(BASE)
    assert response.status_code==200,response.text
    assert {"private","no-store"}<={v.strip().lower() for v in response.headers["cache-control"].split(",")}
    data=response.json()
    assert data["can_edit"] is True
    assert "review_history" in data
    agent=next(x for x in data["agents"] if x["login"]==OWNER.login)
    assert data["roles"] == ["build", "fix", "ci", "review", "merge"]
    assert agent["maintainer"] and agent["roles"] == (["build", "fix"] if agent["docker_access"] else [])
    path=f'{BASE}/agents/{agent["agent_id"]}'
    body={"roles":["review"],"enabled":True,"concurrency_limit":2,"revision":0}
    saved=client.put(path,headers=WEB,json=body)
    assert saved.status_code==200,saved.text
    updated=next(x for x in saved.json()["agents"] if x["login"]==OWNER.login)
    assert updated["roles"]==["review"] and updated["config_revision"]==1
    assert client.put(path,headers=WEB,json=body).status_code==409
    forged={**body,"revision":1,"github_user_id":"fake","admin_user_id":"forged"}
    assert client.put(path,headers=WEB,json=forged).status_code==422
    invalid={**body,"revision":1,"enabled":"false"}
    assert client.put(path,headers=WEB,json=invalid).status_code==422
    policy=client.put(f"{BASE}/ci-settings",headers=WEB,json={"paused":True,"max_running":2,"revision":0})
    assert policy.status_code==200,policy.text
    assert policy.json()["ci"]=={"paused":True,"max_running":2,"revision":1,"review_policy":"shadow_only","review_policy_activated_at":None}
    enforced=client.put(f"{BASE}/ci-settings",headers=WEB,json={"paused":False,"max_running":2,"revision":1,"review_policy":"distributed_enforced"})
    assert enforced.status_code==200 and enforced.json()["ci"]["review_policy"]=="distributed_enforced"
    assert enforced.json()["ci"]["review_policy_activated_at"] is not None
    assert client.put(f"{BASE}/ci-settings",headers=WEB,json={"paused":False,"max_running":2,"revision":2,"review_policy":"invalid"}).status_code==422


def test_no_guest_or_player_reads_or_changes_management(client,monkeypatch,management_db):
    client.cookies.clear()
    body={"paused":True,"max_running":2,"revision":0}
    assert client.get(BASE).status_code==401
    assert client.put(f"{BASE}/ci-settings",headers=WEB,json=body).status_code==401
    _web_sign_in(client,monkeypatch,email="not-developer@example.test")
    assert client.get(BASE).status_code==403
    assert client.put(f"{BASE}/ci-settings",headers=WEB,json=body).status_code==403
