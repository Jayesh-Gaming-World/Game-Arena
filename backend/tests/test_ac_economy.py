"""Developer > AC Economy: supply, demand, wallet buckets, price-change log and refused boost taps."""
import re
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import ac_economy, auth
from app.ac_economy import boost_signal, challenge_catalog, challenge_signal, percentile, window_for
from app.boosts import BOOST_NAMES, CATALOG, LOW_AC_TAPS_PER_MINUTE
from app.db import get_connection, init_db
from app.main import app

DEV_EMAIL = "ac-economy@example.com"
REPORT = "/api/dev/ac-economy"
TAP = "/api/wallet/boosts/low-ac-tap"


def _clear():
    with get_connection() as connection:
        connection.execute("""
            TRUNCATE game_play_segments, boost_spends, boost_low_ac_taps, boost_cost_changes,
                     boost_price_overrides, boost_price_saves, wallets, users RESTART IDENTITY CASCADE
        """)
        connection.execute("UPDATE game_control SET status = 'active'")


@pytest.fixture
def client(disposable_database, monkeypatch):
    monkeypatch.setenv("DEV_MODE_EMAILS", DEV_EMAIL)
    monkeypatch.setattr(auth, "google_client_id", lambda: "google-test-id")
    init_db()
    _clear()
    with TestClient(app) as test_client:
        yield test_client
    _clear()


def _login(client, monkeypatch, email=DEV_EMAIL):
    identity = {"provider_user_id": str(uuid4()), "display_name": "Tester", "email": email, "email_verified": True}
    monkeypatch.setattr(auth, "verify_google", lambda _token: identity)
    reply = client.post("/api/auth/login", json={"provider": "google", "id_token": "token"})
    assert reply.status_code == 200, reply.text
    return {"Authorization": "Bearer " + reply.json()["token"]}


def _report(client, headers, period="7d"):
    reply = client.get(REPORT, params={"period": period}, headers=headers)
    assert reply.status_code == 200, reply.text
    assert reply.headers["Cache-Control"] == "private, no-store"
    return reply.json()


def _wallet(connection, balance, guest=None):
    return connection.execute(
        "INSERT INTO wallets (guest_id, balance) VALUES (%s, %s) RETURNING id",
        (guest or "guest-" + uuid4().hex[:12], balance),
    ).fetchone()["id"]


def _play(connection, wallet, game, minutes, ended_ago=timedelta(seconds=1), mode="solo"):
    connection.execute("""
        INSERT INTO game_play_segments (tab_id, run_id, wallet_id, game, started_at, observed_until, is_open, mode)
        VALUES (%s, %s, %s, %s, NOW() - %s - make_interval(mins => %s), NOW() - %s, FALSE, %s)
    """, (uuid4(), uuid4(), wallet, game, ended_ago, minutes, ended_ago, mode))


def _spend(connection, wallet, game, boost, cost, ago=timedelta(seconds=1)):
    connection.execute("""
        INSERT INTO boost_spends (wallet_id, idempotency_key, run_id, game, boost, reason, cost_ac, created_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s, NOW() - %s)
    """, (wallet, uuid4().hex, uuid4().hex, game, boost, "boost_" + boost, cost, ago))


def _taps():
    with get_connection() as connection:
        return connection.execute("SELECT * FROM boost_low_ac_taps ORDER BY id").fetchall()


def test_only_developers_can_read_the_report(client, monkeypatch):
    assert client.get(REPORT).status_code == 401
    player = _login(client, monkeypatch, email="someone-else@example.com")
    assert client.get(REPORT, headers=player).status_code == 403
    developer = _login(client, monkeypatch)
    assert client.get(REPORT, params={"period": "90d"}, headers=developer).status_code == 422


