from collections import defaultdict, deque
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from time import time

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.db import get_connection, init_db
from app.schemas import FeedbackCreate, FeedbackOut, LeaderboardEntry, ScoreCreate, ScoreOut, StatsOut
from tools.feedback import init_feedback_db, list_feedback, submit_feedback

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
RATE_LIMIT = 20
RATE_WINDOW_SECONDS = 60

@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    init_db()
    try:
        init_feedback_db()
    except Exception:
        # Scores can still run if Postgres is not up yet; feedback routes report the failure.
        pass
    yield


app = FastAPI(
    title="Mini-Basketball API",
    description="Scores, leaderboard, and feedback for the Mini-Basketball web, Android, and iOS games.",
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
        "http://127.0.0.1:4173",
        "http://localhost:4173",
        "http://10.0.2.2:8000",
        "http://127.0.0.1:8081",
        "http://localhost:8081",
        "http://127.0.0.1:19006",
        "http://localhost:19006",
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


@app.post("/api/feedback", response_model=FeedbackOut, status_code=201)
def create_feedback(payload: FeedbackCreate, request: Request) -> FeedbackOut:
    _enforce_rate_limit(request)
    try:
        init_feedback_db()
        row = submit_feedback(
            player_name=payload.player_name,
            kind=payload.kind,
            message=payload.message,
            platform=payload.platform,
        )
    except Exception as error:
        raise HTTPException(status_code=503, detail=f"Feedback store unavailable: {error}") from error
    return FeedbackOut(**row)


@app.get("/api/feedback", response_model=list[FeedbackOut])
def feedback_list(limit: int = Query(default=20, ge=1, le=50)) -> list[FeedbackOut]:
    try:
        init_feedback_db()
        rows = list_feedback(limit)
    except Exception as error:
        raise HTTPException(status_code=503, detail=f"Feedback store unavailable: {error}") from error
    return [FeedbackOut(**row) for row in rows]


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
