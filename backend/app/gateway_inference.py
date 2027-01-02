"""Translate local Chat Completions requests to the ChatGPT plan Responses API."""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import AsyncIterator, Callable
from typing import Annotated, Literal

import httpx
from pydantic import BaseModel, Field, model_validator

_API = "https://api.openai.com/v1"
_TOOL_NAMESPACE = "game_arena_client"
_DONE = "data: [DONE]\n\n"
Name = Annotated[str, Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")]
CallId = Annotated[str, Field(min_length=1, max_length=256)]


class GatewayInferenceError(Exception):
    """A safe failure description suitable for a local client."""

    def __init__(self, status_code: int, message: str, code: str = "upstream_error"):
        super().__init__(message)
        self.status_code = status_code
        self.code = code


class CalledFunction(BaseModel):
    name: Name
    arguments: str = Field(max_length=250_000)


class ToolCall(BaseModel):
    type: Literal["function"] = "function"
    id: CallId
    function: CalledFunction


class ContentPart(BaseModel):
    type: Literal["text"]
    text: str = Field(max_length=1_000_000)


class Message(BaseModel):
    role: Literal["system", "developer", "user", "assistant", "tool"]
    content: str | list[ContentPart] | None = None
    tool_calls: list[ToolCall] = Field(default_factory=list, max_length=128)
    tool_call_id: CallId | None = None

    def text(self) -> str:
        if isinstance(self.content, list):
            return "\n".join(part.text for part in self.content)
        return self.content or ""

    @model_validator(mode="after")
    def check_shape(self) -> Message:
        if len(self.text()) > 1_000_000:
            raise ValueError("A message may contain at most 1,000,000 characters.")
        if self.role == "tool":
            if self.tool_call_id is None or self.content is None or self.tool_calls:
                raise ValueError("A tool result needs a tool_call_id and content.")
        elif self.tool_call_id is not None or (self.tool_calls and self.role != "assistant"):
            raise ValueError("Tool calls belong in assistant messages and results in tool messages.")
        elif self.content is None and not self.tool_calls:
            raise ValueError("A message needs text or assistant tool calls.")
        return self


class FunctionDefinition(BaseModel):
    name: Name
    description: str | None = Field(None, max_length=16_384)
    parameters: dict | None = None
    strict: bool | None = None


class ToolDefinition(BaseModel):
    type: Literal["function"]
    function: FunctionDefinition


class NamedFunction(BaseModel):
    name: Name


class NamedToolChoice(BaseModel):
    type: Literal["function"]
    function: NamedFunction


class StreamOptions(BaseModel):
    include_usage: bool = True


class ChatRequest(BaseModel):
    model: str = Field(min_length=1, max_length=256)
    messages: list[Message] = Field(min_length=1, max_length=512)
    stream: bool = True
    stream_options: StreamOptions = Field(default_factory=StreamOptions)
    tools: list[ToolDefinition] = Field(default_factory=list, max_length=128)
    tool_choice: Literal["auto", "required", "none"] | NamedToolChoice | None = None
    parallel_tool_calls: bool | None = None
    reasoning_effort: Literal["none", "minimal", "low", "medium", "high", "xhigh"] | None = None
    n: Literal[1] = 1

    @model_validator(mode="after")
    def check_tools(self) -> ChatRequest:
        names = {tool.function.name for tool in self.tools}
        if len(names) != len(self.tools):
            raise ValueError("Function tool names must be unique.")
        if isinstance(self.tool_choice, NamedToolChoice) and self.tool_choice.function.name not in names:
            raise ValueError("The requested function must be declared in tools.")
        if self.tool_choice == "required" and not names:
            raise ValueError("The required tool choice needs at least one function.")
        return self


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0), trust_env=False)


def _headers(token: str) -> dict:
    return {"Authorization": "Bearer " + token}


def _error(status: int, code: str | None = None) -> GatewayInferenceError:
    if code == "subscription_sharing_usage_limit_exceeded":
        return GatewayInferenceError(429, "ChatGPT usage is limited. Check ChatGPT Settings → Usage before retrying.",
                                     "subscription_sharing_usage_limit_exceeded")
    if code == "subscription_sharing_user_not_eligible":
        return GatewayInferenceError(403, "This ChatGPT account or workspace cannot use its plan here.",
                                     "subscription_sharing_user_not_eligible")
    if code == "subscription_sharing_usage_unavailable":
        return GatewayInferenceError(503, "ChatGPT usage cannot be checked right now.",
                                     "subscription_sharing_usage_unavailable")
    if status == 429:
        return GatewayInferenceError(429, "ChatGPT is rate limiting requests. Try again shortly.", "rate_limit_exceeded")
    if status == 401:
        return GatewayInferenceError(401, "ChatGPT authorization expired. Reconnect in the Developer page.",
                                     "chatgpt_reconnect_required")
    if status == 403:
        return GatewayInferenceError(403, "ChatGPT did not authorize this request. Check model and workspace access.",
                                     "chatgpt_access_denied")
    if status in (400, 404, 422):
        return GatewayInferenceError(400, "ChatGPT rejected this request. Check the model and requested capabilities.",
                                     "chatgpt_invalid_request")
    return GatewayInferenceError(502, "ChatGPT could not complete this request.")


