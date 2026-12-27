"""Developer > AC Economy: how Arena Currency is earned (supply) and spent (demand).

Everything is read from the claim tables, the boost spend ledger, observed play
intervals and current wallet balances. Days are Pacific, like daily challenges.
"""
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from statistics import median
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Header, Response

from app.auth import require_developer
from app.boost_prices import effective_prices
from app.boosts import BOOST_NAMES, CATALOG, default_prices
from app.db import get_connection
from app.game_challenges import GAME_CHALLENGES
from app.game_metrics import Period
from app.garage import SPEND_REASON
from app.wallet import (
    BADGES,
    BULLSEYE_CHALLENGES,
    CHALLENGE_TIME_ZONE,
    DAILY_CHALLENGES,
    EXTRA_DAILY_CHALLENGES,
    GALAXY_CHALLENGES,
    TURBO_CHALLENGES,
)

router = APIRouter()

ZONE = ZoneInfo(CHALLENGE_TIME_ZONE)
PERIOD_DAYS = {"7d": 7, "30d": 30}
# "All" switches from daily to weekly points past this many days.
MAX_DAILY_POINTS = 90
# Boost and leaderboard names differ for two games. Responses use the boost catalog's.
BOOST_KEYS = {"cricket": "cricket_smash", "penalty": "penalty_kings"}
GAMES = tuple(CATALOG)

WALLET_BUCKETS = (("0-49", 0, 49), ("50-199", 50, 199), ("200-499", 200, 499), ("500+", 500, None))

# A game mints AC unusually fast above this multiple of the catalog median.
HIGH_FAUCET_RATIO = 1.35
# Less play than this is too little to judge how fast a game pays out.
MIN_FAUCET_SECONDS = 600
MIN_RATE_SECONDS = 60
MIN_CHANCES = 5
MIN_RUNS = 10


def _game_key(game: str) -> str:
    return BOOST_KEYS.get(game, game)


def challenge_catalog() -> list[dict[str, Any]]:
    """Every way to earn AC: the source table, the game it is played in and the reward."""
    rows: list[dict[str, Any]] = []

    def add(source: str, game: str | None, kind: str, items: Iterable[dict[str, Any]]) -> None:
        for item in items:
            rows.append({"source": source, "id": item["id"], "title": item["name"], "game": game,
                         "type": kind, "reward_ac": int(item["reward_ac"])})

    # Arena daily and extra challenges count Fast Hoops shots.
    add("daily", "basketball", "daily", DAILY_CHALLENGES)
    add("extra", "basketball", "extra", EXTRA_DAILY_CHALLENGES)
    add("bullseye", "bullseye", "daily", BULLSEYE_CHALLENGES)
    add("galaxy", "galaxy_blitz", "daily", GALAXY_CHALLENGES)
    add("turbo", "turbo_rush", "daily", TURBO_CHALLENGES)
    for game, items in GAME_CHALLENGES.items():
        add("game", _game_key(game), "daily", items)
    for badge in BADGES:
        game = None if badge["id"] == "arena_voice" else "basketball"
        add("badge", game, "badge", [badge])
    return rows


# Each claim table as (wallet, challenge day, earned at, AC, source, game, id).
CLAIMS_SQL = """
    SELECT wallet_id, day, claimed_at AS at, awarded_ac AS ac, 'daily' AS source, 'basketball' AS game, challenge_id AS id
    FROM daily_challenge_progress WHERE claimed AND claimed_at IS NOT NULL
    UNION ALL
    SELECT wallet_id, day, claimed_at, awarded_ac, 'extra', 'basketball', challenge_id FROM daily_extra_challenge_claims
    UNION ALL
    SELECT wallet_id, day, claimed_at, awarded_ac, 'bullseye', 'bullseye', challenge_id FROM bullseye_challenge_claims
    UNION ALL
    SELECT wallet_id, day, claimed_at, awarded_ac, 'galaxy', 'galaxy_blitz', challenge_id FROM galaxy_challenge_claims
    UNION ALL
    SELECT wallet_id, day, claimed_at, awarded_ac, 'turbo', 'turbo_rush', challenge_id FROM turbo_challenge_claims
    UNION ALL
    SELECT wallet_id, day, claimed_at, awarded_ac, 'game', game, challenge_id FROM game_challenge_claims
    UNION ALL
    SELECT wallet_id, NULL::date, earned_at, awarded_ac, 'badge',
           CASE WHEN badge_id = 'arena_voice' THEN NULL ELSE 'basketball' END, badge_id
    FROM wallet_badges
"""


def _local_midnight(day: date) -> datetime:
    return datetime.combine(day, time(), ZONE)


