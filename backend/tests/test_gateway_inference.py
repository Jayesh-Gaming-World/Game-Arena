import asyncio
import json

import httpx
import pytest

from app import gateway_inference as inference


def _simulate(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(inference, "_client", lambda: httpx.AsyncClient(transport=transport, trust_env=False))


def _stream_response(*events):
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text="".join("data: " + json.dumps(event) + "\n\n" for event in events),
    )


def _call(request=None, **kwargs):
    async def read():
        return [
            json.loads(line[6:]) if line != "data: [DONE]\n\n" else "[DONE]"
            async for line in inference.stream_chat(
                "user-token", "gpt-upstream", request or inference.ChatRequest(
                    model="code", messages=[{"role": "user", "content": "Hello"}],
                ), **kwargs,
            )
        ]

    return asyncio.run(read())


def test_catalog_uses_account_token_and_displayable_slugs(monkeypatch):
    def handler(request):
        assert request.method == "GET"
        assert str(request.url) == "https://api.openai.com/v1/models"
        assert request.headers["Authorization"] == "Bearer user-token"
        return httpx.Response(200, json={"models": [
            {"slug": "z", "display_name": "Z", "visibility": "list"},
            {"slug": "hidden", "visibility": "hidden"},
            {"slug": "a", "visibility": "list"},
            {"slug": "z", "visibility": "list"},
        ]})

    _simulate(monkeypatch, handler)
    assert asyncio.run(inference.list_models("user-token")) == ["z", "a"]


def test_stream_maps_text_usage_and_supported_fields(monkeypatch):
    def handler(request):
        assert request.method == "POST"
        assert str(request.url) == "https://api.openai.com/v1/responses"
        assert request.headers["Authorization"] == "Bearer user-token"
        assert json.loads(request.content) == {
            "model": "gpt-upstream", "stream": True, "store": False,
            "input": [
                {"role": "developer", "content": "Keep replies short."},
                {"role": "user", "content": "Hello"},
            ],
        }
        return _stream_response(
            {"type": "response.output_text.delta", "delta": "Hi"},
            {"type": "response.completed", "response": {"status": "completed", "usage": {
                "input_tokens": 8, "output_tokens": 2, "total_tokens": 10,
                "input_tokens_details": {"cached_tokens": 4},
            }}},
        )

    _simulate(monkeypatch, handler)
    request = inference.ChatRequest.model_validate({
        "model": "code", "temperature": 0.1, "max_tokens": 12, "metadata": {"private": "value"},
        "messages": [{"role": "system", "content": "Keep replies short."},
                     {"role": "user", "content": [{"type": "text", "text": "Hello"}]}],
    })
    recorded_usage = []
    start, text, final, usage, done = _call(request, on_usage=recorded_usage.append)
    assert start["choices"][0]["delta"] == {"role": "assistant"}
    assert text["id"] == start["id"]
    assert text["model"] == "code"
    assert text["choices"][0]["delta"] == {"content": "Hi"}
    assert final["choices"][0]["finish_reason"] == "stop"
    assert usage["choices"] == []
    assert recorded_usage == [usage["usage"]] == [{
        "prompt_tokens": 8, "completion_tokens": 2, "total_tokens": 10, "prompt_tokens_details": {"cached_tokens": 4},
    }]
    assert done == "[DONE]"


