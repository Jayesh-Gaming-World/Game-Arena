from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from app.db import get_connection
from app.schemas import Platform

router = APIRouter()

RATE_LIMIT = 10
RATE_WINDOW_SECONDS = 60
FeedbackKind = Literal["bug", "feature"]

CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


class FeedbackCreate(BaseModel):
    kind: FeedbackKind
    message: str = Field(min_length=1, max_length=1000)
    player_name: str = Field(default="Player", max_length=24)
    platform: Platform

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


class FeedbackOut(BaseModel):
    id: int
    kind: FeedbackKind
    message: str
    player_name: str
    platform: Platform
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
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_feedback_client ON feedback (client_key, created_at)"
        )
        connection.commit()


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


@router.post("/api/feedback", response_model=FeedbackOut, status_code=201)
def create_feedback(payload: FeedbackCreate, request: Request) -> FeedbackOut:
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
            INSERT INTO feedback (kind, message, player_name, platform, client_key)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id, kind, message, player_name, platform, {CREATED_AT} AS created_at
            """,
            (payload.kind, payload.message, payload.player_name, payload.platform, client_key),
        ).fetchone()
        connection.commit()
    return FeedbackOut(**row)