@pytest.mark.parametrize("period,points", [("24h", 24), ("7d", 7), ("30d", 30), ("all", 1)])
def test_empty_economy_has_no_divisions_by_zero(client, monkeypatch, period, points):
    report = _report(client, _login(client, monkeypatch), period)
    kpis = report["kpis"]
    assert (kpis["ac_minted"], kpis["ac_spent"], kpis["net_flow"], kpis["boost_purchases"]) == (0, 0, 0, 0)
    assert kpis["sink_ratio"] is None and kpis["minted_delta_pct"] is None and kpis["spent_delta_pct"] is None
    assert kpis["earning_ease"] == {"ac_per_10m_median": None, "ac_per_active_player_day": None}
    liquidity = kpis["wallet_liquidity"]
    assert liquidity["active_wallets"] == 0 and liquidity["median_balance"] is None
    assert liquidity["pct_can_afford_boost"] is None and liquidity["cheapest_boost"]["cost_ac"] == 1
    assert len(report["trend"]) == points and not any(p["minted"] or p["spent"] for p in report["trend"])
    assert report["price_changes"] == []
    assert [bucket["players"] for bucket in report["supply"]["wallet_buckets"]] == [0, 0, 0, 0]
    assert len(report["supply"]["by_game"]) == len(CATALOG)
    assert len(report["supply"]["per_challenge"]) == len(challenge_catalog())
    assert {row["signal"] for row in report["supply"]["per_challenge"]} == {"low_data"}
    assert len(report["demand"]["per_boost"]) == sum(len(boosts) for boosts in CATALOG.values())
    assert {row["signal"] for row in report["demand"]["per_boost"]} == {"low_data"}


def _seed_economy():
    with get_connection() as connection:
        wallets = [_wallet(connection, balance) for balance in (10, 60, 250, 900, 20)]
        a, b, c, d, idle = wallets
        for wallet in (a, b, c, d):
            _play(connection, wallet, "turbo_rush", 10)
        for index in range(12):
            _play(connection, (a, b, c, d)[index % 4], "turbo_rush", 1, ended_ago=timedelta(seconds=index + 1))
        _play(connection, a, "turbo_rush", 3, mode="1v1", ended_ago=timedelta(minutes=30))
        _play(connection, a, "basketball", 30, ended_ago=timedelta(minutes=45))
        _play(connection, b, "bullseye", 30, ended_ago=timedelta(minutes=45))
        _play(connection, c, "pool_masters", 30, ended_ago=timedelta(minutes=45))
        today = "(NOW() AT TIME ZONE 'America/Los_Angeles')::date"
        connection.execute(f"""
            INSERT INTO daily_challenge_progress (wallet_id, day, challenge_id, shots_taken, claimed, awarded_ac, claimed_at)
            VALUES (%s, {today}, 'shoot_20', 20, TRUE, 20, NOW())
        """, (a,))
        connection.execute(f"""
            INSERT INTO daily_extra_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
            VALUES (%s, {today}, 'shoot_10', 10)
        """, (a,))
        for wallet in (a, b, c, d):
            connection.execute(f"""
                INSERT INTO turbo_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
                VALUES (%s, {today}, 'turbo_score_5000', 15), (%s, {today}, 'turbo_near_15', 15),
                       (%s, {today}, 'turbo_game_1', 10), (%s, {today}, 'turbo_distance_5000', 10)
            """, (wallet,) * 4)
        connection.execute(f"""
            INSERT INTO bullseye_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
            VALUES (%s, {today}, 'bullseye_throw_10', 10)
        """, (b,))
        connection.execute(f"""
            INSERT INTO galaxy_challenge_claims (wallet_id, day, challenge_id, awarded_ac)
            VALUES (%s, {today}, 'galaxy_game_1', 10)
        """, (b,))
        connection.execute(f"""
            INSERT INTO game_challenge_claims (wallet_id, game, day, challenge_id, awarded_ac)
            VALUES (%s, 'pool_masters', {today}, 'pool_masters_rounds_1', 5)
        """, (c,))
        connection.execute(
            "INSERT INTO wallet_badges (wallet_id, badge_id, awarded_ac) VALUES (%s, 'hot_hand', 25)", (a,))
        # Eight days old: the prior 7-day window.
        connection.execute("""
            INSERT INTO wallet_badges (wallet_id, badge_id, awarded_ac, earned_at)
            VALUES (%s, 'first_play', 10, NOW() - INTERVAL '8 days')
        """, (idle,))
        for wallet in (a, b, c, d, a):
            _spend(connection, wallet, "turbo_rush", "extra_life", 40)
        _spend(connection, idle, "turbo_rush", "extra_life", 50, ago=timedelta(days=8))
        for wallet in (a, b, c, d, a, b):
            connection.execute("""
                INSERT INTO boost_low_ac_taps (wallet_id, game, boost, cost_ac, balance)
                VALUES (%s, 'pool_masters', 'retry_shot', 35, 0)
            """, (wallet,))
    return wallets


