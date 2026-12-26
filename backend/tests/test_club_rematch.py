"""Direct rematch between the two seats of a finished shared table."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from app import club, club_live
from app.club import router
from app.db import get_connection, init_db
from fastapi import FastAPI
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb


@pytest.fixture
def client(disposable_database):
    init_db()
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as c:
        yield c


def queue(client, player, action, expected=200):
    response = client.post(
        player.path,
        headers=player.headers,
        json={"ticket": player.cmd.get("ticket", ""), "action": action},
    )
    assert response.status_code == expected, response.text
    return response.json()


@pytest.fixture
def finished(client):
    owners = []

    def create(game="pool_masters", forfeit=False):
        seats = []
        for _ in range(2):
            guest = str(uuid4())
            owners.append("guest:" + guest)
            player = SimpleNamespace(
                headers={"X-Guest-Id": guest},
                path=f"/api/club/{game}/queue",
                cmd={},
            )
            player.cmd["ticket"] = queue(client, player, "join")["ticket"]
            seats.append(player)
        a, b = seats
        queue(client, a, "accept")
        room = queue(client, b, "accept")["room"]
        with get_connection() as db:
            if forfeit:
                db.execute(
                    "UPDATE club_queue SET left_game=TRUE WHERE ticket=%s",
                    (b.cmd["ticket"],),
                )
            else:
                row = db.execute(
                    "SELECT state FROM club_live WHERE room=%s", (room,)
                ).fetchone()
                state = row["state"]
                state["table"].update(winner=0, phase="end")
                db.execute(
                    "UPDATE club_live SET state=%s WHERE room=%s",
                    (Jsonb(state), room),
                )
                db.execute(
                    "UPDATE club_queue SET finished=TRUE WHERE room=%s", (room,)
                )
        if forfeit:
            client.post(
                "/api/club/live",
                headers=a.headers,
                json={"ticket": a.cmd["ticket"], "room": room},
            )
        return a, b, room

    yield create
    with get_connection() as db:
        for owner in owners:
            db.execute("DELETE FROM club_queue WHERE owner=%s", (owner,))


@pytest.mark.parametrize("game", ["pool_masters", "spin_clash"])
def test_both_players_rematch_starts_a_fresh_table(client, finished, game):
    a, b, room = finished(game)
    assert queue(client, a, "poll")["rematch"] == "idle"
    waiting = queue(client, a, "rematch")
    assert waiting["phase"] == "end" and waiting["rematch"] == "waiting"
    assert queue(client, b, "poll")["rematch"] == "offered"
    started = queue(client, b, "rematch")
    assert started["phase"] == "countdown" and started["room"] != room
    other = queue(client, a, "poll")
    assert other["phase"] == "countdown" and other["room"] == started["room"]
    assert other["ticket"] == a.cmd["ticket"]
    with get_connection() as db:
        rows = db.execute(
            "SELECT finished, rematch, left_game FROM club_queue WHERE room=%s",
            (started["room"],),
        ).fetchall()
        state = db.execute(
            "SELECT state FROM club_live WHERE room=%s", (started["room"],)
        ).fetchone()["state"]
    assert len(rows) == 2
    assert all(not r["finished"] and r["rematch"] == "" and not r["left_game"] for r in rows)
    assert state["table"]["winner"] is None
    assert state["table"] == club_live.ENGINES[game].initial()
    # The new table accepts play from both original tickets.
    for player in (a, b):
        response = client.post(
            "/api/club/live",
            headers=player.headers,
            json={"ticket": player.cmd["ticket"], "room": started["room"]},
        )
        assert response.status_code == 200
        assert response.json()["phase"] in ("countdown", "live")


def test_declined_rematch_is_reported_to_the_requester(client, finished):
    a, b, _ = finished()
    queue(client, a, "rematch")
    assert queue(client, b, "decline")["rematch"] == "declined"
    assert queue(client, a, "poll")["rematch"] == "declined"
    # A late request cannot restart a declined rematch.
    assert queue(client, a, "rematch")["rematch"] == "declined"


def test_rival_leaving_the_end_screen_clears_the_waiting_player(client, finished):
    a, b, _ = finished()
    assert queue(client, a, "rematch")["rematch"] == "waiting"
    assert queue(client, b, "leave") == {"phase": "left"}
    result = queue(client, a, "poll")
    assert result["phase"] == "end"
    assert result["rematch"] == "unavailable" and result["gone"] is True


def test_rival_closing_the_tab_expires_the_rematch_wait(client, finished, monkeypatch):
    a, b, _ = finished()
    queue(client, b, "poll")
    assert queue(client, a, "rematch")["rematch"] == "waiting"
    clock = SimpleNamespace(now=club.time.time() + club.REMATCH_PRESENCE + 1)
    monkeypatch.setattr(club, "time", SimpleNamespace(time=lambda: clock.now))
    # The waiting player keeps polling, the closed tab does not.
    assert queue(client, a, "poll")["rematch"] == "unavailable"


def test_forfeit_does_not_offer_a_rematch(client, finished):
    a, b, _ = finished(forfeit=True)
    assert queue(client, a, "poll")["rematch"] == "unavailable"
    assert queue(client, a, "rematch")["rematch"] == "unavailable"


def test_rematch_is_ignored_while_the_table_is_live(client, finished):
    a, b, room = finished()
    with get_connection() as db:
        db.execute("UPDATE club_queue SET finished=FALSE WHERE room=%s", (room,))
    result = queue(client, a, "rematch")
    assert "rematch" not in result
    with get_connection() as db:
        votes = db.execute(
            "SELECT rematch FROM club_queue WHERE room=%s", (room,)
        ).fetchall()
    assert all(v["rematch"] == "" for v in votes)


def test_stranger_cannot_vote_on_someone_elses_rematch(client, finished):
    a, _, _ = finished()
    stranger = SimpleNamespace(
        headers={"X-Guest-Id": str(uuid4())}, path=a.path, cmd={"ticket": a.cmd["ticket"]}
    )
    queue(client, stranger, "rematch", expected=404)
