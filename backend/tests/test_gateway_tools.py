"""Loopback MCP clients with no real credentials or network requests."""
import asyncio
import base64
import hashlib
import json
import stat
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import httpx
import pytest

from app import gateway_tools as tools


def test_private_store_and_credential_binding(tmp_path):
    path = tmp_path / "servers.json"
    servers = tools.ToolServers(path)
    assert servers.public()[0]["id"] == "arena"
    assert not servers.public()[0]["enabled"]
    for url in ("http://example.org/mcp", "https://demo:password@example.org", "https://example.org/?token=x"):
        with pytest.raises(HTTPException):
            servers.save({"name": "Unsafe", "url": url})
    row = servers.save({"name": "Docs", "url": "http://127.0.0.1:4800/mcp", "token": "private-key"})
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert "private-key" not in json.dumps(tools.ToolServers(path).public())
    for key in ("arena", row["id"]):
        with pytest.raises(HTTPException):
            servers.save({"id": key, "url": "https://other.example/mcp"})
    servers.delete(row["id"])
    assert "private-key" not in path.read_text()


def test_read_only_tools_are_scoped_to_server_and_turn(tmp_path, monkeypatch):
    servers = tools.ToolServers(tmp_path / "tools.json")
    row = servers.save({"name": "Docs", "url": "https://docs.example/mcp", "token": "docs-token"})
    key = row["id"]
    calls = []

    async def post(url, headers, json):
        assert url == row["url"] and headers["Authorization"] == "Bearer docs-token"
        method = json["method"]
        calls.append(method)
        if method == "initialize":
            return {"id": json["id"], "result": {"protocolVersion": "2025-06-18"}}, {"Mcp-Session-Id": "abc"}
        assert headers["Mcp-Session-Id"] == "abc"
        if method == "notifications/initialized":
            return {}, {}
        if method == "tools/list":
            result = {"tools": [{"name": name, "annotations": hints, "inputSchema": {"type": "object"}}
                                for name, hints in [("lookup", {"readOnlyHint": True}), ("write", {}),
                                                    ("drop", {"readOnlyHint": True, "destructiveHint": True})]]}
        else:
            assert json["params"] == {"name": "lookup", "arguments": {"q": "test"}}
            result = {"structuredContent": {"answer": "text", "echo": "docs-token"}}
        return {"id": json["id"], "result": result}, {}

    monkeypatch.setattr(tools, "_post", post)
    assert asyncio.run(servers.discover([key], scheduled=True))[0] == []
    assert not calls
    defs, call = asyncio.run(servers.discover([key, key], scheduled=False))
    assert [d.function.name for d in defs] == [key + "__lookup"]
    assert servers.public()[-1]["connected"]
    answer = asyncio.run(call(key + "__lookup", {"q": "test"}))
    assert "text" in answer and "docs-token" not in answer
    with pytest.raises(HTTPException):
        asyncio.run(call(key + "__write", {}))
    servers.save({"id": key, "enabled": False})
    with pytest.raises(HTTPException):
        asyncio.run(call(key + "__lookup", {}))
    assert calls == ["initialize", "notifications/initialized", "tools/list", "tools/call"]


def test_arena_pkce_and_scheduled_read_only_discovery(tmp_path, monkeypatch):
    servers = tools.ToolServers(tmp_path / "tools.json")
    app = FastAPI()
    checked = []
    servers.install(app, "http://127.0.0.1:9000", lambda request: checked.append(request.url.path))
    grants = []

    async def post(url, **kw):
        if url.endswith("/register"):
            assert kw["json"]["redirect_uris"] == ["http://127.0.0.1:9000/mcp/callback"]
            return {"client_id": "client"}, {}
        if url.endswith("/token"):
            grants.append(kw["data"])
            return {"access_token": "arena-key", "refresh_token": "next-key",
                    "scope": "feedback:read offline_access", "expires_in": 3600}, {}
        assert url == "https://game-arena-live.vercel.app/mcp"
        assert kw["headers"]["Authorization"] == "Bearer arena-key"
        msg = kw["json"]
        if msg["method"] == "notifications/initialized":
            return {}, {}
        return {"id": msg["id"], "result": {"protocolVersion": "2025-06-18", "tools": [
            {"name": name, "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object"}}
            for name in ("list_feedback", "claim_pr_job", "list_pr_workflow")]}}, {}

    monkeypatch.setattr(tools, "_post", post)
    with TestClient(app, follow_redirects=False) as client:
        query = parse_qs(urlsplit(client.post("/local/tools/connect").json()["url"]).query)
        assert checked == ["/local/tools/connect"]
        assert query["scope"] == ["feedback:read offline_access"]
        callback = "/mcp/callback?code=temp&state="
        assert client.get(callback + "bad").headers["location"] == "/?mcp_error=1"
        assert not grants
        assert client.get(callback + query["state"][0]).headers["location"] == "/"
        assert client.get(callback + query["state"][0]).headers["location"] == "/?mcp_error=1"
    digest = hashlib.sha256(grants[0]["code_verifier"].encode()).digest()
    assert query["code_challenge"] == [base64.urlsafe_b64encode(digest).decode().rstrip("=")]
    assert servers.public()[0]["enabled"] and servers.public()[0]["connected"]
    servers.rows["arena"]["expires"] = 0
    defs, _ = asyncio.run(servers.discover(["arena"], scheduled=True))
    assert [d.function.name for d in defs] == ["arena__list_feedback"]
    assert len(grants) == 2 and grants[1]["refresh_token"] == "next-key"
    servers.delete("arena")
    assert not servers.public()[0]["connected"]


def test_redirects_do_not_receive_bearer_tokens(monkeypatch):
    urls = []

    def intercept(req):
        urls.append(str(req.url))
        return httpx.Response(307, headers={"Location": "https://other.example/mcp"})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(intercept), **kw))
    with pytest.raises(HTTPException):
        asyncio.run(tools._post("https://first.example/mcp", headers={"Authorization": "Bearer secret"}))
    assert urls == ["https://first.example/mcp"]


def test_streamed_result_after_server_notification(monkeypatch):
    class Frames(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"method":"notifications/progress"}\r\n\r\ndata: {"id":'
            yield b'1,\ndata: "result":{}}\n\n'

    def intercept(req):
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, stream=Frames())

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(intercept), **kw))
    assert asyncio.run(tools._post("https://first.example/mcp"))[0] == {"id": 1, "result": {}}
