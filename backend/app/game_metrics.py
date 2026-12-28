"""Developer aggregates from observed play intervals and recorded AC awards."""

from datetime import timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Response
from psycopg import Connection

from app.auth import require_developer
from app.db import get_connection, get_schema_connection
from app.game_control import GAME_SLUGS, SLUG_GAMES, game_available

router = APIRouter()
ACTIVE_WINDOW_SECONDS = 90
INACTIVE_TAIL_SECONDS = 45
Period = Literal["24h", "7d", "30d", "all"]
PERIOD_HOURS = {"24h": 24, "7d": 168, "30d": 720}


def init_game_metrics() -> None:
    with get_schema_connection() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS game_metrics_coverage (
                singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
                tracked_since TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
        """)
        connection.execute("INSERT INTO game_metrics_coverage DEFAULT VALUES ON CONFLICT DO NOTHING")
        connection.execute("""
            CREATE TABLE IF NOT EXISTS game_play_segments (
                id BIGSERIAL PRIMARY KEY,
                tab_id UUID NOT NULL,
                run_id UUID NOT NULL,
                wallet_id INTEGER NOT NULL REFERENCES wallets (id) ON DELETE CASCADE,
                game TEXT NOT NULL,
                started_at TIMESTAMPTZ NOT NULL,
                observed_until TIMESTAMPTZ NOT NULL CHECK (observed_until >= started_at),
                is_open BOOLEAN NOT NULL DEFAULT TRUE
            )
        """)
        connection.execute("""
            CREATE UNIQUE INDEX IF NOT EXISTS idx_game_play_open_tab
            ON game_play_segments (tab_id) WHERE is_open
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_game_play_observed_until
            ON game_play_segments (observed_until)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_game_play_wallet_game
            ON game_play_segments (wallet_id, game)
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS idx_game_play_tab_run ON game_play_segments (tab_id, run_id)
        """)
        # "solo", "1v1" or "dual". Null on intervals recorded before modes were kept.
        connection.execute("ALTER TABLE game_play_segments ADD COLUMN IF NOT EXISTS mode TEXT")


def _game_key(slug: str | None) -> str | None:
    return SLUG_GAMES.get(slug.replace("_", "-")) if slug else None


def _run_uuid(value: object) -> UUID | None:
    if not isinstance(value, str) or len(value) != 36:
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def close_game_play(connection: Connection, tab_id: str) -> None:
    connection.execute(
        "UPDATE game_play_segments SET is_open = FALSE WHERE tab_id = %s AND is_open",
        (tab_id,),
    )


def _guest_identity(user_id: int | None, guest_id: str | None) -> str | None:
    from app.wallet import clean_guest_id

    if user_id is not None:
        return None
    try:
        return clean_guest_id(guest_id)
    except HTTPException:
        # An invalid optional wallet header must not break live presence.
        return None


def finish_game_play(
    connection: Connection,
    tab_id: str,
    run: object,
    user_id: int | None,
    guest_id: str | None,
) -> None:
    """Credit a timely explicit end only for the same wallet and open run."""
    run_id = _run_uuid(run)
    guest = _guest_identity(user_id, guest_id)
    if run_id is None or (user_id is None and guest is None):
        close_game_play(connection, tab_id)
        return
    wallet = connection.execute("""
        SELECT id FROM wallets WHERE user_id = %s OR guest_id = %s FOR KEY SHARE
    """, (user_id, guest)).fetchone()
    if wallet is None:
        return
    connection.execute("""
        WITH receipt AS (SELECT clock_timestamp() AS observed)
        UPDATE game_play_segments
        SET observed_until = CASE
                WHEN receipt.observed <= observed_until + make_interval(secs => %s)
                THEN GREATEST(observed_until, receipt.observed)
                ELSE observed_until
            END,
            is_open = FALSE
        FROM receipt
        WHERE tab_id = %s AND run_id = %s AND wallet_id = %s AND is_open
    """, (INACTIVE_TAIL_SECONDS, tab_id, run_id, wallet["id"]))


def observe_game_play(
    connection: Connection,
    tab_id: str,
    run: object,
    game_slug: str | None,
    user_id: int | None,
    guest_id: str | None,
    mode: str | None = None,
) -> None:
    """Called after locking the presence row for this tab in the same transaction."""
    from app.wallet import _ensure_wallet

    game = _game_key(game_slug)
    run_id = _run_uuid(run)
    guest = _guest_identity(user_id, guest_id)
    if not game or run_id is None or (user_id is None and guest is None) or not game_available(connection, game):
        close_game_play(connection, tab_id)
        return

    wallet_id = int(_ensure_wallet(connection, user_id, guest)["id"])
    # Use wallet-before-segment lock ordering for guest transfer and account deletion.
    wallet = connection.execute("SELECT id FROM wallets WHERE id = %s FOR KEY SHARE", (wallet_id,)).fetchone()
    if wallet is None:
        close_game_play(connection, tab_id)
        return
    previous = connection.execute("""
        SELECT game, wallet_id, run_id, observed_until
        FROM game_play_segments WHERE tab_id = %s AND is_open
    """, (tab_id,)).fetchone()
    observed = connection.execute("SELECT clock_timestamp() AS observed").fetchone()["observed"]
    if previous is not None and previous["wallet_id"] != wallet_id and (
        previous["run_id"] == run_id
        or observed <= previous["observed_until"] + timedelta(seconds=ACTIVE_WINDOW_SECONDS)
    ):
        return
    if (previous is None or previous["run_id"] != run_id) and connection.execute("""
        SELECT 1 FROM game_play_segments WHERE tab_id = %s AND run_id = %s AND wallet_id <> %s LIMIT 1
    """, (tab_id, run_id, wallet_id)).fetchone() is not None:
        # Verified guest transfers move the old intervals to the new wallet.
        # A delayed guest request must not open that run under the old wallet.
        return
    if (
        previous is not None and previous["game"] == game and previous["wallet_id"] == wallet_id
        and previous["run_id"] == run_id
        and observed <= previous["observed_until"] + timedelta(seconds=ACTIVE_WINDOW_SECONDS)
    ):
        connection.execute("""
            UPDATE game_play_segments SET observed_until = GREATEST(observed_until, %s)
            WHERE tab_id = %s AND is_open
        """, (observed, tab_id))
        return

    close_game_play(connection, tab_id)
    connection.execute("""
        INSERT INTO game_play_segments (tab_id, run_id, wallet_id, game, started_at, observed_until, mode)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
    """, (tab_id, run_id, wallet_id, game, observed, observed, mode))


def transfer_guest_play(connection: Connection, guest_wallet_id: int, account_wallet_id: int) -> None:
    # Close the guest's running segment at its latest observation. A subsequent
    # heartbeat must authenticate as the account to start another segment for it.
    connection.execute("""
        UPDATE game_play_segments SET wallet_id = %s, is_open = FALSE WHERE wallet_id = %s
    """, (account_wallet_id, guest_wallet_id))


_ACTIVITY = """
    WITH bounds AS (
        SELECT COALESCE(%s::timestamptz, '-infinity'::timestamptz) AS since, %s::timestamptz AS until
    ), clipped AS (
        SELECT game, wallet_id, tab_id, run_id,
               GREATEST(started_at, since) AS start_at, LEAST(observed_until, until) AS end_at
        FROM game_play_segments CROSS JOIN bounds
        WHERE observed_until >= since AND started_at < until
    ), runs AS (
        SELECT game, wallet_id, tab_id, run_id, SUM(EXTRACT(EPOCH FROM end_at - start_at)) AS seconds
        FROM clipped GROUP BY game, wallet_id, tab_id, run_id
    ), run_stats AS (
        SELECT game, COUNT(*) AS sessions, COUNT(DISTINCT wallet_id) AS unique_players,
               MAX(seconds) AS longest_session_seconds,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY seconds) AS median_session_seconds
        FROM runs GROUP BY game
    ), player_ranges AS (
        SELECT game, wallet_id, range_agg(tstzrange(start_at, end_at, '[)')) AS covered
        FROM clipped GROUP BY game, wallet_id
    ), play_stats AS (
        SELECT game, SUM(EXTRACT(EPOCH FROM upper(segment) - lower(segment))) AS play_seconds
        FROM player_ranges CROSS JOIN LATERAL unnest(covered) AS intervals(segment)
        GROUP BY game
    ), returning_stats AS (
        SELECT cohort.game, COUNT(*) AS returning_players
        FROM (SELECT DISTINCT game, wallet_id FROM runs) AS cohort
        WHERE (
            SELECT COUNT(*) FROM (
                SELECT DISTINCT tab_id, run_id FROM game_play_segments
                WHERE game = cohort.game AND wallet_id = cohort.wallet_id
                LIMIT 2
            ) AS recorded_runs
        ) = 2
        GROUP BY cohort.game
    )
    SELECT run_stats.*, COALESCE(play_stats.play_seconds, 0) AS play_seconds,
           COALESCE(returning_stats.returning_players, 0) AS returning_players
    FROM run_stats LEFT JOIN play_stats USING (game) LEFT JOIN returning_stats USING (game)
