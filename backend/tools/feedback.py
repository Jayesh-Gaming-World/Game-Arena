import hashlib
import os
import re
import secrets
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from app.auth import user_from_authorization
from app.db import get_connection
from app.schemas import Platform

router = APIRouter()

RATE_LIMIT = 10
RATE_WINDOW_SECONDS = 60
FeedbackKind = Literal["bug", "feature", "ui", "gameplay", "accessibility", "performance",
                       "security", "privacy", "compliance", "operations"]
FeedbackPriority = Literal["P0", "P1", "P2", "P3"]



def is_reviewer(token: str | None) -> bool:
    expected = os.environ.get("FEEDBACK_REVIEW_TOKEN")
    return bool(expected and token and secrets.compare_digest(expected.encode(), token.encode()))


FeedbackStatus = Literal["open", "in_progress", "fixed", "deployed", "closed"]
FeedbackSource = Literal["arena", "game"]

CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"
FEEDBACK_COLUMNS = (
    "id, kind, priority, message, player_name, platform, "
    "COALESCE(NULLIF(source, ''), 'game') AS source, "
    "status, pr_details, implementation, "
    f"{CREATED_AT} AS created_at"
)


class FeedbackCreate(BaseModel):
    kind: FeedbackKind
    priority: FeedbackPriority = "P2"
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


class FeedbackUpdate(BaseModel):
    status: FeedbackStatus | None = None
    priority: FeedbackPriority | None = None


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
    priority: FeedbackPriority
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
        connection.execute(
            "ALTER TABLE feedback ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'P2'"
        )
        # Older deployed clients list every row in feedback. Keep restricted reports isolated.
        connection.execute(
            "CREATE TABLE IF NOT EXISTS private_feedback (LIKE feedback, PRIMARY KEY (id))"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_private_feedback_client ON private_feedback (client_key, created_at)"
        )
        connection.execute(
            "ALTER TABLE private_feedback ADD COLUMN IF NOT EXISTS owner_key TEXT"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_private_feedback_owner ON private_feedback (owner_key, id)"
        )
        connection.commit()


def _client_key(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _owner(request: Request, response: Response) -> str | None:
    response.headers["Cache-Control"] = "private, no-store"
    authorization = request.headers.get("authorization")
    user = user_from_authorization(authorization)
    if user:
        return f"user:{user['id']}"
    if authorization:
        raise HTTPException(status_code=401, detail="Invalid session")
    # Guest wallet IDs and player names are public inputs, not proof of ownership.
    token = request.headers.get("x-feedback-session", "")
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", token):
        return None
    return "guest:" + hashlib.sha256(token.encode()).hexdigest()


def _require_reviewer(request: Request, response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    if not is_reviewer(request.headers.get("x-feedback-review-token")):
        raise HTTPException(status_code=403, detail="Reviewer access required")


@router.post("/api/feedback", response_model=FeedbackOut, status_code=201)
@router.post("/api/feedback/private", response_model=FeedbackOut, status_code=201)
def create_feedback(payload: FeedbackCreate, request: Request, response: Response) -> FeedbackOut:
    owner = _owner(request, response)
    client_key = _client_key(request)
    with get_connection() as connection:
        recent = connection.execute(
            """
            SELECT COUNT(*) AS count
            FROM (
                SELECT client_key, created_at FROM feedback
                UNION ALL
                SELECT client_key, created_at FROM private_feedback
            ) AS submissions
            WHERE client_key = %s
              AND created_at >= NOW() - (%s * INTERVAL '1 second')
            """,
            (client_key, RATE_WINDOW_SECONDS),
        ).fetchone()
        if int(recent["count"]) >= RATE_LIMIT:
            raise HTTPException(status_code=429, detail="Too many feedback submissions. Try again shortly.")
        row = connection.execute(
            f"""
            INSERT INTO private_feedback (id, owner_key, kind, priority, message, player_name, platform, source, client_key, status, pr_details, implementation, created_at)
            VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), %s, %s, %s, %s, %s, %s, %s, %s, 'open', NULL, NULL, NOW())
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (
                owner,
                payload.kind,
                payload.priority,
                payload.message,
                payload.player_name,
                payload.platform,
                payload.source,
                client_key,
            ),
        ).fetchone()
        connection.commit()
    return FeedbackOut(**row)


@router.get("/api/feedback", response_model=list[FeedbackOut])
@router.get("/api/feedback/mine", response_model=list[FeedbackOut])
def list_feedback(request: Request, response: Response) -> list[FeedbackOut]:
    owner = _owner(request, response)
    if not owner:
        return []
    with get_connection() as connection:
        rows = connection.execute(
            f"SELECT {FEEDBACK_COLUMNS} FROM private_feedback WHERE owner_key = %s ORDER BY id",
            (owner,),
        ).fetchall()
    return [FeedbackOut(**row) for row in rows]


@router.get("/api/feedback/private", response_model=list[FeedbackOut])
def review_feedback(request: Request, response: Response) -> list[FeedbackOut]:
    _require_reviewer(request, response)
    with get_connection() as connection:
        rows = connection.execute(
            f"""SELECT {FEEDBACK_COLUMNS} FROM private_feedback
                UNION ALL SELECT {FEEDBACK_COLUMNS} FROM feedback ORDER BY id DESC"""
        ).fetchall()
    return [FeedbackOut(**row) for row in rows]


def _update(feedback_id: int, changes: dict) -> FeedbackOut:
    # Only explicitly selected model fields can become SQL identifiers.
    columns = [key for key in ("priority", "status", "pr_details", "implementation") if key in changes]
    if not columns:
        raise HTTPException(status_code=422, detail="Specify priority or status.")
    assignments = ", ".join(f"{key} = %s" for key in columns)
    with get_connection() as connection:
        for table in ("private_feedback", "feedback"):
            row = connection.execute(
                f"UPDATE {table} SET {assignments} WHERE id = %s RETURNING {FEEDBACK_COLUMNS}",
                (*[changes[key] for key in columns], feedback_id),
            ).fetchone()
            if row:
                return FeedbackOut(**row)
    raise HTTPException(status_code=404, detail="Feedback not found")


@router.post("/api/feedback/{feedback_id}/triage", response_model=FeedbackOut)
def triage(feedback_id: int, payload: FeedbackUpdate, request: Request, response: Response) -> FeedbackOut:
    _require_reviewer(request, response)
    if payload.status in ("closed", "fixed"):
        raise HTTPException(status_code=422, detail="Use the resolution endpoint with PR details.")
    return _update(feedback_id, payload.model_dump(exclude_none=True))


@router.post("/api/feedback/{feedback_id}/close", response_model=FeedbackOut)
def close_feedback(feedback_id: int, payload: FeedbackClose, request: Request, response: Response) -> FeedbackOut:
    _require_reviewer(request, response)
    if payload.status not in ("fixed", "closed"):
        raise HTTPException(status_code=422, detail="Expected fixed or closed.")
    return _update(feedback_id, payload.model_dump(exclude_none=True))
