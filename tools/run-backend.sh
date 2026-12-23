#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="$ROOT/.venv"
if [[ ! -x "$VENV/bin/python" ]]; then
  python3 -m venv "$VENV"
fi
"$VENV/bin/python" -m pip install -q -r "$ROOT/backend/requirements.txt"
export PYTHONPATH="$ROOT/backend"
export DATABASE_URL="${DATABASE_URL:-postgresql://minibasketball:minibasketball@127.0.0.1:5432/minibasketball}"
exec "$VENV/bin/python" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
