import re
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from app.db import get_connection
from app.schemas import Platform
from app.wallet import award_arena_feedback_badge

router = APIRouter()

RATE_LIMIT = 10
RATE_WINDOW_SECONDS = 60
FeedbackKind = Literal["bug", "feature"]
FeedbackStatus = Literal["open", "closed"]
FeedbackSource = Literal["arena", "game"]

CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"
FEEDBACK_COLUMNS = (
    "id, kind, message, player_name, platform, "
    "COALESCE(NULLIF(source, ''), 'game') AS source, "
    "status, pr_details, implementation, "
    f"{CREATED_AT} AS created_at"
)


class FeedbackCreate(BaseModel):
    kind: FeedbackKind
    message: str = Field(min_length=1, max_length=1000)
    player_name: str = Field(default="Player", max_length=24)
    platform: Platform
    source: FeedbackSource = "game"

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("message is required")
        return cleaned

    @field_validator("player_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            return "Player"
        allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
        if any(char not in allowed for char in cleaned):
            raise ValueError("player_name may only contain letters, numbers, spaces, _ and -")
        return cleaned


class FeedbackClose(BaseModel):
    status: FeedbackStatus
    pr_details: str = Field(min_length=1, max_length=500)
    implementation: str | None = Field(default=None, max_length=1000)

    @field_validator("pr_details")
    @classmethod
    def clean_pr_details(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("pr_details is required")
        return cleaned

    @field_validator("implementation")
    @classmethod
    def clean_implementation(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = " ".join(value.split())
        if not cleaned:
            return None
        sentences = [part for part in re.split(r"[.!?]+", cleaned) if part.strip()]
        if len(sentences) > 5:
            raise ValueError("implementation may be at most 5 sentences")
        return cleaned


class FeedbackOut(BaseModel):
    id: int
    kind: FeedbackKind
    message: str
    player_name: str
    platform: Platform
    source: FeedbackSource
    status: FeedbackStatus
    pr_details: str | None
    implementation: str | None
    created_at: str


def init_feedback() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS feedback (
                id SERIAL PRIMARY KEY,
                kind TEXT NOT NULL,
                message TEXT NOT NULL,
                player_name TEXT NOT NULL,
                platform TEXT NOT NULL,
                client_key TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                pr_details TEXT,
                implementation TEXT,
                source TEXT NOT NULL DEFAULT 'game',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            "ALTER TABLE feedback ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open'"
        )
        connection.execute("ALTER TABLE feedback ADD COLUMN IF NOT EXISTS pr_details TEXT")
        connection.execute("ALTER TABLE feedback ADD COLUMN IF NOT EXISTS implementation TEXT")
        connection.execute(
            "ALTER TABLE feedback ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'game'"
        )
        connection.execute("UPDATE feedback SET source = 'game' WHERE source IS NULL OR source = ''")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_feedback_client ON feedback (client_key, created_at)"
        )
        connection.commit()


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


@router.post("/api/feedback", response_model=FeedbackOut, status_code=201)
def create_feedback(
    payload: FeedbackCreate,
    request: Request,
    authorization: str | None = Header(default=None),
    x_guest_id: str | None = Header(default=None, alias="X-Guest-Id"),
) -> FeedbackOut:
    client_key = _client_key(request)
    with get_connection() as connection:
        recent = connection.execute(
            """
            SELECT COUNT(*) AS count
            FROM feedback
            WHERE client_key = %s
              AND created_at >= NOW() - (%s * INTERVAL '1 second')
            """,
            (client_key, RATE_WINDOW_SECONDS),
        ).fetchone()
        if int(recent["count"]) >= RATE_LIMIT:
            raise HTTPException(status_code=429, detail="Too many feedback submissions. Try again shortly.")
        row = connection.execute(
            f"""
            INSERT INTO feedback (kind, message, player_name, platform, source, client_key, status, pr_details, implementation)
            VALUES (%s, %s, %s, %s, %s, %s, 'open', NULL, NULL)
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (
                payload.kind,
                payload.message,
                payload.player_name,
                payload.platform,
                payload.source,
                client_key,
            ),
        ).fetchone()
        connection.commit()
    if payload.source == "arena":
        award_arena_feedback_badge(authorization, x_guest_id, payload.player_name)
    return FeedbackOut(**row)


@router.get("/api/feedback", response_model=list[FeedbackOut])
def list_feedback() -> list[FeedbackOut]:
    with get_connection() as connection:
        rows = connection.execute(
            f"""
            SELECT {FEEDBACK_COLUMNS}
            FROM feedback
            ORDER BY id
            """
        ).fetchall()
    return [FeedbackOut(**row) for row in rows]


@router.post("/api/feedback/{feedback_id}/close", response_model=FeedbackOut)
def close_feedback(feedback_id: int, payload: FeedbackClose) -> FeedbackOut:
    if payload.status != "closed":
        raise HTTPException(status_code=422, detail="Closing feedback requires status closed.")
    with get_connection() as connection:
        row = connection.execute(
            f"""
            UPDATE feedback
            SET status = %s, pr_details = %s, implementation = %s
            WHERE id = %s
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (payload.status, payload.pr_details, payload.implementation, feedback_id),
        ).fetchone()
        connection.commit()
    if row is None:
        raise HTTPException(status_code=404, detail="Feedback not found")
    return FeedbackOut(**row)
