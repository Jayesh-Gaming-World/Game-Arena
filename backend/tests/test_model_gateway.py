"""Both clients use the same account and task route through the Responses adapter."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import gateway_inference, model_gateway

ORIGIN = "http://127.0.0.1:8765"


class ConnectedAccount:
    account = "Local test account"

    def __init__(self, *_):
        pass

    async def access_token(self):
        return "test-upstream-token"


def gateway_factory(monkeypatch, state_path, *, luna=True):
    calls = []
    model_ids = ["test-model"]
    if luna:
        model_ids.append("gpt-6-luna")

    def upstream(request):
        assert request.headers["authorization"] == "Bearer test-upstream-token"
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"models": [
                {"slug": model, "display_name": model, "visibility": "list"} for model in model_ids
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
    def new_app():
        return model_gateway.create_gateway(8765, state_path, {"review": "test-model"})

    return new_app, calls, model_ids


def browser_headers(client):
    state = client.get("/local/session").raise_for_status().json()
    return {"Origin": ORIGIN, "X-Gateway-CSRF": state["csrf"]}


def chat_request(model, prompt):
    return {"model": model, "stream": True, "messages": [{"role": "user", "content": prompt}]}


def test_local_browser_and_openclaw_prompt_routing(monkeypatch, tmp_path):
    new_app, calls, _ = gateway_factory(monkeypatch, tmp_path / "credentials.json", luna=False)
    with TestClient(new_app(), base_url=ORIGIN) as client:
        assert client.get("/", headers={"Host": "game-arena.example:8765"}).status_code == 421
        page = client.get("/")
        assert page.status_code == 200 and "frame-ancestors 'none'" in page.headers["content-security-policy"]
        assert client.get("/assets/gateway.js").status_code == 200
        state = client.get("/local/session").json()
        assert {"id": "review"} in state["models"]
        assert state["openclaw_models"] == []  # No implicit fallback when Luna is unavailable.
        csrf = {"Origin": ORIGIN, "X-Gateway-CSRF": state["csrf"]}
        assert client.post("/local/key").status_code == 403
        assert client.post("/local/key", headers={**csrf, "Origin": "https://untrusted.example"}).status_code == 403
        selection = client.post("/local/openclaw/models", headers=csrf, json={"models": ["review"]})
        assert selection.raise_for_status().json() == {"models": ["review"]}
        grant = client.post("/local/key", headers=csrf).raise_for_status().json()
        assert grant["models"] == ["review"]
        key = grant["key"]
        bearer = {"Authorization": f"Bearer {key}"}
        assert client.get("/v1/models").status_code == 401
        assert client.get("/v1/models", headers=bearer).status_code == 200
        for path, headers, prompt in [
            ("/local/chat", csrf, "Developer prompt"),
            ("/v1/chat/completions", bearer, "OpenClaw prompt"),
        ]:
            result = client.post(path, headers=headers, json=chat_request("review", prompt))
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


def test_openclaw_selection_filters_exact_aliases_without_restricting_developer_chat(monkeypatch, tmp_path):
    new_app, calls, _ = gateway_factory(monkeypatch, tmp_path / "credentials.json")
    with TestClient(new_app(), base_url=ORIGIN) as client:
        csrf = browser_headers(client)
        grant = client.post("/local/key", headers=csrf).raise_for_status().json()
        assert grant["models"] == ["gpt-6-luna"]
        bearer = {"Authorization": f"Bearer {grant['key']}"}
        models = client.get("/v1/models", headers=bearer).raise_for_status().json()
        assert [item["id"] for item in models["data"]] == ["gpt-6-luna"]

        response = client.post("/local/openclaw/models", headers=csrf, json={"models": ["review", "gpt-6-luna"]})
        assert set(response.raise_for_status().json()["models"]) == {"review", "gpt-6-luna"}
        models = client.get("/v1/models", headers=bearer).raise_for_status().json()
        assert {item["id"] for item in models["data"]} == {"review", "gpt-6-luna"}

        # The allowed alias and its unselected upstream ID resolve to the same
        # model. Clients can only request the alias that was actually allowed.
        denied = client.post("/v1/chat/completions", headers=bearer, json=chat_request("test-model", "Denied"))
        assert denied.status_code == 403
        assert calls == []
        browser = client.post("/local/chat", headers=csrf, json=chat_request("test-model", "Developer prompt"))
        assert "Local test reply" in browser.raise_for_status().text
        allowed = client.post("/v1/chat/completions", headers=bearer, json=chat_request("review", "OpenClaw prompt"))
        assert "Local test reply" in allowed.raise_for_status().text
        assert [call["model"] for call in calls] == ["test-model", "test-model"]
        assert [call["input"][0]["content"] for call in calls] == ["Developer prompt", "OpenClaw prompt"]

        response = client.post("/local/openclaw/models", headers=csrf, json={"models": []})
        assert response.raise_for_status().json() == {"models": []}
        assert client.get("/v1/models", headers=bearer).raise_for_status().json()["data"] == []
        assert client.post("/v1/chat/completions", headers=bearer, json=chat_request("review", "Disabled")).status_code == 403
        assert len(calls) == 2
        state = client.get("/local/session").raise_for_status().json()
        assert state["openclaw_models"] == []
        assert {model["id"] for model in state["models"]} == {"test-model", "review", "gpt-6-luna"}


@pytest.mark.parametrize("payload", [
    {},
    {"models": None},
    {"models": "review"},
    {"models": [1]},
    {"models": ["review", "review"]},
    {"models": ["unknown-model"]},
])
def test_invalid_openclaw_selection_preserves_saved_models(monkeypatch, tmp_path, payload):
    new_app, _, _ = gateway_factory(monkeypatch, tmp_path / "credentials.json")
    with TestClient(new_app(), base_url=ORIGIN) as client:
        csrf = browser_headers(client)
        result = client.post("/local/openclaw/models", headers=csrf, json=payload)
        assert 400 <= result.status_code < 500
        assert client.get("/local/session").raise_for_status().json()["openclaw_models"] == ["gpt-6-luna"]


def test_saved_selection_survives_restart_and_ignores_unavailable_models(monkeypatch, tmp_path):
    new_app, _, model_ids = gateway_factory(monkeypatch, tmp_path / "credentials.json")
    with TestClient(new_app(), base_url=ORIGIN) as client:
        csrf = browser_headers(client)
        assert client.post("/local/openclaw/models", json={"models": ["review"]}).status_code == 403
        assert client.post("/local/openclaw/models", headers={**csrf, "Origin": "https://untrusted.example"},
                           json={"models": ["review"]}).status_code == 403
        updated = client.post("/local/openclaw/models", headers=csrf, json={"models": ["review"]})
        assert updated.raise_for_status().json() == {"models": ["review"]}

    with TestClient(new_app(), base_url=ORIGIN) as restarted:
        state = restarted.get("/local/session").raise_for_status().json()
        assert state["openclaw_models"] == ["review"]

    # The alias depends on an upstream model which is no longer available.
    # Keeping access restricted also avoids silently restoring the Luna default.
    model_ids.remove("test-model")
    with TestClient(new_app(), base_url=ORIGIN) as changed:
        state = changed.get("/local/session").raise_for_status().json()
        assert state["openclaw_models"] == []
        assert state["models"] == [{"id": "gpt-6-luna"}]

    # Select none explicitly. That choice also survives a gateway restart.
    with TestClient(new_app(), base_url=ORIGIN) as restarted:
        csrf = browser_headers(restarted)
        restarted.post("/local/openclaw/models", headers=csrf, json={"models": []}).raise_for_status()
    with TestClient(new_app(), base_url=ORIGIN) as restarted:
        state = restarted.get("/local/session").raise_for_status().json()
        assert state["openclaw_models"] == []
        assert state["models"] == [{"id": "gpt-6-luna"}]
