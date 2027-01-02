"""Local configuration, tool-call orchestration and browser-independent turns."""
from contextlib import aclosing
import json

from fastapi import HTTPException, Request

from app.gateway_inference import ChatRequest, GatewayInferenceError, Message, _sse, _DONE
from app.gateway_agent import AgentRuntime
from app.gateway_auth import GatewayAuthError
from app.gateway_providers import Providers, is_ollama
from app.gateway_store import RouterStore
from app.gateway_tools import ToolServers


def event(frame):
    return json.loads(frame.removeprefix("data: "))


async def with_tools(body, ids, prepare, servers, scheduled):
    definitions, invoke = await servers.discover(ids, scheduled)
    if not definitions:
        raise HTTPException(400, "No eligible read-only tools. Check the selected MCP servers.")
    body = body.model_copy(update={"tools": definitions, "parallel_tool_calls": False})
    first = await prepare(body)

    async def loop():
        remaining = 8
        try:
            for turn in range(5):
                calls, text = {}, []
                stream = first if turn == 0 else await prepare(body)
                finished = False
                async with aclosing(stream):
                    async for frame in stream:
                        if frame.strip() == _DONE.strip():
                            break
                        packet = event(frame)
                        if packet.get("error"):
                            yield frame
                            return
                        for choice in packet.get("choices", []):
                            delta = choice["delta"]
                            if delta.get("content"):
                                text.append(delta["content"])
                                yield frame
                            for part in delta.get("tool_calls", []):
                                item = calls.setdefault(part["index"], {"type": "function",
                                    "function": {"arguments": ""}})
                                if part.get("id"):
                                    item["id"] = part["id"]
                                function = part.get("function", {})
                                if function.get("name"):
                                    item["function"]["name"] = function["name"]
                                item["function"]["arguments"] += function.get("arguments") or ""
                                if len(calls) > remaining or len(item["function"]["arguments"]) > 250000:
                                    raise ValueError
                            finished |= choice.get("finish_reason") == "tool_calls"
                if not calls:
                    return
                if not finished or turn == 4:
                    raise ValueError
                response = Message(role="assistant", content="".join(text), tool_calls=list(calls.values()))
                body.messages.append(response)
                for call in response.tool_calls:
                    remaining -= 1
                    args = json.loads(call.function.arguments)
                    if not isinstance(args, dict):
                        raise ValueError
                    yield _sse({"tool_activity": call.function.name})
                    result = await invoke(call.function.name, args)
                    yield _sse({"tool_completed": call.function.name})
                    body.messages.append(Message(role="tool", tool_call_id=call.id, content=result))
        except (ValueError, TypeError, KeyError, HTTPException, GatewayInferenceError):
            yield _sse({"error": {"message": "Tool request failed or reached its limit. Check MCP connections."}})

    async def completed():
        async with aclosing(loop()) as stream:
            async for frame in stream:
                yield frame
        yield _DONE
    return completed()


