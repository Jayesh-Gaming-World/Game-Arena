"""Validate file coverage for GitHub review. Self-release is disabled."""

from app import distributed_review as review
from app.distributed_review import DistributedReviewError


def reserve(identity, args):
    """Fail closed for clients that still call the former self-release endpoint."""
    raise DistributedReviewError("Independent review is required for every PR. Self-release is disabled.")


def _protected(files, count):
    if len(files) != count:
        raise DistributedReviewError("Incomplete file list.")
    paths = set()
    for entry in files:
        if not isinstance(entry, dict) or not isinstance(entry.get("filename"), str) or not entry["filename"]:
            raise DistributedReviewError("Invalid PR file.")
        paths.add(entry["filename"])
        if entry.get("status") == "renamed" or "previous_filename" in entry:
            previous = entry.get("previous_filename")
            if not isinstance(previous, str) or not previous:
                raise DistributedReviewError("Invalid original PR path.")
            paths.add(previous)
    return any(review._is_rule_file(path) for path in paths)
