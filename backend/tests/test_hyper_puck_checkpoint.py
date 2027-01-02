"""Hyper Puck checkpoints and the 60 Hz loop (feedback #239).

hub.lock is what advance() waits for on the event loop, so no database statement may run while
it is held. These tests stop a database cycle at an exact statement, change the live match in
that gap, and check that nothing is lost, overwritten or settled twice.
"""

import asyncio
import queue
import threading
import time
from contextlib import contextmanager
from types import SimpleNamespace

import psycopg
import pytest
from fastapi import HTTPException

from app import hyper_puck_online as hp
from app.db import get_connection
from app.hyper_puck_store import store

A = "checkpoint-player-a"
B = "checkpoint-player-b"
READ_MATCHES = "SELECT * FROM hyper_puck_matches"
SAVE_MATCH = "UPDATE hyper_puck_matches SET status"
INSERT_MATCH = "INSERT INTO hyper_puck_matches"
WRITE_PAUSE = "SET pause_state"
HEARTBEATS = "UPDATE hyper_puck_queue"
WAIT = 10


class Database:
    """Stands in for store.tx and calls `before` ahead of every statement."""

    def __init__(self, tx):
        self.tx = tx
        self.before = lambda sql: None
        self.after_commit = lambda: None
        self.statements = []

    @contextmanager
    def __call__(self):
        with self.tx() as conn:
            yield Connection(self, conn)
        self.after_commit()


class Connection:
    def __init__(self, database, conn):
        self.database, self.conn = database, conn

    def execute(self, sql, params=None):
        text = " ".join(sql.split())
        self.database.statements.append(text)
        self.database.before(text)
        return self.conn.execute(sql, params)

    def transaction(self):
        return self.conn.transaction()


@pytest.fixture()
def workers(disposable_database):
    hp.hub.reset_for_tests()
    made = []

    def make():
        worker = hp.HyperPuckOnlineManager()
        worker.startup()
        # As on the live server: ticks never sync by themselves. Tests run each cycle.
        worker.defer_db = True
        made.append(worker)
        return worker

    yield make
    for worker in made:
        worker.shutdown()
    hp.hub.reset_for_tests()


@pytest.fixture()
def database(workers, monkeypatch):
    wrapped = Database(store.tx)
    monkeypatch.setattr(store, "tx", wrapped)
    return wrapped


@pytest.fixture()
def separate_processes(monkeypatch):
    """Workers in other processes cannot read each other's memory."""
    monkeypatch.setattr(hp.Hub, "_local_peers", lambda self: [])


def in_gap(database, worker, at, action, change):
    """Run action in a thread, stop it just before the first statement containing `at`, run change."""
    reached, resume = threading.Event(), threading.Event()
    result, resumed = {}, []

    def before(sql):
        if at in sql and not reached.is_set():
            reached.set()
            resumed.append(resume.wait(WAIT))

    def run():
        try:
            result["value"] = action()
        except Exception as error:  # noqa: BLE001 - handed to the test
            result["error"] = error

    database.before = before
    thread = threading.Thread(target=run)
    thread.start()
    try:
        assert reached.wait(WAIT), f"never reached {at}: {result}"
        assert worker.lock.acquire(timeout=1), f"hub.lock is held while running {at}"
        worker.lock.release()
        change()
    finally:
        resume.set()
        thread.join(WAIT)
        database.before = lambda sql: None
    assert not thread.is_alive() and resumed == [True]
    return result


def fail_at(database, text):
    def before(sql):
        if text in sql:
            raise psycopg.OperationalError("synthetic connection loss")

    database.before = before


@pytest.fixture
def fixed_game_clock(monkeypatch):
    # A slow checkpoint can trigger wall-clock catch-up after 250 ms. Only play()
    # should advance these matches. Leave real thread waits and DB timeouts alone.
    now, monotonic = time.time(), time.monotonic()
    monkeypatch.setattr(hp, "time", SimpleNamespace(time=lambda: now, monotonic=lambda: monotonic, sleep=time.sleep))


def sync(worker):
    worker._sync(hp.time.time())


def play(worker, ticks=1):
    for _ in range(ticks):
        worker.advance(hp.TICK)


