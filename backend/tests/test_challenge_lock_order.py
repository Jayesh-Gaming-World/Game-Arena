"""Opening daily challenges while the day's first result saves must not deadlock (feedback #276)."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from app import boosts, db, game_challenges
from app.main import app

HEADERS = {"X-Guest-Id": "lock-order-guest-1"}
EVENT = "lock-order-event-1"

# A route and a reward-earning report for every game that shares the progress table.
REPORTS = {
    "cricket": ("cricket", {"score": 36, "runs": 36, "sixes": 6, "won": True}),
    "strike_zone": ("bowling", {"pins": 10, "strikes": 1, "game_score": 30, "game_finished": True}),
    "penalty": ("penalty", {"kicks": 5, "goals": 5, "game_score": 500, "game_finished": True}),
    "hyper_puck": ("hyper_puck", {"goals": 7, "matches_finished": 1, "matches_won": 1, "game_score": 700}),
    "hyper_puck_v2": ("hyper_puck_v2", {"goals": 7, "matches_finished": 1, "matches_won": 1, "game_score": 700}),
    "pool_masters": ("club/pool_masters", {"score": 10}),
    "spin_clash": ("club/spin_clash", {"score": 10}),
    "arrow_legends": ("club/arrow_legends", {"score": 10}),
    "mini_golf_paradise": ("club/mini_golf_paradise", {"score": 10}),
}


@pytest.fixture()
def client(disposable_database):
    db.init_db()
    boosts.init_boosts()
    with TestClient(app, raise_server_exceptions=False) as test_client:
        with db.get_connection() as connection:
            connection.execute("TRUNCATE wallets RESTART IDENTITY CASCADE")
            connection.commit()
        # Creates the wallet without creating any game's progress row.
        assert test_client.get("/api/wallet/boosts", headers=HEADERS).status_code == 200
        yield test_client


def wait_until_a_request_is_blocked(timeout: float = 10) -> bool:
    deadline = monotonic() + timeout
    with db.get_connection() as connection:
        connection.autocommit = True
        while monotonic() < deadline:
            if connection.execute(
                "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() "
                "AND cardinality(pg_blocking_pids(pid)) > 0 LIMIT 1"
            ).fetchone():
                return True
            sleep(0.01)
    return False


def test_every_game_is_covered():
    assert REPORTS.keys() == game_challenges.GAME_CHALLENGES.keys()


@pytest.mark.parametrize("game", sorted(REPORTS))
def test_read_during_the_first_save_of_the_day(client, monkeypatch, game):
    path, report = REPORTS[game]
    url = f"/api/wallet/{path}"
    body = {"event_id": EVENT, **report}
    save_has_wallet, guard = Event(), Lock()
    blocked = []
    real_today = game_challenges._today

    def today(connection):
        # The save asks for the day right after locking the wallet. Hold it there
        # until the read is waiting on it, then let both continue.
        with guard:
            first = not save_has_wallet.is_set()
            save_has_wallet.set()
        if first:
            blocked.append(wait_until_a_request_is_blocked())
        return real_today(connection)

    monkeypatch.setattr(game_challenges, "_today", today)
    with ThreadPoolExecutor(2) as pool:
        save = pool.submit(client.post, url, headers=HEADERS, json=body)
        assert save_has_wallet.wait(10)
        read = pool.submit(client.get, url, headers=HEADERS)
        saved, loaded = save.result(30), read.result(30)
    monkeypatch.undo()

    assert blocked == [True], "the two requests never overlapped"
    assert (saved.status_code, loaded.status_code) == (200, 200)

    # The save paid its rewards once; the read and a repeat of the report add nothing.
    paid = sum(item["reward_ac"] for item in saved.json()["newly_completed"])
    assert paid > 0
    assert saved.json()["balance"] == loaded.json()["balance"] == paid
    assert loaded.json()["newly_completed"] == []
    repeat = client.post(url, headers=HEADERS, json=body)
    assert repeat.status_code == 200
    assert (repeat.json()["balance"], repeat.json()["newly_completed"]) == (paid, [])
