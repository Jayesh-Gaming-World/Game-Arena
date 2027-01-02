"""Control agent sandboxes through the local Game Arena gateway."""
import argparse
import json
import sys

import httpx


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="game-arena", description=__doc__,
        epilog="Start the gateway with game-arena gateway [--port PORT] [--routes FILE].",
    )
    commands = parser.add_subparsers(required=True)
    sandbox = commands.add_parser("sandbox").add_subparsers(required=True)
    agent = commands.add_parser("agent").add_subparsers(required=True)

    for group, action in ((sandbox, "status"), (sandbox, "logs"), (agent, "start"),
                          (commands, "exec"), (commands, "test"), (commands, "build")):
        command = group.add_parser(action, allow_abbrev=False)
        command.set_defaults(action=action)
        command.add_argument("--port", type=int, default=9000, help="Loopback gateway port (default 9000)")
        if action == "start":
            command.add_argument("actor", metavar="NAME")
        else:
            command.add_argument("--agent", dest="actor", metavar="NAME", required=action != "status")
        if action == "exec":
            command.add_argument("command", help="One quoted command to run inside the sandbox")
        if action == "test":
            command.add_argument("path")

    args = vars(parser.parse_args(argv))
    port = args.pop("port")
    if not 1024 <= port <= 65535:
        parser.error("Choose a port between 1024 and 65535.")
    payload = {key: value for key, value in args.items() if value is not None}
    if any(not value.strip() for value in payload.values()):
        parser.error("Agent, command and path values must be nonempty.")
    return port, payload


def main(argv=None):
    port, payload = parse_args(argv)
    origin = f"http://127.0.0.1:{port}"
    try:
        with httpx.Client(base_url=origin, trust_env=False, follow_redirects=False,
                          headers={"Origin": origin}, timeout=240) as client:
            session = client.get("/local/session").raise_for_status().json()
            token = session.get("csrf") if isinstance(session, dict) else None
            if not isinstance(token, str) or not token:
                raise ValueError
            response = client.post("/local/sandbox", json=payload, headers={"X-Gateway-CSRF": token})
            result = response.json()
            if not isinstance(result, dict):
                raise ValueError
    except (httpx.HTTPError, ValueError, RecursionError):
        print(f"Could not complete the request. Check the local gateway at {origin}.", file=sys.stderr)
        return 1

    failed = not response.is_success or result.get("ok") is False
    output = result.get("output")
    if not isinstance(output, str) or not output:
        output = json.dumps(result, indent=2)
    print(output, end="" if output.endswith("\n") else "\n", file=sys.stderr if failed else sys.stdout)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
