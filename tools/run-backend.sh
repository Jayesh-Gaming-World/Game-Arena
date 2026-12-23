#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/backend"
python3 -m pip install -r requirements.txt
export PYTHONPATH="$ROOT/backend"
export DATABASE_URL="${DATABASE_URL:-postgresql://minibasketball:minibasketball@127.0.0.1:5432/minibasketball}"
exec python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