def paired(worker, a=A, b=B):
    """A saved match in open play."""
    first, second = worker.join(a, "Ada"), worker.join(b, "Bob")
    match = worker.matches[second["match_id"]]
    match.phase, match.time = "play", 5.0
    match.puck = hp.Body(0.0, 0.0, 0.0, 0.0)
    match.changed = True
    sync(worker)
    return first["token"], second["token"], match


def match_row(mid):
    with get_connection() as conn:
        return conn.execute("SELECT * FROM hyper_puck_matches WHERE match_id = %s", (mid,)).fetchone()


def claims(mid):
    with get_connection() as conn:
        rows = conn.execute("SELECT player_key, outcome FROM hyper_puck_reward_claims WHERE match_id = %s", (mid,))
        return {row["player_key"]: row["outcome"] for row in rows.fetchall()}


# ---- the lock ----------------------------------------------------------------


def test_no_operation_holds_the_hub_lock_during_sql(workers, database):
    owner, other = workers(), workers()
    held = []

    def before(sql):
        held.extend(sql for worker in (owner, other) if worker.lock._is_owned())

    database.before = before
    a = owner.join(A, "Ada")
    assert owner.poll(A, a["token"])["status"] == "queued"
    b = other.join(B, "Bob")
    mid = b["match_id"]
    for worker in (owner, other):
        worker.stats()
        worker.state(mid, A, a["token"])
        worker.input(mid, A, a["token"], {"x": 0.4, "z": 2.0}, None)
        paused = worker.pause(mid, A, a["token"], "pause")["pause_state"]
        for player, token in ((A, a["token"]), (B, b["token"])):
            worker.pause(mid, player, token, "ready", pause_id=paused["id"])
        sync(worker)
    with pytest.raises(HTTPException):
        owner.reward(mid, A, a["token"])
    # Without the background thread a poll that finds the match finished saves it itself.
    other.defer_db = owner.defer_db = False
    live = other.matches[mid] if other.matches[mid].owner_worker == other.worker_id else owner.matches[mid]
    live.finish(1, "score")
    live.changed = True
    owner.poll(A, a["token"])
    owner.state(mid, A, a["token"])
    assert owner.reward(mid, A, a["token"])["reward"] is True
    owner.leave(mid, A, a["token"])
    c = owner.join("checkpoint-player-c", "Cy")
    owner.cancel("checkpoint-player-c", c["token"])
    assert database.statements and held == []


@pytest.mark.usefixtures("fixed_game_clock")
def test_ticks_finish_while_each_checkpoint_statement_is_stuck(workers, database):
    worker = workers()
    matches = [paired(worker, f"stuck-db-player-{i}a", f"stuck-db-player-{i}b")[2] for i in range(4)]
    play(worker)
    start = matches[0].tick
    statements = queue.Queue()
    blocked = []

    def before(sql):
        # The statement does not return until a whole tick has. No clock is involved: if the
        # checkpoint held the lock, the tick could only finish after this gives up.
        ticked = threading.Event()
        statements.put(ticked)
        if not blocked and not ticked.wait(WAIT):
            blocked.append(sql)

    def checkpoint():
        try:
            sync(worker)
        finally:
            statements.put(None)

    database.before = before
    thread = threading.Thread(target=checkpoint)
    thread.start()
    count = 0
    while (ticked := statements.get(timeout=3 * WAIT)) is not None:
        play(worker)
        ticked.set()
        count += 1
    thread.join(WAIT)
    database.before = lambda sql: None
    assert blocked == [], "a tick waited for the database"
    assert count >= 4 + len(matches), "the checkpoint did not save every match"
    assert [match.tick for match in matches] == [start + count] * len(matches)


# ---- live state moving during a cycle ----------------------------------------


