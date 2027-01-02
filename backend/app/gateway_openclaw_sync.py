"""Sync only Game Arena's allowed models into the local OpenClaw catalog."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import stat
from pathlib import Path

PROVIDER_PATH = "models.providers.game-arena"
ALLOWLIST_PATH = "agents.defaults.models"
MODEL_PREFIX = "game-arena/"
REDACTED_KEY = "__OPENCLAW_REDACTED__"
MAX_CONFIG_BYTES = 2_000_000
COMMAND_TIMEOUT = 5


class OpenClawSyncError(Exception):
    """A safe message describing why the OpenClaw catalog could not sync."""


def _read_current_key(path: Path, expected_base_url: str) -> str:
    """OpenClaw redacts credentials in config get, so verify its private JSON file."""
    if not path.is_absolute():
        raise OpenClawSyncError("Could not verify the local OpenClaw config file.")
    try:
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(path, flags), "rb") as source:
            details = os.fstat(source.fileno())
            if not stat.S_ISREG(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o077:
                raise ValueError
            raw = source.read(MAX_CONFIG_BYTES + 1)
        if len(raw) > MAX_CONFIG_BYTES:
            raise ValueError
        provider = json.loads(raw)["models"]["providers"]["game-arena"]
        if provider["baseUrl"] != expected_base_url or not isinstance(provider["apiKey"], str):
            raise ValueError
        return provider["apiKey"]
    except (OSError, KeyError, ValueError, TypeError, RecursionError):
        raise OpenClawSyncError("Could not verify the Game Arena key in OpenClaw's private JSON config.") from None


class OpenClawSync:
    def __init__(self, executable: Path, base_url: str):
        self.executable = executable
        self.base_url = base_url

    async def _run(self, *arguments: str, payload: bytes | None = None) -> tuple[int, bytes]:
        try:
            process = await asyncio.create_subprocess_exec(
                str(self.executable), *arguments,
                stdin=asyncio.subprocess.PIPE if payload is not None else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
        except OSError:
            raise OpenClawSyncError("Could not start the configured OpenClaw CLI.") from None
        try:
            output, _ = await asyncio.wait_for(process.communicate(payload), COMMAND_TIMEOUT)
        except (TimeoutError, asyncio.CancelledError) as error:
            if process.returncode is None:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
            await process.communicate()
            if isinstance(error, asyncio.CancelledError):
                raise
            raise OpenClawSyncError("OpenClaw did not respond in time. Retry the sync.") from None
        if len(output) > MAX_CONFIG_BYTES:
            raise OpenClawSyncError("OpenClaw returned an unexpectedly large configuration.")
        return process.returncode, output

    async def _read(self, *arguments: str, optional_path: str | None = None) -> dict:
        status, output = await self._run("config", *arguments, "--json")
        try:
            data = json.loads(output)
            if not isinstance(data, dict):
                raise ValueError
        except (ValueError, RecursionError):
            raise OpenClawSyncError("Could not read the OpenClaw configuration.") from None
        if status:
            error = data.get("error")
            detail = error.get("message") if isinstance(error, dict) else None
            if optional_path and isinstance(detail, str) and detail.startswith(
                f"Config path is valid but unset: {optional_path}."
            ):
                return {}
            raise OpenClawSyncError("Could not read the OpenClaw configuration.")
        return data

    async def _verified_provider(self, gateway_key: str) -> dict:
        provider = await self._read("get", PROVIDER_PATH)
        if provider.get("baseUrl") != self.base_url:
            raise OpenClawSyncError("OpenClaw's Game Arena provider points to another server.")
        api_key = provider.get("apiKey")
        if api_key == REDACTED_KEY:
            config_path = (await self._read("file")).get("path")
            if not isinstance(config_path, str):
                raise OpenClawSyncError("Could not locate the OpenClaw configuration.")
            api_key = await asyncio.to_thread(_read_current_key, Path(config_path), self.base_url)
        if (
            not isinstance(api_key, str) or not api_key.isascii() or not gateway_key.isascii()
            or not secrets.compare_digest(api_key, gateway_key)
        ):
            raise OpenClawSyncError("OpenClaw is using a different local gateway key.")
        return provider

    async def sync(self, models: list[str], gateway_key: str) -> None:
        provider = await self._verified_provider(gateway_key)
        existing = provider.get("models")
        if not isinstance(existing, list) or any(
            not isinstance(item, dict) or not isinstance(item.get("id"), str) for item in existing
        ):
            raise OpenClawSyncError("OpenClaw has an invalid Game Arena model list.")
        allowlist = await self._read("get", ALLOWLIST_PATH, optional_path=ALLOWLIST_PATH)
        prior = {item["id"]: item for item in existing}
        selected = [prior.get(model, {"id": model, "name": model, "input": ["text"]}) for model in models]
        names = {MODEL_PREFIX + model for model in models}
        # With an absent or empty allowlist OpenClaw allows all configured providers.
        # Creating one would unexpectedly hide other providers' models.
        allowed_changes = {
            name: None for name in allowlist if name.startswith(MODEL_PREFIX) and name not in names
        }
        if allowlist:
            allowed_changes.update({name: {} for name in names if name not in allowlist})
            # An empty allowlist would turn filtering off. Keep the old entries
            # when there are no other entries or selected models to retain.
            if not names and all(name.startswith(MODEL_PREFIX) for name in allowlist):
                allowed_changes.clear()

        if existing == selected and not allowed_changes:
            return
        patch = {"models": {"providers": {"game-arena": {"models": selected}}}}
        if allowed_changes:
            patch["agents"] = {"defaults": {"models": allowed_changes}}
        payload = json.dumps(patch).encode()
        status, _ = await self._run(
            "config", "patch", "--stdin", "--replace-path", PROVIDER_PATH + ".models", payload=payload,
        )
        if status:
            raise OpenClawSyncError("OpenClaw rejected the model catalog update.")
        current = await self._verified_provider(gateway_key)
        confirmed = current.get("models")
        if not isinstance(confirmed, list) or [
            item.get("id") if isinstance(item, dict) else None for item in confirmed
        ] != models:
            raise OpenClawSyncError("OpenClaw's saved model list could not be verified.")
        if allowed_changes:
            current_allowlist = await self._read("get", ALLOWLIST_PATH)
            configured = {name for name in current_allowlist if name.startswith(MODEL_PREFIX)}
            if configured != names:
                raise OpenClawSyncError("OpenClaw's saved model access could not be verified.")
