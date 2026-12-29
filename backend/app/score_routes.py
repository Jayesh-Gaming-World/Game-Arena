"""Score submissions, ranked leaderboards and player statistics.

The application mounts this router after readiness probes and before the web
catch-all. Keep rate limiting, identity resolution and persistence together with
their HTTP contracts so localized scoring changes do not require main.py edits.
"""

from fastapi import APIRouter, Header, HTTPException, Query, Request

from app.auth import user_from_authorization
from app.db import get_connection
from app.game_control import require_game_available
from app.schemas import (
    CricketLeaderboardEntry,
    CricketScoreCreate,
    GAME_SCORE_LIMITS,
    LeaderboardEntry,
    ScoreCreate,
    ScoreOut,
    StatsOut,
    normalize_game,
)

router = APIRouter()
RATE_LIMIT = 20
RATE_WINDOW_SECONDS = 60
CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _enforce_rate_limit(request: Request) -> None:
    key = _client_key(request)
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(1, hashtext(%s))", (key,))
        connection.execute(
            "DELETE FROM score_posts WHERE posted_at < NOW() - (%s * INTERVAL '1 second')",
            (RATE_WINDOW_SECONDS,),
        )
        recent = connection.execute(
            """
            SELECT COUNT(*) AS count
            FROM score_posts
            WHERE client_key = %s
              AND posted_at >= NOW() - (%s * INTERVAL '1 second')
            """,
            (key, RATE_WINDOW_SECONDS),
        ).fetchone()
        if int(recent["count"]) >= RATE_LIMIT:
            connection.commit()
            raise HTTPException(status_code=429, detail="Too many score submissions. Try again shortly.")
        connection.execute("INSERT INTO score_posts (client_key) VALUES (%s)", (key,))
        connection.commit()


def _player_for_score(authorization: str | None, fallback_name: str) -> tuple[str, int | None]:
    """Signed-in players are saved under their account name."""
    user = user_from_authorization(authorization)
    if user is None:
        return fallback_name, None
    return str(user["display_name"]), int(user["id"])


def _insert_score(
    *,
    player_name: str,
    score: int,
    platform: str,
    shots_made: int,
    shots_taken: int,
    user_id: int | None,
    game: str,
    overs: int | None = None,
    result: str | None = None,
) -> dict:
    with get_connection() as connection:
        require_game_available(connection, game)
        row = connection.execute(
            f"""
            INSERT INTO scores (player_name, score, platform, shots_made, shots_taken, user_id, game, overs, result)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id, player_name, score, platform, shots_made, shots_taken, game, overs, result,
                      {CREATED_AT} AS created_at
            """,
            (player_name, score, platform, shots_made, shots_taken, user_id, game, overs, result),
        ).fetchone()
        connection.commit()
    return dict(row)


def _leaderboard_rows(game: str, limit: int) -> list[dict]:
    # Rank each account's best attempt, independent of its display name. Legacy guest
    # scores have no stored account/guest ID, so use their exact saved name separately.
    # Keep all score rows for personal history and stats; limit only the ranked view.
    # Sort narrow keys, then fetch the displayed fields only for the winning rows.
    with get_connection() as connection:
        rows = connection.execute(
            f"""
            WITH ranked AS (
                SELECT id, score, created_at,
                       ROW_NUMBER() OVER (
                           PARTITION BY user_id, CASE WHEN user_id IS NULL THEN player_name END
                           ORDER BY score DESC, created_at ASC, id ASC
                       ) AS attempt_rank
                FROM scores
                WHERE game = %s
            ), top_attempts AS (
                SELECT id FROM ranked
                WHERE attempt_rank = 1
                ORDER BY score DESC, created_at ASC, id ASC
                LIMIT %s
            )
            SELECT s.player_name, s.score, s.platform, s.game, s.overs, s.result, {CREATED_AT} AS created_at
            FROM top_attempts JOIN scores s USING (id)
            ORDER BY s.score DESC, s.created_at ASC, s.id ASC
            """,
            (game, limit),
        ).fetchall()
    return [dict(row) for row in rows]


@router.post("/api/scores", response_model=ScoreOut, status_code=201)
def create_score(
    payload: ScoreCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> ScoreOut:
    _enforce_rate_limit(request)
    player_name, user_id = _player_for_score(authorization, payload.player_name)
    row = _insert_score(
        player_name=player_name,
        score=payload.score,
        platform=payload.platform,
        shots_made=payload.shots_made or 0,
        shots_taken=payload.shots_taken or 0,
        user_id=user_id,
        game=payload.game,
    )
    return ScoreOut(**row)


@router.get("/api/leaderboard", response_model=list[LeaderboardEntry])
def leaderboard(
    limit: int = Query(default=10, ge=1, le=50),
    game: str = Query(default="basketball"),
) -> list[LeaderboardEntry]:
    selected = _checked_game(game)
    return [
        LeaderboardEntry(rank=index, **{k: v for k, v in row.items() if k not in ("overs", "result")})
        for index, row in enumerate(_leaderboard_rows(selected, limit), start=1)
    ]


def _checked_game(game: str) -> str:
    selected = normalize_game(game)
    if selected not in GAME_SCORE_LIMITS:
        raise HTTPException(status_code=422, detail="Unknown game")
    return str(selected)


@router.post("/api/cricket/scores", response_model=ScoreOut, status_code=201)
def create_cricket_score(
    payload: CricketScoreCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> ScoreOut:
    _enforce_rate_limit(request)
    player_name, user_id = _player_for_score(authorization, payload.player_name)
    row = _insert_score(
        player_name=player_name,
        score=payload.score,
        platform=payload.platform,
        shots_made=0,
        shots_taken=0,
        user_id=user_id,
        game="cricket",
        overs=payload.overs,
        result=payload.result,
    )
    return ScoreOut(**row)


@router.get("/api/cricket/leaderboard", response_model=list[CricketLeaderboardEntry])
def cricket_leaderboard(limit: int = Query(default=10, ge=1, le=50)) -> list[CricketLeaderboardEntry]:
    return [CricketLeaderboardEntry(rank=index, **row) for index, row in enumerate(_leaderboard_rows("cricket", limit), start=1)]


@router.get("/api/stats", response_model=StatsOut)
def stats(game: str = Query(default="basketball")) -> StatsOut:
    selected = _checked_game(game)
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT
                COUNT(*) AS games_played,
                COALESCE(MAX(score), 0) AS best_score,
                COALESCE(AVG(score), 0) AS average_score
            FROM scores
            WHERE game = %s
            """,
            (selected,),
        ).fetchone()
    return StatsOut(
        games_played=row["games_played"],
        best_score=row["best_score"],
        average_score=round(float(row["average_score"]), 1),
    )


@router.get("/api/scores/{score_id}", response_model=ScoreOut)
def get_score(score_id: int) -> ScoreOut:
    with get_connection() as connection:
        row = connection.execute(
            f"""
            SELECT id, player_name, score, platform, shots_made, shots_taken, game, {CREATED_AT} AS created_at
            FROM scores
            WHERE id = %s
            """,
            (score_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Score not found")
    return ScoreOut(**row)
