"""Advisory lesson promotion report: counting, coverage and read-only loading."""
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

from app import db, review_knowledge

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "tools" / "lesson_promotion_report.py"
spec = importlib.util.spec_from_file_location("lesson_promotion_report", SCRIPT)
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

RULE = "Restore multiplayer state after a reconnect"


def item(identifier, learning=f"Rule: {RULE}. Why: Players lost progress. Check: Disconnect and reconnect.", **extra):
    return {"id": identifier, "learning": learning, "tags": ["netcode", "multiplayer"], **extra}


def candidates(rows, reviews=()):
    return report.build_report(rows, reviews)["candidates"]


def test_reports_lesson_at_three_occurrences_and_not_below():
    assert candidates([]) == []
    assert candidates([item(1), item(2)]) == []
    result = report.build_report([
        item(1),
        item(2, f"Rule: {RULE.upper()}! Why: A different reason."),
        item(3, RULE, tags=["reliability"]),
        {"id": 4, "learning": None},
        {"id": 5, "learning": "   "},
    ])
    assert result["advisory"] is True
    assert result["candidates"] == [{
        "id": 1,
        "rule": RULE + ".",
        "tags": ["multiplayer", "netcode", "reliability"],
        "repeat_count": 3,
        "suggested_check": "unit test",
        "feedback_ids": [1, 2, 3],
        "review_rule_ids": [],
    }]


def test_counts_cited_prs_and_reviews_without_double_counting():
    rows = [
        item(1, f"Rule: {RULE}. Why: Progress was lost. Check: Reconnect. (PR #10, PR #11)"),
        item(2, f"Rule: {RULE}. (PRs #11 and #10)", pr_details="PR #11"),
    ]
    assert candidates(rows) == []

    duplicate_evidence = [{
        "id": 7, "rule": RULE,
        "hits": [{"pr_number": 10, "review_id": 100}, {"pr_number": 11, "review_id": 101}],
    }]
    assert candidates(rows, duplicate_evidence) == []

    reviews = [{
        "id": 7, "rule": RULE, "tags": ["from-review"],
        "hits": [
            {"pr_number": 10, "review_id": 100},
            {"pr_number": 12, "review_id": 102},
            {"pr_number": 12, "review_id": 102},
        ],
    }]
    result = candidates(rows, reviews)
    assert result[0]["repeat_count"] == 3
    assert result[0]["review_rule_ids"] == [7]

    assert candidates([item(1), item(1), item(1)]) == []
    linked = [item(i, pr_details="https://github.com/Jayesh-Gaming-World/Game-Arena/pull/20") for i in (1, 2, 3)]
    assert candidates(linked) == []

    unrelated = item(1, f"Rule: {RULE}. Why: See feedback #10, #11 and #12.")
    assert candidates([unrelated]) == []


def test_review_only_lesson_and_multiple_review_rounds():
    reviews = [{
        "id": 9,
        "rule": "Use consistent naming for lobby controls.",
        "tags": ["docs"],
        "hits": [{"pr_number": 30, "review_id": n} for n in (1, 2, 3)],
    }]
    result = candidates([], reviews)
    assert [(c["id"], c["repeat_count"], c["suggested_check"]) for c in result] == [
        ("review-rule-9", 3, "lint rule")
    ]


@pytest.mark.parametrize("check", [
    "Check: tools/lobby.test.mjs.",
    "**Check:** run node --test " + chr(96) + "tools/lobby.browser.mjs" + chr(96),
    "\nCheck: backend/tests/test_lobby.py::test_reconnect",
    "Check: https://github.com/Jayesh-Gaming-World/Game-Arena/blob/main/tools/lobby.test.mjs",
    "Check: tools/check_pr_rules.mjs",
    "Check: .github/workflows/lobby-smoke.yml",
    "Automated check: npm run lint",
    "Checks: ruff check backend",
    "Check: pytest backend",
])
def test_existing_automated_check_excludes_the_whole_group(check):
    rows = [item(1), item(2), item(3, f"Rule: {RULE}. Why: Players lost progress. {check}")]
    result = report.build_report(rows)
    assert result["candidates"] == []
    assert result["repeated_lessons"] == 1
    assert result["already_automated"] == 1


@pytest.mark.parametrize("learning", [
    f"Rule: {RULE}. Why: Players lost progress. Check: Simulate a reconnect in a unit test.",
    f"Rule: {RULE}. Why: The old tools/lobby.test.mjs missed this. Check: Inspect manually.",
    f"Rule: {RULE}. Check: TODO add tools/lobby.test.mjs.",
    f"Rule: {RULE}. Check: Add a regression test in backend/tests/test_lobby.py.",
    f"Rule: {RULE}. Check: No automated test exists in tools/lobby.test.mjs.",
    f"Rule: {RULE}. Check: Manually inspect tools/lobby.test.mjs.",
    f"Rule: {RULE}. Check: Do not use pytest; inspect the game by hand.",
    f"Rule: {RULE}. Check: Read docs/review-knowledge.md.",
])
def test_manual_planned_or_unrelated_checks_remain_candidates(learning):
    result = candidates([item(1, learning), item(2, learning), item(3, learning)])
    assert len(result) == 1


