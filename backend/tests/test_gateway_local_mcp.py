"""Exercise local MCP HTTP, browser consent and credential boundaries offline."""
from concurrent.futures import ThreadPoolExecutor
import time

from fastapi.testclient import TestClient
import pytest

from app.gateway_workspace import Workspace
from app.model_gateway import create_gateway
from test_model_gateway import ORIGIN


def browser(client):
    return {"Origin": ORIGIN, "X-Gateway-CSRF": client.get("/local/session").json()["csrf"]}


def snapshot(client, headers):
    return client.post("/local/router", headers=headers, json={}).json()["local_mcp"]


def configure(client, headers, *names):
    response = client.post("/local/mcp/config", headers=headers, json={"enabled": True, "selected": names})
    response.raise_for_status()
    return response.json()


def issue(client, headers):
    key = client.post("/local/mcp/key", headers=headers, json={"actor": "worker"}).json()["key"]
    return {"Authorization": "Bearer " + key, "Accept": "application/json, text/event-stream"}


def rpc(client, auth, method="tools/list", **params):
    return client.post("/mcp", headers=auth, json={"jsonrpc": "2.0", "id": 7, "method": method, "params": params})


@pytest.fixture
def gateway(tmp_path, monkeypatch):
    calls = []

    async def verify(self):
        assert self.actor == "worker"

    async def invoke(self, name, args):
        calls.append((self.actor, name, args))
        return "isolated result"

    monkeypatch.setattr(Workspace, "_verify", verify)
    monkeypatch.setattr(Workspace, "call", invoke)
    with TestClient(create_gateway(8765, tmp_path / "state.json"), base_url=ORIGIN) as client:
        yield client, browser(client), calls


def test_local_mcp_catalog_and_browser_boundaries(gateway):
    client, headers, calls = gateway
    info = snapshot(client, headers)
    assert not info["enabled"] and not info["key_set"] and not info["selected"]
    assert info["endpoint"] == ORIGIN + "/mcp"
    assert {t["name"] for t in info["tools"]} == {
        "files_list", "files_search", "files_read", "files_write", "terminal_run", "docker_build", "docker_test",
    }
    for route in ("config", "key", "decision"):
        assert client.post("/local/mcp/" + route, json={}).status_code == 403
    for invalid in ("git_push", "arena__who_am_i", "unknown"):
        assert client.post("/local/mcp/config", headers=headers,
                           json={"enabled": True, "selected": [invalid]}).status_code == 422
    config = configure(client, headers, "files_list")
    assert config["enabled"] and config["selected"] == ["files_list"]
    assert client.post("/local/mcp/key", headers=headers, json={"actor": "../worker"}).status_code == 422
    auth = issue(client, headers)
    assert rpc(client, {**auth, "Origin": "https://outside.invalid"}).status_code == 403
    assert rpc(client, {**auth, "Host": "outside.invalid"}).status_code == 421
    assert not calls


def test_local_mcp_separate_credential_rotation_and_revocation(gateway):
    client, headers, _ = gateway
    configure(client, headers, "files_list")
    auth = issue(client, headers)
    assert rpc(client, auth).is_success
    assert rpc(client, headers).status_code == 401
    other = client.post("/local/key", headers=headers).json()["key"]
    assert rpc(client, {"Authorization": "Bearer " + other}).status_code == 401
    assert client.get("/v1/models", headers=auth).status_code == 401
    assert auth["Authorization"].removeprefix("Bearer ") not in client.post("/local/router", headers=headers).text
    rotated = issue(client, headers)
    assert rpc(client, auth).status_code == 401
    assert rpc(client, rotated).is_success
    client.post("/local/mcp/key", headers=headers, json={"revoke": True}).raise_for_status()
    assert rpc(client, rotated).status_code == 401
    assert not snapshot(client, headers)["key_set"]