class Router:
    def __init__(self, path):
        self.store = RouterStore(path.with_suffix(".router.sqlite3"))
        self.providers = Providers(path.with_suffix(".providers.json"))
        self.tools = ToolServers(path.with_suffix(".mcp.json"))

        self.agents = AgentRuntime(path.parent / "agent-workspaces", self.store, self.tools)

    def models(self):
        return self.providers.routes()

    async def scheduled(self, job, prepare):
        if self.providers.disabled(job["model"]):
            raise HTTPException(403, "Ollama connection is disabled.")
        body = ChatRequest(model=job["model"], messages=[{"role": "user", "content": job["prompt"]}])
        ids = job["tool_ids"]
        if job.get("agent"):
            stream = await self.agents.stream(body, ids, prepare, job["agent"], scheduled=True)
        else:
            stream = await with_tools(body, ids, prepare, self.tools, True) if ids else await prepare(body)
        output = []
        async with aclosing(stream):
            async for frame in stream:
                if frame.strip() == _DONE.strip():
                    break
                packet = event(frame)
                if packet.get("error"):
                    raise ValueError
                for choice in packet.get("choices", []):
                    output.append(choice["delta"].get("content") or "")
        if not any(output):
            raise ValueError
        return "".join(output)

    def install(self, app, origin, browser_request, read_body, model_list):
        self.tools.install(app, origin, browser_request)

        self.agents.local.install(app, origin, browser_request, read_body)
        self.agents.install(app, browser_request, read_body, model_list)

        @app.post("/local/ollama/test")
        async def test_ollama(request: Request):
            browser_request(request)
            try:
                data = json.loads(await read_body(request))
                if not isinstance(data, dict):
                    raise ValueError
            except (ValueError, RecursionError):
                raise HTTPException(422, "Invalid Ollama settings.") from None
            return await self.providers.test_ollama(data)

        @app.post("/local/agents/providers")
        async def online(request: Request):
            browser_request(request)
            rows = await self.providers.online()
            try:
                web = await model_list(None)
            except (GatewayAuthError, GatewayInferenceError):
                web = []
            if web:
                rows.insert(0, dict(id="web", name="ChatGPT Web", models=web))
            return {"providers": rows}

        @app.post("/local/usage/tracking")
        async def tracking(request: Request):
            browser_request(request)
            try:
                data = json.loads(await read_body(request))
            except (ValueError, RecursionError):
                data = None
            if not isinstance(data, dict) or set(data) != {"enabled"} or type(data["enabled"]) is not bool:
                raise HTTPException(422, "Choose whether to track token usage.")
            self.store.set_usage_tracking(data["enabled"])
            return {"track_usage": self.store.track_usage}

        @app.post("/local/router")
        async def snapshot(request: Request):
            browser_request(request)
            profiles = self.providers.public()
            names = self.store.retired_provider_names()
            names.update({p["id"]: p["name"] for p in profiles if is_ollama(p["id"])})
            return dict(providers=profiles, usage_names=names, tools=self.tools.public(), apps=self.store.apps(),
                        schedules=self.store.schedules(), track_usage=self.store.track_usage,
                        usage=self.store.usage(), activity=self.store.recent(),
                        local_mcp=self.agents.local.snapshot(), profiles=self.store.profiles())

        @app.post("/local/{kind}")
        async def configure(kind: str, request: Request):
            browser_request(request)
            if kind not in {"apps", "schedules", "tools", "providers"}:
                raise HTTPException(404)
            try:
                data = json.loads(await read_body(request))
                if not isinstance(data, dict) or not isinstance(data.get("id", ""), str):
                    raise ValueError
            except (ValueError, RecursionError):
                raise HTTPException(422, "Invalid configuration.") from None
            identity = data.get("id")
            if data.get("delete") is True:
                if not identity:
                    raise HTTPException(422, "Choose an item to remove.")
                if kind == "tools":
                    self.tools.delete(identity)
                elif kind == "providers":
                    removed = self.providers.delete(identity)
                    if is_ollama(identity):
                        self.store.retire_provider(identity, removed)
                else:
                    self.store.delete(kind, identity)
                return {}
            if kind == "providers":
                return {"id": self.providers.save(data)}
            if kind == "tools":
                return self.tools.save(data)
            if kind == "apps":
                models = data.get("models")
                if not isinstance(models, list) or any(not isinstance(m, str) for m in models):
                    raise HTTPException(422, "Choose models.")
                if set(models) - set(await model_list(models)):
                    raise HTTPException(422, "Choose available models.")
                return self.store.app(data)
            if not identity or "model" in data:
                model = data.get("model")
                if not isinstance(model, str) or model not in await model_list([model]):
                    raise HTTPException(422, "Choose an available model.")
            if isinstance(data.get("agent"), dict) and "profile_revision" in data["agent"]:
                ids = data.get("tool_ids", [])
                if not isinstance(ids, list) or any(i != "arena" for i in ids):
                    raise HTTPException(422, "Invalid schedule tools.")
                self.agents.resolve(data["agent"], ids, scheduled=True)
            return self.store.schedule(data)
