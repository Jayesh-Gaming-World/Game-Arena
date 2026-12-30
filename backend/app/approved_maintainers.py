"""Approved Maintainers role (feedback #369).

Live authorization uses the active Owner role of the authenticated GitHub
identity in the private contributor database, matching merged PR #379.
The repository owner login remains a separate owner-only identity for
protected contributor-row rules. The initial Approved Maintainer is the
seeded owner, so default behavior is unchanged.
"""
from __future__ import annotations

from app.contributors import OWNER_LOGIN, is_mcp_owner

REPOSITORY_OWNER_LOGIN = OWNER_LOGIN
# Documented initial member. Live checks do not authorize from this tuple;
# they re-read the active Owner role on every privileged call.
INITIAL_APPROVED_MAINTAINER_LOGINS = (OWNER_LOGIN,)


def is_repository_owner_login(login: str) -> bool:
    return (login or "").strip().lower() == REPOSITORY_OWNER_LOGIN


def is_approved_maintainer(identity, *, connection=None) -> bool:
    """True when the authenticated writer currently holds an active Owner role."""
    return is_mcp_owner(identity, connection=connection)
