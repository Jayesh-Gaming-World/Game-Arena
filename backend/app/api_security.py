"""Browser policy and shared write limits for Arena."""
import hashlib
import os

from fastapi import HTTPException, Request

from app.db import get_connection

# Opt in only on a local development server. Never trust a production build label.
DEV_MODE = os.getenv("ARENA_LOCAL_DEV") == "1" and not os.getenv("VERCEL")
DEV_ORIGINS = [
    f"http://{host}:{port}"
    for host in ("localhost", "127.0.0.1")
    for port in (8000, 5173, 8081, 19006)
] if DEV_MODE else []


def permitted_write(request: Request) -> bool:
    origins = request.headers.getlist("origin")
    if not origins:
        # Native clients use explicit credentials. Browser cookies need origin proof.
        return not request.cookies.get("mb_session") and request.headers.get(
            "sec-fetch-site"
        ) in (None, "same-origin")
    if len(origins) != 1:
        return False
    origin = origins[0]
    host = request.headers.get("host", "").lower()
    if request.url.hostname in ("localhost", "127.0.0.1", "10.0.2.2", "::1"):
        if origin == f"http://{host}" or origin in DEV_ORIGINS:
            return True
    if request.headers.get("sec-fetch-site") == "cross-site":
        return False
    # HTTPS may terminate at the deployment proxy.
    return bool(host) and origin == f"https://{host}"


def limit_login(request: Request) -> None:
    peer = request.client.host if request.client else "unknown"
    key = hashlib.sha256(peer.encode()).hexdigest()
    with get_connection() as connection:
        connection.execute("DELETE FROM login_limits WHERE expires_at <= NOW()")
        row = connection.execute(
            """
            INSERT INTO login_limits (client_key, attempts, expires_at)
            VALUES (%s, 1, NOW() + INTERVAL '60 seconds')
            ON CONFLICT (client_key) DO UPDATE
              SET attempts = login_limits.attempts + 1
            WHERE login_limits.attempts < 30
            RETURNING attempts
            """,
            (key,),
        ).fetchone()
    if row is None:
        raise HTTPException(429, "Too many login attempts.", headers={"Retry-After": "60"})
