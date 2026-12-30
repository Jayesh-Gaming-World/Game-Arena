"""Approved Maintainers role uses the live Owner identity, not a second login list."""
from app.approved_maintainers import (
    INITIAL_APPROVED_MAINTAINER_LOGINS,
    REPOSITORY_OWNER_LOGIN,
    is_approved_maintainer,
    is_repository_owner_login,
)
from app.contributors import OWNER_LOGIN, is_mcp_owner
from app.db import init_db
from app.mcp_oauth import READ, WRITE, Identity


def setup_module():
    init_db()


def test_initial_member_matches_the_seeded_repository_owner():
    assert REPOSITORY_OWNER_LOGIN == OWNER_LOGIN == "jayeshvenkat"
    assert INITIAL_APPROVED_MAINTAINER_LOGINS == (OWNER_LOGIN,)
    assert is_repository_owner_login("JayeshVenkat")
    assert not is_repository_owner_login("vsundramurthy")


def test_approved_maintainer_delegates_to_live_owner_authorization():
    owner = Identity("jayeshvenkat", "101", frozenset({READ, WRITE}))
    contributor = Identity("vsundramurthy", "303", frozenset({READ, WRITE}))
    reader = Identity("jayeshvenkat", "101", frozenset({READ}))
    assert is_approved_maintainer(owner) is True
    assert is_mcp_owner(owner) is True
    assert is_approved_maintainer(contributor) is False
    assert is_approved_maintainer(reader) is False
    assert is_approved_maintainer(None) is False
