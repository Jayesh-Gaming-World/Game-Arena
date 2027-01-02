"""Rejected request bodies get a readable 422, whatever the rejected value was."""
import json

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import app

GUEST = {"X-Guest-Id": "validation-guest-0001", "Content-Type": "application/json"}
TURBO = '{"event_id": "event-0001", "distance": %s}'
SCORE = '{"player_name": "Ada", "score": %s, "platform": "web", "shots_made": 1, "shots_taken": 1}'
FEEDBACK = '{"kind": "bug", "message": %s, "platform": "web"}'


@pytest.fixture()
def client(disposable_database):
    db.init_db()
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.mark.parametrize("value", ["NaN", "Infinity", "-1e999", '"a\\ud800"', '{"x": [NaN]}'])
@pytest.mark.parametrize("path, body, field", [
    ("/api/wallet/turbo", TURBO, "distance"),
    ("/api/scores", SCORE, "score"),
    ("/api/feedback", FEEDBACK, "message"),
], ids=["wallet", "score", "feedback"])
def test_values_json_cannot_repeat_are_refused_with_422(client, path, body, field, value):
    response = client.post(path, headers=GUEST, content=body % value)
    assert response.status_code == 422, response.text
    assert response.headers["content-type"] == "application/json"
    problems = [item for item in response.json()["detail"] if item["loc"] == ["body", field]]
    # The client shows `msg`, so it must stay a sentence.
    assert problems and all(item["msg"] and item["type"] for item in problems)


def test_an_unknown_field_name_that_cannot_be_encoded_is_refused_with_422(client):
    body = '{"game": "basketball", "boost": "retry_shot", "a\\ud800": 1}'
    response = client.post("/api/wallet/boosts/low-ac-tap", headers=GUEST, content=body)
    assert response.status_code == 422, response.text
    assert response.json()["detail"][0]["msg"]


def test_ordinary_validation_errors_are_unchanged(client):
    response = client.post("/api/wallet/turbo", headers=GUEST, content=json.dumps({"event_id": "event-0001", "distance": "far"}))
    assert response.status_code == 422
    assert response.json() == {"detail": [{
        "type": "int_parsing", "loc": ["body", "distance"], "input": "far",
        "msg": "Input should be a valid integer, unable to parse string as an integer",
    }]}
