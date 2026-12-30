#!/usr/bin/env python3
"""Advisory report of repeated review lessons that have no automated check.

Offline:
    python3 tools/lesson_promotion_report.py page1.json page2.json [--json]
    python3 tools/lesson_promotion_report.py - < page1.json
Database (read-only; uses DATABASE_URL):
    python3 tools/lesson_promotion_report.py --db [--json]

Always exits 0: this report never gates a pull request.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

THRESHOLD = 3

LABEL = re.compile(
    r"(?<!\w)(?:\*\*|__)?(automated[ -]check|rule|why|checks?)(?:\*\*|__)?\s*:(?:\*\*|__)?",
    re.IGNORECASE,
)
PR_REFERENCE = re.compile(
    r"https?://github\.com/[\w.-]+/[\w.-]+/pull/(\d+)"
    r"|\bPRs?\s*#(\d+)((?:\s*(?:,|&|and)\s*(?:PRs?\s*)?#\d+)*)",
    re.IGNORECASE,
)
PR_CITATION = re.compile(
    r"\(\s*(?:https?://github\.com/[\w.-]+/[\w.-]+/pull/\d+|PRs?\s*#\d+)"
    r"(?:\s*(?:,|&|and)\s*(?:PRs?\s*)?#\d+)*\s*\)",
    re.IGNORECASE,
)
CODE_EXT = r"(?:mjs|cjs|js|jsx|ts|tsx|py|sh)"
AUTOMATED_PATH = re.compile(
    r"""(?ix)^(?:
        (?:[\w./-]*/)?[\w-]+\.(?:test|spec|browser|e2e)\.CODEEXT
      | (?:[\w./-]*/)?test_[\w-]+\.py
      | (?:[\w./-]*/)?[\w-]+_tests?\.(?:py|go)
      | (?:[\w./-]*/)?(?:tests?|__tests__|e2e)/[\w./-]+\.CODEEXT
      | (?:backend/|client/)?tools/[\w./-]+\.CODEEXT
      | \.github/workflows/[\w.-]+\.ya?ml
      | (?:[\w./-]*/)?(?:eslint\.config\.CODEEXT|\.eslintrc(?:\.\w+)?|ruff\.toml)
    )$""".replace("CODEEXT", CODE_EXT)
)
AUTOMATED_COMMAND = re.compile(
    r"(?i)(?<![\w-])(?:"
    r"(?:python3?\s+-m\s+)?pytest\b"
    r"|playwright\s+test\b"
    r"|eslint\b"
    r"|ruff\s+check\b"
    r"|npm\s+(?:run\s+)?(?:lint|typecheck|test)(?::[\w-]+)?\b"
    r"|enforce-rules\b"
    r")"
)
NOT_AUTOMATED = re.compile(
    r"(?i)(?:"
    r"\b(?:todo|tbd)\b"
    r"|\b(?:should|could|will|would|needs?\s+to|plan(?:ned)?\s+to|propose[ds]?\s+to)\s+(?:add|create|write|build|implement)\b"
    r"|^\s*(?:add|create|write|build|implement)\b"
    r"|\b(?:no|missing|without)\s+(?:an?\s+)?(?:automated\s+)?(?:test|check|lint|tool)s?\b"
    r"|\bnot\s+(?:yet\s+)?(?:automated|covered|implemented|linked)\b"
    r"|\b(?:does\s+not|doesn't|do\s+not|don't)\s+(?:yet\s+)?exist\b"
    r"|^\s*(?:manual(?:ly)?|inspect|visually)\b"
    r")"
)
EQUIVALENT_FIELDS = ("automated_check", "automated_checks", "test_path", "test_paths", "automated_test")


def pr_numbers(text):
    found = []
    if not isinstance(text, str):
        return found
    for match in PR_REFERENCE.finditer(text):
        values = [match.group(1) or match.group(2)]
        if match.group(3):
            values.extend(re.findall(r"#(\d+)", match.group(3)))
        for value in values:
            number = int(value)
            if number not in found:
                found.append(number)
    return found


def split_lessons(text):
    if not isinstance(text, str):
        return []
    return [part.strip() for part in re.split(r"\s+\|\s+|(?=\n\s*(?:\*\*)?Rule\s*:)", text, flags=re.I) if part.strip()]


def sections(text):
    matches = list(LABEL.finditer(text))
    result = []
    prefix = text[: matches[0].start()] if matches else text
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        label = match.group(1).lower().replace("-", " ")
        if label == "checks":
            label = "check"
        result.append((label, text[match.end():end].strip()))
    return prefix.strip(), result


def rule_text(lesson):
    prefix, parts = sections(lesson)
    rules = [value for label, value in parts if label == "rule" and value]
    rule = rules[0] if rules else prefix
    rule = PR_CITATION.sub("", rule)
    return " ".join(rule.split()).strip()


def normalize(rule):
    return " ".join(re.findall(r"\w+", rule.casefold()))


def automated_references(text):
    """Return concrete test paths, tools or automated commands named by a check."""
    if not isinstance(text, str) or not text.strip():
        return []
    text = PR_CITATION.sub("", text).strip()
    if NOT_AUTOMATED.search(text):
        return []
    found = []
    punctuation = chr(96) + """*_\"'()[]{}<>,;"""
    for token in re.split(r"\s+", text):
        candidate = token.strip(punctuation)
        candidate = candidate.rstrip(".:!?" + punctuation)
        blob = re.match(r"https?://github\.com/[\w.-]+/[\w.-]+/(?:blob|tree)/[^/]+/(.+)", candidate)
        if blob:
            candidate = blob.group(1).split("#", 1)[0]
        candidate = candidate.split("::", 1)[0]
        if candidate.startswith("./"):
            candidate = candidate[2:]
        if AUTOMATED_PATH.fullmatch(candidate) and candidate not in found:
            found.append(candidate)
    if not found:
        for match in AUTOMATED_COMMAND.finditer(text):
            value = match.group(0)
            before = text[max(0, match.start() - 30):match.start()]
            if re.search(r"(?i)\b(?:no|without|not|never)\s+(?:run\s+|use\s+|using\s+)?[" + chr(96) + r"' ]*$", before):
                continue
            if value not in found:
                found.append(value)
    return found


