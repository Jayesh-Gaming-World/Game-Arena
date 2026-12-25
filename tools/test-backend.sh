#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
python3 "$ROOT/backend/tests/conftest.py"
python3 -m pip install -r "$ROOT/backend/requirements.txt"
export PYTHONPATH="$ROOT/backend"
cd "$ROOT/backend"
python3 -m pytest -q
