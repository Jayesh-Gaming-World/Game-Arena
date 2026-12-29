"""Hyper Puck online lag fixes: coalesced inputs, no DB writes for locally hosted inputs,
database sync off the 60 Hz loop, and dead-match rejections answered from memory."""

import threading
import time
from contextlib import contextmanager

import pytest
from fastapi import HTTPException

from app import hyper_puck_online as hp
from app.hyper_puck_store import store

A = "lag-player-aaaa"
B = "lag-player-bbbb"


@pytest.fixture()
def workers(disposable_database):
    hp.hub.reset_for_tests()
    made = []

    def make():
        worker = hp.HyperPuckOnlineManager()
        worker.startup()
        made.append(worker)
        return worker

    yield make
    for worker in made:
        worker.stop_persistence()
        worker.shutdown()
    hp.hub.reset_for_tests()


def pair(w):
    a = w.join(A, "Ada")
    b = w.join(B, "Bob")
    return a, b, b["match_id"]


def test_local_inputs_are_applied_in_memory_without_queueing_db_writes(workers, monkeypatch):
    w = workers()
    a, b, mid = pair(w)
    writes = {"n": 0}
    original = store.write_input

    def counting(*args, **kwargs):
        writes["n"] += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(store, "write_input", counting)
    for i in range(60):
        snap = w.input(mid, A, a["token"], {"x": i / 100, "z": 2.0}, {"x": 0, "z": 0})
    assert snap["mallets"][0] is not None
    assert w.pending_inputs == {}
    w.advance(hp.TICK)
    w.persist_once()
    assert writes["n"] == 0, "locally hosted inputs must not be written one by one"
    # The newest input is what the simulation uses.
    assert w.matches[mid].controls[0].target == pytest.approx((0.59, 2.0))


def test_forwarded_inputs_keep_only_the_newest_per_player(workers):
    w1, w2 = workers(), workers()
    a = w1.join(A, "Ada")
    b = w2.join(B, "Bob")
    mid = b["match_id"]
    w1.poll(A, a["token"])
    owner = w1 if w1.matches[mid].owner_worker == w1.worker_id else w2
    other = w2 if owner is w1 else w1
    other_player, other_token = (B, b["token"]) if other is w2 else (A, a["token"])
    if other.matches[mid].owner_worker == other.worker_id:
        pytest.skip("both players landed on the owner")
    for i in range(10):
        other.input(mid, other_player, other_token, {"x": 0.1 * i, "z": -2.0 if other_player == B else 2.0}, None)
    assert len(other.pending_inputs) <= 1


def test_physics_keeps_ticking_while_database_sync_is_slow(workers, monkeypatch):
    """advance() must finish while a database sync is still blocked in flight.

    The sync waits on an event instead of a short sleep, so CI scheduler jitter
    cannot fail the test, and a regression that makes advance() wait on the
    database cannot return until the test releases that sync.
    """
    w = workers()
    _, _, mid = pair(w)
    entered = threading.Event()
    release = threading.Event()
    sync_left = threading.Event()
    original = store.tx

    @contextmanager
    def blocked_sync():
        entered.set()
        try:
            # Hold the sync open until the test releases it. The timeout is only
            # a safety net so a stuck test cannot pin the persistence thread.
            release.wait(timeout=15)
        finally:
            sync_left.set()
        with original() as conn:
            yield conn

    monkeypatch.setattr(store, "tx", blocked_sync)
    w.start_persistence()
    ticker = None
    try:
        assert entered.wait(timeout=5), "background database sync never started"
        match = w.matches[mid]
        before_tick = match.tick
        before_accum = w.sim_accum
        ticks = {"n": 0}
        errors = []
        finished = threading.Event()

        def tick_while_sync_blocked():
            try:
                start = time.monotonic()
                while time.monotonic() - start < 1.0:
                    w.advance(hp.TICK)
                    ticks["n"] += 1
                    time.sleep(hp.TICK)
            except Exception as exc:  # noqa: BLE001 - surface tick failures on the test thread
                errors.append(exc)
            finally:
                finished.set()

        ticker = threading.Thread(target=tick_while_sync_blocked, name="hyper-puck-lag-ticks", daemon=True)
        ticker.start()
        # If advance() waits on the blocked sync, this thread cannot finish until release.
        finished_while_blocked = finished.wait(timeout=4.0)
        sync_still_blocked = entered.is_set() and not sync_left.is_set() and not release.is_set()
        release.set()
        ticker.join(timeout=5)
        assert not errors, errors
        assert finished_while_blocked, "advance() did not finish while the database sync was still blocked"
        assert sync_still_blocked, "database sync was released before advance() finished"
        assert ticks["n"] > 30, ticks["n"]
        assert match.tick > before_tick, "physics did not keep ticking while the database sync was blocked"
        assert w.sim_accum > before_accum
    finally:
        release.set()
        if ticker is not None:
            ticker.join(timeout=5)