def lesson_checks(lesson):
    _, parts = sections(lesson)
    found = []
    for label, value in parts:
        if label in ("check", "automated check"):
            for reference in automated_references(value):
                if reference not in found:
                    found.append(reference)
    return list(dict.fromkeys(found))


def item_checks(row):
    """Equivalent item-level fields. Existing feedback can record checks in implementation."""
    found = []
    implementation = row.get("implementation")
    if isinstance(implementation, str):
        found.extend(lesson_checks(implementation))
    for field in EQUIVALENT_FIELDS:
        value = row.get(field)
        values = value if isinstance(value, (list, tuple)) else [value]
        for entry in values:
            if isinstance(entry, str):
                found.extend(automated_references(entry))
    return list(dict.fromkeys(found))


def suggest_check(rule, checks, tags):
    # Prefer the lesson's own wording: tags belong to the whole feedback item and
    # may describe another lesson appended to that item.
    text = " ".join([rule, *checks]).casefold()
    tags = set(tags)
    if re.search(r"\b(lint|linter|eslint|ruff|naming|wording|terminology|rename|deprecated|hardcod\w*|design tokens|imports?|every copy|consistent copies|policy)\b", text):
        return "lint rule"
    if re.search(r"\b(ci|workflow|pipeline|deploy\w*|bundle|generated catalog|regenerate|viewport|screenshot)\b", text):
        return "CI step"
    if re.search(r"\b(test|simulate|assert|reconnect|desync|database|api)\b", " ".join(checks).casefold()):
        if re.search(r"\b(browser|desktop|mobile|phone|landscape)\b", text):
            return "CI step"
        return "unit test"
    if tags & {"ci", "ci-queue", "github-actions", "test-catalog", "delivery", "perf-load", "responsive-layout"}:
        return "CI step"
    if tags & {"docs", "visual-polish"}:
        return "lint rule"
    return "unit test"


def clean_tags(value):
    if not isinstance(value, (list, tuple, set)):
        return []
    return [tag.strip().lower() for tag in value if isinstance(tag, str) and tag.strip()]


