import hashlib
import re
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from app.feedback_access import is_reader, is_reviewer
from app.auth import user_from_authorization
from app.db import get_connection
from app.game_control import SLUG_GAMES
from app.safe_text import storable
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
# Optional pre-ready author workflow phase reported before a draft PR exists.
AuthorPhase = Literal["implementing", "local_verification"]
AUTHOR_PHASES = ("implementing", "local_verification")
AUTHOR_BRANCH_MAX = 120
AUTHOR_NOTE_MAX = 200
AUTHOR_BRANCH_PATTERN = re.compile(r"^[A-Za-z0-9._/-]+$")
# Reusable-learning metadata: where a lesson applies when designing the next game.
FeedbackScope = Literal["all_games", "multiplayer", "arena_shell", "single_game"]
SCOPES = ("all_games", "multiplayer", "arena_shell", "single_game")
GAME_SLUG_MAX = 40
TAG_MAX = 32
TAGS_MAX = 12
LEARNING_MAX = 500
GAME_SLUG = re.compile(r"^[a-z0-9]+(?:_[a-z0-9]+)*$")
TAG_PATTERN = re.compile(r"^[a-z0-9]+(?:[-_][a-z0-9]+)*$")
# Actor slugs match the PR actor:* labels: kebab-case, up to 32 characters.
ACTOR_MAX = 32
ACTOR_SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
ACTOR_EXAMPLES = "grok-bot, chatgpt, chatgpt-qe, claude, gemini, human"
ACTOR_ERROR = (
    "must be a kebab-case actor slug of lowercase letters, numbers and single hyphens, "
    f"up to {ACTOR_MAX} characters, e.g. {ACTOR_EXAMPLES}"
)


def normalize_actor_slug(value: object, field: str = "actor") -> str:
    """Normalize an actor name to the kebab-case slug used by PR actor:* labels.

    Trims, lowercases, and collapses spaces, underscores and hyphens to a single hyphen.
    """
    if not isinstance(value, str):
        raise ValueError(f"{field} {ACTOR_ERROR}")
    raw = value.strip().lower()
    slug = re.sub(r"[\s_-]+", "-", raw)
    if not slug or len(slug) > ACTOR_MAX or not ACTOR_SLUG.fullmatch(slug):
        raise ValueError(f"{field} {ACTOR_ERROR}")
    return slug


def clean_actor(value: object, field: str) -> str | None:
    """Normalize an optional actor. None stays None; a provided value must be a valid slug."""
    if value is None:
        return None
    if isinstance(value, str) and not value.strip():
        raise ValueError(f"{field} {ACTOR_ERROR}")
    return normalize_actor_slug(value, field)


def explicitly_clears_fixer(changes: dict) -> bool:
    """An omitted fixer is not a clear; an explicit null or blank fixer is."""
    if "fixer" not in changes:
        return False
    fixer = changes["fixer"]
    return fixer is None or (isinstance(fixer, str) and not fixer.strip())


def fixer_actor_required_message(status: str) -> str:
    return (
        f"fixer_actor is required when setting status to {status} unless the report already has one. "
        "It cannot be cleared in the same status update. "
        "Use a kebab-case actor slug such as grok-bot, chatgpt, claude, gemini or human."
    )


def clean_game_slug(value: str | None) -> str | None:
    """Normalize a game slug such as "Fast Hoops" or "fast-hoops" to "fast_hoops"."""
    if value is None:
        return None
    slug = re.sub(r"[\s-]+", "_", value.strip().lower())
    if not slug:
        return None
    if len(slug) > GAME_SLUG_MAX or not GAME_SLUG.fullmatch(slug):
        raise ValueError("game must be a slug of lowercase letters, numbers and underscores, "
                         f"up to {GAME_SLUG_MAX} characters, e.g. fast_hoops")
    return slug


def clean_tags(value: list[str] | None) -> list[str] | None:
    """Lowercase, trim and de-duplicate tags, keeping their order."""
    if value is None:
        return None
    tags: list[str] = []
    for raw in value:
        if not isinstance(raw, str):
            raise ValueError("tags must be a list of strings")
        tag = re.sub(r"\s+", "-", raw.strip().lower())
        if not tag:
            continue
        if len(tag) > TAG_MAX or not TAG_PATTERN.fullmatch(tag):
            raise ValueError(f"each tag must be up to {TAG_MAX} lowercase letters, numbers, - or _")
        if tag not in tags:
            tags.append(tag)
    if len(tags) > TAGS_MAX:
        raise ValueError(f"at most {TAGS_MAX} tags")
    return tags


