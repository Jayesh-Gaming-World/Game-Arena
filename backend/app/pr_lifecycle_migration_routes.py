"""Developer-only record of the one-time PR lifecycle actor correction."""
from fastapi import APIRouter, Header
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from app.auth import require_developer
from app.db import get_connection
from app.pr_lifecycle import ACTOR_MIGRATION

router = APIRouter()


@router.get("/api/dev/pr-lifecycle/actor-migration")
def actor_migration(authorization: str | None = Header(default=None)):
    require_developer(authorization)
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT name, applied_at, migrated, before_counts, after_counts
            FROM pr_lifecycle_migrations WHERE name = %s
            """,
            (ACTOR_MIGRATION,),
        ).fetchone()
    return JSONResponse(
        {"applied": row is not None, "migration": jsonable_encoder(row)},
        headers={"Cache-Control": "no-store"},
    )