@pytest.mark.parametrize("at", [READ_MATCHES, SAVE_MATCH, "SELECT match_id, host_input_seq"])
def test_play_during_a_checkpoint_is_kept_and_saved_next(workers, database, at):
    worker = workers()
    token, _, match = paired(worker)
    play(worker)
    start = match.tick

    def change():
        worker.input(match.id, A, token, {"x": 1.1, "z": 2.0}, None)
        play(worker, 6)
        match.goals = [3, 1]

    result = in_gap(database, worker, at, lambda: sync(worker), change)
    assert "error" not in result
    assert worker.matches[match.id] is match and match.tick == start + 6
    assert match.goals == [3, 1] and match.controls[0].target == (1.1, 2.0)
    assert match.rev == match_row(match.id)["rev"]
    if at != READ_MATCHES:
        assert match_row(match.id)["host_score"] == 0, "the save mixed two moments of the match"
        assert match.changed and worker._needs_flush()
    sync(worker)
    row = match_row(match.id)
    assert (row["host_score"], row["guest_score"]) == (3, 1)
    assert row["state_json"]["tick"] == match.tick == start + 6
    assert row["host_input"]["target"] == [1.1, 2.0]
    assert match.controls[0].target == (1.1, 2.0), "the stored input was applied over a newer one"
    assert not worker._needs_flush()


def test_match_ending_during_a_save_is_settled_once_by_the_next_one(workers, database):
    worker = workers()
    a_token, b_token, match = paired(worker)
    play(worker)

    def change():
        match.goals, match.phase, match.timer = [7, 2], "goal", 0.001
        play(worker)
        assert match.phase == "over"

    in_gap(database, worker, SAVE_MATCH, lambda: sync(worker), change)
    assert match.phase == "over" and match.winner == 1
    assert match_row(match.id)["status"] == "active" and claims(match.id) == {}
    assert worker._needs_flush()
    worker.persist_once()
    row = match_row(match.id)
    assert (row["status"], row["winner_side"], row["host_score"], row["guest_score"]) == ("finished", 1, 7, 2)
    assert claims(match.id) == {A: "win", B: "loss"}
    finished_at = row["finished_at"]
    assert worker.reward(match.id, A, a_token)["reward"] is True
    assert worker.reward(match.id, B, b_token)["reward"] is False
    sync(worker)
    assert match_row(match.id)["finished_at"] == finished_at
    assert claims(match.id) == {A: "win", B: "loss"}


def test_second_operation_during_a_save_takes_effect_after_it(workers, database):
    worker = workers()
    a_token, b_token, match = paired(worker)
    play(worker)
    left = {}
    leaver = threading.Thread(target=lambda: left.update(worker.leave(match.id, B, b_token)))

    def change():
        # Memory still answers while the save is held; the database operation queues behind it.
        assert worker.state(match.id, A, a_token)["phase"] == "play"
        leaver.start()
        leaver.join(0.05)
        assert leaver.is_alive() and match.phase == "play"

    in_gap(database, worker, SAVE_MATCH, lambda: sync(worker), change)
    leaver.join(WAIT)
    assert not leaver.is_alive()
    assert (left["phase"], left["winner"], left["reason"]) == ("over", 1, "forfeit")
    row = match_row(match.id)
    assert (row["status"], row["winner_side"], row["guest_left"]) == ("forfeited", 1, True)
    assert claims(match.id) == {A: "win", B: "loss"}


def test_reconnect_during_a_save_keeps_the_newest_heartbeat(workers, database):
    worker = workers()
    token, _, match = paired(worker)
    player = worker.players[A]
    player.sockets, player.seen_at = 0, player.seen_at + 1
    seen = player.seen_at + 1

    def change():
        with worker.lock:
            player.sockets, player.seen_at = 1, seen

    in_gap(database, worker, HEARTBEATS, lambda: sync(worker), change)
    assert (player.sockets, player.seen_at) == (1, seen)
    sync(worker)
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM hyper_puck_queue WHERE player_id = %s", (A,)).fetchone()
    assert row["last_heartbeat_at"] == seen and row["rev"] == player.rev


# ---- failed and conflicting saves --------------------------------------------


def test_failed_save_keeps_live_play_and_the_next_one_stores_it(workers, database):
    worker = workers()
    token, _, match = paired(worker)
    play(worker, 3)
    match.goals = [2, 0]
    tick, rev = match.tick, match.rev
    fail_at(database, SAVE_MATCH)
    with pytest.raises(psycopg.OperationalError):
        sync(worker)
    database.before = lambda sql: None
    assert (match.rev, match.tick, match.goals) == (rev, tick, [2, 0])
    assert match_row(match.id)["rev"] == rev
    play(worker, 2)
    sync(worker)
    assert worker.matches[match.id] is match and match.tick == tick + 2
    row = match_row(match.id)
    assert (row["state_json"]["tick"], row["host_score"], row["rev"]) == (tick + 2, 2, match.rev)


