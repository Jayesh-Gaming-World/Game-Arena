"""Gamer IDs: the public name a signed-in player picks and every screen shows.

``users.gamer_id`` holds the choice and ``users.display_name`` mirrors it, so scores,
wallets, presence and multiplayer pick it up without their own lookups. The provider
profile name (``users.oauth_name``) and email stay private.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from psycopg.errors import UniqueViolation

MIN_LENGTH = 3
MAX_LENGTH = 20
MAX_CHANGES = 5
CHANGE_WINDOW_DAYS = 30
MAX_SUGGESTIONS = 6
TAKEN_MESSAGE = "That Gamer ID is already taken"

# Letters and digits, with single "_" or "-" only between them.
_SHAPE = re.compile(r"[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+)*")
# The placeholder nickname new accounts get before choosing.
_PLACEHOLDER = re.compile(r"player-?[0-9a-f]{4}")

_RESERVED = frozenset(
    "admin administrator anonymous arena arenastaff developer gamearena gamerid guest mod moderator "
    "null official owner player root staff support system undefined".split()
)
# Rejected anywhere in the name, ignoring separators and simple digit swaps.
_BLOCKED_ANYWHERE = (
    "fuck", "shit", "cunt", "nigger", "nigga", "faggot", "bitch", "whore", "porn", "penis",
    "vagina", "hitler", "retard", "asshole",
)
# Too common inside innocent words ("Sussex", "Grape"), so only rejected as a whole part.
_BLOCKED_WORDS = frozenset("ass cock cum dick fag kkk nazi piss rape sex slut tit tits twat".split())
_LEET = str.maketrans("013457", "oieast")

ADJECTIVES = (
    "Solar", "Swift", "Neon", "Silver", "Amber", "Velvet", "Cosmic", "Frost", "Pixel", "Golden",
    "Breezy", "Crisp", "Cobalt", "Echo", "Misty", "Radiant", "Spark", "Starry", "Turbo", "Zesty",
)
NOUNS = (
    "Comet", "Otter", "Falcon", "Lynx", "Pebble", "Kite", "Wave", "Spark", "Fox", "Orbit",
    "Drift", "Acorn", "Prism", "Cedar", "Flint", "Cloud", "Finch", "Nova", "Pulse", "Glide",
)


class GamerIdTaken(Exception):
    pass


class ChangeLimitReached(Exception):
    def __init__(self, quota: dict[str, Any]) -> None:
        super().__init__("change limit reached")
        self.quota = quota


def problem(value: str) -> str:
    """Why ``value`` cannot be a Gamer ID, or "" when its format is fine."""
    if not MIN_LENGTH <= len(value) <= MAX_LENGTH:
        return f"Use {MIN_LENGTH} to {MAX_LENGTH} characters."
    if not _SHAPE.fullmatch(value):
        return "Use letters and numbers, with single _ or - only between them."
    lowered = value.lower()
    joined = re.sub(r"[_-]", "", lowered)
    if joined in _RESERVED or _PLACEHOLDER.fullmatch(lowered):
        return "That name is reserved. Try another."
    plain = joined.translate(_LEET)
    parts = re.split(r"[_-]|(?<=[a-z])(?=[0-9])", lowered)
    camel = re.findall(r"[A-Z]?[a-z]+|[A-Z]+(?![a-z])", value)
    words = {part.translate(_LEET) for part in parts} | {part.lower() for part in camel} | {plain}
    if any(bad in plain or bad in joined for bad in _BLOCKED_ANYWHERE) or words & _BLOCKED_WORDS:
        return "Please choose a friendlier name."
    return ""


def is_taken(connection: Any, value: str, user_id: int) -> bool:
    """Case-insensitive. Also protects the public name of a player who has not chosen yet."""
    mine = connection.execute("SELECT display_name FROM users WHERE id = %s", (user_id,)).fetchone()
    # Keeping your own current name only has to respect other players' chosen IDs.
    keeping = bool(mine) and str(mine["display_name"]).lower() == value.lower()
    row = connection.execute(
        """
        SELECT 1 FROM users
        WHERE id <> %s
          AND (LOWER(gamer_id) = LOWER(%s)
               OR (NOT %s AND gamer_id IS NULL AND LOWER(display_name) = LOWER(%s)))
        LIMIT 1
        """,
        (user_id, value, keeping, value),
    ).fetchone()
    return row is not None


def _candidate(suffixed: bool) -> str:
    name = secrets.choice(ADJECTIVES) + secrets.choice(NOUNS)
    return f"{name}{10 + secrets.randbelow(990)}" if suffixed else name


def suggest(connection: Any, count: int) -> list[str]:
    """Distinct, available, gender-neutral IDs. Numbers appear only when plain pairs run out."""
    chosen: list[str] = []
    for attempt in range(6):
        batch = {_candidate(attempt >= 3) for _ in range(count * 3)}
        batch = {name for name in batch if not problem(name)} - set(chosen)
        lowered = [name.lower() for name in batch]
        rows = connection.execute(
            """
            SELECT LOWER(COALESCE(gamer_id, display_name)) AS name FROM users
            WHERE LOWER(gamer_id) = ANY(%s)
               OR (gamer_id IS NULL AND LOWER(display_name) = ANY(%s))
            """,
            (lowered, lowered),
        ).fetchall()
        taken = {row["name"] for row in rows}
        chosen.extend(name for name in batch if name.lower() not in taken)
        if len(chosen) >= count:
            break
    return chosen[:count]


def _stamp(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def change_quota(connection: Any, user_id: int) -> dict[str, Any]:
    """Edits used in the rolling window. The first choice is not an edit."""
    rows = connection.execute(
        """
        SELECT changed_at FROM gamer_id_changes
        WHERE user_id = %s AND changed_at > NOW() - make_interval(days => %s)
        ORDER BY changed_at DESC
        LIMIT %s
        """,
        (user_id, CHANGE_WINDOW_DAYS, MAX_CHANGES),
    ).fetchall()
    used = len(rows)
    next_at = None
    if used >= MAX_CHANGES:
        # Round up to the next whole second so the advertised time is never early.
        unlock = rows[-1]["changed_at"] + timedelta(days=CHANGE_WINDOW_DAYS, seconds=1)
        next_at = _stamp(unlock)
    return {
        "changes_used": used,
        "changes_remaining": MAX_CHANGES - used,
        "max_changes": MAX_CHANGES,
        "next_available_at": next_at,
    }


def set_gamer_id(connection: Any, user_id: int, value: str) -> None:
    """Choose or change a Gamer ID and commit. ``value`` must already pass ``problem``."""
    # The row lock serializes one player's edits, so parallel requests cannot pass the limit.
    user = connection.execute(
        "SELECT gamer_id, gamer_id_set_at FROM users WHERE id = %s FOR UPDATE", (user_id,)
    ).fetchone()
    editing = user["gamer_id_set_at"] is not None
    if editing and user["gamer_id"] == value:
        return
    if editing:
        quota = change_quota(connection, user_id)
        if quota["changes_remaining"] <= 0:
            raise ChangeLimitReached(quota)
    if is_taken(connection, value, user_id):
        raise GamerIdTaken
    try:
        connection.execute(
            """
            UPDATE users
            SET gamer_id = %s, display_name = %s, gamer_id_set_at = COALESCE(gamer_id_set_at, NOW())
            WHERE id = %s
            """,
            (value, value, user_id),
        )
    except UniqueViolation as error:
        connection.rollback()
        raise GamerIdTaken from error
    if editing:
        connection.execute(
            "INSERT INTO gamer_id_changes (user_id, old_gamer_id, new_gamer_id) VALUES (%s, %s, %s)",
            (user_id, user["gamer_id"], value),
        )
    # Saved names on the wallet and past scores follow the player, so leaderboards match.
    connection.execute("UPDATE wallets SET player_name = %s WHERE user_id = %s", (value, user_id))
    connection.execute("UPDATE scores SET player_name = %s WHERE user_id = %s", (value, user_id))
    connection.commit()