def test_seeded_supply_demand_buckets_challenges_and_boosts(client, monkeypatch):
    developer = _login(client, monkeypatch)
    _seed_economy()
    report = _report(client, developer)
    kpis = report["kpis"]
    # 20 daily + 10 extra + 4 x 50 turbo + 10 bullseye + 10 galaxy + 5 pool + 25 badge
    assert kpis["ac_minted"] == 280
    assert (kpis["ac_spent"], kpis["boost_purchases"], kpis["net_flow"]) == (200, 5, 80)
    assert kpis["sink_ratio"] == round(200 / 280, 3)
    assert kpis["minted_delta_pct"] == 2700.0 and kpis["spent_delta_pct"] == 300.0
    assert kpis["earning_ease"]["ac_per_10m_median"] > 0
    assert kpis["earning_ease"]["ac_per_active_player_day"] > 0
    liquidity = kpis["wallet_liquidity"]
    assert liquidity["active_wallets"] == 4
    assert (liquidity["median_balance"], liquidity["p90_balance"]) == (155, 705)
    # Every boost costs 1 AC by default, so all four active wallets can afford one.
    assert liquidity["pct_can_afford_boost"] == 100.0
    assert sum(point["minted"] for point in report["trend"]) == 280
    assert sum(point["spent"] for point in report["trend"]) == 200

    supply = report["supply"]
    assert supply["by_source"]["daily_challenges"] == {"ac": 245, "pct": 87.5, "claims": 20}
    assert supply["by_source"]["extra_challenges"] == {"ac": 10, "pct": 3.6, "claims": 1}
    assert supply["by_source"]["badges"] == {"ac": 25, "pct": 8.9, "claims": 1}
    games = {row["game"]: row for row in supply["by_game"]}
    assert games["turbo_rush"]["ac_earned"] == 200 and games["basketball"]["ac_earned"] == 55
    assert games["pool_masters"]["ac_earned"] == 5 and games["galaxy_blitz"]["ac_earned"] == 10
    assert games["turbo_rush"]["high_faucet"] is True
    assert games["pool_masters"]["high_faucet"] is False and games["spin_clash"]["ac_per_10m"] is None
    assert [(row["players"], row["ac_held"]) for row in supply["wallet_buckets"]] == [(1, 10), (1, 60), (1, 250), (1, 900)]
    assert sum(row["pct_players"] for row in supply["wallet_buckets"]) == 100

    rows = {(row["game"], row["id"]): row for row in supply["per_challenge"]}
    score = rows[("turbo_rush", "turbo_score_5000")]
    assert score["title"] == "Speed Demon" and score["type"] == "daily" and score["reward_ac"] == 15
    assert (score["claims"], score["ac_minted"]) == (4, 60)
    assert rows[("basketball", "shoot_10")]["type"] == "extra"
    assert rows[("pool_masters", "pool_masters_rounds_1")]["title"] == "Opening act"
    hot = rows[("basketball", "hot_hand")]
    assert hot["type"] == "badge" and hot["avg_mins_to_earn"] is None and hot["claims"] == 1
    assert rows[(None, "arena_voice")]["claims"] == 0

    boosts = {(row["game"], row["boost"]): row for row in report["demand"]["per_boost"]}
    life = boosts[("turbo_rush", "extra_life")]
    assert (life["uses"], life["ac_burned"], life["label"], life["cost_ac"]) == (5, 200, "Extra Life", 1)
    # 16 solo runs; the 1v1 run is not a chance to buy a boost.
    assert life["runs"] == 16 and life["adoption_pct"] == 31.2 and life["signal"] == "raise_cost"
    assert life["mins_to_afford"] > 0
    pool = boosts[("pool_masters", "retry_shot")]
    assert pool["low_ac_taps"] == 6 and pool["signal"] == "lower_cost"
    assert report["demand"]["per_boost"][0] is not None and report["demand"]["per_boost"][0]["boost"] == "extra_life"

    day = _report(client, developer, "24h")
    assert day["window"]["bucket"] == "hour" and day["kpis"]["ac_spent"] == 200
    everything = _report(client, developer, "all")
    assert everything["kpis"]["ac_minted"] == 290 and everything["kpis"]["ac_spent"] == 250
    assert everything["kpis"]["minted_delta_pct"] is None
    assert sum(point["minted"] for point in everything["trend"]) == 290


