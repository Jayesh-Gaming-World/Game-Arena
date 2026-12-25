import logging

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import client_errors


def test_client_error_reports_are_bounded_and_redacted(monkeypatch, caplog):
    app = FastAPI()
    app.include_router(client_errors.router)
    monkeypatch.setattr(client_errors, "_counts", {})
    monkeypatch.setattr(client_errors, "BUILD", {"revision": "abc1234", "id": "known"})
    event = {"kind": "timeout", "phase": "startup", "retry": True, "build": "private-value"}
    path = "/api/client-error"
    with TestClient(app) as client, caplog.at_level(logging.WARNING, logger="uvicorn.error"):
        for _ in range(3):
            assert client.post(path, json=event).status_code == 204
        assert client.post(path, json={**event, "name": "private-value"}).status_code == 400
        assert client.post(path, json={**event, "kind": "bad"}).status_code == 400
        assert client.post(path, json={"data": "x" * 600}).status_code == 413
        assert client.post(path, content=b"hello").status_code == 415
    assert caplog.text.count("arena_client_error") == 1
    assert "private-value" not in caplog.text
    assert "abc1234" in caplog.text
