"""Developer mode: list and edit production feedback. Every route requires require_developer."""
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Header, HTTPException, Path, Query
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator

from app.auth import require_developer
from app.db import get_connection
from app.safe_text import storable
from app.schemas import Platform
from tools.feedback import (
    FEEDBACK_COLUMNS,
    PLAYER_NAME_MAX,
    actor_label,
    clean_fixer,
    FeedbackClose,
    FeedbackCreate,
    LearningFields,
    FeedbackKind,
    FeedbackOut,
    FeedbackPriority,
    FeedbackSource,
    FeedbackStatus,
    _update,
    clean_reported_game,
    normalize_actor_slug,
)

router = APIRouter(prefix="/api/dev")

# Reports live in two tables: current private reports and the older public ones.
ALL_REPORTS = (
    f"(SELECT {FEEDBACK_COLUMNS} FROM private_feedback "
    f"UNION ALL SELECT {FEEDBACK_COLUMNS} FROM feedback) AS reports"
)
SEARCHED_COLUMNS = ("message", "reporter", "pr_details", "implementation", "learning", "game", "fixer", "reported_game", "reporter_actor", "fixer_actor")


class DevFeedbackOut(FeedbackOut):
    follow_up_required: bool = False


class DevFeedbackList(BaseModel):
    feedback: list[DevFeedbackOut]
    # Reports matching the filters, including any beyond `limit`.
    total: int


class DevFeedbackItem(BaseModel):
    feedback: FeedbackOut


class DevFeedbackPatch(LearningFields):
    """Any subset of the editable fields. Only pr_details and implementation can be cleared."""
    model_config = ConfigDict(extra="forbid")

    status: FeedbackStatus | None = None
    priority: FeedbackPriority | None = None
    kind: FeedbackKind | None = None
    message: str | None = Field(default=None, max_length=1000)
    # `reporter` is canonical; `player_name` stays accepted as a legacy alias.
    reporter: str | None = Field(
        default=None, max_length=PLAYER_NAME_MAX,
        validation_alias=AliasChoices("reporter", "player_name"),
    )
    platform: Platform | None = None
    source: FeedbackSource | None = None
    pr_details: str | None = Field(default=None, max_length=500)
    implementation: str | None = Field(default=None, max_length=1000)
    # Explicit fixer; null or blank clears it. Omitted lets the server record the developer
    # who moves the report to in_progress (or to fixed/closed while it has no fixer).
    fixer: str | None = Field(default=None, max_length=PLAYER_NAME_MAX)
    # The game the report was filed from, so older reports can be backfilled. Null or blank clears it.
    reported_game: str | None = Field(default=None, max_length=80)

    @field_validator("reported_game", mode="before")
    @classmethod
    def known_reported_game(cls, value: object) -> object:
        return clean_reported_game(value)

    @field_validator("tags", mode="before")
    @classmethod
    def split_tags(cls, value: Any) -> Any:
        """The developer editor sends tags as one comma-separated string."""
        if isinstance(value, str):
            return [part for part in value.split(",")]
        return value

    # Field validators only run for values the request sent, so these reject an explicit null.
    @field_validator("status", "priority", "kind", "platform", "source", "message", "reporter", mode="before")
    @classmethod
    def not_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("this field cannot be null")
        return value

    @field_validator("message")
    @classmethod
    def clean_message(cls, value: str) -> str:
        return FeedbackCreate.clean_message(value)

    @field_validator("reporter")
    @classmethod
    def clean_name(cls, value: str) -> str:
        return FeedbackCreate.clean_name(value)

    @field_validator("pr_details")
    @classmethod
    def clean_pr_details(cls, value: str | None) -> str | None:
        return " ".join((value or "").split()) or None

    @field_validator("implementation")
    @classmethod
    def clean_implementation(cls, value: str | None) -> str | None:
        return FeedbackClose.clean_implementation(value)

    @field_validator("fixer")
    @classmethod
    def clean_fixer_value(cls, value: str | None) -> str | None:
        return clean_fixer(value)


