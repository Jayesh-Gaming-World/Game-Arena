"""No daemon or credentials required for the shared Docker health checks."""
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from app import gateway_docker_health as health


class DockerHealthTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.run = self.enterContext(patch.object(health, "_run", new_callable=AsyncMock))
        self.sampler = health.DockerHealth()
        self.addAsyncCleanup(self.sampler.close)

    async def test_shared_nonblocking_sample_and_expiration(self):
        self.run.side_effect = ["4 2147483648", "running\tUp 2s\nrunning\tUp 2m (healthy)\nexited\tExited",
                                "100.00%\t512MiB / 1GiB\n25.2%\t0.5GiB / 2GiB", "4 2147483648", ""]
        self.assertEqual(self.sampler.snapshot()["status"], "checking")
        results = await asyncio.gather(*(self.sampler.refresh() for _ in range(4)))
        self.assertEqual(self.run.await_count, 3)
        self.assertTrue(all(value == results[0] for value in results))
        self.assertEqual(results[0]["status"], "healthy")
        self.assertEqual(results[0]["running"], 2)
        self.assertEqual(results[0]["total"], 3)
        self.assertEqual(results[0]["unhealthy"], 0)
        self.assertEqual(results[0]["cpu_percent"], 31.3)
        self.assertEqual(results[0]["memory_percent"], 50)
        self.assertGreater(results[0]["checked_at"], 0)
        results[0]["running"] = 99
        self.sampler._next = 0
        self.assertEqual(self.sampler.snapshot()["running"], 2)
        result = await self.sampler.refresh()
        self.assertEqual(result["running"], 0)
        self.assertEqual(result["cpu_percent"], 0)
        self.assertEqual(self.run.await_count, 5)

    async def test_high_load_and_unhealthy_are_not_engine_failures(self):
        self.run.side_effect = ["10 1000000000", "running\tUp 3m (unhealthy)", "812.0%\t850MB / 1GB"]
        result = await self.sampler.refresh()
        self.assertTrue(result["available"])
        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["unhealthy"], 1)
        self.assertEqual(result["cpu_percent"], 81.2)
        self.assertEqual(result["memory_percent"], 85)

    async def test_unavailable_timeout_and_partial_metrics_keep_details_private(self):
        for outputs, expected, available in [
            ([HTTPException(503, "private")], "unavailable", False),
            ([HTTPException(504, "private")], "timeout", None),
            (["4 2048", "running\tUp", HTTPException(504, "private")], "timeout", True),
            (["4 2048", "running\tUp", "10%\tprivate"], "warning", True),
            (["4 2048", "running\tUp", "NaN%\t10B"], "warning", True),
        ]:
            self.sampler._next = 0
            self.run.side_effect = outputs
            result = await self.sampler.refresh()
            self.assertEqual(result["status"], expected)
            self.assertIs(result["available"], available)
            self.assertNotIn("private", str(result))
            self.assertIsNone(result["memory_percent"])
            self.assertEqual(result, await self.sampler.refresh())

    async def test_close_cancels_inflight_probe(self):
        started = asyncio.Event()

        async def blocked(*args, **kwargs):
            started.set()
            await asyncio.Event().wait()

        self.run.side_effect = blocked
        self.sampler.snapshot()
        await started.wait()
        await self.sampler.close()
        self.run.assert_awaited_once()