def test_forfeit_survives_a_failed_save(workers, database):
    worker = workers()
    _, b_token, match = paired(worker)
    fail_at(database, SAVE_MATCH)
    with pytest.raises(psycopg.OperationalError):
        worker.leave(match.id, B, b_token)
    database.before = lambda sql: None
    assert claims(match.id) == {}
    sync(worker)
    row = match_row(match.id)
    assert (row["status"], row["winner_side"], row["guest_left"]) == ("forfeited", 1, True)
    assert claims(match.id) == {A: "win", B: "loss"}


def test_save_that_committed_but_reported_an_error_does_not_rewind_play(workers, database):
    worker = workers()
    token, _, match = paired(worker)
    play(worker)
    tick = match.tick

    def lost():
        raise psycopg.OperationalError("connection lost during commit")

    database.after_commit = lost
    with pytest.raises(psycopg.OperationalError):
        sync(worker)
    database.after_commit = lambda: None
    assert match_row(match.id)["state_json"]["tick"] == tick
    worker.input(match.id, A, token, {"x": -1.0, "z": 2.2}, None)
    play(worker, 4)
    sync(worker)
    assert match.tick == tick + 4 and match.controls[0].target == (-1.0, 2.2)
    assert match_row(match.id)["state_json"]["tick"] == tick + 4


def test_failed_pairing_leaves_no_ghost_player_or_match(workers, database):
    worker = workers()
    a = worker.join(A, "Ada")
    fail_at(database, INSERT_MATCH)
    with pytest.raises(psycopg.OperationalError):
        worker.join(B, "Bob")
    database.before = lambda sql: None
    status = worker.poll(A, a["token"])
    assert (status["status"], status["waiting"]) == ("queued", 1)
    assert worker.matches == {} and set(worker.players) == {A}
    b = worker.join(B, "Bob")
    assert b["status"] == "matched"
    assert worker.poll(A, a["token"])["match_id"] == b["match_id"]
    assert match_row(b["match_id"])["status"] == "active"


def everything_works(worker):
    """Join, online check, pause and leave for two players who had no part in the failure."""
    a, b = worker.join("later-player-a", "Ann"), worker.join("later-player-b", "Ben")
    assert b["status"] == "matched"
    assert worker.stats()["matches"] >= 1
    assert worker.pause(b["match_id"], "later-player-a", a["token"], "pause")["pause_state"]["by"] == 0
    assert worker.leave(b["match_id"], "later-player-b", b["token"])["reason"] == "forfeit"
    assert claims(b["match_id"]) == {"later-player-a": "win", "later-player-b": "loss"}


@pytest.mark.parametrize("operation", ["join", "pause", "leave"])
@pytest.mark.parametrize("error", [psycopg.OperationalError, psycopg.DataError])
def test_one_failed_save_does_not_affect_later_operations(workers, database, monkeypatch, operation, error):
    worker = workers()
    a_token, b_token, match = paired(worker)
    failures = []

    def fail_once(method):
        original = getattr(store, method)

        def save(*args):
            if not failures:
                failures.append(method)
                raise error("synthetic failure")
            return original(*args)

        monkeypatch.setattr(store, method, save)

    fail_once({"join": "save_player", "pause": "write_pause", "leave": "save_match_state"}[operation])
    try:
        if operation == "join":
            worker.join("failed-player", "Flo")
        elif operation == "pause":
            worker.pause(match.id, A, a_token, "pause")
        else:
            worker.leave(match.id, B, b_token)
    except psycopg.Error:
        pass
    assert failures
    if operation == "join" and error is psycopg.OperationalError:
        sync(worker)
        assert "failed-player" not in worker.players
    if operation == "join":
        worker.players.pop("failed-player", None)
        with get_connection() as conn:
            conn.execute("DELETE FROM hyper_puck_queue WHERE player_id = 'failed-player'")
    everything_works(worker)
    assert match.id in worker.matches


