"""Advisory, aggregate-only Docker metrics shared across local agent heartbeats."""
import asyncio
import re
import time

from fastapi import HTTPException

from app.gateway_workspace import _run


def _memory_bytes(value):
    # Docker stats reports current usage / limit. Per-container limits may
    # differ, so adding the individual percentages would overstate pressure.
    amount, unit = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)",
                                value.partition("/")[0].strip()).groups()
    return float(amount) * (1024 if "i" in unit else 1000) ** "BKMGTPE".index(unit[0])


async def _sample():
    result = dict(available=None, cpu_percent=None, memory_percent=None,
                  running=None, total=None, unhealthy=None)
    try:
        info = await _run("docker", "info", "--format", "{{.NCPU}} {{.MemTotal}}", timeout=6)
        result["available"] = True
        cores, capacity = map(int, info.split())
        if cores <= 0 or capacity <= 0:
            raise ValueError
        containers = (await _run("docker", "ps", "--all", "--format", "{{.State}}\t{{.Status}}", timeout=6)).splitlines()
        rows = [row for row in containers if row.partition("\t")[0] == "running"]
        result.update(running=len(rows), total=len(containers), unhealthy=sum("(unhealthy)" in row for row in rows))
        cpu = memory = 0
        if rows:
            stats = await _run("docker", "stats", "--no-stream", "--format",
                               "{{.CPUPerc}}\t{{.MemUsage}}", timeout=12)
            if not stats.strip():
                raise ValueError
            for line in stats.splitlines():
                usage, ram = line.split("%\t")
                if not re.fullmatch(r"\d+(?:\.\d+)?", usage):
                    raise ValueError
                cpu += float(usage)
                memory += _memory_bytes(ram)
        result.update(cpu_percent=min(100, round(cpu / cores, 1)),
                      memory_percent=min(100, round(memory * 100 / capacity, 1)))
        warnings = []
        if result["cpu_percent"] >= 80:
            warnings.append("High CPU usage")
        if result["memory_percent"] >= 80:
            warnings.append("High memory usage")
        if result["unhealthy"]:
            warnings.append("Unhealthy containers")
        return dict(result, status="warning" if warnings else "healthy",
                    reason=" · ".join(warnings) or "Docker is responsive")
    except HTTPException as exc:
        if exc.status_code == 504:
            return dict(result, status="timeout", reason="Docker check timed out")
        if not result["available"]:
            return dict(result, available=False, status="unavailable", reason="Docker is unreachable")
    except (ValueError, AttributeError, OverflowError):
        pass
    return dict(result, status="warning", reason="Docker metrics incomplete")


class DockerHealth:
    """One sampler per gateway runtime. Reading a snapshot never waits on Docker."""

    def __init__(self):
        self._value = dict(status="checking", reason="Checking Docker", checked_at=None,
                           available=None, cpu_percent=None, memory_percent=None,
                           running=None, total=None, unhealthy=None)
        self._task = None
        self._next = 0

    async def _update(self):
        try:
            result = await _sample()
        except Exception:
            # Never return subprocess details or break a heartbeat on a probe failure.
            result = dict(status="warning", reason="Docker check failed", available=None,
                          cpu_percent=None, memory_percent=None, running=None, total=None, unhealthy=None)
        self._value = dict(result, checked_at=time.time())

    def snapshot(self):
        now = time.monotonic()
        if now >= self._next and (self._task is None or self._task.done()):
            self._task = asyncio.create_task(self._update())
            self._next = now + 60
        return self._value.copy()

    async def refresh(self):
        self.snapshot()
        if self._task:
            await asyncio.shield(self._task)
        return self._value.copy()

    async def close(self):
        if self._task and not self._task.done():
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        self._task = None
