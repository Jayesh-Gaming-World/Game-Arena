"""Verify the mandatory cache-header coverage in the *complete* pytest run.

The previous security job executed these tests twice: once with the full suite,
then again to prove none of the web-build-dependent cases had been skipped.
Checking the full run's JUnit report preserves that gate without a second run.
The report is produced centrally by pytest, including when using pytest-xdist.
"""
import argparse
import ast
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


CACHE_TEST = Path(__file__).resolve().parents[1] / "backend/tests/test_cache_headers.py"
# Current suite contains 13 cases (including parametrized cases). A future
# intentional reduction must update this guard instead of silently passing.
MIN_CACHE_CASES = 13


def required_functions(source):
    tree = ast.parse(source.read_text(encoding="utf-8"), filename=str(source))
    return {
        node.name
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        and node.name.startswith("test_")
    }


def verify(report, source=CACHE_TEST):
    expected = required_functions(source)
    if not expected:
        raise ValueError("No cache-header test functions were found")
    root = ET.parse(report).getroot()
    if root.tag not in {"testsuite", "testsuites"}:
        raise ValueError("Expected a pytest JUnit testsuite report")
    cases = [
        case
        for case in root.iter("testcase")
        if case.get("classname", "").split(".")[-1] == source.stem
    ]
    if len(cases) < MIN_CACHE_CASES:
        raise ValueError(
            f"Expected at least {MIN_CACHE_CASES} cache-header cases, got {len(cases)}"
        )

    names = set()
    functions = set()
    for case in cases:
        name = case.get("name", "")
        identity = (case.get("classname"), name)
        if not name or identity in names:
            raise ValueError(f"Missing or duplicate cache-header test result: {name!r}")
        names.add(identity)
        functions.add(name.split("[", 1)[0])
        # Pytest records skips (including expected failures), failures and
        # fixture/teardown errors as child elements in JUnit.
        for outcome in ("skipped", "failure", "error"):
            if case.find(outcome) is not None:
                raise ValueError(f"Cache-header test {name!r} reported {outcome}")
    missing = expected - functions
    if missing:
        raise ValueError(f"Missing cache-header tests: {', '.join(sorted(missing))}")
    return len(cases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("junit_report", type=Path)
    args = parser.parse_args()
    try:
        count = verify(args.junit_report)
    except (OSError, ValueError, SyntaxError, ET.ParseError) as error:
        print(f"Cache-header verification failed: {error}", file=sys.stderr)
        return 1
    print(f"Verified all {count} cache-header cases passed in the full backend suite.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
