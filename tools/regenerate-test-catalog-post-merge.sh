#!/usr/bin/env bash
# Post-merge test catalog regeneration on main (feedback #379).
#
# Run by .github/workflows/test-catalog-post-merge.yml after every push to main
# through the main workflow. Pull requests never commit
# backend/app/test_suites_catalog.json; this job is the only writer.
#
# - Checks out the latest origin/main, regenerates the catalog and commits only
#   when the file changed.
# - On a push race (main moved), fetches main again and regenerates from
#   scratch. It never merges or rebases.
# - Never loops: a push whose head commit is this job's own catalog commit
#   (marker [catalog-bot], changing only the catalog) exits without committing.
#
# Environment:
#   EVENT_NAME   github.event_name (push or workflow_dispatch)
#   BEFORE_SHA   github.event.before (push only), used to skip pushes that
#                changed only the catalog
#   MAX_ATTEMPTS push attempts before giving up (default 5)
set -euo pipefail

CATALOG="backend/app/test_suites_catalog.json"
MARKER="[catalog-bot]"
EVENT_NAME="${EVENT_NAME:-push}"
BEFORE_SHA="${BEFORE_SHA:-}"
MAX_ATTEMPTS="${MAX_ATTEMPTS:-5}"
REMOTE="${REMOTE:-origin}"
BRANCH="${BRANCH:-main}"

only_catalog_changed() {
  # $1..$2: commit range. True when the range touches files and all of them are the catalog.
  local files
  files="$(git diff --name-only "$1" "$2")"
  [ -n "$files" ] && [ "$files" = "$CATALOG" ]
}

head_is_catalog_commit() {
  git log -1 --format=%s "$REMOTE/$BRANCH" | grep -qF "$MARKER" &&
    only_catalog_changed "$REMOTE/$BRANCH^" "$REMOTE/$BRANCH"
}

git fetch --no-tags --quiet "$REMOTE" "$BRANCH"

if [ "$EVENT_NAME" = "push" ]; then
  if head_is_catalog_commit; then
    echo "Latest $BRANCH is this job's own catalog commit; nothing to do."
    exit 0
  fi
  if [[ "$BEFORE_SHA" =~ ^[0-9a-f]{40}$ ]] && [[ ! "$BEFORE_SHA" =~ ^0+$ ]] &&
    git cat-file -e "$BEFORE_SHA^{commit}" 2>/dev/null &&
    only_catalog_changed "$BEFORE_SHA" "$REMOTE/$BRANCH"; then
    echo "This push changed only $CATALOG; nothing to do."
    exit 0
  fi
fi

for attempt in $(seq 1 "$MAX_ATTEMPTS"); do
  git fetch --no-tags --quiet "$REMOTE" "$BRANCH"
  if [ -n "${VERIFIED_SHA:-}" ] && [ "$(git rev-parse "$REMOTE/$BRANCH")" != "$VERIFIED_SHA" ]; then
    echo "A newer main revision has its own workflow. Skipping outdated publication."
    exit 0
  fi
  git checkout --quiet --detach "$REMOTE/$BRANCH"
  echo "Attempt $attempt: regenerating from $BRANCH $(git rev-parse --short HEAD)"
  if [ -n "${VERIFIED_SHA:-}" ]; then
    cp "${VERIFIED_CATALOG:?missing verified catalog}" "$CATALOG"
  else
    node tools/generate-test-catalog.mjs
  fi
  if git diff --quiet -- "$CATALOG" && [ -z "$(git status --porcelain -- "$CATALOG")" ]; then
    echo "$CATALOG is already up to date on $BRANCH."
    exit 0
  fi
  git add -- "$CATALOG"
  git -c user.name="${GIT_AUTHOR_NAME:-game-arena-grok-bot[bot]}" \
    -c user.email="${GIT_AUTHOR_EMAIL:-374928987+game-arena-grok-bot[bot]@users.noreply.github.com}" \
    commit --quiet -m "chore: regenerate test catalog $MARKER" -- "$CATALOG"
  if git push --quiet "$REMOTE" "HEAD:refs/heads/$BRANCH"; then
    echo "Committed the regenerated $CATALOG to $BRANCH as $(git rev-parse --short HEAD)."
    exit 0
  fi
  # Only a race is retried: if the remote branch did not move, the push was
  # rejected for another reason (for example the App cannot bypass the
  # ruleset), so fail right away with the reason.
  pushed_from="$(git rev-parse "$REMOTE/$BRANCH")"
  git fetch --no-tags --quiet "$REMOTE" "$BRANCH"
  if [ "$(git rev-parse "$REMOTE/$BRANCH")" = "$pushed_from" ]; then
    echo "::error title=Test catalog::Push to $BRANCH was rejected and $BRANCH did not move. Check that the GitHub App can bypass the default-branch ruleset."
    exit 1
  fi
  echo "$BRANCH moved during the push; regenerating from the new $BRANCH."
  git reset --quiet --hard "$REMOTE/$BRANCH" || true
done

echo "::error title=Test catalog::Could not push the regenerated catalog to $BRANCH after $MAX_ATTEMPTS attempts."
exit 1
