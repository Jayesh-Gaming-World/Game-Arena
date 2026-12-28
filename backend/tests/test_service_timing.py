"""Lobby ServiceGate timing measures readiness wait without changing the gate."""
import asyncio
from types import SimpleNamespace

import pytest
from starlette.responses import JSONResponse

from app import main


class GateHarness:
    def __init__(self, path="/api/games/status", method="GET"):
        self.ready = asyncio.Event()
        self.scope = {
            "type": "http",
            "path": path,
            "method": method,
            "app": SimpleNamespace(state=SimpleNamespace(services_ready=self.ready)),
        }
        self.calls = 0
        self.messages = []

    async def endpoint(self, scope, receive, send):
        self.calls += 1
        await JSONResponse(
            {"games": []},
            headers={"Server-Timing": "catalog;dur=3", "Cache-Control": "no-store"},
        )(scope, receive, send)

    async def receive(self):
        raise AssertionError("Unexpected request body read")

    async def send(self, message):
        self.messages.append(message)

    async def request(self):
        await main.ServiceGate(self.endpoint)(self.scope, self.receive, self.send)

    @property
    def response_start(self):
        return self.messages[0]

    def header_values(self, key):
        return [value.decode("latin1") for name, value in self.response_start["headers"] if name == key.encode("ascii")]


def test_warm_catalog_has_zero_wait_and_preserves_existing_headers():
    async def run():
        harness = GateHarness()
        harness.ready.set()
        await harness.request()
        assert harness.calls == 1
        assert harness.response_start["status"] == 200
        assert harness.header_values("server-timing") == ["catalog;dur=3", "arena-service-wait;dur=0.0"]
        assert harness.header_values("cache-control") == ["no-store"]
    asyncio.run(run())


def test_cold_catalog_waits_and_reports_only_gate_elapsed_time(monkeypatch):
    ticks = iter([100.0, 100.025])
    monkeypatch.setattr(main, "monotonic", lambda: next(ticks))

    async def run():
        harness = GateHarness()
        request = asyncio.create_task(harness.request())
        await asyncio.sleep(0)
        assert harness.calls == 0
        assert not harness.messages
        harness.ready.set()
        await request
        assert harness.calls == 1
        assert harness.response_start["status"] == 200
        assert harness.header_values("server-timing") == ["catalog;dur=3", "arena-service-wait;dur=25.0"]
    asyncio.run(run())


def test_cold_catalog_timeout_keeps_fail_closed_response_and_timing(monkeypatch):
    ticks = iter([100.0, 100.01])
    monkeypatch.setattr(main, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(main, "SERVICE_GATE_WAIT_SECONDS", 0)

    async def run():
        harness = GateHarness()
        await harness.request()
        assert harness.calls == 0
        assert harness.response_start["status"] == 503
        assert harness.header_values("retry-after") == ["2"]
        assert harness.header_values("cache-control") == ["no-store"]
        assert harness.header_values("server-timing") == ["arena-service-wait;dur=10.0"]
        assert harness.messages[1]["body"] == b'{"detail":"Services starting"}'
    asyncio.run(run())


@pytest.mark.parametrize(("path", "method"), [
    ("/api/wallet", "GET"), ("/api/games/status", "HEAD"), ("/api/version", "GET"),
])
def test_unrelated_requests_do_not_get_gate_timing(path, method):
    async def run():
        harness = GateHarness(path, method)
        harness.ready.set()
        await harness.request()
        assert harness.calls == 1
        assert harness.header_values("server-timing") == ["catalog;dur=3"]
    asyncio.run(run())
