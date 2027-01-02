"""Persist the local gateway's OpenClaw model choices, without storing any keys."""
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

DEFAULT_MODEL = "gpt-6-luna"
MAX_MODEL_SETTINGS_BYTES = 32_000


class OpenClawModelAccess:
    def __init__(self, credential_path: Path):
        self.path = credential_path.with_suffix(".openclaw-models.json")

    def selected(self) -> set[str]:
        try:
            with self.path.open("rb") as source:
                raw = source.read(MAX_MODEL_SETTINGS_BYTES + 1)
        except FileNotFoundError:
            return {DEFAULT_MODEL}
        except OSError:
            return set()
        if len(raw) > MAX_MODEL_SETTINGS_BYTES:
            return set()
        try:
            models = json.loads(raw)
        except (ValueError, RecursionError):
            return set()
        if not isinstance(models, list) or any(not isinstance(model, str) for model in models):
            return set()
        return set(models)

    def available(self, models) -> list[str]:
        selected = self.selected()
        return [model for model in models if model in selected]

    def save(self, models: list[str]):
        data = json.dumps(models).encode()
        if len(data) > MAX_MODEL_SETTINGS_BYTES:
            raise ValueError("OpenClaw model settings are too large.")
        self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        with NamedTemporaryFile(mode="wb", dir=self.path.parent, delete=False, prefix=".openclaw-models-") as source:
            staged = Path(source.name)
            try:
                source.write(data)
                source.flush()
                os.fsync(source.fileno())
                staged.replace(self.path)
            finally:
                staged.unlink(missing_ok=True)