def test_a_saved_price_that_changes_is_logged_once(client, monkeypatch):
    developer = _login(client, monkeypatch)

    def save(cost, game="turbo_rush", boost="extra_life"):
        reply = client.put("/api/dev/boosts", headers=developer,
                           json={"changes": [{"game": game, "boost": boost, "cost": cost}]})
        assert reply.status_code == 200, reply.text

    def logged():
        with get_connection() as connection:
            return connection.execute("SELECT changed_by, changes FROM boost_cost_changes ORDER BY id").fetchall()

    save(1)  # the default: nothing changed
    save(None)
    assert logged() == []
    save(40)  # the price before the 1 AC reset
    save(45)
    save(45)  # same price again
    save(None)
    rows = logged()
    assert [row["changes"] for row in rows] == [
        [{"game": "turbo_rush", "boost": "extra_life", "old_cost": 1, "new_cost": 40}],
        [{"game": "turbo_rush", "boost": "extra_life", "old_cost": 40, "new_cost": 45}],
        [{"game": "turbo_rush", "boost": "extra_life", "old_cost": 45, "new_cost": 1}],
    ]
    assert all(row["changed_by"] for row in rows)
    assert client.put("/api/dev/boosts", headers=developer, json={
        "changes": [{"game": "turbo_rush", "boost": "aim_zoom", "cost": 45}]}).status_code == 400
    assert len(logged()) == 3
    markers = _report(client, developer)["price_changes"]
    assert len(markers) == 3 and markers[0]["changes"][0]["label"] == "Extra Life"
    assert markers[0]["date"] == _report(client, developer)["trend"][-1]["date"]


def test_low_ac_taps_are_recorded_only_when_the_wallet_is_short(client, monkeypatch):
    guest = {"X-Guest-Id": "guest-low-ac-1"}
    body = {"game": "turbo_rush", "boost": "extra_life"}
    assert client.post(TAP, json=body).status_code == 401
    assert client.post(TAP, json=body, headers={"X-Guest-Id": "x"}).status_code == 422
    assert client.post(TAP, json={"game": "turbo_rush", "boost": "aim_zoom"}, headers=guest).status_code == 400
    assert client.post(TAP, json={"game": "chess", "boost": "extra_life"}, headers=guest).status_code == 400
    assert client.post(TAP, json={**body, "cost": 1}, headers=guest).status_code == 422
    assert _taps() == []

    assert client.post(TAP, json=body, headers=guest).json() == {"recorded": True}
    # Tapping again straight away counts once.
    assert client.post(TAP, json=body, headers=guest).json() == {"recorded": False}
    [row] = _taps()
    assert (row["game"], row["boost"], row["cost_ac"], row["balance"]) == ("turbo_rush", "extra_life", 1, 0)

    with get_connection() as connection:
        connection.execute("UPDATE wallets SET balance = 500")
    assert client.post(TAP, json={"game": "bullseye", "boost": "aim_zoom"}, headers=guest).json() == {"recorded": False}
    assert len(_taps()) == 1

    developer = _login(client, monkeypatch)
    assert client.post(TAP, json=body, headers=developer).json() == {"recorded": True}
    export = client.get("/api/account/data", headers=developer)
    assert export.status_code == 200, export.text
    assert export.json()["wallet"]["boost_low_ac_taps"][0]["boost"] == "extra_life"


def test_low_ac_taps_are_rate_limited_per_wallet(client):
    guest = {"X-Guest-Id": "guest-low-ac-2"}
    for game, boosts in CATALOG.items():
        for boost in boosts:
            assert client.post(TAP, json={"game": game, "boost": boost}, headers=guest).status_code == 200
    boost_count = sum(len(boosts) for boosts in CATALOG.values())
    assert len(_taps()) == min(boost_count, LOW_AC_TAPS_PER_MINUTE)
    with get_connection() as connection:
        connection.execute("UPDATE boost_low_ac_taps SET created_at = NOW() - INTERVAL '30 seconds'")
        for _ in range(LOW_AC_TAPS_PER_MINUTE):
            connection.execute("""
                INSERT INTO boost_low_ac_taps (wallet_id, game, boost, cost_ac, balance)
                SELECT wallet_id, 'x', 'y', 1, 0 FROM boost_low_ac_taps LIMIT 1
            """)
        connection.execute("UPDATE boost_low_ac_taps SET created_at = NOW() - INTERVAL '2 minutes' WHERE game <> 'x'")
    before = len(_taps())
    assert client.post(TAP, json={"game": "turbo_rush", "boost": "extra_life"}, headers=guest).json() == {"recorded": False}
    assert len(_taps()) == before


