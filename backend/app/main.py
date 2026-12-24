from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.auth import router as auth_router
from app.auth import user_from_authorization
from app.auth import session_cookie_token
from app.db import get_connection, init_db
from app.schemas import LeaderboardEntry, ScoreCreate, ScoreOut, StatsOut
from app.wallet import router as wallet_router
from tools import feedback_router

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
RATE_LIMIT = 20
RATE_WINDOW_SECONDS = 60
CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    yield


app = FastAPI(
    title="Mini Basketball API",
    description="Scores, leaderboard, and feedback for the Mini Basketball web, Android, and iOS games.",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:8081",
        "http://localhost:8081",
        "http://127.0.0.1:19006",
        "http://localhost:19006",
        "http://10.0.2.2:8000",
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Authorization", "X-Guest-Id", "X-Cookie-Remember"],
    allow_credentials=True,
)

app.include_router(feedback_router)
@app.middleware("http")
async def read_session_cookie(request: Request, call_next):
    marker = session_cookie_token.set(request.cookies.get("mb_session"))
    try:
        return await call_next(request)
    finally:
        session_cookie_token.reset(marker)


app.include_router(auth_router)
app.include_router(wallet_router)


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _enforce_rate_limit(request: Request) -> None:
    key = _client_key(request)
    with get_connection() as connection:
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


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/scores", response_model=ScoreOut, status_code=201)
def create_score(
    payload: ScoreCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> ScoreOut:
    _enforce_rate_limit(request)
    user = user_from_authorization(authorization)
    player_name = payload.player_name
    user_id = None
    if user is not None:
        user_id = int(user["id"])
        player_name = str(user["display_name"])
    with get_connection() as connection:
        row = connection.execute(
            f"""
            INSERT INTO scores (player_name, score, platform, shots_made, shots_taken, user_id)
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id, player_name, score, platform, shots_made, shots_taken, {CREATED_AT} AS created_at
            """,
            (
                player_name,
                payload.score,
                payload.platform,
                payload.shots_made,
                payload.shots_taken,
                user_id,
            ),
        ).fetchone()
        connection.commit()
    return ScoreOut(**row)


@app.get("/api/leaderboard", response_model=list[LeaderboardEntry])
def leaderboard(limit: int = Query(default=10, ge=1, le=50)) -> list[LeaderboardEntry]:
    with get_connection() as connection:
        rows = connection.execute(
            f"""
            SELECT player_name, score, platform, {CREATED_AT} AS created_at
            FROM scores
            ORDER BY score DESC, created_at ASC
            LIMIT %s
            """,
            (limit,),
        ).fetchall()
    return [LeaderboardEntry(rank=index, **row) for index, row in enumerate(rows, start=1)]


@app.get("/api/stats", response_model=StatsOut)
def stats() -> StatsOut:
    with get_connection() as connection:
        row = connection.execute(
            """
            SELECT
                COUNT(*) AS games_played,
                COALESCE(MAX(score), 0) AS best_score,
                COALESCE(AVG(score), 0) AS average_score
            FROM scores
            """
        ).fetchone()
    return StatsOut(
        games_played=row["games_played"],
        best_score=row["best_score"],
        average_score=round(float(row["average_score"]), 1),
    )


@app.get("/api/scores/{score_id}", response_model=ScoreOut)
def get_score(score_id: int) -> ScoreOut:
    with get_connection() as connection:
        row = connection.execute(
            f"""
            SELECT id, player_name, score, platform, shots_made, shots_taken, {CREATED_AT} AS created_at
            FROM scores
            WHERE id = %s
            """,
            (score_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Score not found")
    return ScoreOut(**row)


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
