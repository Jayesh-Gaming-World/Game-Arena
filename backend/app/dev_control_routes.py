"""Explicit registration for feedback, developer control-plane and MCP routes.

Keep their relative order before the game-control and presence routers.
Domain modules own the individual handlers and their authorization.
"""
from fastapi import FastAPI

from app.app_merge import router as app_merge_router
from app.dev_code_review import router as code_review_router
from app.dev_secrets import router as dev_secrets_router
from app.dev_feedback import router as dev_feedback_router
from app.dev_agent_communication import router as dev_agent_communication_router
from app.dev_agent_work import router as dev_agent_work_router
from app.dev_agent_management import router as dev_agent_management_router
from app.dev_test_suites import router as dev_test_suites_router
from app.dev_bot_actions import router as dev_bot_actions_router
from app.dev_git_workflow import webhook_router as workflow_webhook_router
from app.review_knowledge import router as review_knowledge_router
from app.ci_queue import router as ci_queue_router
from app.dev_agent_skillset import router as dev_agent_skillset_router
from app.pr_repair_provenance import router as pr_repair_provenance_router
from app.feedback_mcp import router as feedback_mcp_router
from app.mcp_oauth import router as mcp_oauth_router
from tools import feedback_router


def register_dev_control_routes(app: FastAPI) -> None:
    """Mount each control-plane router exactly once, without extra prefixes."""
    app.include_router(feedback_router)
    app.include_router(mcp_oauth_router)
    app.include_router(feedback_mcp_router)
    app.include_router(dev_feedback_router)
    app.include_router(dev_secrets_router)
    app.include_router(dev_agent_communication_router)
    app.include_router(dev_agent_work_router)
    app.include_router(dev_agent_management_router)
    app.include_router(dev_test_suites_router)
    app.include_router(dev_bot_actions_router)
    app.include_router(workflow_webhook_router)
    app.include_router(code_review_router)
    app.include_router(review_knowledge_router)
    app.include_router(ci_queue_router)
    app.include_router(dev_agent_skillset_router)
    app.include_router(pr_repair_provenance_router)
    app.include_router(app_merge_router)
