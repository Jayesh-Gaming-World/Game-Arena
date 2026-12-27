"""Hyper Puck online across workers and restarts (production report #15).

Each HyperPuckOnlineManager is a separate backend worker with its own memory. They share only
the disposable Postgres test database, exactly like separate processes or containers.
"""

import time

import pytest
from fastapi import HTTPException

from app import hyper_puck_online as hp
from app.db import get_connection
from app.hyper_puck_store import store

A = "worker-player-aaaa"
B = "worker-player-bbbb"


@pytest.fixture()
def workers(disposable_database):
    hp.hub.reset_for_tests()
    made: list[hp.HyperPuckOnlineManager] = []

    def make() -> hp.HyperPuckOnlineManager:
        worker = hp.HyperPuckOnlineManager()
        worker.startup()
        made.append(worker)
        return worker

    yield make
    for worker in made:
        worker.shutdown()
    hp.hub.reset_for_tests()


def run(worker, seconds):
    """Advance time; every live worker ticks, but only each match owner simulates it."""
    workers = worker if isinstance(worker, (list, tuple)) else [worker]
    for _ in range(int(seconds * hp.TICK_HZ)):
        for w in workers:
            if w.started:
                w.advance(hp.TICK)


def crash(worker):
    """Simulate a killed process: memory disappears and its lease is left behind."""
    worker.started = False
    worker.players.clear()
    worker.matches.clear()
    worker.queue.clear()
    store.close()


def match_row(mid):
    with get_connection() as conn:
        return conn.execute("SELECT * FROM hyper_puck_matches WHERE match_id = %s", (mid,)).fetchone()


def claims(mid):
    with get_connection() as conn:
        return conn.execute(
            "SELECT player_key, outcome FROM hyper_puck_reward_claims WHERE match_id = %s ORDER BY player_key", (mid,)
        ).fetchall()


def pair_across(w1, w2):
    a = w1.join(A, "Ada")
    assert a["status"] == "queued"
    b = w2.join(B, "Bob")
    assert b["status"] == "matched" and b["seat"] == 2
    a2 = w1.poll(A, a["token"])
    assert a2["status"] == "matched" and a2["seat"] == 1
    assert a2["match_id"] == b["match_id"]
    return a, b, b["match_id"]


def test_players_on_different_workers_pair_and_share_live_state(workers):
    w1, w2 = workers(), workers()
    a, b, mid = pair_across(w1, w2)
    assert w1.stats()["waiting"] == 0 and w2.stats()["matches"] == 1

    run([w1, w2], 3.4)
    # Seat 2 sends input through worker 2; worker 1 simulates and both see the move.
    w2.input(mid, B, b["token"], {"x": 1.0, "z": -2.0}, {"x": 0, "z": 0})
    run([w1, w2], 0.5)
    seen_by_a = w1.state(mid, A, a["token"])
    seen_by_b = w2.state(mid, B, b["token"])
    assert seen_by_a["phase"] == "play"
    assert seen_by_b["mallets"][1]["x"] == pytest.approx(1.0, abs=0.01)
    assert seen_by_a["mallets"][1]["x"] == pytest.approx(1.0, abs=0.01)
    assert seen_by_b["tick"] == seen_by_a["tick"]

    # Seat 1 input arrives on worker 1 and is visible from worker 2.
    w1.input(mid, A, a["token"], {"x": -1.2, "z": 2.0}, None)
    run([w1, w2], 0.5)
    assert w2.state(mid, B, b["token"])["mallets"][0]["x"] == pytest.approx(-1.2, abs=0.01)

    # Goal scored on the simulating worker shows up on the other worker.
    owner = w1 if w1.matches[mid].owner_worker == w1.worker_id else w2
    owner.matches[mid].puck = hp.Body(0.62, -2.0, 0.0, -9.0)
    run([w1, w2], 0.4)
    assert w2.state(mid, B, b["token"])["goals"] == [1, 0]
    assert w1.state(mid, A, a["token"])["goals"] == [1, 0]

    # A stranger's token is rejected on every worker.
    with pytest.raises(HTTPException) as err:
        w2.state(mid, A, "not-the-token")
    assert err.value.status_code == 403


def test_remote_pause_preserves_owner_frame_and_persists_ready_state(workers, monkeypatch):
    follower, owner = workers(), workers()
    a, b, mid = pair_across(follower, owner)
    run([follower, owner], hp.COUNTDOWN_SECONDS + 0.2)
    # A different process cannot directly query its peer's in-memory physics.
    monkeypatch.setattr(follower, "_peer_owner", lambda _mid: None)
    live = owner.matches[mid]
    live.puck.vx = 3.5
    owner.advance(hp.TICK)
    current = live.snapshot(2)
    requested = follower.pause(mid, A, a["token"], "pause")
    assert requested["pause_state"]["by"] == 0
    assert requested["pause_state"]["ready"] == [False, False]
    cycle = requested["pause_state"]["id"]
    owner._sync(time.time())
    held = owner.state(mid, B, b["token"])
    assert held["tick"] == current["tick"] and held["puck"] == current["puck"]
    run([follower, owner], 0.1)
    assert owner.state(mid, B, b["token"])["tick"] == held["tick"]
    assert follower.pause(mid, A, a["token"], "ready", pause_id=cycle)["pause_state"]["ready"] == [True, False]
    assert match_row(mid)["pause_state"]["ready"] == [True, False]
    owner._sync(time.time())
    assert owner.pause(mid, B, b["token"], "ready", pause_id=cycle)["pause_state"] is None
    owner.advance(hp.TICK)
    assert owner.state(mid, B, b["token"])["tick"] > held["tick"]