def clean_learning(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = " ".join(value.split())
    if not cleaned:
        return None
    if len(cleaned) > LEARNING_MAX:
        raise ValueError(f"learning may be at most {LEARNING_MAX} characters")
    return cleaned


def clean_author_phase(value: object) -> str | None:
    """Optional pre-ready author phase: implementing or local_verification; blank or null clears it."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("author_phase must be implementing or local_verification")
    phase = value.strip().lower().replace("-", "_").replace(" ", "_")
    if not phase:
        return None
    if phase not in AUTHOR_PHASES:
        raise ValueError("author_phase must be implementing or local_verification")
    return phase


def clean_author_branch(value: object) -> str | None:
    """Optional working git branch reported before a draft PR exists."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("author_branch must be a git branch name")
    branch = value.strip()
    if not branch:
        return None
    if (
        len(branch) > AUTHOR_BRANCH_MAX
        or ".." in branch
        or branch.startswith("/")
        or branch.endswith("/")
        or not AUTHOR_BRANCH_PATTERN.fullmatch(branch)
    ):
        raise ValueError(f"author_branch must be a valid branch name up to {AUTHOR_BRANCH_MAX} characters")
    return branch


def clean_author_note(value: object) -> str | None:
    """Optional concise pre-ready progress or local-check summary."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("author_note must be a string")
    cleaned = " ".join(value.split())
    if not cleaned:
        return None
    if len(cleaned) > AUTHOR_NOTE_MAX:
        raise ValueError(f"author_note may be at most {AUTHOR_NOTE_MAX} characters")
    return cleaned


def clean_reported_game(value: object) -> object:
    """Keep a known Arena catalog slug (e.g. turbo-rush); blank or null clears the game of origin."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("reported_game must be an Arena game slug")
    slug = value.strip()
    if not slug:
        return None
    if slug not in SLUG_GAMES:
        raise ValueError("reported_game must be an Arena game slug")
    return slug


class LearningFields(BaseModel):
    """Optional reusable-learning metadata shared by triage, close and developer edits.

    An explicit null (or blank text, or an empty tag list) clears the stored value.
    """
    scope: FeedbackScope | None = None
    game: str | None = Field(default=None, max_length=80)
    tags: list[Annotated[str, Field(max_length=80)]] | None = Field(default=None, max_length=48)
    learning: str | None = Field(default=None, max_length=LEARNING_MAX * 2)

    @field_validator("game")
    @classmethod
    def normalize_game(cls, value: str | None) -> str | None:
        return clean_game_slug(value)

    @field_validator("tags")
    @classmethod
    def normalize_tags(cls, value: list[str] | None) -> list[str] | None:
        # Tags are never null in storage: an explicit null clears them to an empty list.
        return [] if value is None else clean_tags(value)

    @field_validator("learning")
    @classmethod
    def normalize_learning(cls, value: str | None) -> str | None:
        return clean_learning(value)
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


def _utc(column: str) -> str:
    return f"to_char({column} AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')"


CREATED_AT = _utc("created_at")
FEEDBACK_COLUMNS = (
    "id, kind, priority, message, reporter, platform, "
    "COALESCE(NULLIF(source, ''), 'game') AS source, reported_game, "
    "status, pr_details, implementation, client_build, server_build, "
    f"{CREATED_AT} AS created_at, "
    "scope, game, COALESCE(tags, '{}') AS tags, learning, "
    # Who is fixing the report, and when it was last moved to in_progress (UTC, like created_at).
    f"fixer, {_utc('in_progress_at')} AS in_progress_at, "
    # Which assistant or human filed the report, and which one is fixing it. Null on older rows.
    "reporter_actor, fixer_actor, "
    # Optional pre-ready author workflow phase reported before a draft PR opens.
    f"author_phase, author_branch, author_note, {_utc('author_phase_at')} AS author_phase_at"
)
# Statuses that record the acting developer as the fixer when the report has none yet.
FIXER_STATUSES = ("in_progress", "fixed", "closed")


def actor_label(name: str | None, provider: str) -> str:
    """The signed-in developer as stored for fixers, e.g. "jayeshVenkat (GitHub)" or "Ada (Google)"."""
    allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
    base = "".join(char for char in split_provider(" ".join((name or "").split()))[0] if char in allowed)
    base = " ".join(base.split())[:NAME_MAX].strip()
    return tag_provider(base or "Developer", provider)


def clean_fixer(value: str | None) -> str | None:
    """Normalize an explicit fixer; blank or null clears it."""
    if value is None:
        return None
    cleaned = " ".join(value.split())
    if not cleaned:
        return None
    return FeedbackCreate.clean_name(cleaned)


class FeedbackCreate(BaseModel):
    # `reporter` is canonical; `player_name` stays accepted as a legacy alias for older clients.
    model_config = ConfigDict(populate_by_name=True)

    client_build: str | None = Field(default=None, max_length=160, pattern=r"^[A-Za-z0-9@.:_+-]+$")
    kind: FeedbackKind
    priority: FeedbackPriority = "P2"
    message: str = Field(min_length=1, max_length=1000)
    reporter: str = Field(
        default="Player", max_length=PLAYER_NAME_MAX,
        validation_alias=AliasChoices("reporter", "player_name"),
    )
    platform: Platform
    source: PlayerFeedbackSource = "game"
    reported_game: str | None = Field(default=None, max_length=GAME_SLUG_MAX)

    @field_validator("reported_game")
    @classmethod
    def known_reported_game(cls, value: str | None) -> str | None:
        if value is not None and value not in SLUG_GAMES:
            raise ValueError("reported_game must be an Arena game slug")
        return value

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        cleaned = " ".join(storable(value).split())
        if not cleaned:
            raise ValueError("message is required")
        return cleaned

    @field_validator("reporter")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            return "Player"
        base, label = split_provider(cleaned)
        allowed = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-")
        if any(char not in allowed for char in base):
            raise ValueError("reporter may only contain letters, numbers, spaces, _ and -, "
                             "plus an optional account tag such as (Google)")
        if len(base) > NAME_MAX:
            raise ValueError(f"reporter may be at most {NAME_MAX} characters before the account tag")
        if not label:
            return base
        return f"{base or 'Player'} ({label})"


class FixerField(BaseModel):
    """Optional explicit fixer. Omitted keeps the automatic rules; null or blank clears it."""
    fixer: str | None = Field(default=None, max_length=PLAYER_NAME_MAX)

    @field_validator("fixer")
    @classmethod
    def normalize_fixer(cls, value: str | None) -> str | None:
        return clean_fixer(value)


class ActorFields(BaseModel):
    """Optional actor slugs. Omitted leaves the stored value unchanged."""
    reporter_actor: str | None = Field(default=None, max_length=80)
    fixer_actor: str | None = Field(default=None, max_length=80)

    @field_validator("reporter_actor", mode="before")
    @classmethod
    def normalize_reporter_actor(cls, value: object) -> object:
        if value is None:
            raise ValueError(f"reporter_actor {ACTOR_ERROR}")
        return clean_actor(value, "reporter_actor")

    @field_validator("fixer_actor", mode="before")
    @classmethod
    def normalize_fixer_actor(cls, value: object) -> object:
        if value is None:
            raise ValueError(f"fixer_actor {ACTOR_ERROR}")
        return clean_actor(value, "fixer_actor")


class FeedbackUpdate(LearningFields, FixerField, ActorFields):
    status: FeedbackStatus | None = None
    priority: FeedbackPriority | None = None
    # Optional reporter correction, e.g. to add an account tag such as (GitHub) or (Google).
    # Omitted leaves the stored reporter unchanged; unlike fixer, it cannot be cleared.
    reporter: str | None = Field(default=None, max_length=PLAYER_NAME_MAX)
    # The game the report was filed from. Omitted keeps it; null or blank clears it.
    reported_game: str | None = Field(default=None, max_length=80)
    # Optional pre-ready author workflow progress (implementing / local_verification).
    author_phase: AuthorPhase | None = None
    author_branch: str | None = Field(default=None, max_length=AUTHOR_BRANCH_MAX)
    author_note: str | None = Field(default=None, max_length=AUTHOR_NOTE_MAX)

    @field_validator("author_phase", mode="before")
    @classmethod
    def normalize_author_phase(cls, value: object) -> object:
        return clean_author_phase(value)

    @field_validator("author_branch", mode="before")
    @classmethod
    def normalize_author_branch(cls, value: object) -> object:
        return clean_author_branch(value)

    @field_validator("author_note", mode="before")
    @classmethod
    def normalize_author_note(cls, value: object) -> object:
        return clean_author_note(value)

    @field_validator("fixer_actor", mode="before")
    @classmethod
    def normalize_fixer_actor(cls, value: object) -> object:
        # Only triage allows explicit removal of the fixer actor. The inherited
        # FeedbackClose validator still requires a nonblank slug when supplied.
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        return clean_actor(value, "fixer_actor")

    @field_validator("reported_game", mode="before")
    @classmethod
    def known_reported_game(cls, value: object) -> object:
        return clean_reported_game(value)

    @field_validator("reporter", mode="before")
    @classmethod
    def reporter_not_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("reporter cannot be null")
        if not isinstance(value, str):
            raise ValueError("reporter must be a string")
        return value

    @field_validator("reporter")
    @classmethod
    def clean_reporter(cls, value: str | None) -> str:
        if not " ".join((value or "").split()):
            raise ValueError("reporter cannot be blank")
        return FeedbackCreate.clean_name(value or "")


class FeedbackClose(LearningFields, FixerField, ActorFields):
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
    reporter: str
    platform: Platform
    source: FeedbackSource
    reported_game: str | None = None
    status: FeedbackStatus
    pr_details: str | None
    implementation: str | None
    client_build: str | None
    server_build: str | None
    created_at: str
    scope: str | None = None
    game: str | None = None
    tags: list[str] = Field(default_factory=list)
    learning: str | None = None
    fixer: str | None = None
    in_progress_at: str | None = None
    reporter_actor: str | None = None
    fixer_actor: str | None = None
    author_phase: str | None = None
    author_branch: str | None = None
    author_note: str | None = None
    author_phase_at: str | None = None


class FeedbackMcpCreate(BaseModel):
    """A report filed by a signed-in developer through the Feedback MCP."""
    # `reporter` is canonical; `player_name` stays accepted as a legacy alias for older bots.
    model_config = ConfigDict(populate_by_name=True)

    kind: FeedbackKind = "bug"
    priority: FeedbackPriority = "P2"
    message: str = Field(min_length=1, max_length=1000)
    reporter: str | None = Field(
        default=None, max_length=PLAYER_NAME_MAX,
        validation_alias=AliasChoices("reporter", "player_name"),
    )
    platform: Platform = "web"
    source: FeedbackSource = "mcp"
    # Required by the MCP tool. The kebab-case actor that filed the report.
    reporter_actor: str | None = Field(default=None, max_length=80)

    @field_validator("reporter_actor", mode="before")
    @classmethod
    def normalize_reporter_actor(cls, value: object) -> object:
        if value is None:
            raise ValueError(
                "reporter_actor is required and " + ACTOR_ERROR
            )
        return clean_actor(value, "reporter_actor")

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        return FeedbackCreate.clean_message(value)

    @field_validator("reporter")
    @classmethod
    def clean_name(cls, value: str | None) -> str | None:
        if value is None or not " ".join(value.split()):
            return None
        return FeedbackCreate.clean_name(value)


def create_report(payload: FeedbackMcpCreate, author: str) -> FeedbackOut:
    """Store a new open report from an MCP writer. Callers must authorize first."""
    with get_connection() as connection:
        return insert_report(connection, payload, author)


def insert_report(connection, payload: FeedbackMcpCreate, author: str) -> FeedbackOut:
    """Insert within the caller's transaction."""
    reporter = payload.reporter or FeedbackCreate.clean_name(author[:NAME_MAX])
    # MCP writers sign in with GitHub. Keep an explicit tag, e.g. when relaying a Google player's report.
    if not split_provider(reporter)[1]:
        reporter = tag_provider(reporter, "github")
    row = connection.execute(
        f"""
        INSERT INTO private_feedback (id, owner_key, kind, priority, message, reporter, platform, source, client_key, client_build, server_build, status, pr_details, implementation, created_at, reporter_actor)
        VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), NULL, %s, %s, %s, %s, %s, %s, %s, NULL, %s, 'open', NULL, NULL, NOW(), %s)
        RETURNING {FEEDBACK_COLUMNS}
        """,
        (
            payload.kind,
            payload.priority,
            payload.message,
            reporter,
            payload.platform,
            payload.source,
            "mcp:" + author.lower(),
            build_label(),
            payload.reporter_actor,
        ),
    ).fetchone()
    return FeedbackOut(**row)


def _table_columns(connection, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in connection.execute(
            """
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = %s
            """,
            (table,),
        ).fetchall()
    }


def _add_missing_columns(connection, table: str, columns: list[tuple[str, str]]) -> None:
    """Add only columns that are absent.

    ALTER TABLE ... ADD COLUMN IF NOT EXISTS still takes AccessExclusiveLock when the
    column already exists. A feedback close locks the row with SELECT ... FOR UPDATE
    and then updates it, so a concurrent no-op ALTER can deadlock that close.
    Catalog reads do not take that table lock.
    """
    existing = _table_columns(connection, table)
    missing = [(name, decl) for name, decl in columns if name not in existing]
    if not missing:
        return
    additions = ", ".join(f"ADD COLUMN IF NOT EXISTS {name} {decl}" for name, decl in missing)
    connection.execute(f"ALTER TABLE {table} {additions}")


def _ensure_index(connection, name: str, ddl: str) -> None:
    """Create an index only when it is absent.

    CREATE INDEX IF NOT EXISTS takes ShareLock on the table even when the index
    already exists, which blocks UPDATE and can deadlock a close that already
    holds the row with SELECT ... FOR UPDATE.
    """
    present = connection.execute(
        "SELECT to_regclass(%s) IS NOT NULL AS present", (name,)
    ).fetchone()["present"]
    if not present:
        connection.execute(ddl)


def init_feedback() -> None:
    with get_connection() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS feedback (
                id SERIAL PRIMARY KEY,
                kind TEXT NOT NULL,
                message TEXT NOT NULL,
                reporter TEXT NOT NULL,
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
        _add_missing_columns(connection, "feedback", [
            ("status", "TEXT NOT NULL DEFAULT 'open'"),
            ("pr_details", "TEXT"),
            ("implementation", "TEXT"),
            ("source", "TEXT NOT NULL DEFAULT 'game'"),
        ])
        connection.execute("UPDATE feedback SET source = 'game' WHERE source IS NULL OR source = ''")
        _ensure_index(
            connection,
            "idx_feedback_client",
            "CREATE INDEX IF NOT EXISTS idx_feedback_client ON feedback (client_key, created_at)",
        )
        _add_missing_columns(connection, "feedback", [
            ("priority", "TEXT NOT NULL DEFAULT 'P2'"),
            ("client_build", "TEXT"),
            ("server_build", "TEXT"),
        ])
        # Older deployed clients list every row in feedback. Keep restricted reports isolated.
        connection.execute(
            "CREATE TABLE IF NOT EXISTS private_feedback (LIKE feedback, PRIMARY KEY (id))"
        )
        _ensure_index(
            connection,
            "idx_private_feedback_client",
            "CREATE INDEX IF NOT EXISTS idx_private_feedback_client ON private_feedback (client_key, created_at)",
        )
        _add_missing_columns(connection, "private_feedback", [
            ("owner_key", "TEXT"),
            ("client_build", "TEXT"),
            ("server_build", "TEXT"),
        ])
        _ensure_index(
            connection,
            "idx_private_feedback_owner",
            "CREATE INDEX IF NOT EXISTS idx_private_feedback_owner ON private_feedback (owner_key, id)",
        )
        # Capture the game of origin separately from reusable learning metadata. Both tables
        # need the same fields for the combined views. Nullable or defaulted, so no row changes.
        for table in ("feedback", "private_feedback"):
            _add_missing_columns(connection, table, [
                ("reported_game", "TEXT"),
                ("scope", "TEXT"),
                ("game", "TEXT"),
                ("tags", "TEXT[] NOT NULL DEFAULT '{}'"),
                ("learning", "TEXT"),
            ])
            _ensure_index(
                connection,
                f"idx_{table}_scope",
                f"CREATE INDEX IF NOT EXISTS idx_{table}_scope ON {table} (scope)",
            )
            _ensure_index(
                connection,
                f"idx_{table}_tags",
                f"CREATE INDEX IF NOT EXISTS idx_{table}_tags ON {table} USING GIN (tags)",
            )
        # Fixer tracking. Nullable, so existing rows migrate untouched and simply have no fixer yet.
        for table in ("feedback", "private_feedback"):
            _add_missing_columns(connection, table, [
                ("fixer", "TEXT"),
                ("in_progress_at", "TIMESTAMPTZ"),
            ])
        # Optional pre-ready author workflow phase reported before a draft PR exists.
        for table in ("feedback", "private_feedback"):
            _add_missing_columns(connection, table, [
                ("author_phase", "TEXT"),
                ("author_branch", "TEXT"),
                ("author_note", "TEXT"),
                ("author_phase_at", "TIMESTAMPTZ"),
            ])
        # Actor slugs for who filed and who is fixing a report. Nullable, so historical rows stay valid.
        for table in ("feedback", "private_feedback"):
            _add_missing_columns(connection, table, [
                ("reporter_actor", "TEXT"),
                ("fixer_actor", "TEXT"),
            ])
            _ensure_index(
                connection,
                f"idx_{table}_reporter_actor",
                f"CREATE INDEX IF NOT EXISTS idx_{table}_reporter_actor ON {table} (reporter_actor)",
            )
            _ensure_index(
                connection,
                f"idx_{table}_fixer_actor",
                f"CREATE INDEX IF NOT EXISTS idx_{table}_fixer_actor ON {table} (fixer_actor)",
            )
        # Keep lesson ordering based on actual edits. Older rows fall back to created_at.
        for table in ("feedback", "private_feedback"):
            _add_missing_columns(connection, table, [("updated_at", "TIMESTAMPTZ")])
        # Feedback #96: the stored reporter name was called player_name. Rename it in place on both
        # tables so existing rows keep their value; running again is a no-op.
        for table in ("feedback", "private_feedback"):
            columns = {
                row["column_name"] for row in connection.execute(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = current_schema() AND table_name = %s",
                    (table,),
                ).fetchall()
            }
            if "player_name" in columns and "reporter" not in columns:
                connection.execute(f"ALTER TABLE {table} RENAME COLUMN player_name TO reporter")
            elif "player_name" in columns and "reporter" in columns:
                # Both exist only if something re-created the legacy column; keep every stored name.
                connection.execute(
                    f"UPDATE {table} SET reporter = player_name "
                    "WHERE (reporter IS NULL OR reporter = '') AND player_name IS NOT NULL"
                )
                connection.execute(f"ALTER TABLE {table} DROP COLUMN player_name")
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
    reporter = tag_provider(payload.reporter, provider) if provider else payload.reporter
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
            INSERT INTO private_feedback (id, owner_key, kind, priority, message, reporter, platform, source, reported_game,
                                          client_key, client_build, server_build, status, pr_details, implementation, created_at,
                                          reporter_actor)
            VALUES (nextval(pg_get_serial_sequence('feedback', 'id')), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'open', NULL, NULL, NOW(),
                    'human')
            RETURNING {FEEDBACK_COLUMNS}
            """,
            (
                owner,
                payload.kind,
                payload.priority,
                payload.message,
                reporter,
                payload.platform,
                payload.source,
                payload.reported_game,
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
def review_feedback(
    request: Request,
    response: Response,
    status: FeedbackStatus | None = None,
    kind: FeedbackKind | None = None,
    priority: FeedbackPriority | None = None,
    scope: FeedbackScope | None = None,
    game: str | None = None,
    tag: str | None = None,
    has_learning: bool | None = None,
    fixer: str | None = None,
    reporter_actor: str | None = None,
    fixer_actor: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[FeedbackOut]:
    """Reviewer list, newest first, with the same optional filters as MCP list_feedback."""
    response.headers["Cache-Control"] = "private, no-store"
    if not is_reader(request.headers.get("x-feedback-read-token")):
        _require_reviewer(request, response)
    if offset < 0:
        raise HTTPException(status_code=422, detail="offset must be 0 or more")
    if limit is not None and not 1 <= limit <= 200:
        raise HTTPException(status_code=422, detail="limit must be from 1 to 200")
    try:
        rows = filter_feedback(all_feedback(), status=status, kind=kind, game=game, scope=scope,
                               tag=tag, priority=priority, has_learning=has_learning, fixer=fixer,
                               reporter_actor=reporter_actor, fixer_actor=fixer_actor)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    response.headers["X-Total-Matching"] = str(len(rows))
    rows = rows[offset:]
    return rows[:limit] if limit is not None else rows


def all_feedback() -> list[FeedbackOut]:
    """Every report, newest first. Callers must authorize first."""
    with get_connection() as connection:
        rows = connection.execute(
            f"""SELECT {FEEDBACK_COLUMNS} FROM private_feedback
                UNION ALL SELECT {FEEDBACK_COLUMNS} FROM feedback ORDER BY id DESC"""
        ).fetchall()
    return [FeedbackOut(**row) for row in rows]


def game_matches(row: FeedbackOut, game: str) -> bool:
    """Match learning metadata, the game of origin, or the report text."""
    needle = game.strip().casefold()
    if not needle:
        return True
    if row.game:
        slug = needle.replace(" ", "_").replace("-", "_")
        if row.game.casefold() == slug or needle in row.game.casefold().replace("_", " "):
            return True
    if row.reported_game:
        game_name = needle.replace("_", " ").replace("-", " ")
        if game_name in row.reported_game.replace("-", " "):
            return True
    return needle in row.message.casefold()


def filter_feedback(
    rows: list[FeedbackOut],
    *,
    status: str | None = None,
    kind: str | None = None,
    game: str | None = None,
    scope: str | None = None,
    tag: str | None = None,
    priority: str | None = None,
    has_learning: bool | None = None,
    fixer: str | None = None,
    reporter_actor: str | None = None,
    fixer_actor: str | None = None,
) -> list[FeedbackOut]:
    """Apply the list_feedback filters, keeping newest-first order.

    fixer matches case-insensitively: the full stored value ("jayeshVenkat (GitHub)") or just the
    name before the account tag ("jayeshvenkat").
    """
    wanted_tag = (clean_tags([tag]) or [""])[0] if tag and tag.strip() else None
    wanted_fixer = " ".join((fixer or "").split()).casefold()
    wanted_reporter_actor = normalize_actor_slug(reporter_actor, "reporter_actor") if reporter_actor and str(reporter_actor).strip() else None
    wanted_fixer_actor = normalize_actor_slug(fixer_actor, "fixer_actor") if fixer_actor and str(fixer_actor).strip() else None
    return [
        row for row in rows
        if status in (None, row.status)
        and kind in (None, row.kind)
        and priority in (None, row.priority)
        and scope in (None, row.scope)
        and (not game or game_matches(row, game))
        and (wanted_tag is None or wanted_tag in row.tags)
        and (has_learning is None or bool(row.learning) == has_learning)
        and (not wanted_fixer or fixer_matches(row.fixer, wanted_fixer))
        and (wanted_reporter_actor is None or (row.reporter_actor or "").casefold() == wanted_reporter_actor)
        and (wanted_fixer_actor is None or (row.fixer_actor or "").casefold() == wanted_fixer_actor)
    ]


def fixer_matches(stored: str | None, wanted: str) -> bool:
    if not stored:
        return False
    full = " ".join(stored.split()).casefold()
    return wanted in (full, split_provider(full)[0].strip())


def _fixer_identity(value: str | None) -> tuple[str, str] | None:
    """Untagged MCP assignments are GitHub logins. Preserve other providers."""
    name = (value or "").strip().casefold()
    if not name:
        return None
    login, provider = split_provider(name)
    return login, provider or "GitHub"


def _update(feedback_id: int, changes: dict, actor: str | None = None, *,
            require_fixer_actor: bool = False, resolution_guard=None, triage_identity=None) -> FeedbackOut:
    """Apply changes, recording the fixer.

    MCP starts cannot replace an existing assignment. An explicit handoff uses
    a separate fixer edit by the assigned account or a maintainer. Otherwise,
    when the requested status is in_progress the acting developer
    becomes the fixer, and when it is fixed or closed
    the actor fills in a fixer that is still empty. Moving a report into in_progress stamps
    in_progress_at; re-sending in_progress for a report already in progress keeps the original time.
    """
    if explicitly_clears_fixer(changes) and "fixer_actor" not in changes:
        changes = {**changes, "fixer_actor": None}
    # Only explicitly selected model fields can become SQL identifiers.
    editable = ("kind", "priority", "message", "reporter", "platform", "source", "status",
                "pr_details", "implementation", "scope", "game", "tags", "learning", "fixer",
                "reported_game", "reporter_actor", "fixer_actor",
                "author_phase", "author_branch", "author_note")
    columns = [key for key in editable if key in changes]
    if not columns:
        raise HTTPException(status_code=422, detail="Specify priority, status or learning metadata.")
    assignments = [f"{key} = %s" for key in columns]
    new_status = changes.get("status")
    mcp_triage = require_fixer_actor and new_status not in ("fixed", "closed")
    handoff = mcp_triage and new_status != "in_progress" and bool(
        {"fixer", "fixer_actor", "status"} & changes.keys())
    with get_connection() as connection:
        # Keep the contributor -> feedback lock order used by lifecycle actions.
        maintainer = False
        if handoff and triage_identity is not None:
            from app.contributors import is_mcp_owner
            maintainer = is_mcp_owner(triage_identity, connection=connection)
        if resolution_guard is not None:
            resolution_guard(connection, changes)
        for table in ("private_feedback", "feedback"):
            current = connection.execute(
                f"SELECT status, fixer, fixer_actor FROM {table} WHERE id = %s FOR UPDATE", (feedback_id,)
            ).fetchone()
            if not current:
                continue
            # Recheck under the row lock: a concurrent actor clear must not race
            # past the MCP status-transition requirement. Legacy HTTP callers
            # retain their existing status rules.
            if require_fixer_actor and new_status in FIXER_STATUSES:
                effective_actor = changes.get("fixer_actor", current["fixer_actor"])
                if not (effective_actor or "").strip():
                    raise HTTPException(status_code=422, detail=fixer_actor_required_message(new_status))
            # Both competing starts may have read "open" before entering _update.
            # Decide only after FOR UPDATE, including for actors sharing a login.
            if mcp_triage and current["status"] == "in_progress":
                owner = _fixer_identity(current["fixer"])
                assigned = current["fixer_actor"]
                caller = _fixer_identity(actor)
                if new_status == "in_progress":
                    target = _fixer_identity(changes.get("fixer", actor))
                    if ((owner and (caller != owner or target != owner))
                            or (assigned and assigned != changes.get("fixer_actor", assigned))):
                        raise HTTPException(status_code=409, detail=(
                            f"Feedback #{feedback_id} is already in progress with "
                            f"{current['fixer'] or 'an unassigned account'} ({assigned or 'actor unknown'}). "
                            "Stop and coordinate an explicit handoff before starting work."
                        ))
                elif handoff and owner and owner != caller and not maintainer:
                    raise HTTPException(status_code=403, detail=(
                        "Only the assigned account or a maintainer can reassign or reopen active feedback."
                    ))
            values: list[object] = [changes[key] for key in columns]
            if "fixer" not in changes and actor and new_status in FIXER_STATUSES:
                if new_status == "in_progress":
                    assignments.append("fixer = %s")
                    values.append(actor)
                elif not (current["fixer"] or "").strip():
                    assignments.append("fixer = %s")
                    values.append(actor)
            if new_status == "in_progress" and current["status"] != "in_progress":
                assignments.append("in_progress_at = NOW()")
            if "author_phase" in changes:
                if changes["author_phase"] is None:
                    assignments.append("author_phase_at = NULL")
                else:
                    assignments.append("author_phase_at = NOW()")
            row = connection.execute(
                f"UPDATE {table} SET {', '.join(assignments)}, updated_at = clock_timestamp() "
                f"WHERE id = %s RETURNING {FEEDBACK_COLUMNS}",
                (*values, feedback_id),
            ).fetchone()
            # Keep the reusable structured learning source in the same transaction.
            from app.review_knowledge import sync_feedback_learning

            sync_feedback_learning(connection, table, row)
            connection.commit()
            from app.lesson_catalog import invalidate_cache
            invalidate_cache()
            return FeedbackOut(**row)
    raise HTTPException(status_code=404, detail="Feedback not found")


@router.post("/api/feedback/{feedback_id}/triage", response_model=FeedbackOut)
def triage(feedback_id: int, payload: FeedbackUpdate, request: Request, response: Response) -> FeedbackOut:
    _require_reviewer(request, response)
    return apply_triage(feedback_id, payload)


def apply_triage(feedback_id: int, payload: FeedbackUpdate, actor: str | None = None, *,
                 require_fixer_actor: bool = False, triage_identity=None) -> FeedbackOut:
    """Triage rules shared with the MCP tools. Callers must authorize first.

    Learning metadata (scope, game, tags, learning) can be set on a report in any status,
    including fixed and closed, so past reports can be backfilled without reopening them.
    """
    if payload.status in ("closed", "fixed"):
        raise HTTPException(status_code=422, detail="Use the resolution endpoint with PR details.")
    # exclude_unset keeps explicit nulls, which clear a metadata field.
    changes = payload.model_dump(exclude_unset=True)
    for key in ("status", "priority"):
        if changes.get(key, "") is None:
            del changes[key]
    return _update(feedback_id, changes, actor, require_fixer_actor=require_fixer_actor,
                   triage_identity=triage_identity)


@router.post("/api/feedback/{feedback_id}/close", response_model=FeedbackOut)
def close_feedback(feedback_id: int, payload: FeedbackClose, request: Request, response: Response) -> FeedbackOut:
    _require_reviewer(request, response)
    return apply_close(feedback_id, payload)


def apply_close(feedback_id: int, payload: FeedbackClose, actor: str | None = None, *,
                require_fixer_actor: bool = False, resolution_guard=None) -> FeedbackOut:
    """Resolution rules shared with the MCP tools. Callers must authorize first."""
    if payload.status not in ("fixed", "closed"):
        raise HTTPException(status_code=422, detail="Expected fixed or closed.")
    changes = payload.model_dump(exclude_unset=True)
    # A blank implementation keeps its old meaning of "leave unchanged".
    if changes.get("implementation", "") is None:
        del changes["implementation"]
    result = _update(feedback_id, changes, actor, require_fixer_actor=require_fixer_actor,
                     resolution_guard=resolution_guard)
    if result.status in ("fixed", "closed"):
        from app.dev_git_workflow import invalidate_github_pr_cache
        invalidate_github_pr_cache()
    return result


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

