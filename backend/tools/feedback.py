import hashlib
import re
from typing import Literal

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from app.feedback_access import is_reader, is_reviewer
from app.auth import user_from_authorization
from app.db import get_connection
from app.schemas import Platform
from app.version import BUILD, build_label

router = APIRouter()

RATE_LIMIT = 10
RATE_WINDOW_SECONDS = 60
# Reports name the account that filed them, e.g. "Ada (Google)". GitHub is how developers sign in to the MCP.
PROVIDER_LABELS = {"google": "Google", "facebook": "Facebook", "github": "GitHub", "apple": "Apple"}
NAME_MAX = 24
PLAYER_NAME_MAX = NAME_MAX + max(len(f" ({label})") for label in PROVIDER_LABELS.values())
PROVIDER_SUFFIX = re.compile(r"\s*\((%s)\)$" % "|".join(PROVIDER_LABELS), re.IGNORECASE)
FeedbackKind = Literal["bug", "feature", "ui", "gameplay", "accessibility", "performance",
                       "security", "privacy", "compliance", "operations"]
FeedbackPriority = Literal["P0", "P1", "P2", "P3"]



FeedbackStatus = Literal["open", "in_progress", "fixed", "deployed", "closed"]
FeedbackSource = Literal["arena", "game", "mcp"]
# Players submit from the arena or a game; "mcp" is reserved for reports filed by developers.
PlayerFeedbackSource = Literal["arena", "game"]

def split_provider(name: str) -> tuple[str, str | None]:
    """Split one trailing "(Provider)" tag from a name, returning its canonical label."""
    match = PROVIDER_SUFFIX.search(name)
    if not match:
        return name, None
    return name[:match.start()], PROVIDER_LABELS[match.group(1).lower()]


def tag_provider(name: str, provider: str) -> str:
    """Return the name tagged with the account provider, replacing any tag it already carries."""
    return f"{split_provider(name)[0] or 'Player'} ({PROVIDER_LABELS.get(provider, provider.title())})"


CREATED_AT = "to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"
FEEDBACK_COLUMNS = (
    "id, kind, priority, message, player_name, platform, "
    "COALESCE(NULLIF(source, ''), 'game') AS source, "
    "status, pr_details, implementation, client_build, server_build, "
    f"{CREATED_AT} AS created_at"
)


class FeedbackCreate(BaseModel):
    client_build: str | None = Field(default=None, max_length=160, pattern=r"^[A-Za-z0-9@.:_+-]+$")
    kind: FeedbackKind
    priority: FeedbackPriority = "P2"
    message: str = Field(min_length=1, max_length=1000)
    player_name: str = Field(default="Player", max_length=PLAYER_NAME_MAX)
    platform: Platform
    source: PlayerFeedbackSource = "game"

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
        base, label = split_provider(cleaned)
        allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
        if any(char not in allowed for char in base):
            raise ValueError("player_name may only contain letters, numbers, spaces, _ and -, "
                             "plus an optional account tag such as (Google)")
        if len(base) > NAME_MAX:
            raise ValueError(f"player_name may be at most {NAME_MAX} characters before the account tag")
        if not label:
            return base
        return f"{base or 'Player'} ({label})"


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
    client_build: str | None
    server_build: str | None
    created_at: str


class FeedbackMcpCreate(BaseModel):
    """A report filed by a signed-in developer through the Feedback MCP."""
    kind: FeedbackKind = "bug"
    priority: FeedbackPriority = "P2"
    message: str = Field(min_length=1, max_length=1000)
    player_name: str | None = Field(default=None, max_length=PLAYER_NAME_MAX)
    platform: Platform = "web"
    source: FeedbackSource = "mcp"

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        return FeedbackCreate.clean_message(value)

    @field_validator("player_name")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None or not " ".join(value.split()):
            return None
        return FeedbackCreate.clean_name(value)


