#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is required. Start Postgres and set DATABASE_URL before starting the API." >&2
  exit 1
fi
cd "$ROOT"
npm run build
python3 -m pip install -r backend/requirements.txt
export PYTHONPATH="$ROOT/backend"
cd "$ROOT/backend"
exec python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8000