def _error_code(value: object) -> str | None:
    if isinstance(value, dict):
        code = value.get("code")
        if isinstance(code, str):
            return code
    return None


async def _check_response(response: httpx.Response) -> None:
    if response.is_success:
        return
    data = bytearray()
    async for part in response.aiter_bytes(chunk_size=4096):
        data.extend(part)
        if len(data) > 16_384:
            raise _error(response.status_code)
    try:
        payload = json.loads(data)
    except (ValueError, UnicodeError):
        payload = None
    code = _error_code(payload.get("error")) if isinstance(payload, dict) else None
    raise _error(response.status_code, code)


async def list_models(token: str) -> list[str]:
    """Use the catalog for the selected account and preserve upstream ordering."""
    try:
        async with _client() as client:
            response = await client.get(f"{_API}/models", headers=_headers(token))
            await _check_response(response)
            payload = response.json()
            models = payload.get("models") if isinstance(payload, dict) else None
            if not isinstance(models, list):
                raise _error(502)
            return list(dict.fromkeys(
                model["slug"] for model in models
                if isinstance(model, dict) and model.get("visibility") == "list"
                and isinstance(model.get("slug"), str) and model["slug"]
            ))
    except (httpx.HTTPError, ValueError) as exc:
        raise _error(502) from exc


def _input_items(messages: list[Message]) -> list[dict]:
    items = []
    for message in messages:
        if message.role == "tool":
            items.append({"type": "function_call_output", "call_id": message.tool_call_id, "output": message.text()})
            continue
        if message.content is not None:
            role = "developer" if message.role == "system" else message.role
            items.append({"role": role, "content": message.text()})
        for call in message.tool_calls:
            items.append({
                "type": "function_call", "call_id": call.id, "namespace": _TOOL_NAMESPACE,
                "name": call.function.name, "arguments": call.function.arguments,
            })
    return items


def build_payload(model: str, request: ChatRequest) -> dict:
    """Only send fields supported by the ChatGPT plan route."""
    payload = {"model": model, "input": _input_items(request.messages), "store": False, "stream": True}
    if request.tools:
        functions = []
        for tool in request.tools:
            definition = tool.function.model_dump(exclude_none=True)
            definition.setdefault("strict", False)
            functions.append({"type": "function", **definition})
        payload["tools"] = [{
            "type": "namespace", "name": _TOOL_NAMESPACE,
            "description": "Functions provided by the local client.", "tools": functions,
        }]
    choice = request.tool_choice
    if isinstance(choice, NamedToolChoice):
        payload["tool_choice"] = {"type": "function", "namespace": _TOOL_NAMESPACE, "name": choice.function.name}
    elif choice is not None:
        payload["tool_choice"] = choice
    if request.parallel_tool_calls is not None:
        payload["parallel_tool_calls"] = request.parallel_tool_calls
    if request.reasoning_effort is not None:
        payload["reasoning"] = {"effort": request.reasoning_effort}
    return payload


async def _events(response: httpx.Response) -> AsyncIterator[dict]:
    lines = []
    size = 0
    async for line in response.aiter_lines():
        if line.startswith("data:"):
            line = line[5:].removeprefix(" ")
            size += len(line)
            if size > 8_000_000:
                raise _error(502)
            lines.append(line)
        elif not line and lines:
            data = "\n".join(lines)
            lines.clear()
            size = 0
            if data == "[DONE]":
                return
            event = json.loads(data)
            if not isinstance(event, dict):
                raise _error(502)
            yield event


def _usage(response: dict) -> dict | None:
    usage = response.get("usage")
    if not isinstance(usage, dict):
        return None
    fields = {
        "prompt_tokens": usage.get("input_tokens"),
        "completion_tokens": usage.get("output_tokens"),
        "total_tokens": usage.get("total_tokens"),
    }
    if any(type(value) is not int or value < 0 for value in fields.values()):
        return None
    details = usage.get("input_tokens_details")
    cached = details.get("cached_tokens") if isinstance(details, dict) else None
    if type(cached) is int and cached >= 0:
        fields["prompt_tokens_details"] = {"cached_tokens": cached}
    return fields