def test_repeated_dead_match_requests_do_not_hit_the_database(workers, monkeypatch):
    w = workers()
    calls = {"n": 0}
    original = store.tx

    @contextmanager
    def counting():
        calls["n"] += 1
        with original() as conn:
            yield conn

    monkeypatch.setattr(store, "tx", counting)
    with pytest.raises(HTTPException) as err:
        w.state("missing-match", "ghost-player", "ghost-token")
    assert err.value.status_code in (403, 404)
    calls["n"] = 0
    for _ in range(20):
        with pytest.raises(HTTPException):
            w.state("missing-match", "ghost-player", "ghost-token")
    assert calls["n"] == 0


def _playing_match():
    players = [
        hp.Player("host-player", "Ada", "tok-a", 0.0, 0.0),
        hp.Player("guest-player", "Bob", "tok-b", 0.0, 0.0),
    ]
    m = hp.Match("m-events", players, 0.0)
    m.phase = "play"
    return m


def test_later_hits_and_power_smashes_stay_in_the_event_list():
    m = _playing_match()
    # First hit by seat 1.
    m.puck = hp.Body(0.0, 2.0, 0.0, 0.0)
    m.mallets[0] = hp.Body(0.0, 2.7, 0.0, -6.0)
    m.controls[0].target = (0.0, 1.6)
    for _ in range(12):
        m.step(hp.TICK)
    hits = [e for e in m.events if e["type"] == "hit"]
    assert len(hits) >= 1
    first_ids = {e["id"] for e in hits}

    # Let the puck settle away, then strike it again hard enough for a power smash.
    m.puck = hp.Body(0.0, 1.2, 0.0, 0.0)
    m.mallets[0] = hp.Body(0.0, 2.6, 0.0, 0.0)
    m.controls[0].target = (0.0, 2.6)
    m.step(hp.TICK)
    m.controls[0].target = (0.0, 0.4)
    for _ in range(20):
        m.step(hp.TICK)
    hits = [e for e in m.events if e["type"] == "hit"]
    new_hits = [e for e in hits if e["id"] not in first_ids]
    assert new_hits, "later hit events were dropped, so power smash stops showing"
    assert any(e.get("smash") for e in new_hits), new_hits


def test_fast_mallet_sweep_does_not_tunnel_through_the_puck():
    m = _playing_match()
    m.puck = hp.Body(0.0, 1.8, 0.0, 0.0)
    m.mallets[0] = hp.Body(0.0, 3.1, 0.0, 0.0)
    m.controls[0].target = (0.0, 0.5)
    crossed = False
    for _ in range(30):
        m.step(hp.TICK)
        gap = ((m.mallets[0].x - m.puck.x) ** 2 + (m.mallets[0].z - m.puck.z) ** 2) ** 0.5
        assert gap >= hp.MALLET_RADIUS + hp.PUCK_RADIUS - 1e-3, "mallet overlapped the puck: " + str(gap)
        if m.puck.vz < -1.0 or m.puck.z < 1.2:
            crossed = True
    assert crossed, "fast sweep did not hit the puck"
    assert any(e["type"] == "hit" for e in m.events)
