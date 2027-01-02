"""Serve the local Agent Portal through the gateway's existing loopback middleware."""
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

WEB = Path(__file__).with_name("agent_portal_web")
# Keep cached pages working across upgrades without exposing arbitrary files.
ASSETS = {
    "agent-portal.css": "agent-portal.css",
    "agent-portal.js": "agent-portal.js",
    "gateway.css": "agent-portal.css",
    "gateway.js": "agent-portal.js",
}


def install_portal(app: FastAPI) -> None:
    @app.get("/")
    async def index():
        return FileResponse(WEB / "index.html")

    @app.get("/assets/{name}")
    async def asset(name: str):
        if name not in ASSETS:
            raise HTTPException(404)
        return FileResponse(WEB / ASSETS[name])
