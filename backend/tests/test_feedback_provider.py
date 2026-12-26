import pytest
from fastapi.testclient import TestClient

from app import auth, db
from app.main import app
from tools.feedback import tag_provider

SESSION = {"X-Feedback-Session": "0f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f"}


@pytest.fixture()
def client(disposable_database) -> TestClient:
    db.init_db()
    with db.get_connection() as connection:
        connection.execute(
            "TRUNCATE login_limits, feedback, private_feedback, sessions, user_identities, users RESTART IDENTITY CASCADE"
        )
        connection.commit()
    with TestClient(app) as test_client:
        yield test_client


def sign_in(client, monkeypatch, provider):
    identity = lambda token: {"provider_user_id": token, "display_name": "Ada"}
    monkeypatch.setattr(auth, "verify_google", identity)
    monkeypatch.setattr(auth, "verify_facebook", identity)
    field = "id_token" if provider == "google" else "access_token"
    client.cookies.clear()
    result = client.post("/api/auth/login", json={"provider": provider, field: f"{provider}-ada"})
    assert result.status_code == 200, result.text
    return {"Authorization": "Bearer " + result.json()["token"]}


def send(client, name, headers):
    return client.post(
        "/api/feedback",
        headers=headers,
        json={"kind": "bug", "message": "Rim rattles", "platform": "web", "player_name": name},
    )


@pytest.mark.parametrize("provider,label", [("google", "Google"), ("facebook", "Facebook")])
@pytest.mark.parametrize("sent", [
    "Ada", "Ada ({label})", "Ada  ({lower})", "Ada (GitHub)",
])
def test_signed_in_report_is_tagged_once_from_the_session(client, monkeypatch, provider, label, sent):
    headers = sign_in(client, monkeypatch, provider)
    result = send(client, sent.format(label=label, lower=label.lower()), headers)
    assert result.status_code == 201, result.text
    assert result.json()["player_name"] == f"Ada ({label})"
    mine = client.get("/api/feedback/mine", headers=headers).json()
    assert [row["player_name"] for row in mine] == [f"Ada ({label})"]


def test_longest_name_keeps_the_whole_tag(client, monkeypatch):
    headers = sign_in(client, monkeypatch, "facebook")
    assert send(client, "n" * 24, headers).json()["player_name"] == "n" * 24 + " (Facebook)"
    assert send(client, "n" * 25, headers).status_code == 422


@pytest.mark.parametrize("sent,stored", [
    ("Ada", "Ada"),
    ("jayeshVenkat (GitHub)", "jayeshVenkat (GitHub)"),
    ("Ada (google)", "Ada (Google)"),
    ("   ", "Player"),
])
def test_guest_names_are_kept_as_sent(client, sent, stored):
    assert send(client, sent, SESSION).json()["player_name"] == stored


@pytest.mark.parametrize("bad", ["Ada (Admin)", "Ada (Google) (Google)", "Ada (Google) x", "<b> (Google)", "n" * 25])
def test_other_parentheses_and_long_names_are_rejected(client, bad):
    assert send(client, bad, SESSION).status_code == 422


@pytest.mark.parametrize("provider,label", [("github", "GitHub"), ("apple", "Apple"), ("google", "Google")])
def test_tag_provider_never_doubles(provider, label):
    assert tag_provider("Ada", provider) == f"Ada ({label})"
    assert tag_provider(f"Ada ({label})", provider) == f"Ada ({label})"