def test_owner_worker_crash_mid_match_resumes_from_checkpoint_without_forfeit(workers):
    w1, w2 = workers(), workers()
    a, b, mid = pair_across(w1, w2)
    run([w1, w2], 3.4)
    owner = w1 if match_row(mid)["owner_worker"] == w1.worker_id else w2
    other = w2 if owner is w1 else w1
    owner.matches[mid].goals = [3, 2]
    owner.matches[mid].changed = True
    run([w1, w2], 0.05)
    assert match_row(mid)["host_score"] == 3

    crash(owner)
    # Make the checkpoint look like the owner stopped a while ago.
    with store.tx() as conn:
        conn.execute(
            "UPDATE hyper_puck_matches SET owner_lease_until = 0, sim_at = %s WHERE match_id = %s",
            (time.time() - 30, mid),
        )
    fresh = other
    fresh.advance(hp.TICK)
    row = match_row(mid)
    assert row["owner_worker"] == fresh.worker_id
    assert row["status"] in ("active", "reconnecting")
    state_a = w1.state(mid, A, a["token"]) if w1.started else w2.state(mid, A, a["token"])
    state_b = w1.state(mid, B, b["token"]) if w1.started else w2.state(mid, B, b["token"])
    assert state_a["phase"] != "over" and state_a["goals"] == [3, 2]
    assert state_b["goals"] == [3, 2]
    assert claims(mid) == []

    # Past the restart grace, normal play continues and heartbeats keep both players present.
    with store.tx() as conn:
        conn.execute("UPDATE hyper_puck_matches SET restart_grace_until = 0 WHERE match_id = %s", (mid,))
    run(fresh, 0.5)
    assert fresh.state(mid, A, a["token"])["phase"] != "over"


def test_queue_ticket_survives_worker_restart_and_pairs_on_new_worker(workers):
    w1 = workers()
    a = w1.join(A, "Ada")
    assert a["status"] == "queued"
    crash(w1)
    # The whole service was down for a while: heartbeats are older than the stale timeout.
    with store.tx() as conn:
        conn.execute("UPDATE hyper_puck_queue SET last_heartbeat_at = %s", (time.time() - 60,))
        conn.execute("UPDATE hyper_puck_workers SET heartbeat_at = %s", (time.time() - 60,))

    w2 = workers()
    again = w2.poll(A, a["token"])
    assert again["status"] == "queued" and again["token"] == a["token"]
    b = w2.join(B, "Bob")
    assert b["status"] == "matched"
    assert w2.poll(A, a["token"])["match_id"] == b["match_id"]


def test_full_restart_mid_match_keeps_score_and_lets_players_reconnect(workers):
    w1 = workers()
    a = w1.join(A, "Ada")
    b = w1.join(B, "Bob")
    mid = b["match_id"]
    run(w1, 3.4)
    w1.matches[mid].goals = [4, 5]
    w1.matches[mid].changed = True
    run(w1, 0.05)
    crash(w1)
    with store.tx() as conn:
        conn.execute("UPDATE hyper_puck_matches SET sim_at = %s, host_last_seen_at = %s, guest_last_seen_at = %s", (time.time() - 60, time.time() - 60, time.time() - 60))
        conn.execute("UPDATE hyper_puck_queue SET last_heartbeat_at = %s", (time.time() - 60,))
        conn.execute("UPDATE hyper_puck_workers SET heartbeat_at = %s", (time.time() - 60,))

    w2 = workers()
    # Page reload: the client re-joins with the same player id and gets its match back.
    back = w2.join(A, "Ada")
    assert back["status"] == "matched" and back["match_id"] == mid and back["token"] == a["token"]
    assert back["state"]["goals"] == [4, 5] and back["state"]["phase"] != "over"
    run(w2, 1.0)
    other = w2.poll(B, b["token"])
    assert other["status"] == "matched" and other["state"]["goals"] == [4, 5]
    assert match_row(mid)["status"] in ("active", "reconnecting")
    assert claims(mid) == []