@pytest.mark.usefixtures("fixed_game_clock")
def test_refused_row_is_discarded_and_every_other_row_is_saved(workers, database, monkeypatch):
    worker = workers()
    matches = [paired(worker, f"steady-player-{i}a", f"steady-player-{i}b")[2] for i in range(3)]
    waiting = worker.join(A, "Ada")
    play(worker, 2)
    save_player, save_match = store.save_player, store.save_match_state

    def refuse_player(conn, record):
        if record["display_name"] == "Refused":
            raise psycopg.DataError("synthetic refusal")
        return save_player(conn, record)

    def refuse_match(conn, record):
        if record["match_id"] == matches[1].id and record["host_score"] == 5:
            raise psycopg.DataError("synthetic refusal")
        return save_match(conn, record)

    monkeypatch.setattr(store, "save_player", refuse_player)
    monkeypatch.setattr(store, "save_match_state", refuse_match)
    # The refused player would have been paired with the one who is waiting.
    with pytest.raises(psycopg.DataError):
        worker.join(B, "Refused")
    for match in matches:
        assert match_row(match.id)["state_json"]["tick"] == match.tick
    assert worker.poll(A, waiting["token"])["status"] == "queued"
    assert B not in worker.players and set(worker.matches) == {match.id for match in matches}

    # A name change that is refused goes back to the stored name.
    with pytest.raises(psycopg.DataError):
        worker.join(A, "Refused")
    assert worker.poll(A, waiting["token"])["status"] == "queued"
    assert worker.players[A].name == "Ada"

    # A refused match goes back to its last checkpoint; the others are saved.
    stored = matches[1].tick
    play(worker, 3)
    matches[1].goals = [5, 0]
    sync(worker)
    assert match_row(matches[0].id)["state_json"]["tick"] == match_row(matches[2].id)["state_json"]["tick"] == stored + 3
    sync(worker)
    assert (matches[1].goals, matches[1].tick) == ([0, 0], stored)
    assert matches[2].tick == stored + 3
    assert worker.join(B, "Bob")["status"] == "matched"
    everything_works(worker)


def test_newer_remote_result_wins_over_local_play_during_the_read(workers, database, separate_processes):
    owner, other = workers(), workers()
    _, b_token, match = paired(owner)
    sync(other)
    other.leave(match.id, B, b_token)

    def change():
        # Late local play, and even a local win for the player who already forfeited.
        play(owner, 3)
        match.goals = [0, 7]
        match.finish(2, "score")
        match.changed = True

    in_gap(database, owner, READ_MATCHES, lambda: sync(owner), change)
    assert (match.phase, match.winner, match.reason) == ("over", 1, "forfeit")
    sync(owner)
    sync(other)
    row = match_row(match.id)
    assert (row["status"], row["winner_side"], row["reason"]) == ("forfeited", 1, "forfeit")
    assert claims(match.id) == {A: "win", B: "loss"}
    assert other.matches[match.id].winner == 1


def test_takeover_after_a_lost_save_leaves_one_simulating_worker(workers, database, separate_processes):
    first, second = workers(), workers()
    _, _, match = paired(first)
    sync(second)
    play(first, 2)
    fail_at(database, SAVE_MATCH)
    with pytest.raises(psycopg.OperationalError):
        sync(first)
    database.before = lambda sql: None
    with get_connection() as conn:
        conn.execute("UPDATE hyper_puck_matches SET owner_lease_until = 0 WHERE match_id = %s", (match.id,))
    sync(second)
    taken = second.matches[match.id]
    assert taken.owner_worker == second.worker_id
    play(second, 5)
    taken.goals = [1, 0]
    sync(second)

    in_gap(database, first, READ_MATCHES, lambda: sync(first), lambda: play(first, 3))
    assert match.owner_worker == second.worker_id
    assert (match.tick, match.goals) == (taken.tick, [1, 0])
    play(first, 3)
    assert match.tick == taken.tick, "the replaced owner is still simulating"


# ---- removal, pause and rows of other workers --------------------------------


def test_match_expiring_during_a_save_is_removed_and_stays_settled(workers, database):
    worker = workers()
    _, _, match = paired(worker)
    match.finish(1, "score")
    match.changed = True

    def change():
        match.ended_at -= hp.MATCH_KEEP_SECONDS + 1
        play(worker)
        assert match.id not in worker.matches

    in_gap(database, worker, SAVE_MATCH, lambda: sync(worker), change)
    assert match_row(match.id)["status"] == "finished"
    # The stored copy still carries the original end time; it expires on its own clock.
    sync(worker)
    sync(worker)
    worker.matches[match.id].ended_at -= hp.MATCH_KEEP_SECONDS + 1
    sync(worker)
    assert worker.matches == {} and worker.players == {}
    assert match_row(match.id) is None
    assert claims(match.id) == {A: "win", B: "loss"}