def test_openclaw_function_calls_and_history(monkeypatch):
    definition = {"type": "function", "function": {"name": "score", "parameters": {"type": "object"}}}
    request = inference.ChatRequest.model_validate({
        "model": "review", "tools": [definition], "tool_choice": {"type": "function", "function": {"name": "score"}},
        "messages": [
            {"role": "user", "content": "Get my score."},
            {"role": "assistant", "content": None, "tool_calls": [
                {"type": "function", "id": "call_first", "function": {"name": "score", "arguments": "{}"}},
            ]},
            {"role": "tool", "tool_call_id": "call_first", "content": "10"},
        ],
    })

    def handler(request):
        payload = json.loads(request.content)
        assert payload["tools"][0]["type"] == "namespace"
        assert payload["tools"][0]["tools"] == [
            {"type": "function", "name": "score", "parameters": {"type": "object"}, "strict": False}
        ]
        assert payload["tool_choice"] == {"type": "function", "name": "score", "namespace": "game_arena_client"}
        assert payload["input"][-2:] == [
            {"type": "function_call", "name": "score", "namespace": "game_arena_client",
             "call_id": "call_first", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "call_first", "output": "10"},
        ]
        return _stream_response(
            {"type": "response.output_item.added", "item": {
                "type": "function_call", "id": "fc_next", "call_id": "call_next", "name": "score",
                "namespace": "game_arena_client",
            }},
            {"type": "response.function_call_arguments.delta", "item_id": "fc_next", "delta": "{\"last\":"},
            {"type": "response.function_call_arguments.delta", "item_id": "fc_next", "delta": "true}"},
            {"type": "response.function_call_arguments.done", "item_id": "fc_next", "arguments": "{\"last\":true}"},
            {"type": "response.completed", "response": {"status": "completed"}},
        )

    _simulate(monkeypatch, handler)
    _, start, first, second, final, done = _call(request)
    start = start["choices"][0]["delta"]["tool_calls"][0]
    assert start == {
        "index": 0, "id": "call_next", "type": "function", "function": {"name": "score", "arguments": ""},
    }
    arguments = "".join(chunk["choices"][0]["delta"]["tool_calls"][0]["function"]["arguments"]
                        for chunk in (first, second))
    assert json.loads(arguments) == {"last": True}
    assert final["choices"][0]["finish_reason"] == "tool_calls"
    assert done == "[DONE]"


def test_usage_counter_still_records_for_clients_without_usage_chunks(monkeypatch):
    _simulate(monkeypatch, lambda _: _stream_response(
        {"type": "response.completed", "response": {"status": "completed", "usage": {
            "input_tokens": 2, "output_tokens": 1, "total_tokens": 3,
        }}},
    ))
    request = inference.ChatRequest.model_validate({
        "model": "review", "messages": [{"role": "user", "content": "Hello"}],
        "stream_options": {"include_usage": False},
    })
    recorded = []
    start, finish, done = _call(request, on_usage=recorded.append)
    assert "usage" not in start and "usage" not in finish
    assert recorded == [{"prompt_tokens": 2, "completion_tokens": 1, "total_tokens": 3}]
    assert done == "[DONE]"


def test_upstream_http_failure_drops_provider_text(monkeypatch):
    _simulate(monkeypatch, lambda _: httpx.Response(401, json={"error": {"message": "sentinel-secret"}}))
    event, done = _call()
    assert event["error"]["code"] == "chatgpt_reconnect_required"
    assert "sentinel-secret" not in str(event)
    assert done == "[DONE]"


@pytest.mark.parametrize("terminal,expected", [
    (None, "interrupted_response"),
    ({"type": "response.incomplete"}, "incomplete_response"),
    ({"type": "response.failed", "response": {"error": {
        "code": "subscription_sharing_usage_limit_exceeded", "message": "provider private body",
    }}}, "subscription_sharing_usage_limit_exceeded"),
])
def test_failed_or_interrupted_stream_never_reports_success(monkeypatch, terminal, expected):
    events = [{"type": "response.output_text.delta", "delta": "Part"}]
    if terminal:
        events.append(terminal)
    _simulate(monkeypatch, lambda _: _stream_response(*events))
    _, text, failure, done = _call()
    assert text["choices"][0]["delta"]["content"] == "Part"
    assert failure["error"]["code"] == expected
    assert "provider private body" not in str(failure)
    assert done == "[DONE]"


def test_incomplete_tool_arguments_do_not_finish_as_tool_calls(monkeypatch):
    request = inference.ChatRequest.model_validate({
        "model": "code", "messages": [{"role": "user", "content": "Ask the local score tool."}],
        "tools": [{"type": "function", "function": {"name": "score"}}],
    })
    _simulate(monkeypatch, lambda _: _stream_response(
        {"type": "response.output_item.added", "item": {
            "type": "function_call", "id": "fc_test", "call_id": "call_test", "name": "score",
        }},
        {"type": "response.function_call_arguments.delta", "item_id": "fc_test", "delta": "{"},
        {"type": "response.completed", "response": {"status": "completed"}},
    ))
    *_, failure, done = _call(request)
    assert failure["error"]["code"] == "incomplete_tool_call"
    assert done == "[DONE]"