def window_for(period: str, now: datetime, earliest: datetime | None) -> dict[str, Any]:
    """The window, its like-for-like prior window and the trend bucket size."""
    local = now.astimezone(ZONE)
    if period == "24h":
        # Hours are stepped in UTC so a daylight-saving change cannot skip or repeat one.
        start = now.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0) - timedelta(hours=23)
        return {"start": start, "bucket": "hour", "days": 1,
                "prior": (start - timedelta(hours=24), now - timedelta(hours=24))}
    if period in PERIOD_DAYS:
        days = PERIOD_DAYS[period]
        first = local.date() - timedelta(days=days - 1)
        start = _local_midnight(first)
        prior_start = _local_midnight(first - timedelta(days=days))
        return {"start": start, "bucket": "day", "days": days, "prior": (prior_start, prior_start + (now - start))}
    first = (earliest or now).astimezone(ZONE).date()
    days = (local.date() - first).days + 1
    return {"start": _local_midnight(first), "bucket": "day" if days <= MAX_DAILY_POINTS else "week",
            "days": days, "prior": None}


def bucket_key(at: datetime, bucket: str) -> str:
    if bucket == "hour":
        return at.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0).astimezone(ZONE).isoformat()
    day = at.astimezone(ZONE).date()
    if bucket == "week":
        day -= timedelta(days=day.weekday())
    return day.isoformat()


def bucket_keys(window: dict[str, Any], now: datetime) -> list[str]:
    bucket, start = window["bucket"], window["start"]
    if bucket == "hour":
        return [bucket_key(start + timedelta(hours=hour), bucket) for hour in range(24)]
    day, last = start.astimezone(ZONE).date(), now.astimezone(ZONE).date()
    if bucket == "week":
        day -= timedelta(days=day.weekday())
    keys = []
    while day <= last:
        keys.append(day.isoformat())
        day += timedelta(days=7 if bucket == "week" else 1)
    return keys


def percentile(values: list[int], fraction: float) -> float | None:
    """Linear interpolation between closest ranks, like PERCENTILE_CONT."""
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def ratio(part: float, whole: float, scale: float = 1, digits: int = 3) -> float | None:
    return round(part * scale / whole, digits) if whole else None


def change_pct(current: int, prior: int) -> float | None:
    return ratio(current - prior, prior, 100, 1)


def challenge_signal(kind: str, chances: int, claim_rate: float | None, avg_mins: float | None) -> str:
    if chances < MIN_CHANCES or claim_rate is None:
        return "low_data"
    if claim_rate >= 70 and (kind == "badge" or avg_mins is None or avg_mins <= 5):
        return "too_easy"
    if claim_rate < 10 or (avg_mins is not None and avg_mins >= 20):
        return "hard"
    return "healthy"


def boost_signal(runs: int, uses: int, taps: int, adoption: float | None,
                 afford_pct: float | None, balances_rising: bool) -> str:
    if adoption is None or (runs < MIN_RUNS and uses + taps < MIN_CHANCES):
        return "low_data"
    if adoption >= 25 and balances_rising:
        return "raise_cost"
    if adoption < 10:
        # Many refused taps, or most players cannot pay: price is in the way.
        if (taps >= MIN_CHANCES and taps >= uses) or (afford_pct is not None and afford_pct < 50):
            return "lower_cost"
        return "review_value"
    return "healthy"


