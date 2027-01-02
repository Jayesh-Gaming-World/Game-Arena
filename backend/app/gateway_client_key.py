"""Local client key storage for gateways configured to sync with OpenClaw."""
from __future__ import annotations

import os
from pathlib import Path
import re
import secrets
from tempfile import NamedTemporaryFile

from app.gateway_auth import _open_private

_KEY = re.compile(r"[A-Za-z0-9_-]{43}")


class LocalGatewayKey:
    def __init__(self, path: Path | None):
        self.path = path
        self.value = ""
        if path is not None:
            try:
                fd = _open_private(path, os.O_RDONLY)
            except FileNotFoundError:
                pass
            else:
                with os.fdopen(fd, "rb") as source:
                    value = source.read(44).decode("ascii", errors="replace")
                if not _KEY.fullmatch(value):
                    raise ValueError("The saved local gateway key is invalid.")
                self.value = value
        if not self.value:
            self.rotate()

    def rotate(self) -> str:
        value = secrets.token_urlsafe(32)
        if self.path is not None:
            self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
            with NamedTemporaryFile(dir=self.path.parent, prefix=".gateway-key-", delete=False) as output:
                staged = Path(output.name)
                try:
                    output.write(value.encode("ascii"))
                    output.flush()
                    os.fsync(output.fileno())
                    staged.replace(self.path)
                finally:
                    staged.unlink(missing_ok=True)
        self.value = value
        return value
