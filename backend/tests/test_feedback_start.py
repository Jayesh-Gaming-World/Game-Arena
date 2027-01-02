"""Two authorized writers can observe open feedback, but only one can start it."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi import HTTPException

from test_feedback_mcp import add_report, call, client, github, sign_in  # noqa: F401
from tools.feedback import FeedbackUpdate, apply_triage


@pytest.mark.parametrize("competitor", [("first", "sam"), ("second", "ryan")])
def test_only_one_mcp_start_wins_and_loser_cannot_change_metadata(client, competitor):
    fid = add_report(client)
    gate = Barrier(2)

    def start(login, actor):
        update = FeedbackUpdate(status="in_progress", fixer_actor=actor, author_note=login + "-" + actor)
        gate.wait(timeout=10)
        try:
            return apply_triage(fid, update, f"{login} (GitHub)", require_fixer_actor=True)
        except HTTPException as error:
            assert error.status_code == 409 and "already in progress" in error.detail
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda pair: start(*pair), [("first", "ryan"), competitor]))
    winner, = [row for row in results if row is not None]
    repeated = apply_triage(fid, FeedbackUpdate(status="in_progress", fixer_actor=winner.fixer_actor),
                            winner.fixer, require_fixer_actor=True)
    assert (repeated.fixer, repeated.fixer_actor, repeated.author_note, repeated.in_progress_at) == (
        winner.fixer, winner.fixer_actor, winner.author_note, winner.in_progress_at)


def test_mcp_active_handoff_requires_owner_or_maintainer(client, github):
    fid = add_report(client)
    owner = sign_in(client, github)[1]["access_token"]
    github["id"] = 202
    other = sign_in(client, github, "second-writer")[1]["access_token"]
    started = call(client, owner, "triage_feedback", id=fid, status="in_progress", fixer_actor="grok-bot")
    assert not started["isError"], started
    for edit in (dict(status="open"), dict(fixer_actor="sam"), dict(fixer=None),
                 dict(fixer="second-writer (GitHub)", fixer_actor="sam", status="in_progress")):
        blocked = call(client, other, "triage_feedback", id=fid, **edit)
        assert blocked["isError"], blocked
    handoff = call(client, owner, "triage_feedback", id=fid, fixer="second-writer (GitHub)", fixer_actor="sam")
    assert not handoff["isError"], handoff
    # Even the maintainer cannot silently take over with an ordinary start.
    assert call(client, owner, "triage_feedback", id=fid, status="in_progress", fixer_actor="grok-bot")["isError"]
    transferred = call(client, owner, "triage_feedback", id=fid, fixer="jayeshvenkat (GitHub)", fixer_actor="grok-bot")
    assert not transferred["isError"], transferred
    assert transferred["structuredContent"]["fixer_actor"] == "grok-bot"


@pytest.mark.parametrize("stored", ["second-writer", "second-writer (Google)"])
def test_mcp_fixer_identity_on_repeat_start_and_handoff(client, github, stored):
    github["id"] = 202
    token = sign_in(client, github, "second-writer")[1]["access_token"]
    should_block = stored.endswith("(Google)")
    for edit in ({"status": "in_progress"}, {"fixer": "second-writer (GitHub)"}):
        # Use a fresh assignment for each check. A repeat start retags the fixer.
        fid = add_report(client)
        started = call(client, token, "triage_feedback", id=fid, status="in_progress",
                       fixer=stored, fixer_actor="claude")
        assert not started["isError"], started
        result = call(client, token, "triage_feedback", id=fid, fixer_actor="claude", **edit)
        assert result["isError"] is should_block, result
        if not should_block:
            assert result["structuredContent"]["fixer"] == "second-writer (GitHub)"