@router.get("/feedback", response_model=DevFeedbackList)
def list_dev_feedback(
    status: FeedbackStatus | None = None,
    priority: FeedbackPriority | None = None,
    kind: FeedbackKind | None = None,
    platform: Platform | None = None,
    source: FeedbackSource | None = None,
    fixer: Annotated[str | None, Query(max_length=PLAYER_NAME_MAX)] = None,
    reporter_actor: Annotated[str | None, Query(max_length=80)] = None,
    fixer_actor: Annotated[str | None, Query(max_length=80)] = None,
    q: Annotated[str | None, Query(max_length=200)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    authorization: str | None = Header(default=None),
) -> DevFeedbackList:
    require_developer(authorization)
    clauses: list[str] = []
    values: list[object] = []
    filters = {"status": status, "priority": priority, "kind": kind, "platform": platform, "source": source}
    for column, value in filters.items():
        if value is not None:
            clauses.append(f"{column} = %s")
            values.append(value)
    wanted_fixer = " ".join(storable(fixer or "").split()).lower()
    if wanted_fixer:
        # Full stored value, or the name before its " (Provider)" tag.
        clauses.append(
            "(lower(COALESCE(fixer, '')) = %s OR "
            "regexp_replace(lower(COALESCE(fixer, '')), '[[:space:]]*[(](google|facebook|github|apple)[)]$', '') = %s)"
        )
        values.extend([wanted_fixer, wanted_fixer])
    for field, value in (("reporter_actor", reporter_actor), ("fixer_actor", fixer_actor)):
        if value is not None and value.strip():
            try:
                slug = normalize_actor_slug(value, field)
            except ValueError as error:
                raise HTTPException(status_code=422, detail=str(error)) from error
            clauses.append(f"lower(COALESCE({field}, '')) = %s")
            values.append(slug)
    needle = " ".join(storable(q or "").split()).lower()
    if needle:
        # strpos matches the text literally, so % and _ are not wildcards.
        matches = [f"strpos(lower(COALESCE({column}, '')), %s) > 0" for column in SEARCHED_COLUMNS]
        values.extend([needle] * len(SEARCHED_COLUMNS))
        matches.append("strpos(replace(COALESCE(reported_game, ''), '-', ' '), %s) > 0")
        values.append(needle)
        # "12" or "#12" also finds report 12.
        matches.append("id::text = %s")
        values.append(needle.removeprefix("#"))
        clauses.append("(" + " OR ".join(matches) + ")")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_connection() as connection:
        total = connection.execute(f"SELECT COUNT(*) AS count FROM {ALL_REPORTS} {where}", values).fetchone()
        rows = connection.execute(
            f"SELECT reports.*, EXISTS (SELECT 1 FROM pr_workflow w WHERE w.feedback_id = reports.id AND w.state = 'follow_up_required') AS follow_up_required FROM {ALL_REPORTS} {where} ORDER BY id DESC LIMIT %s",
            (*values, limit),
        ).fetchall()
    return DevFeedbackList(feedback=[DevFeedbackOut(**row) for row in rows], total=int(total["count"]))


@router.get("/git-workflow")
def list_dev_git_workflow(
    feedback_id: Annotated[int | None, Query(ge=1, le=2_147_483_647)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 200,
    offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0,
    active_only: bool = False,
    feedback_status: Literal["in_progress", "fixed"] | None = None,
    authorization: str | None = Header(default=None),
) -> dict:
    require_developer(authorization)
    from app.dev_git_workflow import list_workflow

    return list_workflow(feedback_id, limit, offset, active_only, feedback_status)


@router.get("/git-workflow/dashboard")
def workflow_dashboard(
    state: Annotated[str | None, Query(max_length=32)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0,
    authorization: str | None = Header(default=None),
) -> dict:
    developer = require_developer(authorization)
    from app.dev_git_workflow import dashboard
    from app.pr_obsolete import dashboard_maintainer

    page = dashboard(state, limit, offset)
    with get_connection() as conn:
        allowed = dashboard_maintainer(conn, developer) is not None
    for row in page["rows"]:
        row["can_close_obsolete"] = allowed and row["state"] == "cancelled" and row["feedback_status"] == "in_progress"
        if not row["can_close_obsolete"]:
            row.pop("head_sha", None)
    return page


class ObsoleteClosure(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    feedback_id: int = Field(ge=1, le=2_147_483_647)
    head_sha: str = Field(pattern=r"^[a-f0-9]{40}$")
    reason: str = Field(min_length=1, max_length=500)


@router.post("/git-workflow/dashboard/{pr_number}/close-obsolete")
def close_obsolete_feedback(
    pr_number: Annotated[int, Path(ge=1, le=2_147_483_647)],
    payload: ObsoleteClosure,
    authorization: str | None = Header(default=None),
) -> dict:
    developer = require_developer(authorization)
    from app.pr_obsolete import ObsoleteError, close_obsolete

    try:
        return close_obsolete(developer=developer, actor="human", pr_number=pr_number, **payload.model_dump())
    except PermissionError as error:
        raise HTTPException(403, str(error)) from error
    except ObsoleteError as error:
        raise HTTPException(409, str(error)) from error


@router.get("/git-workflow/dashboard/{pr_number}/history")
def workflow_dashboard_history(
    pr_number: Annotated[int, Path(ge=1, le=2_147_483_647)],
    before: Annotated[int | None, Query(ge=1, le=9_223_372_036_854_775_807)] = None,
    authorization: str | None = Header(default=None),
) -> dict:
    require_developer(authorization)
    from app.dev_git_workflow import dashboard_history

    return dashboard_history(pr_number, before)


class RepairDelegationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = Field(strict=True)


@router.put("/git-workflow/{pr_number}/repair-delegation")
def change_repair_delegation(
    pr_number: Annotated[int, Path(ge=1, le=2_147_483_647)],
    payload: RepairDelegationPatch,
    authorization: str | None = Header(default=None),
) -> dict:
    # The trusted Developer administrator controls policy, not a caller-supplied
    # GitHub identity. Execution remains subject to the separate MCP maintainer
    # authorization and lifecycle claim checks.
    developer = require_developer(authorization)
    from app.pr_lifecycle import LifecycleError, set_repair_delegation

    try:
        return set_repair_delegation(pr_number, payload.enabled, f"developer:{developer['id']}")
    except LifecycleError as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@router.patch("/feedback/{feedback_id}", response_model=DevFeedbackItem)
def edit_dev_feedback(
    feedback_id: Annotated[int, Path(ge=1, le=2_147_483_647)],
    payload: DevFeedbackPatch,
    authorization: str | None = Header(default=None),
) -> DevFeedbackItem:
    developer = require_developer(authorization)
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Specify at least one field to change.")
    actor = actor_label(developer.get("display_name"), str(developer.get("provider") or "google"))
    return DevFeedbackItem(feedback=_update(feedback_id, changes, actor))