def test_match_deleted_in_the_database_during_a_save_is_not_recreated(workers, database):
    worker = workers()
    _, _, match = paired(worker)
    play(worker)

    def change():
        # Account deletion removes these rows without the Hyper Puck advisory lock.
        with get_connection() as conn:
            conn.execute("DELETE FROM hyper_puck_queue WHERE player_id = %s", (A,))
            conn.execute("DELETE FROM hyper_puck_matches WHERE match_id = %s", (match.id,))

    result = in_gap(database, worker, SAVE_MATCH, lambda: sync(worker), change)
    assert "error" not in result
    play(worker)
    sync(worker)
    assert match.id not in worker.matches and A not in worker.players
    assert match_row(match.id) is None


def test_pause_applies_to_the_live_frame_once_stored(workers, database):
    worker = workers()
    a_token, b_token, match = paired(worker)
    match.puck.vx = 2.0
    result = in_gap(
        database, worker, WRITE_PAUSE, lambda: worker.pause(match.id, A, a_token, "pause"), lambda: play(worker, 3)
    )
    held = match.tick
    assert result["value"]["pause_state"]["ready"] == [False, False]
    play(worker, 5)
    row = match_row(match.id)
    assert match.tick == held == row["state_json"]["tick"]
    assert row["pause_version"] == match.pause_version == result["value"]["pause_version"]
    cycle = result["value"]["pause_state"]["id"]
    worker.pause(match.id, A, a_token, "ready", pause_id=cycle)
    assert worker.pause(match.id, B, b_token, "ready", pause_id=cycle)["pause_state"] is None
    play(worker, 2)
    assert match.tick == held + 2


def test_match_ending_during_a_pause_request_stays_over(workers, database):
    worker = workers()
    a_token, _, match = paired(worker)

    def change():
        match.goals, match.phase, match.timer = [1, 7], "goal", 0.001
        play(worker)

    result = in_gap(database, worker, WRITE_PAUSE, lambda: worker.pause(match.id, A, a_token, "pause"), change)
    assert result["error"].status_code == 409
    sync(worker)
    assert match_row(match.id)["winner_side"] == 2
    assert claims(match.id) == {A: "loss", B: "win"}
    assert worker.state(match.id, A, a_token)["pause_state"] is None


def test_failed_pause_leaves_the_match_running(workers, database):
    worker = workers()
    a_token, _, match = paired(worker)
    tick = match.tick
    fail_at(database, WRITE_PAUSE)
    with pytest.raises(psycopg.OperationalError):
        worker.pause(match.id, A, a_token, "pause")
    database.before = lambda sql: None
    play(worker, 2)
    assert match.pause_state is None and match.tick == tick + 2
    assert worker.pause(match.id, A, a_token, "pause")["pause_state"]["by"] == 0


def test_checkpoint_skips_matches_of_other_workers_and_finished_ones(workers, database, separate_processes):
    owner, other = workers(), workers()
    _, _, match = paired(owner)

    def match_writes(worker):
        database.statements.clear()
        sync(worker)
        return [s for s in database.statements if s.startswith(("UPDATE hyper_puck_matches", INSERT_MATCH)) or "reward_claims" in s]

    assert match_writes(other) == []
    # A finished match is saved with its claims exactly once.
    match.finish(1, "score")
    match.changed = True
    assert len(match_writes(owner)) == 3
    assert match_writes(owner) == []
    assert match_writes(other) == []
    assert claims(match.id) == {A: "win", B: "loss"}


def test_event_loop_never_starts_a_hub(monkeypatch):
    hub, slept = hp.Hub(), []
    monkeypatch.setattr(hp, "hub", hub)
    monkeypatch.setattr(hub, "startup", lambda: pytest.fail("startup SQL ran on the event loop"))

    async def sleep(_seconds):
        slept.append(1)
        if len(slept) > 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(hp.asyncio, "sleep", sleep)
    loop = hp._run_loop()
    with pytest.raises(asyncio.CancelledError):
        loop.send(None)
    assert len(slept) == 4
