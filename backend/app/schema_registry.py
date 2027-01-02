"""Explicit database startup composition.

Domain DDL runs in the single core transaction owned by db.init_db.
Feature initializers keep their established transactions and import timing.
Never call these functions from request handlers.
"""

from __future__ import annotations

from collections.abc import Callable

from psycopg import Connection

from app.schema_club import init_club_schema
from app.schema_identity import init_identity_schema, init_login_limits_schema
from app.schema_scores import init_scores_schema


def initialize_core_schema(
    connection: Connection,
    *,
    init_game_control: Callable[[Connection], None],
    init_test_suites_schema: Callable[[Connection], None],
) -> None:
    """Register the core domains in their dependency order, without committing."""
    init_game_control(connection)
    init_test_suites_schema(connection)
    init_club_schema(connection)
    init_identity_schema(connection)
    init_scores_schema(connection)
    init_login_limits_schema(connection)
    from app.tool_policy import init_schema as init_tool_policy
    init_tool_policy(connection)


def initialize_feature_schemas() -> None:
    """Run post-commit feature initializers, in the existing startup order.

    Imports deliberately remain lazy: feature modules depend on app.db.
    The wallet and tools imports precede wallet initialization as before.
    """
    from app.wallet import init_wallet
    from tools import init_tools

    init_wallet()
    from app.dev_ac_reload import init_dev_ac_reload

    init_dev_ac_reload()
    from app.boosts import init_boosts

    init_boosts()
    from app.boost_prices import init_boost_prices

    init_boost_prices()
    from app.garage import init_garage

    init_garage()
    from app.game_challenges import init_game_challenges

    init_game_challenges()
    init_tools()
    from app.presence import init_presence

    init_presence()
    from app.game_metrics import init_game_metrics

    init_game_metrics()
    from app.contributors import init_contributors

    init_contributors()
    from app.dev_secrets import init_dev_secrets

    init_dev_secrets()
    from app.pr_lifecycle import init_pr_lifecycle

    init_pr_lifecycle()
    from app.bot_collaboration import init_bot_collaboration

    init_bot_collaboration()
    from app.pr_inbox import init_pr_inbox

    init_pr_inbox()
    from app.agent_work import init_agent_work

    init_agent_work()
    from app.agent_management import init_agent_management
    from app.distributed_review import init_distributed_review

    init_agent_management()
    init_distributed_review()
    from app.bot_actions import init_bot_actions

    init_bot_actions()
    from app.dev_git_workflow import init_workflow_monitor

    init_workflow_monitor()
    from app.dev_agent_skillset import init_agent_skillset

    init_agent_skillset()
    from app.ci_queue import init_ci_queue

    init_ci_queue()

    # Build the lookup indexes after their tables exist and outside the core transaction.
    from app.user_lookup_indexes import ensure_user_lookup_indexes

    ensure_user_lookup_indexes()

    from app.review_knowledge import init_review_knowledge

    init_review_knowledge()
