"""Serve the Docker build's gzip variants with their own validators."""
from mimetypes import guess_type

from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException


def accepts_gzip(value: str) -> bool:
    for entry in value.lower().split(","):
        encoding, _, params = entry.strip().partition(";")
        if encoding.strip() == "gzip":
            if not params:
                return True
            try:
                return 0 < float(params.strip().removeprefix("q=")) <= 1
            except ValueError:
                return False
    return False


class ArenaStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        headers = Headers(scope=scope)
        variant = path.lstrip("/").startswith(("assets/", "_expo/static/")) and path.endswith(
            (".js", ".mjs", ".css", ".glb", ".bin", ".svg", ".json")
        )
        if variant and "range" not in headers and accepts_gzip(headers.get("accept-encoding", "")):
            try:
                response = await super().get_response(path + ".gz", scope)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
            else:
                if response.status_code in (200, 304):
                    response.headers["Content-Encoding"] = "gzip"
                    response.headers["Content-Type"] = guess_type(path)[0] or "application/octet-stream"
                    response.headers.add_vary_header("Accept-Encoding")
                    return response
        response = await super().get_response(path, scope)
        if variant:
            response.headers.add_vary_header("Accept-Encoding")
        return response