def create_report(payload: FeedbackMcpCreate, author: str) -> FeedbackOut:
    """Store a new open report from an MCP writer. Callers must authorize first."""
    player_name = payload.player_name or FeedbackCreate.clean_name(author[:NAME_MAX])
    # MCP writers sign in with GitHub. Keep an explicit tag, e.g. when relaying a Google player's report.
    if not split_provider(player_name)[1]:
        player_name = tag_provider(player_name, "github")
    with get_connection() as connection:
        row = connection.execute(
            f"""
            INSERT INTO private_feedback (id, owner_key, kind, priority, message, player_name, platform, source, client_key, client_build, server_build, status, pr_details, implementation, created_at)
            VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), NULL, %s, %s, %s, %s, %s, %s, %s, NULL, %s, 'open', NULL, NULL, NOW())
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (
                payload.kind,
                payload.priority,
                payload.message,
                player_name,
                payload.platform,
                payload.source,
                "mcp:" + author.lower(),
                build_label(),
            ),
        ).fetchone()
        connection.commit()
    return FeedbackOut(**row)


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
        connection.execute("ALTER TABLE feedback ADD COLUMN IF NOT EXISTS client_build TEXT, ADD COLUMN IF NOT EXISTS server_build TEXT")
        # Older deployed clients list every row in feedback. Keep restricted reports isolated.
        connection.execute(
            "CREATE TABLE IF NOT EXISTS private_feedback (LIKE feedback, PRIMARY KEY (id))"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_private_feedback_client ON private_feedback (client_key, created_at)"
        )
        connection.execute(
            "ALTER TABLE private_feedback ADD COLUMN IF NOT EXISTS owner_key TEXT, ADD COLUMN IF NOT EXISTS client_build TEXT, ADD COLUMN IF NOT EXISTS server_build TEXT"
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
    return _identity(request, response)[0]


def _identity(request: Request, response: Response) -> tuple[str | None, str | None]:
    """The report owner key, and the sign-in provider when there is an account session."""
    response.headers["Cache-Control"] = "private, no-store"
    authorization = request.headers.get("authorization")
    user = user_from_authorization(authorization)
    if user:
        return f"user:{user['id']}", str(user["provider"])
    if authorization:
        raise HTTPException(status_code=401, detail="Invalid session")
    # Guest wallet IDs and player names are public inputs, not proof of ownership.
    token = request.headers.get("x-feedback-session", "")
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", token):
        return None, None
    return "guest:" + hashlib.sha256(token.encode()).hexdigest(), None


def _require_reviewer(request: Request, response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    if not is_reviewer(request.headers.get("x-feedback-review-token")):
        raise HTTPException(status_code=403, detail="Reviewer access required")


@router.post("/api/feedback", response_model=FeedbackOut, status_code=201)
@router.post("/api/feedback/private", response_model=FeedbackOut, status_code=201)
def create_feedback(payload: FeedbackCreate, request: Request, response: Response) -> FeedbackOut:
    owner, provider = _identity(request, response)
    # The session, not the request body, decides a signed-in player's tag. Guests keep what they sent.
    player_name = tag_provider(payload.player_name, provider) if provider else payload.player_name
    client_key = _client_key(request)
    with get_connection() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(2, hashtext(%s))", (client_key,))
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
            INSERT INTO private_feedback (id, owner_key, kind, priority, message, player_name, platform, source, client_key, client_build, server_build, status, pr_details, implementation, created_at)
            VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'open', NULL, NULL, NOW())
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (
                owner,
                payload.kind,
                payload.priority,
                payload.message,
                player_name,
                payload.platform,
                payload.source,
                client_key,
                payload.client_build,
                build_label(),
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
    response.headers["Cache-Control"] = "private, no-store"
    if not is_reader(request.headers.get("x-feedback-read-token")):
        _require_reviewer(request, response)
    return all_feedback()


def all_feedback() -> list[FeedbackOut]:
    """Every report, newest first. Callers must authorize first."""
    with get_connection() as connection:
        rows = connection.execute(
            f"""SELECT {FEEDBACK_COLUMNS} FROM private_feedback
                UNION ALL SELECT {FEEDBACK_COLUMNS} FROM feedback ORDER BY id DESC"""
        ).fetchall()
    return [FeedbackOut(**row) for row in rows]


def _update(feedback_id: int, changes: dict) -> FeedbackOut:
    # Only explicitly selected model fields can become SQL identifiers.
    editable = ("kind", "priority", "message", "player_name", "platform", "source", "status",
                "pr_details", "implementation")
    columns = [key for key in editable if key in changes]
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
    return apply_triage(feedback_id, payload)


def apply_triage(feedback_id: int, payload: FeedbackUpdate) -> FeedbackOut:
    """Triage rules shared with the MCP tools. Callers must authorize first."""
    if payload.status in ("closed", "fixed"):
        raise HTTPException(status_code=422, detail="Use the resolution endpoint with PR details.")
    return _update(feedback_id, payload.model_dump(exclude_none=True))


@router.post("/api/feedback/{feedback_id}/close", response_model=FeedbackOut)
def close_feedback(feedback_id: int, payload: FeedbackClose, request: Request, response: Response) -> FeedbackOut:
    _require_reviewer(request, response)
    return apply_close(feedback_id, payload)


def apply_close(feedback_id: int, payload: FeedbackClose) -> FeedbackOut:
    """Resolution rules shared with the MCP tools. Callers must authorize first."""
    if payload.status not in ("fixed", "closed"):
        raise HTTPException(status_code=422, detail="Expected fixed or closed.")
    return _update(feedback_id, payload.model_dump(exclude_none=True))


@router.get("/api/version/upstream")
def check_upstream(request: Request, response: Response):
    """Compare on demand, without sending player or reviewer data to GitHub."""
    _require_reviewer(request, response)
    try:
        result = httpx.get(
            "https://api.github.com/repos/Jayesh-Gaming-World/Game-Arena/commits/main",
            headers={"Accept": "application/vnd.github.sha"},
            timeout=5,
        )
        result.raise_for_status()
    except httpx.HTTPError as error:
        raise HTTPException(status_code=502, detail="Upstream unavailable") from error
    latest = result.text.strip()
    if not re.fullmatch(r"[a-f0-9]{40}", latest):
        raise HTTPException(status_code=502, detail="Unknown upstream revision")
    revision = BUILD["revision"]
    return {
        "deployed": revision,
        "main": latest,
        "matches": revision == latest and not BUILD["dirty"] if revision else None,
    }
