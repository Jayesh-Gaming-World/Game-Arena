"""Solo Hardcore Mode (feedback #134) doubles scores. The score limits must accept them."""

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute("TRUNCATE scores RESTART IDENTITY CASCADE")
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


@pytest.mark.parametrize("game", ["galaxy_blitz", "turbo_rush"])
def test_doubled_arcade_scores_are_accepted(client, game):
    response = client.post(
        "/api/scores", json={"player_name": "Hardcore", "score": 250_000, "platform": "web", "game": game}
    )
    assert response.status_code == 201, response.text
    assert response.json()["score"] == 250_000


def test_doubled_best_case_cricket_score_is_accepted(client):
    # 36 sixes plus the win bonus, doubled.
    response = client.post(
        "/api/cricket/scores",
        json={"player_name": "Hardcore", "score": 596, "platform": "web", "runs": 216,
              "sixes": 36, "overs": 6, "result": "won", "batted_first": True},
    )
    assert response.status_code == 201, response.text
    assert response.json()["score"] == 596
