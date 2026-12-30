#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
python3 "$ROOT/backend/tests/conftest.py"
# Feedback #381: backend/app/test_suites_catalog.json is not in git. Generate it
# fresh so the Test Suites tests read the current catalog. Never fail the suite
# here: the backend regenerates a missing catalog itself when Node is available.
if command -v node >/dev/null 2>&1; then
  node "$ROOT/tools/generate-test-catalog.mjs" >/dev/null || echo "warning: could not generate the test catalog" >&2
fi
python3 -m pip install -r "$ROOT/backend/requirements.txt"
export PYTHONPATH="$ROOT/backend"
cd "$ROOT/backend"
# PYTEST_JUNITXML (feedback #251) additionally writes the JUnit report used by
# the Test Suites telemetry reporter; pytest-xdist writes one combined report.
if [ -n "${PYTEST_JUNITXML:-}" ]; then
  export PYTEST_ADDOPTS="${PYTEST_ADDOPTS:+$PYTEST_ADDOPTS }--junitxml=$PYTEST_JUNITXML"
fi
# Optional arguments (feedback #317) select pytest files for path-scoped pull
# request runs; with no arguments every backend test runs, as on main.
# Parallel backend tests (feedback #250): pytest-xdist runs one worker per
# available CPU on this single runner. Each worker gets its own disposable
# database arena_test_<worker> (see backend/tests/conftest.py), so tests never
# share tables. Set PYTEST_XDIST_WORKERS=0 for the old single-process run.
# Scoped paths arrive repo-relative (backend/tests/x.py) but pytest runs from
# backend/, so strip the leading backend/ from each argument.
args=()
for a in "$@"; do args+=("${a#backend/}"); done
set -- ${args[@]+"${args[@]}"}
workers="${PYTEST_XDIST_WORKERS:-auto}"
if [ "$workers" = "0" ]; then
  python3 -m pytest -q "$@"
else
  python3 -m pytest -q -n "$workers" --dist load "$@"
fi
