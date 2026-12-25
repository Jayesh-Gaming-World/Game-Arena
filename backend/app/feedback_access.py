"""Independent credentials for production feedback reads and reviewer actions."""
import os
import secrets


def _matches(value: str, token: str | None) -> bool:
    return bool(value and token and secrets.compare_digest(value.encode(), token.encode()))


def is_reader(token: str | None) -> bool:
    expected = os.environ.get("FEEDBACK_READ_TOKEN", "")
    return (len(expected.strip()) >= 32 and _matches(expected, token)
            and not _matches(expected, os.environ.get("FEEDBACK_REVIEW_TOKEN")))


def is_reviewer(token: str | None) -> bool:
    expected = os.environ.get("FEEDBACK_REVIEW_TOKEN", "")
    # Fail closed even if the reader accidentally gets the reviewer credential.
    return _matches(expected, token) and not _matches(expected, os.environ.get("FEEDBACK_READ_TOKEN"))
