"""Schedule independent, previously authorized reads from a single model response."""
import asyncio
from contextlib import aclosing
import json

from fastapi import HTTPException

MAX_PARALLEL_READS = 3
BATCH_POLICY = (
    "Automatically batch independent read-only calls in the same model response, up to three at a time. "
    "This includes independent terminal_run inspections (pwd, ls, cat, head, wc -l and grep) when the "
    "workspace sandbox is available. Send separate function calls, never a combined shell command. "
    "Wait for dependencies. Keep Git changes, approvals, Docker jobs and other writes sequential. "
)


def sandbox_read(arguments):
    # A gateway without the CLI sandbox sends terminal commands to Docker.
    try:
        from app.agent_sandbox.commands import _parse
        from app.agent_sandbox.dispatch import route
    except ImportError:
        return False
    try:
        data = json.loads(arguments)
        if not isinstance(data, dict) or set(data) != {"command"} or route(data["command"]) != "workspace":
            return False
        _parse(data["command"])
        return True
    except (HTTPException, TypeError, ValueError, RecursionError):
        return False


class ReadBatches:
    def parallel_read(self, call):
        binding = self.bindings.get(call.function.name)
        if not binding:
            return False
        group, mutating, ask, _ = binding
        if ask:
            return False
        if group == "terminal" and call.function.name == "terminal_run":
            from app.gateway_workspace import Workspace
            # Remote workspaces can route the same command to a Docker shell.
            return type(self.workspace) is Workspace and sandbox_read(call.function.arguments)
        return group in {"files", "github", "arena"} and not mutating

    async def read_batch(self, calls):
        # Stream progress in real time, but return results to the model in request order.
        events = asyncio.Queue()
        results = [[] for _ in calls]
        pending = iter(zip(calls, results))

        async def worker():
            for call, destination in pending:
                async with aclosing(self.dispatch(call, results=destination)) as frames:
                    async for frame in frames:
                        events.put_nowait(frame)

        tasks = [asyncio.create_task(worker()) for _ in range(min(MAX_PARALLEL_READS, len(calls)))]
        for task in tasks:
            task.add_done_callback(events.put_nowait)
        try:
            remaining = len(tasks)
            while remaining:
                event = await events.get()
                if isinstance(event, asyncio.Task):
                    event.result()
                    remaining -= 1
                else:
                    yield event
            for result in results:
                self.body.messages.extend(result)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def dispatch_calls(self, calls):
        if getattr(self, "preview_key", None) is not None:
            await self.verify_preview()
        index = 0
        while index < len(calls):
            end = index
            while end < len(calls) and self.parallel_read(calls[end]):
                end += 1
            # A write, approval, or unknown tool must wait for all earlier reads.
            action = self.read_batch(calls[index:end]) if end > index + 1 else self.dispatch(calls[index])
            async with aclosing(action) as frames:
                async for frame in frames:
                    yield frame
            index = max(index + 1, end)