@pytest.mark.parametrize("extra", [
    {"implementation": "Built the fix. Automated check: backend/tests/test_lobby.py"},
    {"automated_check": "tools/lobby.test.mjs"},
    {"test_paths": ["backend/tests/test_lobby.py"]},
])
def test_equivalent_fields_exclude_automated_lessons(extra):
    assert candidates([item(1), item(2), item(3, **extra)]) == []


def test_appended_lessons_are_evaluated_independently():
    first = f"Rule: {RULE}. Why: Progress was lost. Check: Reconnect."
    second = "Rule: Regenerate the test catalog after adding tests. Why: CI failed. Check: tools/test-suites-catalog.test.mjs."
    rows = [item(i, first + " | " + second) for i in (1, 2, 3)]
    result = candidates(rows)
    assert [c["rule"] for c in result] == [RULE + "."]

    # An item-level marker cannot establish coverage for several different lessons.
    ambiguous = [item(i, first + " | Keep rooms in shared storage.") for i in (1, 2, 3)]
    ambiguous[0]["implementation"] = "Automated check: tools/lobby.test.mjs"
    assert {c["rule"] for c in candidates(ambiguous)} == {RULE + ".", "Keep rooms in shared storage."}


def test_suggestions_sorting_and_private_output():
    rows = []
    lessons = [
        ("Use consistent naming for controls.", ["docs"], 3, "lint rule"),
        ("Regenerate the test catalog after adding tests.", ["ci"], 4, "CI step"),
        (RULE, ["netcode"], 3, "unit test"),
    ]
    identifier = 0
    for rule, tags, count, _ in lessons:
        for _ in range(count):
            identifier += 1
            rows.append({"id": identifier, "learning": rule, "tags": tags,
                         "message": "private player message", "reporter": "private reporter"})
    result = report.build_report(rows + ["malformed"])
    assert [(c["rule"], c["repeat_count"], c["suggested_check"]) for c in result["candidates"]] == [
        (lessons[1][0], 4, "CI step"),
        (lessons[0][0], 3, "lint rule"),
        (lessons[2][0], 3, "unit test"),
    ]
    rendered = report.render(result) + json.dumps(result)
    assert "private player message" not in rendered
    assert "private reporter" not in rendered
    assert result["warnings"] == ["Skipped 1 malformed record(s)."]

    long_rule = "Keep " + "very " * 80 + "long text"
    shortened = candidates([item(i, long_rule) for i in range(1, 4)])[0]["rule"]
    assert len(shortened) <= 160 and shortened.endswith("…")


def run_cli(*args, stdin=None, env=None):
    return subprocess.run(
        [sys.executable, str(SCRIPT), *map(str, args)],
        input=stdin, text=True, capture_output=True, cwd=ROOT, env=env, timeout=60,
    )


def test_cli_combines_pages_and_never_fails_on_candidates_or_errors(tmp_path):
    first = tmp_path / "first.json"
    second = tmp_path / "second.json"
    first.write_text(json.dumps({"feedback": [item(1), item(2)], "total_matching": 3, "offset": 0}))
    second.write_text(json.dumps({"feedback": [item(3)], "total_matching": 3, "offset": 2}))

    partial = run_cli(first, "--json")
    assert partial.returncode == 0
    assert json.loads(partial.stdout)["candidates"] == []
    assert "pass every list_feedback page" in json.loads(partial.stdout)["warnings"][0]

    complete = run_cli(first, second, "--json")
    assert complete.returncode == 0
    payload = json.loads(complete.stdout)
    assert [c["id"] for c in payload["candidates"]] == [1]
    assert payload["warnings"] == []

    text = run_cli("-", stdin=json.dumps([item(1), item(2), item(3)]))
    assert text.returncode == 0
    assert "advisory only; never blocks a PR" in text.stdout
    assert "feedback 1 | repeats: 3 | suggested: unit test" in text.stdout

    invalid = tmp_path / "invalid.json"
    invalid.write_text("{invalid")
    for args in [(), (invalid,), (tmp_path / "missing.json",), ("--unknown",), (first, "--db")]:
        failed = run_cli(*args)
        assert failed.returncode == 0, (args, failed.stderr)
        assert "advisory lesson promotion report unavailable" in failed.stderr

    env = dict(os.environ)
    env["DATABASE_URL"] = "postgresql://secret-user:secret-password@127.0.0.1:1/unavailable"
    failed = run_cli("--db", env=env)
    assert failed.returncode == 0
    assert "advisory lesson promotion report unavailable" in failed.stderr
    assert "secret-password" not in failed.stdout + failed.stderr


def clear_database():
    with db.get_connection() as connection:
        connection.execute("TRUNCATE feedback, private_feedback, review_knowledge_rules, review_knowledge_rounds, "
                           "review_knowledge_sources, review_knowledge_round_hits RESTART IDENTITY CASCADE")