def test_a_refused_purchase_is_one_tap_even_with_the_clients_report(client):
    guest = {"X-Guest-Id": "guest-low-ac-3"}
    spend = {"game": "turbo_rush", "boost": "extra_life", "run_id": "run-abcdefgh", "key": "key-abcdefgh"}
    assert client.post("/api/wallet/boosts/spend", json=spend, headers=guest).status_code == 402
    assert client.post(TAP, json={"game": "turbo_rush", "boost": "extra_life"}, headers=guest).json() == {"recorded": False}
    assert len(_taps()) == 1
    with get_connection() as connection:
        assert connection.execute("SELECT COUNT(*) AS n FROM boost_spends").fetchone()["n"] == 0


def test_guests_play_mode_is_kept_for_solo_run_counts(client):
    run = str(uuid4())
    reply = client.post("/api/presence/heartbeat", headers={"X-Guest-Id": "guest-mode-001"}, json={
        "session_id": str(uuid4()), "play_active": True, "play_session_id": run,
        "activity_state": "playing", "game_slug": "turbo_rush", "game_mode": "1v1"})
    assert reply.status_code == 200, reply.text
    with get_connection() as connection:
        assert connection.execute("SELECT mode FROM game_play_segments").fetchone()["mode"] == "1v1"


def test_signal_rules():
    assert boost_signal(100, 31, 22, 31.0, 80, True) == "raise_cost"
    assert boost_signal(100, 31, 22, 31.0, 80, False) == "healthy"
    assert boost_signal(100, 20, 9, 20.0, 80, True) == "healthy"
    assert boost_signal(100, 5, 26, 5.0, 80, True) == "lower_cost"
    assert boost_signal(100, 5, 0, 5.0, 30, True) == "lower_cost"
    assert boost_signal(100, 12, 7, 6.0, 80, True) == "review_value"
    assert boost_signal(3, 0, 0, 0.0, 80, True) == "low_data"
    assert boost_signal(0, 2, 0, None, 80, True) == "low_data"
    assert challenge_signal("daily", 3, 100.0, 1) == "low_data"
    assert challenge_signal("daily", 100, 76.0, 4) == "too_easy"
    assert challenge_signal("daily", 100, 76.0, 9) == "healthy"
    assert challenge_signal("daily", 100, 40.0, 25) == "hard"
    assert challenge_signal("badge", 100, 6.0, None) == "hard"
    assert challenge_signal("badge", 100, 90.0, None) == "too_easy"


def test_windows_and_percentiles():
    now = datetime.fromisoformat("2026-12-26T22:30:00-08:00")
    week = window_for("7d", now, None)
    assert week["start"].isoformat() == "2026-12-20T00:00:00-08:00" and week["bucket"] == "day"
    assert week["prior"][0].isoformat() == "2026-12-13T00:00:00-08:00"
    assert week["prior"][1] - week["prior"][0] == now - week["start"]
    old = window_for("all", now, datetime.fromisoformat("2026-01-05T12:00:00-08:00"))
    assert old["bucket"] == "week" and ac_economy.bucket_keys(old, now)[0] == "2026-01-05"
    spring = datetime.fromisoformat("2026-03-08T12:00:00-07:00")
    assert len(set(ac_economy.bucket_keys(window_for("24h", spring, None), spring))) == 24
    assert percentile([], 0.5) is None and percentile([10, 20], 0.5) == 15 and percentile([1, 2, 3], 0.9) == 2.8


def test_boost_names_match_what_players_see():
    catalog = (Path(__file__).resolve().parents[2] / "client/src/boosts/catalog.ts").read_text()
    block = catalog[catalog.index("export const GAME_BOOSTS"):catalog.index("export function boostIds")]
    shown = {}
    for game, body in re.findall(r"^  (\w+): \{(.*?)\},?$(?=\n  \w+:|\n\})", block, re.M | re.S):
        for boost, name in re.findall(r'(\w+): \{ name: "([^"]+)"', body):
            shown[(game, boost)] = name
    assert shown == BOOST_NAMES
