#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required to run backend tests against Postgres." >&2
  exit 1
fi
python3 -m pip install -r "$ROOT/backend/requirements.txt"
export PYTHONPATH="$ROOT/backend"
cd "$ROOT/backend"
python3 -m pytest -q
