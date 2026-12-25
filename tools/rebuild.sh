#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ARENA_SHA=$(git rev-parse HEAD)
ARENA_DIRTY=0
if [[ -n "$(git status --porcelain)" ]]; then ARENA_DIRTY=1; fi
export ARENA_SHA ARENA_DIRTY
exec docker compose up --build -d
