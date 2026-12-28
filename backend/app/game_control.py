"""Persistent availability for Arena games and developer-only updates."""

from typing import Literal, get_args

from fastapi import APIRouter, Header, HTTPException, Response
from psycopg import Connection
from pydantic import BaseModel, ConfigDict

from app.auth import require_developer
from app.db import get_connection
from app.schemas import Game


router = APIRouter()
GameStatus = Literal["active", "archived", "suspended"]
GAME_SLUGS = {
    game: {"cricket": "cricket-smash", "penalty": "penalty-kings"}.get(game, game.replace("_", "-"))
    for game in get_args(Game)
}
# Story campaigns have local checkpoints and no score submission, leaderboard or
# reward contract. Keep these catalog/metrics identifiers separate from schemas.Game,
# which identifies games trusted by the existing competitive score APIs.
STORY_GAME_SLUGS = {
    "sunken_signal": "sunken-signal",
    "ember_circuit": "ember-circuit",
    "skybound_courier": "skybound-courier",
    "echoes_archive": "echoes-archive",
}
GAME_SLUGS.update(STORY_GAME_SLUGS)
SLUG_GAMES = {slug: game for game, slug in GAME_SLUGS.items()}
# New titles stay out of the lobby until a developer activates them in Games Control.
ARCHIVED_AT_LAUNCH = ("hyper_puck_v2", *STORY_GAME_SLUGS)


class GameUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: GameStatus


class GameSuspended(HTTPException):
    def __init__(self):
        super().__init__(423, "Game is suspended")


def init_game_control(connection: Connection) -> None:
    connection.execute("""
        CREATE TABLE IF NOT EXISTS game_control (
            game TEXT PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'suspended')),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    """)
    connection.execute("""
        INSERT INTO game_control(game, status)
        SELECT game, CASE WHEN game = ANY(%s::text[]) THEN 'archived' ELSE 'active' END
        FROM unnest(%s::text[]) AS game
        ON CONFLICT (game) DO NOTHING
    """, (list(ARCHIVED_AT_LAUNCH), list(GAME_SLUGS)))


def game_available(connection: Connection, game: str) -> bool:
    # Keep the rule in the gameplay transaction so suspension cannot be
    # acknowledged until a write already holding this row has finished.
    row = connection.execute(
        "SELECT status FROM game_control WHERE game=%s FOR SHARE", (game,),
    ).fetchone()
    if row is None:
        raise HTTPException(503, "Game availability is not ready")
    return row["status"] != "suspended"


def require_game_available(connection: Connection, game: str) -> None:
    if not game_available(connection, game):
        raise GameSuspended()


@router.get("/api/games/status")
def list_game_status(response: Response):
    response.headers["Cache-Control"] = "no-store"
    with get_connection() as connection:
        rows = connection.execute("SELECT game,status FROM game_control").fetchall()
    statuses = {row["game"]: row["status"] for row in rows}
    if not GAME_SLUGS.keys() <= statuses.keys():
        raise HTTPException(503, "Game availability is not ready", headers={"Cache-Control": "no-store"})
    return {"games": [{"slug": slug, "status": statuses[game]} for game, slug in GAME_SLUGS.items()]}


@router.patch("/api/dev/games/{slug}")
def update_game_status(
    slug: str,
    body: GameUpdate,
    authorization: str | None = Header(default=None),
):
    require_developer(authorization)
    game = SLUG_GAMES.get(slug)
    if game is None:
        raise HTTPException(404, "Unknown game")
    with get_connection() as connection:
        row = connection.execute("""
            UPDATE game_control
            SET status=%s, updated_at=NOW()
            WHERE game=%s
            RETURNING status, updated_at
        """, (body.status, game)).fetchone()
        if row is not None and body.status == "suspended":
            connection.execute("""
                UPDATE game_play_segments SET is_open = FALSE
                WHERE game=%s AND is_open
            """, (game,))
    if row is None:
        raise HTTPException(503, "Game availability is not ready")
    if game == "hyper_puck":
        from app.hyper_puck_online import invalidate_game_availability

        invalidate_game_availability()
    return {"slug": slug, **row}
