from collections import defaultdict, deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from time import time

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.db import get_connection, init_db
from app.schemas import LeaderboardEntry, ScoreCreate, ScoreOut, StatsOut

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
RATE_LIMIT = 20
RATE_WINDOW_SECONDS = 60

@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    yield


app = FastAPI(
    title="Mini-Basketball API",
    description="Scores and leaderboard for the Mini-Basketball web, Android, and iOS games.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://10.0.2.2:8000",
    ],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

_score_posts: dict[str, deque[float]] = defaultdict(deque)


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _enforce_rate_limit(request: Request) -> None:
    key = _client_key(request)
    now = time()
    window = _score_posts[key]
    while window and now - window[0] > RATE_WINDOW_SECONDS:
        window.popleft()
    if len(window) >= RATE_LIMIT:
        raise HTTPException(status_code=429, detail="Too many score submissions. Try again shortly.")
    window.append(now)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/scores", response_model=ScoreOut, status_code=201)
def create_score(payload: ScoreCreate, request: Request) -> ScoreOut:
    _enforce_rate_limit(request)
    with get_connection() as connection:
        cursor = connection.execute(
            """
            INSERT INTO scores (player_name, score, platform, shots_made, shots_taken)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                payload.player_name,
                payload.score,
                payload.platform,
                payload.shots_made,
                payload.shots_taken,
            ),
        )
        connection.commit()
        row = connection.execute(
            "SELECT id, player_name, score, platform, shots_made, shots_taken, created_at FROM scores WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
    return ScoreOut(**dict(row))


@app.get("/api/leaderboard", response_model=list[LeaderboardEntry])
def leaderboard(limit: int = Query(default=10, ge=1, le=50)) -> list[LeaderboardEntry]:
    with get_connection() as connection:
        rows = connection.execute(
            """
            SELECT player_name, score, platform, created_at
            FROM scores
            ORDER BY score DESC, created_at ASC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
    return [
        LeaderboardEntry(rank=index, **dict(row))
        for index, row in enumerate(rows, start=1)
    ]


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
            """
            SELECT id, player_name, score, platform, shots_made, shots_taken, created_at
            FROM scores
            WHERE id = ?
            """,
            (score_id,),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Score not found")
    return ScoreOut(**dict(row))


if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