def test_local_mcp_protocol_and_dispatch_allowlist(gateway):
    client, headers, calls = gateway
    configure(client, headers, "files_list", "docker_test")
    auth = issue(client, headers)
    hello = rpc(client, auth, "initialize", protocolVersion="2025-06-18",
                capabilities={}, clientInfo={"name": "test", "version": "1"}).json()
    assert hello["id"] == 7 and hello["jsonrpc"] == "2.0"
    assert hello["result"]["serverInfo"]["name"] == "localhost/mcp"
    assert "tools" in hello["result"]["capabilities"]
    notification = {"jsonrpc": "2.0", "method": "notifications/initialized"}
    assert client.post("/mcp", headers=auth, json=notification).status_code == 202
    tools = rpc(client, auth).json()["result"]["tools"]
    assert {t["name"] for t in tools} == {"files_list", "docker_test"}
    assert all(t["inputSchema"]["type"] == "object" for t in tools)
    assert rpc(client, auth, "unknown").json()["error"]["code"] == -32601
    data = rpc(client, auth, "tools/call", name="files_list", arguments={}).json()
    assert data["result"]["content"][0]["text"] == "isolated result"
    configure(client, headers, "files_search")
    for name in ("files_list", "git_push", "terminal_run"):
        denied = rpc(client, auth, "tools/call", name=name, arguments={}).json()
        assert "error" in denied or denied["result"]["isError"]
    assert calls == [("worker", "files_list", {})]


@pytest.mark.parametrize("decision_type", ["allow", "deny", "withdraw"])
def test_local_mcp_commands_require_one_time_browser_consent(gateway, decision_type):
    client, headers, calls = gateway
    configure(client, headers, "terminal_run")
    auth = issue(client, headers)
    args = {"command": "pwd"}
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(rpc, client, auth, "tools/call", name="terminal_run", arguments=args)
        for _ in range(100):
            requests = snapshot(client, headers)["requests"]
            if requests or future.done():
                break
            time.sleep(.02)
        assert requests
        decision = {"id": requests[0]["id"], "allow": decision_type != "deny"}
        assert client.post("/local/mcp/decision", headers=auth, json=decision).status_code == 403
        assert not calls
        if decision_type == "withdraw":
            configure(client, headers, "files_list")
        response = client.post("/local/mcp/decision", headers=headers, json=decision)
        if decision_type != "withdraw":
            response.raise_for_status()
        result = future.result(timeout=3).json()
    assert requests[0]["actor"] == "worker" and requests[0]["arguments"] == args
    assert not snapshot(client, headers)["requests"]
    assert client.post("/local/mcp/decision", headers=headers, json=decision).is_client_error
    if decision_type == "allow":
        assert result["result"]["content"][0]["text"] == "isolated result"
        assert calls == [("worker", "terminal_run", args)]
    else:
        assert "error" in result or result["result"]["isError"]
        assert not calls


@pytest.fixture(autouse=True)
def offline_policy(monkeypatch):
    async def inherited(_):
        return {"revision": 0, "role": "contributor", "policies": {"contributor": {}}}
    monkeypatch.setattr("app.gateway_policy.current", inherited)


def test_central_policy_hides_and_blocks_stale_external_selection(gateway, monkeypatch):
    client, headers, calls = gateway
    configure(client, headers, "files_list")
    auth = issue(client, headers)
    assert client.post("/local/tool-policy", json={}).status_code == 403

    async def restricted(*args, **kwargs):
        return {"revision": 2, "role": "contributor", "can_edit": False,
                "policies": {"contributor": {"files": "disabled"}}}

    monkeypatch.setattr("app.gateway_policy.current", restricted)
    monkeypatch.setattr("app.gateway_policy.request_policy", restricted)
    assert not client.post("/local/tool-policy", headers=headers, json={}).json()["can_edit"]
    assert client.post("/local/tool-policy", headers=headers, json={"role": "maintainer"}).status_code == 422
    assert not rpc(client, auth).json()["result"]["tools"]
    assert rpc(client, auth, "tools/call", name="files_list", arguments={}).json()["result"]["isError"]
    assert not calls
