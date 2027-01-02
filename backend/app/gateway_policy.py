"""Loopback policy client. Only Game Arena receives OAuth credentials."""
from contextvars import ContextVar
import json
import time

from fastapi import HTTPException, Request
import httpx

from app.gateway_tools import _ARENA
from app.tool_ceiling import rule

URL = _ARENA + "/mcp/tool-policy"
confirmed = ContextVar("confirmed_arena_tool", default=None)


async def request_policy(servers, suffix="", data=None):
    row = servers.rows["arena"]
    if row.get("token") and row.get("expires", 0) <= time.time() + 60:
        if hasattr(servers, "renew_if_due"):
            await servers.renew_if_due()
        elif row.get("enabled"):
            await servers.session("arena")
        row = servers.rows["arena"]
    headers = {"Authorization": "Bearer " + row["token"]} if row.get("token") else {}
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=12) as client:
            response = await client.post(URL + suffix, headers=headers, json=data)
        if servers.rows.get("arena") is not row:
            raise HTTPException(409, "Game Arena account changed. Retry.")
        if response.status_code in (401, 403, 409, 422):
            raise HTTPException(response.status_code, {
                401: "Reconnect Game Arena.", 403: "Only maintainers can edit central permissions.",
                409: "Permissions changed. Reload before saving.", 422: "Invalid permission settings.",
            }[response.status_code])
        response.raise_for_status()
        result = response.json()
        if suffix == "/confirm":
            if not isinstance(result.get("receipt"), str):
                raise ValueError
        else:
            policy = result["policies"][result["role"]]
            if (result["role"] not in ("contributor", "maintainer") or type(result["revision"]) is not int
                    or not isinstance(policy, dict) or not all(
                        m in ("disabled", "read", "ask", "auto") for m in policy.values())):
                raise ValueError
        return result
    except (httpx.HTTPError, ValueError, KeyError, AttributeError, TypeError):
        raise HTTPException(503, "Central tool permissions unavailable. Retry before using tools.") from None


async def current(servers):
    return await request_policy(servers, "?compact=true")


def decision(snapshot, group, name, write):
    mode = rule(snapshot["policies"][snapshot["role"]], group, name, write)
    if mode == "disabled":
        raise HTTPException(403, "Tool disabled by central permissions.")
    return mode


async def recheck(servers, previous, group, name, write, approved):
    latest = await current(servers)
    if (latest.get("account") != previous.get("account") or latest["role"] != previous["role"]
            or latest["revision"] != previous["revision"]):
        raise HTTPException(409, "Tool permissions changed. Retry.")
    if decision(latest, group, name, write) == "ask" and not approved:
        raise HTTPException(403, "Tool requires confirmation.")


async def confirmation_metadata(servers, name, arguments):
    grant = confirmed.get()
    if not grant or grant[0] != name:
        return {}
    confirmed.set(None)
    result = await request_policy(servers, "/confirm", {
        "revision": grant[1], "name": name, "arguments": arguments})
    return {"_meta": {"arena/confirmation": result["receipt"]}}


def install(app, servers, browser_request, read_body):
    @app.post("/local/tool-policy")
    async def tool_policy(request: Request):
        browser_request(request)
        try:
            data = json.loads(await read_body(request))
        except (ValueError, RecursionError):
            raise HTTPException(422, "Invalid permission request.") from None
        if not isinstance(data, dict) or (data and set(data) != {"policies", "revision"}):
            raise HTTPException(422, "Invalid permission request.")
        return await request_policy(servers, data=data or None)


async def invoke_confirmed(invoke, name, args, snapshot, mode):
    token = confirmed.set((name.removeprefix("arena__"), snapshot["revision"]) if mode == "ask" else None)
    try:
        return await invoke(name, args)
    finally:
        confirmed.reset(token)


def allowed(snapshot, group, name, write, scheduled=False):
    mode = rule(snapshot["policies"][snapshot["role"]], group, name, write)
    return mode != "disabled" and not (scheduled and mode == "ask")