"""


_CREDITS = """
    WITH awards AS (
        SELECT 'basketball' AS game, awarded_ac, claimed_at AS awarded_at
        FROM daily_challenge_progress WHERE claimed
        UNION ALL SELECT 'basketball', awarded_ac, claimed_at FROM daily_extra_challenge_claims
        UNION ALL SELECT 'basketball', awarded_ac, earned_at FROM wallet_badges
            WHERE badge_id IN ('three_in_a_row', 'first_play', 'hot_hand', 'perfect_session')
        UNION ALL SELECT 'bullseye', awarded_ac, claimed_at FROM bullseye_challenge_claims
        UNION ALL SELECT 'galaxy_blitz', awarded_ac, claimed_at FROM galaxy_challenge_claims
        UNION ALL SELECT 'turbo_rush', awarded_ac, claimed_at FROM turbo_challenge_claims
        UNION ALL SELECT game, awarded_ac, claimed_at FROM game_challenge_claims
    )
    SELECT game, SUM(awarded_ac) AS earned FROM awards
    WHERE awarded_at >= COALESCE(%s::timestamptz, '-infinity'::timestamptz) AND awarded_at < %s
    GROUP BY game
"""


@router.get("/api/dev/games/stats")
def dev_game_stats(
    response: Response,
    period: Period = "7d",
    authorization: str | None = Header(default=None),
) -> dict:
    require_developer(authorization)
    response.headers["Cache-Control"] = "private, no-store"
    with get_connection() as connection:
        coverage = connection.execute("SELECT tracked_since, NOW() AS until FROM game_metrics_coverage").fetchone()
        until = coverage["until"]
        since = until - timedelta(hours=PERIOD_HOURS[period]) if period in PERIOD_HOURS else None
        activity = {row["game"]: row for row in connection.execute(_ACTIVITY, (since, until)).fetchall()}
        credits = {row["game"]: row["earned"] for row in connection.execute(_CREDITS, (since, until)).fetchall()}
        active: dict[str, set[str]] = {}
        for row in connection.execute("""
            SELECT presence.game_slug,
                   COALESCE('user:' || presence.user_id, 'wallet:' || segment.wallet_id, 'tab:' || presence.session_id) AS player
            FROM active_player_sessions AS presence
            LEFT JOIN game_play_segments AS segment
                ON segment.tab_id = presence.session_id::uuid AND segment.is_open
            JOIN game_control AS control ON control.game = CASE presence.game_slug
                WHEN 'cricket_smash' THEN 'cricket' WHEN 'penalty_kings' THEN 'penalty' ELSE presence.game_slug END
            WHERE presence.activity_state = 'playing' AND control.status <> 'suspended'
              AND presence.last_seen_at >= %s
        """, (until - timedelta(seconds=ACTIVE_WINDOW_SECONDS),)).fetchall():
            game = _game_key(row["game_slug"])
            if game:
                active.setdefault(game, set()).add(row["player"])

    games = []
    for game, slug in GAME_SLUGS.items():
        recorded = activity.get(game, {})
        longest = recorded.get("longest_session_seconds")
        games.append({
            "slug": slug,
            "active_players": len(active.get(game, ())),
            "play_seconds": float(recorded.get("play_seconds", 0)),
            "unique_players": recorded.get("unique_players", 0),
            "longest_session_seconds": float(longest) if longest is not None else None,
            "median_session_seconds": recorded.get("median_session_seconds"),
            "sessions": recorded.get("sessions", 0),
            "returning_players": recorded.get("returning_players", 0),
            "ac_earned": credits.get(game, 0),
            "ac_spent": None,
        })
    return {"period": period, "tracked_since": coverage["tracked_since"], "games": games}
