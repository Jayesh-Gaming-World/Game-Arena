#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
python3 "$ROOT/backend/tests/conftest.py"
python3 -m pip install -r "$ROOT/backend/requirements.txt"
export PYTHONPATH="$ROOT/backend"
cd "$ROOT/backend"
# Parallel backend tests (feedback #250): pytest-xdist runs one worker per
# available CPU on this single runner. Each worker gets its own disposable
# database arena_test_<worker> (see backend/tests/conftest.py), so tests never
# share tables. Set PYTEST_XDIST_WORKERS=0 for the old single-process run.
workers="${PYTEST_XDIST_WORKERS:-auto}"
if [ "$workers" = "0" ]; then
  python3 -m pytest -q
else
  python3 -m pytest -q -n "$workers" --dist load
fi
