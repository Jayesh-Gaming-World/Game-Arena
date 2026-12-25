"""Backend tools that sit beside the FastAPI app."""

from app.retention import ensure_retention_schema
from tools.feedback import init_feedback, router as feedback_router

__all__ = ["feedback_router", "init_tools"]


def init_tools() -> None:
    init_feedback()
    ensure_retention_schema()
