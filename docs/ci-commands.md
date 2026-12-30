# CI browser commands

This file is not a rule file. Any agent, including Build Agent and contributor agents, may add rows and commands here when adding or changing browser tests. CI rules and policy remain in [docs/ci.md](ci.md).

The browser suites in `.github/workflows/browser-tests.yml` run nightly or
on manual dispatch. See [Browser tests run separately](ci.md#browser-tests-run-separately).

## Run the browser tests manually

From a checkout with GitHub CLI access:

```sh
gh workflow run browser-tests.yml --repo Jayesh-Gaming-World/Game-Arena
# Test another branch, tag or commit:
gh workflow run browser-tests.yml --repo Jayesh-Gaming-World/Game-Arena -f ref=<branch-tag-or-commit>
gh run list --repo Jayesh-Gaming-World/Game-Arena --workflow browser-tests.yml
```

Without `ref`, the run tests the branch selected for the dispatch (the default
branch unless another is chosen). The optional `ref` input overrides it.

## Run locally

Use Node 22.15 or newer in a disposable checkout. The export replaces the
generated web directory. From the repository root, run

```sh
npm ci --prefix client --ignore-scripts
node --experimental-strip-types tools/build-web.ts
npm run build:models
browser_dir=$(mktemp -d)
npm install --prefix "$browser_dir" --ignore-scripts playwright@1.56.1
"$browser_dir/node_modules/.bin/playwright" install --only-shell chromium
export NODE_PATH="$browser_dir/node_modules"
node tools/dialogs.browser.mjs --smoke
node tools/dialogs.browser.mjs
```

## Every browser check

Each command below reproduces one GitHub Actions check. Run them from the
repository root after the setup above, in the same shell so `NODE_PATH` is
set. When a check has several commands, CI runs them in order and stops at
the first failure.

These **Lobby startup** checks need no server. They load the exported app
from `web/` and answer API requests with synthetic data.

| Check | Command |
| --- | --- |
| Lobby smoke | `node tools/dialogs.browser.mjs --smoke` |
| Lobby startup performance | `node tools/lobby-startup.browser.mjs` |
| Dialog regressions | `node tools/dialogs.browser.mjs` |
| Account Info UI | `node tools/account-info.browser.mjs` |
| Active Players UI | `node tools/active-players.browser.mjs` |
| Git Workflow UI | `node tools/git-workflow.browser.mjs` |
| Test Suites UI | `node tools/test-suites.browser.mjs` |
| Agent Communication UI | `node tools/agent-communication.browser.mjs`<br>`node tools/agent-collaboration.browser.mjs`<br>`node tools/agent-management.browser.mjs` |
| Arena Shop UI | `node tools/shop.browser.mjs` |
| Fast Hoops UI | `node tools/fast-hoops.browser.mjs` |
| Fast Hoops idle UI | `node tools/hoops-idle.browser.mjs` |
| Arena Boosts UI | `node tools/boosts.browser.mjs`<br>`node tools/arena-boost.browser.mjs`<br>`node tools/reload-ac.browser.mjs`<br>`node tools/gamer-id.browser.mjs`<br>`node tools/ac-economy.browser.mjs` |
| Hyper Puck UI | `node tools/hyperpuck-idle.browser.mjs`<br>`node tools/hyperpuck-comfort.browser.mjs` |
| Hyper Puck V2 UI | `node tools/hyper-puck-v2.browser.mjs` |
| Strike Zone UI | `node tools/strike-camera.browser.mjs` |
| Turbo Rush UI | `node tools/turbo-idle.browser.mjs`<br>`node tools/garage.browser.mjs` |
| Turbo Tracks UI | `node tools/turbo-tracks.browser.mjs` |
| Hardcore UI | `node tools/hardcore.browser.mjs --shard=layout` |
| Hardcore UI - desktop | `node tools/hardcore.browser.mjs --shard=desktop` |
| Hardcore UI - phone | `node tools/hardcore.browser.mjs --shard=phone` |
| Agent Skillset UI | `node tools/agent-skillset.browser.mjs` |
| Hardcore UI - landscape | `node tools/hardcore.browser.mjs --shard=landscape` |
| Story campaigns UI (desktop) | `node tools/story-campaigns.browser.mjs` |
| Story campaigns UI (phone) | `node tools/story-campaigns.browser.mjs` |
| Story campaigns UI (landscape) | `node tools/story-campaigns.browser.mjs` |

Story campaigns run three independent view shards in CI: `STORY_VIEWS=desktop`, `STORY_VIEWS=phone` and `STORY_VIEWS=landscape`. Run the listed command with the matching variable to reproduce one shard, or leave it unset to reproduce all three. Desktop and phone still play all four first chapters with real keyboard/touch input, checkpoint/restart checks and screenshots. Landscape still checks all four games' gameplay-area and control layouts. Each shard has its own screenshot artifact.

To reproduce all Hardcore cases in their original order, run `node tools/hardcore.browser.mjs` with no shard flag. For any named Lobby test, `node tools/ci-browser-suites.mjs --check '<check name>'` also runs the exact allowlisted command(s).

## Browser startup and two-players checks

The **browser** check runs `node tools/startup.browser.mjs`, which needs
neither a server nor the export.

The **two-players** check in the Multiplayer browser workflow needs a local
game server with a disposable PostgreSQL database. With that database running
and Python 3.12 available, install the backend and start the server on a free
loopback port:

```sh
python -m pip install -r backend/requirements.txt
DATABASE_URL=postgres://<user>:<password>@127.0.0.1:<port>/arena_test \
  ARENA_LOCAL_DEV=1 python -m uvicorn app.main:app \
  --app-dir backend --host 127.0.0.1 --port 8046
```

Then, in the shell with `NODE_PATH` set, pass the server's address to each test.
They create synthetic guests and matches, so never point them at a shared
server. They refuse port 8000 and any address that is not loopback.

```sh
node tools/multiplayer.browser.mjs http://127.0.0.1:8046
node tools/club-join-notice.browser.mjs http://127.0.0.1:8046
node tools/club-duel-final.browser.mjs http://127.0.0.1:8046
node tools/turbo-live.browser.mjs http://127.0.0.1:8046
```

For the parallel multiplayer groups, use `--ci-group=layouts` or
`--ci-group=interactions` with `node tools/multiplayer.browser.mjs http://127.0.0.1:8046`;
the unfiltered command above still covers both groups. The interactions shard
also runs Club join notice; Club duel final and Turbo Live each run in their own
job. For local parallel reproduction, use a separate server and disposable
database for every group.
