"""The CLI sends explicit requests only to the local gateway."""
import json

import httpx
import pytest

from app.cli import sandbox


@pytest.mark.parametrize("argv,payload", [
    (["sandbox", "status"], {"action": "status"}),
    (["sandbox", "status", "--agent", "dev"], {"action": "status", "actor": "dev"}),
    (["sandbox", "logs", "--agent", "dev"], {"action": "logs", "actor": "dev"}),
    (["agent", "start", "dev"], {"action": "start", "actor": "dev"}),
    (["exec", "--agent", "dev", "git status"], {"action": "exec", "actor": "dev", "command": "git status"}),
    (["test", "--agent", "dev", "a b"], {"action": "test", "actor": "dev", "path": "a b"}),
    (["build", "--agent", "dev"], {"action": "build", "actor": "dev"}),
])
def test_commands(argv, payload):
    assert sandbox.parse_args(argv) == (9000, payload)


@pytest.mark.parametrize("argv", [
    ["build"], ["test", "--agent", "dev"], ["sandbox", "logs"], ["agent", "start", ""],
    ["sandbox", "status", "--port", "65536"], ["sandbox", "status", "--port", "https://example.org"],
    ["sandbox", "status", "--url", "https://example.org"],
])
def test_bad_arguments(argv):
    with pytest.raises(SystemExit) as exc:
        sandbox.parse_args(argv)
    assert exc.value.code == 2


@pytest.mark.parametrize("status,result,code", [
    (200, {"ok": True, "output": "done\n"}, 0),
    (200, {"ok": False, "output": "failed"}, 1),
    (403, {"detail": "denied"}, 1),
    (307, {"detail": "redirect"}, 1),
])
def test_local_session(monkeypatch, capsys, status, result, code):
    requests = []

    def gateway(request):
        requests.append(request.url.path)
        assert str(request.url).startswith("http://127.0.0.1:8765/")
        assert request.headers["origin"] == "http://127.0.0.1:8765"
        assert "authorization" not in request.headers
        if request.method == "GET":
            return httpx.Response(200, json={"csrf": "csrf-key"}, headers={
                "Set-Cookie": "arena_gateway_session=cookie-key; Path=/local; HttpOnly",
            })
        assert request.method == "POST"
        assert request.headers["cookie"] == "arena_gateway_session=cookie-key"
        assert request.headers["x-gateway-csrf"] == "csrf-key"
        assert json.loads(request.content) == {"action": "build", "actor": "dev"}
        return httpx.Response(status, json=result, headers={"Location": "https://example.org"})

    client = httpx.Client

    def local_client(**kwargs):
        assert kwargs["trust_env"] is False
        return client(transport=httpx.MockTransport(gateway), **kwargs)

    monkeypatch.setattr(httpx, "Client", local_client)
    assert sandbox.main(["build", "--agent", "dev", "--port", "8765"]) == code
    assert requests == ["/local/session", "/local/sandbox"]
    out, err = capsys.readouterr()
    assert not (out if code else err)
    text = err if code else out
    if "output" in result:
        assert text == result["output"].rstrip() + "\n"
    else:
        assert json.loads(text) == result
