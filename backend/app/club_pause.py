"""Shared pause handshake stored with each authoritative match."""

from fastapi import HTTPException

ACTIONS = {"pause", "resume"}


def clock(state, now):
    pause = state.get("pause")
    return pause["at"] if pause else now


def change(state, action, seat, now, eligible, cycle=None):
    """Return whether state changed and the duration of a completed pause."""
    if action not in ACTIONS:
        return False, 0
    pause = state.get("pause")
    if not eligible:
        raise HTTPException(409, "Match is no longer in play")
    if cycle is not None and (not pause or cycle != pause["cycle"]):
        return False, 0

    revision = state.get("pause_revision", 0) + 1
    extension = 0
    if action == "pause":
        if pause:
            if not pause["ready"][seat]:
                return False, 0
            pause["ready"][seat] = False
        else:
            state["pause"] = {
                "by": seat,
                "at": now,
                "ready": [False, False],
                "cycle": revision,
            }
    elif pause and not pause["ready"][seat]:
        pause["ready"][seat] = True
        if all(pause["ready"]):
            extension = max(0, now - pause["at"])
            state.pop("pause")
    else:
        return False, 0
    state["pause_revision"] = revision
    return True, extension


def response(state, ended=False):
    pause = None if ended else state.get("pause")
    return {
        "pauseState": {"by": pause["by"], "ready": pause["ready"]} if pause else None,
        "pauseCycle": pause["cycle"] if pause else None,
        "pauseRevision": state.get("pause_revision", 0),
    }