def merged(intervals: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    """Two tabs playing at once count once."""
    out: list[tuple[datetime, datetime]] = []
    for start, end in sorted(intervals):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


def seconds_between(intervals: list[tuple[datetime, datetime]], since: datetime, until: datetime) -> float:
    return sum(max(0.0, (min(end, until) - max(start, since)).total_seconds()) for start, end in intervals)


def _window_sum(connection: Any, sql: str, window: tuple[datetime, datetime]) -> int:
    return int(connection.execute(sql, window).fetchone()["total"])


def build_report(connection: Any, period: str, now: datetime) -> dict[str, Any]:
    earliest = connection.execute(f"""
        SELECT LEAST(
            (SELECT MIN(at) FROM ({CLAIMS_SQL}) AS claims),
            (SELECT MIN(created_at) FROM boost_spends),
            (SELECT MIN(created_at) FROM boost_low_ac_taps),
            (SELECT MIN(started_at) FROM game_play_segments)
        ) AS earliest
    """).fetchone()["earliest"]
    window = window_for(period, now, earliest)
    start = window["start"]
    keys = bucket_keys(window, now)

    claims = connection.execute(
        f"SELECT * FROM ({CLAIMS_SQL}) AS claims WHERE at >= %s AND at <= %s", (start, now)
    ).fetchall()
    spends = connection.execute(
        "SELECT wallet_id, game, boost, reason, cost_ac, created_at AS at FROM boost_spends "
        "WHERE created_at >= %s AND created_at <= %s", (start, now)
    ).fetchall()
    taps = connection.execute(
        "SELECT wallet_id, game, boost, created_at AS at FROM boost_low_ac_taps "
        "WHERE created_at >= %s AND created_at <= %s", (start, now)
    ).fetchall()
    # A day of slack keeps the minutes played before a claim near the window's start.
    segments = connection.execute(
        "SELECT wallet_id, game, run_id, mode, started_at, observed_until FROM game_play_segments "
        "WHERE observed_until >= %s AND started_at <= %s", (start - timedelta(days=1), now)
    ).fetchall()

    minted = sum(int(row["ac"]) for row in claims)
    spent = sum(int(row["cost_ac"]) for row in spends)

    # Play: merged intervals per wallet and game, player-days and solo runs.
    raw: dict[tuple[int, str], list[tuple[datetime, datetime]]] = defaultdict(list)
    solo_runs: dict[str, set[tuple[int, Any]]] = defaultdict(set)
    player_days: dict[str, set[tuple[int, date]]] = defaultdict(set)
    for row in segments:
        wallet, game = int(row["wallet_id"]), _game_key(row["game"])
        raw[(wallet, game)].append((row["started_at"], row["observed_until"]))
        if row["observed_until"] >= start:
            player_days[game].add((wallet, max(row["started_at"], start).astimezone(ZONE).date()))
            if row["mode"] in (None, "solo"):
                solo_runs[game].add((wallet, row["run_id"]))
    play = {key: merged(value) for key, value in raw.items()}
    wallet_seconds: dict[int, float] = defaultdict(float)
    game_seconds: dict[str, float] = defaultdict(float)
    for (wallet, game), intervals in play.items():
        seconds = seconds_between(intervals, start, now)
        wallet_seconds[wallet] += seconds
        game_seconds[game] += seconds

    active = {int(row["wallet_id"]) for row in [*claims, *spends, *taps]}
    active |= {wallet for days in player_days.values() for wallet, _ in days}
    balances = [int(row["balance"]) for row in connection.execute(
        "SELECT balance FROM wallets WHERE id = ANY(%s)", (list(active),)
    ).fetchall()]

    defaults = default_prices()
    prices = effective_prices(connection, defaults)
    suspended = {_game_key(row["game"]) for row in connection.execute(
        "SELECT game FROM game_control WHERE status = 'suspended'"
    ).fetchall()}
    on_sale = [key for key in prices if key[0] not in suspended] or list(prices)
    cheapest = min(on_sale, key=lambda key: prices[key])

    def afford_pct(cost: int) -> float | None:
        return ratio(sum(1 for balance in balances if balance >= cost), len(balances), 100, 1)

    wallet_minted: dict[int, int] = defaultdict(int)
    for row in claims:
        wallet_minted[int(row["wallet_id"])] += int(row["ac"])
    rates = [wallet_minted.get(wallet, 0) * 600 / seconds
             for wallet, seconds in wallet_seconds.items() if seconds >= MIN_RATE_SECONDS]
    active_days = {pair for days in player_days.values() for pair in days}
    active_days |= {(int(row["wallet_id"]), row["at"].astimezone(ZONE).date()) for row in [*claims, *spends]}

    prior = None
    if window["prior"]:
        since, until = window["prior"]
        prior = {
            "minted": _window_sum(connection, f"SELECT COALESCE(SUM(ac), 0) AS total FROM ({CLAIMS_SQL}) AS claims "
                                              "WHERE at >= %s AND at < %s", (since, until)),
            "spent": _window_sum(connection, "SELECT COALESCE(SUM(cost_ac), 0) AS total FROM boost_spends "
                                             "WHERE created_at >= %s AND created_at < %s", (since, until)),
        }

    # Trend
    points = {key: {"date": key, "minted": 0, "spent": 0} for key in keys}
    for rows, field, amount in ((claims, "minted", "ac"), (spends, "spent", "cost_ac")):
        for row in rows:
            key = bucket_key(row["at"], window["bucket"])
            if key in points:
                points[key][field] += int(row[amount])
    price_changes = []
    for row in connection.execute(
        "SELECT changed_at, changes FROM boost_cost_changes WHERE changed_at >= %s AND changed_at <= %s "
        "ORDER BY changed_at, id", (start, now)
    ).fetchall():
        changes = [{**change, "label": BOOST_NAMES.get((change["game"], change["boost"]), change["boost"])}
                   for change in row["changes"]]
        price_changes.append({
            "changed_at": row["changed_at"].astimezone(ZONE).isoformat(),
            "date": bucket_key(row["changed_at"], window["bucket"]),
            "changes": changes,
        })

    # Supply by source
    groups = {"daily_challenges": [0, 0], "extra_challenges": [0, 0], "badges": [0, 0]}
    for row in claims:
        name = "extra_challenges" if row["source"] == "extra" else "badges" if row["source"] == "badge" else "daily_challenges"
        groups[name][0] += int(row["ac"])
        groups[name][1] += 1
    by_source = {name: {"ac": ac, "pct": ratio(ac, minted, 100, 1) or 0, "claims": count}
                 for name, (ac, count) in groups.items()}

    # Supply by game
    game_ac: dict[str, int] = defaultdict(int)
    for row in claims:
        if row["game"]:
            game_ac[_game_key(row["game"])] += int(row["ac"])
    per_game_rate = {game: (game_ac[game] * 600 / game_seconds[game]
                            if game_seconds.get(game, 0) >= MIN_RATE_SECONDS else None) for game in GAMES}
    judged = [per_game_rate[game] for game in GAMES
              if per_game_rate[game] is not None and game_seconds[game] >= MIN_FAUCET_SECONDS]
    typical = median(judged) if judged else None
    by_game = [{
        "game": game,
        "ac_earned": game_ac.get(game, 0),
        "play_seconds": int(game_seconds.get(game, 0)),
        "ac_per_10m": None if per_game_rate[game] is None else round(per_game_rate[game], 1),
        "high_faucet": bool(typical and game_seconds.get(game, 0) >= MIN_FAUCET_SECONDS
                            and per_game_rate[game] > typical * HIGH_FAUCET_RATIO),
    } for game in GAMES]
    by_game.sort(key=lambda item: (-(item["ac_per_10m"] or 0), -item["ac_earned"], item["game"]))

    # Stored supply
    held_total = sum(balances)
    buckets = []
    for label, low, high in WALLET_BUCKETS:
        held = [balance for balance in balances if balance >= low and (high is None or balance <= high)]
        buckets.append({
            "bucket": label, "min": low, "max": high,
            "players": len(held), "pct_players": ratio(len(held), len(balances), 100, 1) or 0,
            "ac_held": sum(held), "pct_ac_held": ratio(sum(held), held_total, 100, 1) or 0,
        })

    # Challenges and badges. A "chance" is one player on one day the challenge was on offer.
    offered: dict[tuple[str, str], set[tuple[int, date]]] = defaultdict(set)
    since_day = start.astimezone(ZONE).date()
    for source, sql in (
        ("daily", "SELECT wallet_id, day, challenge_id FROM daily_challenge_progress "
                  "WHERE day >= %s AND shots_taken > 0"),
        ("extra", "SELECT s.wallet_id, s.day, s.challenge_id FROM daily_extra_challenge_sets s "
                  "JOIN daily_challenge_progress p ON p.wallet_id = s.wallet_id AND p.day = s.day "
                  "WHERE s.day >= %s AND p.shots_taken > 0"),
    ):
        for row in connection.execute(sql, (since_day,)).fetchall():
            offered[(source, row["challenge_id"])].add((int(row["wallet_id"]), row["day"]))
    claimed: dict[tuple[str, str], list[Any]] = defaultdict(list)
    for row in claims:
        claimed[(row["source"], row["id"])].append(row)
    holders: dict[str, set[int]] = defaultdict(set)
    for row in connection.execute(
        "SELECT badge_id, wallet_id FROM wallet_badges WHERE wallet_id = ANY(%s)", (list(active),)
    ).fetchall():
        holders[row["badge_id"]].add(int(row["wallet_id"]))

    per_challenge = []
    for item in challenge_catalog():
        key = (item["source"], item["id"])
        won = claimed.get(key, [])
        minutes = []
        if item["type"] == "badge":
            eligible = active if item["game"] is None else (
                {wallet for wallet, _ in player_days.get(item["game"], ())} | {int(row["wallet_id"]) for row in won})
            chances = len(eligible)
            claim_rate = ratio(len(holders[item["id"]] & eligible), chances, 100, 1)
        else:
            pairs = {(int(row["wallet_id"]), row["day"]) for row in won}
            base = offered.get(key, set()) if item["source"] in ("daily", "extra") else player_days.get(item["game"], set())
            eligible_pairs = base | pairs
            chances = len(eligible_pairs)
            claim_rate = ratio(len(pairs), chances, 100, 1)
            for row in won:
                seconds = seconds_between(
                    play.get((int(row["wallet_id"]), item["game"]), []), _local_midnight(row["day"]), row["at"])
                if seconds > 0:
                    minutes.append(seconds / 60)
        avg_mins = round(sum(minutes) / len(minutes), 1) if minutes else None
        per_challenge.append({
            "id": item["id"], "title": item["title"], "game": item["game"], "type": item["type"],
            "reward_ac": item["reward_ac"], "claims": len(won), "ac_minted": sum(int(row["ac"]) for row in won),
            "claim_rate_pct": claim_rate, "avg_mins_to_earn": avg_mins,
            "signal": challenge_signal(item["type"], chances, claim_rate, avg_mins),
        })
    per_challenge.sort(key=lambda item: (-item["ac_minted"], -item["claims"], item["title"]))

    # Demand per boost
    total_seconds = sum(game_seconds.get(game, 0) for game in GAMES)
    overall_per_minute = sum(game_ac.values()) * 60 / total_seconds if total_seconds >= MIN_RATE_SECONDS else 0
    used: dict[tuple[str, str], list[int]] = defaultdict(list)
    for row in spends:
        used[(row["game"], row["boost"])].append(int(row["cost_ac"]))
    refused: dict[tuple[str, str], int] = defaultdict(int)
    for row in taps:
        refused[(row["game"], row["boost"])] += 1
    per_boost = []
    for game, boost in defaults:
        cost = prices[(game, boost)]
        uses = len(used.get((game, boost), []))
        runs = len(solo_runs.get(game, ()))
        adoption = None if not runs else round(min(100.0, uses * 100 / runs), 1)
        per_minute = (per_game_rate[game] or 0) / 10 or overall_per_minute
        per_boost.append({
            "game": game, "boost": boost, "label": BOOST_NAMES[(game, boost)], "cost_ac": cost,
            "uses": uses, "ac_burned": sum(used.get((game, boost), [])), "runs": runs, "adoption_pct": adoption,
            "mins_to_afford": round(cost / per_minute, 1) if per_minute else None,
            "low_ac_taps": refused.get((game, boost), 0),
            "signal": boost_signal(runs, uses, refused.get((game, boost), 0), adoption, afford_pct(cost), minted > spent),
        })
    per_boost.sort(key=lambda item: (-item["ac_burned"], -item["uses"], -item["low_ac_taps"]))

    median_balance = percentile(balances, 0.5)
    p90_balance = percentile(balances, 0.9)
    return {
        "period": period,
        "generated_at": now.astimezone(ZONE).isoformat(),
        "window": {"start": start.astimezone(ZONE).isoformat(), "end": now.astimezone(ZONE).isoformat(),
                   "bucket": window["bucket"], "days": window["days"]},
        "kpis": {
            "ac_minted": minted,
            "ac_spent": spent,
            "net_flow": minted - spent,
            "sink_ratio": ratio(spent, minted),
            "minted_delta_pct": change_pct(minted, prior["minted"]) if prior else None,
            "spent_delta_pct": change_pct(spent, prior["spent"]) if prior else None,
            "boost_purchases": sum(1 for row in spends if row["reason"] != SPEND_REASON),
            "earning_ease": {
                "ac_per_10m_median": round(median(rates), 1) if rates else None,
                "ac_per_active_player_day": ratio(minted, len(active_days), 1, 1),
            },
            "wallet_liquidity": {
                "median_balance": None if median_balance is None else round(median_balance),
                "p90_balance": None if p90_balance is None else round(p90_balance),
                "active_wallets": len(balances),
                "pct_can_afford_boost": afford_pct(prices[cheapest]),
                "cheapest_boost": {"game": cheapest[0], "boost": cheapest[1], "label": BOOST_NAMES[cheapest],
                                   "cost_ac": prices[cheapest]},
            },
        },
        "trend": list(points.values()),
        "price_changes": price_changes,
        "supply": {"by_source": by_source, "by_game": by_game, "wallet_buckets": buckets,
                   "per_challenge": per_challenge},
        "demand": {"per_boost": per_boost},
    }


@router.get("/api/dev/ac-economy")
def ac_economy(response: Response, period: Period = "7d",
               authorization: str | None = Header(default=None)) -> dict[str, Any]:
    require_developer(authorization)
    response.headers["Cache-Control"] = "private, no-store"
    with get_connection() as connection:
        # One snapshot, so the totals and their breakdowns agree.
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        now = connection.execute("SELECT NOW() AS now").fetchone()["now"]
        report = build_report(connection, period, now)
        connection.commit()
    return report