def _sse(data: dict) -> str:
    return "data: " + json.dumps(data, separators=(",", ":")) + "\n\n"


async def stream_chat(
    token: str, model: str, request: ChatRequest,
    *, on_usage: Callable[[dict], None] | None = None,
) -> AsyncIterator[str]:
    """Translate Responses events and fail explicitly if the upstream stream stops early."""
    base = {
        "id": "chatcmpl-" + uuid.uuid4().hex, "created": int(time.time()),
        "object": "chat.completion.chunk", "model": request.model,
    }

    def chunk(delta: dict, finish_reason: str | None = None) -> str:
        content = {**base, "choices": [{"index": 0, "delta": delta, "finish_reason": finish_reason}]}
        if request.stream_options.include_usage:
            content["usage"] = None
        return _sse(content)

    allowed_tools = {tool.function.name for tool in request.tools}
    tool_indexes = {}
    tools_with_deltas = set()
    tools_with_complete_arguments = set()
    try:
        async with _client() as client:
            async with client.stream(
                "POST", f"{_API}/responses", headers={**_headers(token), "Accept": "text/event-stream"},
                json=build_payload(model, request),
            ) as response:
                await _check_response(response)
                yield chunk({"role": "assistant"})
                async for event in _events(response):
                    kind = event.get("type")
                    item = event.get("item")
                    if kind in ("response.output_text.delta", "response.refusal.delta"):
                        text = event.get("delta")
                        if not isinstance(text, str):
                            raise _error(502)
                        yield chunk({"content" if kind == "response.output_text.delta" else "refusal": text})
                    elif kind == "response.output_item.added" and isinstance(item, dict) and item.get("type") == "function_call":
                        item_id = item.get("id")
                        if not isinstance(item_id, str) or item_id in tool_indexes:
                            raise _error(502)
                        name = item.get("name")
                        if (item.get("namespace") not in (None, _TOOL_NAMESPACE)
                                or not isinstance(item.get("call_id"), str)
                                or not isinstance(name, str) or name not in allowed_tools):
                            raise _error(502)
                        index = len(tool_indexes)
                        tool_indexes[item_id] = index
                        yield chunk({"tool_calls": [{
                            "index": index, "id": item["call_id"], "type": "function",
                            "function": {"name": item["name"], "arguments": ""},
                        }]})
                    elif kind in ("response.function_call_arguments.delta", "response.function_call_arguments.done"):
                        item_id = event.get("item_id")
                        if (not isinstance(item_id, str) or item_id not in tool_indexes
                                or item_id in tools_with_complete_arguments):
                            raise _error(502)
                        done = kind.endswith(".done")
                        arguments = event.get("arguments" if done else "delta")
                        if not isinstance(arguments, str):
                            raise _error(502)
                        if done:
                            tools_with_complete_arguments.add(item_id)
                            if item_id in tools_with_deltas:
                                continue
                        if arguments:
                            tools_with_deltas.add(item_id)
                            yield chunk({"tool_calls": [{
                                "index": tool_indexes[item_id], "function": {"arguments": arguments},
                            }]})
                    elif kind == "response.completed":
                        result = event.get("response")
                        if not isinstance(result, dict) or result.get("status") != "completed":
                            raise _error(502)
                        if tool_indexes.keys() != tools_with_complete_arguments:
                            raise GatewayInferenceError(
                                502, "ChatGPT returned incomplete function arguments.", "incomplete_tool_call",
                            )
                        usage = _usage(result)
                        if usage is not None and on_usage is not None:
                            on_usage(usage)
                        yield chunk({}, "tool_calls" if tool_indexes else "stop")
                        if request.stream_options.include_usage and usage is not None:
                            yield _sse({**base, "choices": [], "usage": usage})
                        break
                    elif kind == "response.incomplete":
                        raise GatewayInferenceError(502, "ChatGPT returned an incomplete response.", "incomplete_response")
                    elif kind in ("response.failed", "error"):
                        result = event.get("response")
                        code = _error_code(result.get("error")) if isinstance(result, dict) else _error_code(event)
                        raise _error(502, code)
                else:
                    raise GatewayInferenceError(502, "ChatGPT closed the stream before completion.", "interrupted_response")
    except GatewayInferenceError as exc:
        yield _sse({"error": {"message": str(exc), "type": "gateway_error", "code": exc.code}})
    except (httpx.HTTPError, ValueError):
        exc = _error(502)
        yield _sse({"error": {"message": str(exc), "type": "gateway_error", "code": exc.code}})
    yield _DONE