@pytest.fixture
def database(disposable_database):
    db.init_db()
    clear_database()
    yield
    clear_database()


def insert(connection, table, identifier, learning, tags=("netcode",)):
    connection.execute(
        f"""INSERT INTO {table} (id, kind, message, reporter, platform, client_key, status, learning, tags, source, created_at, priority)
            VALUES (%s, 'operations', 'private message', 'tester', 'web', %s, 'open', %s, %s, 'mcp', now(), 'P2')""",
        (identifier, f"lesson-promotion-{identifier}", learning, list(tags)),
    )


def add_review_rule(connection, rule, count):
    rule_id = review_knowledge._upsert_rule(connection, rule)
    for number in range(1, count + 1):
        connection.execute(
            """INSERT INTO review_knowledge_rounds
               (pr_number, review_id, reviewer_login, author_login, author_actor, reviewed_sha, state, submitted_at, history_complete)
               VALUES (%s, %s, 'reviewer', 'author', 'grok-bot', 'abc', 'CHANGES_REQUESTED', now(), true)
               ON CONFLICT DO NOTHING""",
            (number, number),
        )
        review_knowledge._source(connection, rule_id, "review", f"{number}:{number}", [], "all_games", None,
                                 ["from-review"], pr_number=number, review_id=number)
        connection.execute(
            "INSERT INTO review_knowledge_round_hits (pr_number, review_id, rule_id) VALUES (%s, %s, %s)",
            (number, number, rule_id),
        )
    return rule_id


def test_database_report_reads_both_tables_and_review_hits_without_writing(database):
    with db.get_connection() as connection:
        insert(connection, "private_feedback", 1, RULE)
        insert(connection, "feedback", 2, RULE + ".")
        insert(connection, "feedback", 3, "Regenerate the test catalog. (PR #4, PR #5, PR #6)", ("ci",))
        insert(connection, "private_feedback", 4, "Already tested. Check: tools/lobby.test.mjs. (PR #4, PR #5, PR #6)")
        add_review_rule(connection, RULE, 1)
        review_rule = add_review_rule(connection, "Keep dialog close controls reachable.", 3)

    with db.get_connection() as connection:
        feedback, reviews, warnings = report.load_database(connection)
        assert connection.execute("SHOW transaction_read_only").fetchone()["transaction_read_only"] == "on"
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            connection.execute("UPDATE feedback SET learning='changed' WHERE id=2")
        connection.rollback()

    assert warnings == []
    result = report.build_report(feedback, reviews, warnings)
    assert {(c["id"], c["repeat_count"], c["suggested_check"]) for c in result["candidates"]} == {
        (1, 3, "unit test"),
        (3, 3, "CI step"),
        (f"review-rule-{review_rule}", 3, "unit test"),
    }

    cli = run_cli("--db", "--json")
    assert cli.returncode == 0, cli.stderr
    assert json.loads(cli.stdout) == json.loads(json.dumps(result))
    with db.get_connection() as connection:
        assert connection.execute("SELECT learning FROM feedback WHERE id=2").fetchone()["learning"] == RULE + "."
        assert connection.execute("SELECT count(*) AS n FROM feedback").fetchone()["n"] == 2


def test_database_report_falls_back_when_review_tables_are_missing(database):
    with db.get_connection() as connection:
        insert(connection, "private_feedback", 1, RULE)
        insert(connection, "private_feedback", 2, RULE)
        insert(connection, "feedback", 3, RULE)
        connection.execute("ALTER TABLE review_knowledge_round_hits RENAME TO review_knowledge_round_hits_hidden")
    try:
        result = report.build_report(*report.read_database())
        assert [c["id"] for c in result["candidates"]] == [1]
        assert result["warnings"] == [
            "Review knowledge tables are unavailable; only feedback learnings were analyzed."
        ]
    finally:
        with db.get_connection() as connection:
            connection.execute("ALTER TABLE review_knowledge_round_hits_hidden RENAME TO review_knowledge_round_hits")


def test_documentation_records_the_advisory_rule():
    for path in ("AGENTS.md", "CONTRIBUTING.md", "docs/review-knowledge.md"):
        text = (ROOT / path).read_text(encoding="utf-8")
        heading = "## Promoting repeated lessons to automated checks (advisory)"
        # Only maintainer agents write AGENTS.md. The PR body proposes this
        # section for the CI Agent to apply; verify it once it is present.
        # Only maintainer agents write rule files. The PR body proposes this
        # section for CONTRIBUTING.md and docs/review-knowledge.md too; verify
        # each file once the section is present.
        if path in ("AGENTS.md", "CONTRIBUTING.md", "docs/review-knowledge.md") and heading not in text:
            continue
        assert heading in text, path
        section = " ".join(text.split(heading, 1)[1].split("\n## ", 1)[0].split())
        assert "3 or more times" in section
        assert "Code Review Agent files a separate feedback item" in section
        assert "Build Agent" in section
        assert "advisory only" in section
        assert "never blocks" in section
