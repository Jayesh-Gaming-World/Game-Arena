"""The OpenClaw patch preserves the local credential and default settings."""
import asyncio
import json
from pathlib import Path

import pytest

from app.gateway_openclaw_sync import (
    ALLOWLIST_PATH,
    PROVIDER_PATH,
    REDACTED_KEY,
    OpenClawSync,
    OpenClawSyncError,
)

BASE = "http://127.0.0.1:9000/v1"
KEY = "local-test-key"


class FakeOpenClaw(OpenClawSync):
    def __init__(self):
        super().__init__(Path("/usr/bin/false"), BASE)
        self.provider = {
            "baseUrl": BASE, "apiKey": KEY, "api": "openai-completions",
            "models": [
                {"id": "luna", "name": "Favorite", "input": ["text"], "contextWindow": 32100},
                {"id": "terra", "name": "Terra"},
            ],
        }
        self.allowlist = {
            "game-arena/luna": {"alias": "quick"},
            "game-arena/terra": {},
            "other/other": {"alias": "elsewhere"},
        }
        self.config_file = None
        self.patches = []

    async def _run(self, *arguments, payload=None):
        if arguments == ("config", "get", PROVIDER_PATH, "--json"):
            return 0, json.dumps(self.provider).encode()
        if arguments == ("config", "get", ALLOWLIST_PATH, "--json"):
            if self.allowlist is None:
                return 1, json.dumps({
                    "error": {"message": f"Config path is valid but unset: {ALLOWLIST_PATH}."},
                }).encode()
            return 0, json.dumps(self.allowlist).encode()
        if arguments == ("config", "file", "--json"):
            return 0, json.dumps({"path": str(self.config_file)}).encode()

        assert arguments == (
            "config", "patch", "--stdin", "--replace-path", PROVIDER_PATH + ".models",
        )
        patch = json.loads(payload)
        self.patches.append(patch)
        self.provider["models"] = [
            {**item, "maxTokens": 32768} for item in patch["models"]["providers"]["game-arena"]["models"]
        ]
        for name, value in patch.get("agents", {}).get("defaults", {}).get("models", {}).items():
            if value is None:
                self.allowlist.pop(name, None)
            else:
                self.allowlist[name] = value
        return 0, b""


def test_sync_updates_only_game_arena_catalog_and_allowlist():
    sync = FakeOpenClaw()
    asyncio.run(sync.sync(["luna", "sol"], KEY))
    assert sync.patches == [{
        "models": {"providers": {"game-arena": {"models": [
            {"id": "luna", "name": "Favorite", "input": ["text"], "contextWindow": 32100},
            {"id": "sol", "name": "sol", "input": ["text"]},
        ]}}},
        "agents": {"defaults": {"models": {"game-arena/terra": None, "game-arena/sol": {}}}},
    }]
    assert sync.provider["baseUrl"] == BASE
    assert sync.provider["apiKey"] == KEY
    assert sync.allowlist["other/other"] == {"alias": "elsewhere"}
    assert sync.allowlist["game-arena/luna"] == {"alias": "quick"}
    asyncio.run(sync.sync(["luna", "sol"], KEY))
    assert len(sync.patches) == 1


@pytest.mark.parametrize("allowlist", [None, {}, {"game-arena/luna": {}}])
def test_sync_empty_does_not_widen_provider_access(allowlist):
    sync = FakeOpenClaw()
    sync.allowlist = allowlist
    asyncio.run(sync.sync([], KEY))
    assert sync.provider["models"] == []
    assert "agents" not in sync.patches[0]


@pytest.mark.parametrize("field,value", [("baseUrl", "http://127.0.0.1:9001/v1"), ("apiKey", "other-secret")])
def test_sync_refuses_a_different_gateway_or_key(field, value):
    sync = FakeOpenClaw()
    sync.provider[field] = value
    with pytest.raises(OpenClawSyncError) as error:
        asyncio.run(sync.sync(["sol"], KEY))
    assert not sync.patches
    assert value not in str(error.value)


def test_redacted_cli_key_is_checked_against_private_config(tmp_path):
    sync = FakeOpenClaw()
    sync.config_file = tmp_path / "openclaw.json"
    sync.config_file.write_text(json.dumps({"models": {"providers": {"game-arena": sync.provider}}}))
    sync.config_file.chmod(0o600)
    sync.provider["apiKey"] = REDACTED_KEY
    asyncio.run(sync.sync(["sol"], KEY))
    sync.config_file.chmod(0o644)
    with pytest.raises(OpenClawSyncError, match="private JSON config"):
        asyncio.run(sync.sync(["luna"], KEY))
    assert len(sync.patches) == 1
