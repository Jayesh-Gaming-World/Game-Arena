"""Both clients use the same account and task route through the Responses adapter."""
import json

import httpx
from fastapi.testclient import TestClient

from app import gateway_inference, model_gateway

ORIGIN = "http://127.0.0.1:8765"


class ConnectedAccount:
    account = "Local test account"

    def __init__(self, *_):
        pass

    async def access_token(self):
        return "test-upstream-token"


def test_local_browser_and_openclaw_prompt_routing(monkeypatch, tmp_path):
    calls = []

    def upstream(request):
        assert request.headers["authorization"] == "Bearer test-upstream-token"
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"models": [
                {"slug": "test-model", "display_name": "Test model", "visibility": "list"},
            ]})
        assert request.url.path == "/v1/responses"
        calls.append(json.loads(request.content))
        events = [
            {"type": "response.output_text.delta", "delta": "Local test reply"},
            {"type": "response.completed", "response": {"status": "completed", "usage": {
                "input_tokens": 10, "output_tokens": 2, "total_tokens": 12,
                "input_tokens_details": {"cached_tokens": 3},
            }}},
        ]
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, text="".join(
            "data: " + json.dumps(event) + "\n\n" for event in events
        ))

    monkeypatch.setattr(model_gateway, "GatewayAuth", ConnectedAccount)
    monkeypatch.setattr(gateway_inference, "_client", lambda: httpx.AsyncClient(
        transport=httpx.MockTransport(upstream), trust_env=False,
    ))
    app = model_gateway.create_gateway(8765, tmp_path / "credentials.json", {"review": "test-model"})
    with TestClient(app, base_url=ORIGIN) as client:
        assert client.get("/", headers={"Host": "game-arena.example:8765"}).status_code == 421
        page = client.get("/")
        assert page.status_code == 200 and "frame-ancestors 'none'" in page.headers["content-security-policy"]
        assert "<h1>Agent Portal</h1>" in page.text
        for ext in ("js", "css"):
            path = f"/assets/agent-portal.{ext}"
            assert path in page.text
            asset = client.get(path)
            assert asset.status_code == 200 and asset.content
            assert client.get(f"/assets/gateway.{ext}").content == asset.content
        assert client.get("/assets/index.html").status_code == 404
        assert client.get("/assets/agent_portal.py").status_code == 404
        state = client.get("/local/session").json()
        assert {"id": "review"} in state["models"]
        csrf = {"Origin": ORIGIN, "X-Gateway-CSRF": state["csrf"]}
        assert client.post("/local/key").status_code == 403
        assert client.post("/local/key", headers={**csrf, "Origin": "https://untrusted.example"}).status_code == 403
        key = client.post("/local/key", headers=csrf).json()["key"]
        bearer = {"Authorization": f"Bearer {key}"}
        assert client.get("/v1/models").status_code == 401
        assert client.get("/v1/models", headers=bearer).status_code == 200
        for path, headers, prompt in [
            ("/local/chat", csrf, "Developer prompt"),
            ("/v1/chat/completions", bearer, "OpenClaw prompt"),
        ]:
            result = client.post(path, headers=headers, json={
                "model": "review", "stream": True, "messages": [{"role": "user", "content": prompt}],
            })
            assert result.status_code == 200
            assert ('"run_usage"' in result.text) == (path == "/local/chat")
            assert "Local test reply" in result.text and "data: [DONE]" in result.text
        assert [call["model"] for call in calls] == ["test-model", "test-model"]
        assert [call["input"][0]["content"] for call in calls] == ["Developer prompt", "OpenClaw prompt"]
        assert all(call["store"] is False for call in calls)
        assert client.get("/local/session").json()["usage"]["review"] == {
            "requests": 2, "input_tokens": 20, "cached_input_tokens": 6, "output_tokens": 4,
        }
        client.post("/local/key", headers=csrf).raise_for_status()
        assert client.get("/v1/models", headers=bearer).status_code == 401