def shorten(text, limit=160):
    text = "".join(ch if ch.isprintable() else " " for ch in text)
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def build_report(feedback, reviews=(), warnings=()):
    groups = {}

    def group_for(rule):
        key = normalize(rule)
        if not key:
            return None
        if key not in groups:
            groups[key] = {
                "rule": rule, "feedback": {}, "reviews": set(), "review_rule_ids": set(),
                "tags": set(), "checks": [], "linked": set(),
            }
        return groups[key]

    notices = list(warnings)
    unique = {}
    skipped = 0
    for row in feedback:
        if not isinstance(row, dict):
            skipped += 1
            continue
        learning = row.get("learning")
        if not isinstance(learning, str) or not learning.strip():
            continue
        identifier = row.get("id")
        if not isinstance(identifier, int) or isinstance(identifier, bool):
            skipped += 1
            continue
        unique.setdefault(identifier, row)

    for identifier in sorted(unique):
        row = unique[identifier]
        lessons = split_lessons(row["learning"])
        equivalent = item_checks(row)
        linked_prs = pr_numbers(row.get("pr_details"))
        for lesson in lessons:
            group = group_for(rule_text(lesson))
            if group is None:
                continue
            group["feedback"].setdefault(identifier, {
                "cited": set(pr_numbers(lesson)),
                "linked": linked_prs[0] if linked_prs else None,
            })
            group["tags"].update(clean_tags(row.get("tags")))
            group["checks"].extend(value for label, value in sections(lesson)[1] if label in ("check", "automated check"))
            group["linked"].update(lesson_checks(lesson))
            # An item-level marker is unambiguous only for a single-lesson item.
            if len(lessons) == 1:
                group["linked"].update(equivalent)

    for review in reviews:
        if not isinstance(review, dict) or not isinstance(review.get("rule"), str):
            skipped += 1
            continue
        review_id = review.get("id")
        for lesson in split_lessons(review["rule"]):
            group = group_for(rule_text(lesson))
            if group is None:
                continue
            group["tags"].update(clean_tags(review.get("tags")))
            group["checks"].extend(value for label, value in sections(lesson)[1] if label in ("check", "automated check"))
            group["linked"].update(lesson_checks(lesson))
            if isinstance(review_id, int):
                group["review_rule_ids"].add(review_id)
            hits = review.get("hits") or []
            if not isinstance(hits, list):
                skipped += 1
                continue
            for hit in hits:
                if isinstance(hit, dict) and isinstance(hit.get("pr_number"), int):
                    group["reviews"].add((hit["pr_number"], hit.get("review_id")))

    candidates = []
    repeated = 0
    covered = 0
    for group in groups.values():
        if not group["feedback"] and not group["reviews"]:
            continue
        by_pr = {}
        for entry in group["feedback"].values():
            for number in entry["cited"]:
                by_pr[number] = max(1, by_pr.get(number, 0))
        review_counts = {}
        for number, _review_id in group["reviews"]:
            review_counts[number] = review_counts.get(number, 0) + 1
        for number, count in review_counts.items():
            by_pr[number] = max(by_pr.get(number, 0), count)

        extra = 0
        for entry in group["feedback"].values():
            if entry["cited"]:
                continue
            linked = entry["linked"]
            if linked is not None:
                by_pr.setdefault(linked, 1)
            else:
                extra += 1
        repeat_count = sum(by_pr.values()) + extra
        if repeat_count < THRESHOLD:
            continue
        repeated += 1
        if group["linked"]:
            covered += 1
            continue
        feedback_ids = sorted(group["feedback"])
        review_ids = sorted(group["review_rule_ids"])
        identifier = feedback_ids[0] if feedback_ids else (
            f"review-rule-{review_ids[0]}" if review_ids else "review-rule-0"
        )
        tags = sorted(group["tags"])
        candidates.append({
            "id": identifier,
            "rule": shorten(group["rule"]),
            "tags": tags,
            "repeat_count": repeat_count,
            "suggested_check": suggest_check(group["rule"], group["checks"], tags),
            "feedback_ids": feedback_ids,
            "review_rule_ids": review_ids,
        })

    def order(item):
        identifier = item["id"]
        if isinstance(identifier, int):
            return (-item["repeat_count"], 0, identifier)
        return (-item["repeat_count"], 1, int(identifier.rsplit("-", 1)[1]))

    candidates.sort(key=order)
    if skipped:
        notices.append(f"Skipped {skipped} malformed record(s).")
    return {
        "advisory": True,
        "threshold": THRESHOLD,
        "lessons_analyzed": len(groups),
        "repeated_lessons": repeated,
        "already_automated": covered,
        "candidates": candidates,
        "warnings": notices,
    }


def read_exports(paths):
    feedback, reviews, warnings = [], [], []
    expected = 0
    for path in paths:
        raw = sys.stdin.read() if path == "-" else Path(path).read_text(encoding="utf-8")
        value = json.loads(raw)
        if isinstance(value, list):
            feedback.extend(value)
        elif isinstance(value, dict) and isinstance(value.get("feedback"), list):
            feedback.extend(value["feedback"])
            extra = value.get("reviews", [])
            if not isinstance(extra, list):
                raise ValueError("reviews must be a list")
            reviews.extend(extra)
            total = value.get("total_matching")
            if isinstance(total, int):
                expected = max(expected, total)
        else:
            raise ValueError("Expected a list_feedback JSON result or a list of feedback items.")
    seen = {row.get("id") for row in feedback if isinstance(row, dict) and isinstance(row.get("id"), int)}
    if expected > len(seen):
        warnings.append(
            f"Only {len(seen)} of {expected} feedback items were supplied; pass every list_feedback page for a complete report."
        )
    return feedback, reviews, warnings


