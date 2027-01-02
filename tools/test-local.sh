#!/usr/bin/env bash
# The host only needs Git and Docker. No published ports or application volumes.
set -euo pipefail
cd "$(dirname "$0")/.."
mode=${1:-quick}
jobs=${2:-3}
if [[ $# -gt 2 || ! "$mode" =~ ^(quick|full)$ || ! "$jobs" =~ ^[1-4]$ ]]; then
  echo 'Usage: bash tools/test-local.sh [quick|full] [browser workers 1-4]' >&2
  exit 2
fi
report=$(mktemp -d "${TMPDIR:-/tmp}/arena-tests.XXXXXXXX")
mkdir "$report/results"
echo "Test output: $report"
revision=$(git rev-parse HEAD)
changes=$(git status --porcelain)
dirty=0
if [[ -n "$changes" ]]; then dirty=1; fi
start=$SECONDS
if ! docker build -f tools/local-test.Dockerfile --iidfile "$report/image" \
  --build-arg ARENA_SHA="$revision" --build-arg ARENA_DIRTY="$dirty" . >"$report/build.log" 2>&1; then
  tail -40 "$report/build.log" >&2
  exit 1
fi
db=$(docker run -d --rm --network none --tmpfs /var/lib/postgresql/data:rw,size=1g \
  -e POSTGRES_USER=arena_ci -e POSTGRES_PASSWORD=local_ci_only -e POSTGRES_DB=arena_test postgres:16)
cleanup() {
  if [[ -s "$report/runner" ]]; then docker rm -f "$(cat "$report/runner")" >/dev/null 2>&1 || true; fi
  docker stop --timeout 5 "$db" >/dev/null
  echo "Total $((SECONDS-start))s including setup and cleanup. Results: $report"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
docker exec "$db" bash -ec '
  for i in {1..60}; do
    if pg_isready -q -h 127.0.0.1 -U arena_ci -d arena_test; then exit 0; fi
    sleep 0.5
  done
  exit 1'
echo "Setup $((SECONDS-start))s. Running $mode on $revision with $jobs browser workers."
docker run --rm --init --cidfile "$report/runner" --network "container:$db" --shm-size 1g \
  --mount "type=bind,src=$report/results,dst=/results" \
  -e TEST_DATABASE_URL=postgres://arena_ci:local_ci_only@127.0.0.1:5432/arena_test \
  "$(cat "$report/image")" node tools/local-tests.mjs "$mode" "$jobs"
