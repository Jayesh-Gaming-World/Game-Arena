"""The loopback socket shares gateway authorization, model routing and usage."""
import asyncio
import json
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import gateway_inference, model_gateway
from test_model_gateway import ConnectedAccount


ORIGIN = "http://127.0.0.1:9000"
SOCKET = "ws://127.0.0.1:9000/ws"


def turn(prompt, model="review", **options):
    return {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "stream": True,
        **options,
    }


@pytest.fixture
def gateway(monkeypatch, tmp_path):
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
            {"type": "response.output_text.delta", "delta": "Local socket reply"},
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
    app = model_gateway.create_gateway(9000, tmp_path / "credentials.json", {"review": "test-model"})
    with TestClient(app, base_url=ORIGIN) as client:
        csrf = client.get("/local/session").json()["csrf"]
        origin_headers = {"Origin": ORIGIN, "X-Gateway-CSRF": csrf}
        client.post("/local/openclaw/models", headers=origin_headers, json={"models": ["review"]}).raise_for_status()
        key = client.post("/local/key", headers=origin_headers).json()["key"]
        yield client, key, origin_headers, calls


def receive_turn(socket):
    chunks = []
    # Bound the number of frames so a protocol error can't spin this helper.
    for _ in range(12):
        frame = socket.receive_text()
        if frame == "[DONE]":
            return chunks
        chunks.append(json.loads(frame))
    pytest.fail("Missing end-of-turn marker")


def test_browser_key_streams_sequential_turns_with_chatgpt_account(gateway):
    client, key, _, calls = gateway
    with client.websocket_connect(SOCKET, headers={"Origin": ORIGIN}) as socket:
        socket.send_json({"type": "auth", "key": key})
        assert socket.receive_json() == {"type": "ready"}

        socket.send_json(turn("First prompt", model="unknown"))
        error, = receive_turn(socket)
        assert set(error["error"]) >= {"message", "type", "code"}
        assert calls == []

        for prompt in ["First prompt", "Second prompt"]:
            socket.send_json(turn(prompt))
            chunks = receive_turn(socket)
            assert any(choice["delta"].get("content") == "Local socket reply"
                       for chunk in chunks for choice in chunk.get("choices", []))
            assert any(choice.get("finish_reason") == "stop"
                       for chunk in chunks for choice in chunk.get("choices", []))

    assert [call["input"][0]["content"] for call in calls] == ["First prompt", "Second prompt"]
    assert all(call["model"] == "test-model" and call["store"] is False for call in calls)
    assert client.get("/local/session").json()["usage"]["review"] == {
        "requests": 2, "input_tokens": 20, "cached_input_tokens": 6, "output_tokens": 4,
    }


@pytest.mark.parametrize("override", [
    {"Origin": "https://untrusted.example"}, {"Host": "untrusted.example:9000"},
])
def test_rejects_cross_origin_and_host_even_with_key(gateway, override):
    client, key, _, calls = gateway
    with pytest.raises(WebSocketDisconnect) as error:
        with client.websocket_connect(SOCKET, headers={"Authorization": f"Bearer {key}", **override}):
            pytest.fail("Disallowed host or origin completed the upgrade")
    assert error.value.code == 1008
    assert calls == []


@pytest.mark.parametrize("bad_key", ["wrong-key", "\ud800"])
def test_wrong_first_frame_key_is_rejected(gateway, bad_key):
    client, _, _, calls = gateway
    with client.websocket_connect(SOCKET) as socket:
        socket.send_text(json.dumps({"type": "auth", "key": bad_key}))
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_text()
    assert error.value.code == 1008
    assert calls == []


def test_rotated_bearer_key_closes_open_socket_on_next_prompt(gateway):
    client, key, csrf_headers, calls = gateway
    with client.websocket_connect(SOCKET, headers={"Authorization": f"Bearer {key}"}) as socket:
        assert socket.receive_json() == {"type": "ready"}
        client.post("/local/key", headers=csrf_headers).raise_for_status()
        socket.send_json(turn("No longer authorized"))
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_text()
    assert error.value.code == 1008
    assert calls == []


def test_cancel_closes_inflight_stream_and_keeps_socket_open(gateway, monkeypatch):
    client, key, _, _ = gateway
    closed = Event()

    async def slow_stream(token, model, body, *, on_usage):
        assert token == "test-upstream-token"
        assert model == "test-model"
        try:
            yield 'data: {"choices":[{"delta":{"content":"Started"}}]}\n\n'
            await asyncio.Future()
        finally:
            closed.set()

    # Patch the imported stream used by the shared gateway transport.
    with monkeypatch.context() as patch:
        patch.setattr(model_gateway, "stream_chat", slow_stream)
        with client.websocket_connect(SOCKET, headers={"Authorization": f"Bearer {key}"}) as socket:
            assert socket.receive_json() == {"type": "ready"}
            socket.send_json(turn("Cancel me"))
            assert socket.receive_json()["choices"][0]["delta"]["content"] == "Started"
            socket.send_json({"type": "cancel"})
            assert socket.receive_text() == "[DONE]"
            assert closed.wait(timeout=2)

            # A canceled turn leaves this connection ready to process a new turn.
            closed.clear()
            socket.send_json(turn("Reuse this socket"))
            assert socket.receive_json()["choices"][0]["delta"]["content"] == "Started"
            socket.send_json({"type": "cancel"})
            assert socket.receive_text() == "[DONE]"
            assert closed.wait(timeout=2)


def test_second_request_during_inflight_turn_is_rejected(gateway, monkeypatch):
    client, key, _, _ = gateway
    started = []
    closed = Event()

    async def slow_stream(token, model, body, *, on_usage):
        started.append(body.messages[0].content)
        try:
            yield 'data: {"choices":[{"delta":{"content":"First reply"}}]}\n\n'
            await asyncio.Future()
        finally:
            closed.set()

    monkeypatch.setattr(model_gateway, "stream_chat", slow_stream)
    with client.websocket_connect(SOCKET, headers={"Authorization": f"Bearer {key}"}) as socket:
        assert socket.receive_json() == {"type": "ready"}
        socket.send_json(turn("First"))
        assert socket.receive_json()["choices"][0]["delta"]["content"] == "First reply"
        socket.send_json(turn("Second"))
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_text()
    assert error.value.code == 1008
    assert closed.wait(timeout=2)
    assert started == ["First"]


def test_saved_selection_applies_to_an_authenticated_open_socket(gateway):
    client, key, csrf_headers, calls = gateway
    with client.websocket_connect(SOCKET, headers={"Authorization": f"Bearer {key}"}) as socket:
        assert socket.receive_json() == {"type": "ready"}
        socket.send_json(turn("Unselected model", model="test-model"))
        error, = receive_turn(socket)
        assert error["error"]["code"] == "http_403"
        assert calls == []

        selected = client.post("/local/openclaw/models", headers=csrf_headers, json={"models": ["test-model"]})
        assert selected.raise_for_status().json() == {"models": ["test-model"]}
        socket.send_json(turn("Old selection"))
        error, = receive_turn(socket)
        assert error["error"]["code"] == "http_403"
        assert calls == []

        socket.send_json(turn("Updated selection", model="test-model"))
        chunks = receive_turn(socket)
        assert any(choice["delta"].get("content") == "Local socket reply"
                   for chunk in chunks for choice in chunk.get("choices", []))
        assert [call["input"][0]["content"] for call in calls] == ["Updated selection"]
