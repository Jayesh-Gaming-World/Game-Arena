#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/backend"
python3 -m pip install -r requirements.txt
export PYTHONPATH="$ROOT/backend"
python3 -m pytest -q
