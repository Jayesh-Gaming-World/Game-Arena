"""Scheduled retention cleanup entry point.

Usage (from the backend/ directory, with DATABASE_URL set):

    python -m tools.cleanup_retention --dry-run
    python -m tools.cleanup_retention
    python -m tools.cleanup_retention --closed-report-days 90

Exit codes: 0 success, 2 invalid configuration, 1 database or other failure.
Only counts are printed; no tokens, report text or player names are logged.
"""

from __future__ import annotations

import argparse
import json
import sys

from app.retention import RetentionConfigError, closed_report_days, run_retention_cleanup


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Purge expired sessions and aged closed private reports.")
    parser.add_argument("--dry-run", action="store_true", help="Report what would be removed without deleting.")
    parser.add_argument(
        "--closed-report-days",
        type=int,
        default=None,
        help="Override RETENTION_CLOSED_REPORT_DAYS (default 90).",
    )
    args = parser.parse_args(argv)
    try:
        closed_report_days(args.closed_report_days)
        result = run_retention_cleanup(dry_run=args.dry_run, closed_days=args.closed_report_days)
    except RetentionConfigError as error:
        print(f"retention cleanup: {error}", file=sys.stderr)
        return 2
    except Exception as error:  # noqa: BLE001 - report failure to the scheduler without a traceback of data
        print(f"retention cleanup failed: {type(error).__name__}", file=sys.stderr)
        return 1
    print(json.dumps(result.as_dict(), sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