def load_database(connection):
    """Load current feedback and review evidence in a read-only transaction."""
    connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
    connection.execute("SET LOCAL statement_timeout = '15s'")

    def exists(table):
        return connection.execute("SELECT to_regclass(%s) IS NOT NULL AS present", (table,)).fetchone()["present"]

    feedback = []
    for table in ("private_feedback", "feedback"):
        if exists(table):
            rows = connection.execute(
                f"""SELECT id, learning, tags, pr_details, implementation
                    FROM {table}
                    WHERE learning IS NOT NULL AND learning ~ '[^[:space:]]'
                    ORDER BY id"""
            ).fetchall()
            feedback.extend(dict(row) for row in rows)

    reviews = []
    warnings = []
    tables = ("review_knowledge_rules", "review_knowledge_sources", "review_knowledge_round_hits",
              "private_feedback", "feedback")
    if all(exists(table) for table in tables):
        backend = str(Path(__file__).resolve().parents[1] / "backend")
        if backend not in sys.path:
            sys.path.insert(0, backend)
        from app.review_knowledge import VALID_SOURCES

        rows = connection.execute(f"""
            WITH sources AS ({VALID_SOURCES})
            SELECT r.id, r.rule,
                   COALESCE((SELECT array_agg(DISTINCT t) FROM sources s,
                             unnest(s.tags) AS t WHERE s.rule_id=r.id), '{{}}') AS tags,
                   COALESCE((SELECT json_agg(json_build_object(
                                 'pr_number', h.pr_number, 'review_id', h.review_id)
                                 ORDER BY h.pr_number, h.review_id)
                             FROM review_knowledge_round_hits h WHERE h.rule_id=r.id), '[]'::json) AS hits
            FROM review_knowledge_rules r
            WHERE EXISTS (SELECT 1 FROM sources s WHERE s.rule_id=r.id)
              AND EXISTS (SELECT 1 FROM review_knowledge_round_hits h WHERE h.rule_id=r.id)
            ORDER BY r.id
        """).fetchall()
        reviews = [dict(row) for row in rows]
    else:
        warnings.append("Review knowledge tables are unavailable; only feedback learnings were analyzed.")
    return feedback, reviews, warnings


def read_database():
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise ValueError("DATABASE_URL is required for --db.")
    import psycopg
    from psycopg.rows import dict_row

    with psycopg.connect(url, row_factory=dict_row, connect_timeout=5) as connection:
        try:
            return load_database(connection)
        finally:
            connection.rollback()


def render(report):
    lines = [
        "Lesson promotion report (advisory only; never blocks a PR)",
        f"Lessons analyzed: {report['lessons_analyzed']}; repeated {report['threshold']}+ times: "
        f"{report['repeated_lessons']}; already automated: {report['already_automated']}; "
        f"candidates: {len(report['candidates'])}",
    ]
    if not report["candidates"]:
        lines.append("No repeated lessons need a new automated check.")
    for item in report["candidates"]:
        identifier = f"feedback {item['id']}" if isinstance(item["id"], int) else item["id"]
        tags = ", ".join(shorten(tag, 40) for tag in item["tags"]) or "none"
        lines.extend([
            "",
            f"- {identifier} | repeats: {item['repeat_count']} | suggested: {item['suggested_check']}",
            f"  Rule: {item['rule']}",
            f"  Tags: {tags}",
        ])
        if len(item["feedback_ids"]) > 1:
            lines.append("  Related feedback: " + ", ".join(map(str, item["feedback_ids"])))
    for warning in report["warnings"]:
        lines.append(f"Warning: {warning}")
    return "\n".join(lines)


class AdvisoryParser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError(message)


def main(argv=None):
    parser = AdvisoryParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("files", nargs="*", help="list_feedback JSON exports; '-' reads stdin")
    parser.add_argument("--db", action="store_true", help="read feedback and review hits from DATABASE_URL")
    parser.add_argument("--json", action="store_true", help="print JSON")
    try:
        args = parser.parse_args(argv)
        if args.db == bool(args.files):
            raise ValueError("Pass JSON export files or --db, but not both.")
        if args.files.count("-") > 1:
            raise ValueError("stdin can only be read once.")
        feedback, reviews, warnings = read_database() if args.db else read_exports(args.files)
        report = build_report(feedback, reviews, warnings)
        print(json.dumps(report, indent=2, ensure_ascii=False) if args.json else render(report))
    except Exception as error:  # advisory: never turn a report failure into a failed check
        # Do not print database exceptions or input contents; they may contain secrets.
        if isinstance(error, (ValueError, OSError)) and not isinstance(error, json.JSONDecodeError):
            detail = str(error)
        else:
            detail = type(error).__name__
        print(f"Warning: advisory lesson promotion report unavailable: {detail}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