def test_unreadable_checkpoint_cancels_cleanly_and_allows_requeue(workers):
    w1 = workers()
    a = w1.join(A, "Ada")
    b = w1.join(B, "Bob")
    mid = b["match_id"]
    crash(w1)
    with store.tx() as conn:
        conn.execute("UPDATE hyper_puck_matches SET state_json = '{}'::jsonb WHERE match_id = %s", (mid,))
    w2 = workers()
    state = w2.poll(A, a["token"])
    assert state["status"] == "ended"
    assert state["state"]["phase"] == "over"
    assert state["state"]["reason"] == "canceled_restart"
    assert state["state"]["winner"] is None
    assert match_row(mid)["status"] == "canceled_restart"
    reward = w2.reward(mid, A, a["token"])
    assert reward["outcome"] == "none" and reward["reward"] is False
    # Both players can queue again straight away.
    assert w2.join(A, "Ada")["status"] == "queued"
    assert w2.join(B, "Bob")["status"] == "matched"


def test_brief_disconnect_within_grace_reconnects_and_late_return_forfeits(workers):
    w1, w2 = workers(), workers()
    a, b, mid = pair_across(w1, w2)
    w2.players[B].seen_at -= hp.MATCH_GRACE_SECONDS - 3
    run([w1, w2], 0.05)
    assert w1.state(mid, A, a["token"])["phase"] != "over"
    assert w2.poll(B, b["token"])["status"] == "matched"

    w2.players[B].seen_at -= hp.MATCH_GRACE_SECONDS + 1
    # Persist the stale heartbeat the way a silent client would look to other workers.
    with store.tx() as conn:
        conn.execute("UPDATE hyper_puck_queue SET last_heartbeat_at = %s, rev = rev + 1 WHERE player_id = %s", (time.time() - hp.MATCH_GRACE_SECONDS - 1, B))
    run([w1, w2], 0.05)
    end = w1.state(mid, A, a["token"])
    assert end["phase"] == "over" and end["winner"] == 1 and end["reason"] == "disconnect"


def finish_match(worker, mid, winner_seat):
    match = worker.matches[mid]
    match.finish(winner_seat, "score")
    match.changed = True
    worker.advance(hp.TICK)


def test_rewards_are_claimed_once_across_workers_and_retries(workers):
    w1, w2 = workers(), workers()
    a, b, mid = pair_across(w1, w2)
    finish_match(w1, mid, 1)
    assert w2.poll(B, b["token"])["state"]["winner"] == 1

    recorded = claims(mid)
    assert [(r["player_key"], r["outcome"]) for r in recorded] == [(A, "win"), (B, "loss")]

    first = w2.reward(mid, A, a["token"])
    assert first["duplicate"] is True and first["outcome"] == "win"
    for _ in range(3):
        again = w1.reward(mid, A, a["token"])
        assert again["claimed"] is False and again["duplicate"] is True
    assert len(claims(mid)) == 2
    with pytest.raises(HTTPException):
        w1.reward(mid, A, "wrong-token")


def test_leave_on_one_worker_is_forfeit_seen_on_the_other(workers):
    w1, w2 = workers(), workers()
    a, b, mid = pair_across(w1, w2)
    left = w2.leave(mid, B, b["token"])
    assert left["phase"] == "over" and left["winner"] == 1 and left["reason"] == "forfeit"
    seen = w1.state(mid, A, a["token"])
    assert seen["phase"] == "over" and seen["winner"] == 1
    assert match_row(mid)["status"] == "forfeited"


def test_advance_skips_db_on_steady_ticks_but_flushes_events_and_checkpoints(workers, monkeypatch):
    """The 60 Hz loop must not make a Postgres round-trip on every tick."""
    from contextlib import contextmanager

    w = workers()
    a = w.join(A, "Ada")
    b = w.join(B, "Bob")
    mid = b["match_id"]
    calls = {"n": 0}
    original = store.tx

    @contextmanager
    def counting():
        calls["n"] += 1
        with original() as conn:
            yield conn

    monkeypatch.setattr(store, "tx", counting)

    # Steady countdown: 30 ticks (0.5 s simulated) should not mean 30 DB transactions.
    calls["n"] = 0
    for _ in range(30):
        w.advance(hp.TICK)
    assert calls["n"] < 10, calls["n"]
    assert w.matches[mid].phase == "countdown"

    # Countdown -> play is flushed promptly.
    for _ in range(int(3.0 * hp.TICK_HZ)):
        w.advance(hp.TICK)
    assert w.matches[mid].phase == "play"
    assert match_row(mid)["state_json"]["phase"] == "play"

    # Steady play stays mostly in memory.
    calls["n"] = 0
    for _ in range(20):
        w.advance(hp.TICK)
    assert calls["n"] < 8, calls["n"]

    # A goal is flushed immediately.
    w.matches[mid].puck = hp.Body(0.62, -2.0, 0.0, -9.0)
    for _ in range(int(0.4 * hp.TICK_HZ)):
        w.advance(hp.TICK)
    assert w.matches[mid].goals == [1, 0]
    assert match_row(mid)["host_score"] == 1

    # Periodic checkpoint still happens as simulated time passes.
    calls["n"] = 0
    before = match_row(mid)["rev"]
    for _ in range(int(1.2 * hp.TICK_HZ)):
        w.advance(hp.TICK)
    assert calls["n"] >= 1
    assert match_row(mid)["rev"] > before
