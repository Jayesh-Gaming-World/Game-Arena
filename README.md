# Game Arena

**Game Arena** is a multi-game arcade and sports hub: a whole variety of playable games under one roof, from free-throw basketball and darts to space battles, sunset racing, penalty shootouts, bowling, and cricket. Every game lives in the winter-themed Game Arena lobby, and most share leaderboards, daily challenges that earn Arena Currency (AC), a Settings panel, and fullscreen play.

One Expo React Native TypeScript app runs the games on web, Android, and iOS. A FastAPI backend stores scores, leaderboards, feedback, accounts, Arena Currency, and daily challenge progress in Postgres.

Repository: [https://github.com/Jayesh-Gaming-World/Game-Arena](https://github.com/Jayesh-Gaming-World/Game-Arena)

**New collaborator?** Start with [Roles & Responsibilities: Maintainer vs. Collaborators](CONTRIBUTING.md#roles--responsibilities-maintainer-vs-collaborators) in the contributor guide, then follow the [development workflow](AGENTS.md). The same rules apply to people and to any AI coding assistant.

Before building, read the [review knowledge catalog](docs/review-knowledge.md),
maintained by the Code Review Agent.

Submitting a PR from your own fork? [Set up GitHub and Game Arena Feedback for your coding assistant](CONTRIBUTING.md).

## The games

The lobby has 12 playable games. Each tile shows its multiplayer mode. **Live 1v1** connects two players in real time, **2P Turns** alternates turns, and **2P Duel** compares scores.

| Game | What it is |
| --- | --- |
| **Fast Hoops** | 3D arcade basketball shootout with ceiling spotlights, a ball-follow camera, high-arc shots, and power and accuracy bars. |
| **Bullseye** | Classic dartboard high-score challenge in 3D, with realistic throw and board-hit audio. |
| **Galaxy Blitz** | Fast-paced arcade space shooter. |
| **Turbo Rush** | 3D coastal sunset racing with traffic dodging and boosts. |
| **Penalty Kings** | 3D 10-kick penalty shootout where you draw straight or curved shots and time the green power bar to bend the ball past the keeper. |
| **Strike Zone** | Bowling with its own leaderboard, daily challenges, and fullscreen play. |
| **Cricket Smash** | Interactive cricket with 360-degree batting, customizable field placements, bowling, live stats and team scorecards, its own leaderboard, and daily challenges. |
| **Hyper Puck** | Air hockey against a live opponent or the computer, with bank shots and power smashes. |
| **Pool Masters** | Line up shots and take turns on a shared pool table. |
| **Spin Clash** | Trade table tennis shots in a live rally. |
| **Arrow Legends** | Aim at targets and compete for the higher archery score. |
| **Mini Golf Paradise** | Line up putts and compare scores across the course. |

### Fast Hoops

- Shoot free throws in 3D from a first-person view, holding the ball in your own hands. A curved arrow from the ball shows your aim. A game is 10 free throws.
- Lock the power meter in the green (Lock power, Space, or Enter), then lock the accuracy meter in the green (Shoot, Space, or Enter) to release the ball along a 3D arc.
- Aim left or right with the arrow keys or A/D. The hoop moves to a new spot in the lane before each shot.
- Power matters: too little falls short, far too much bounces off the backboard. The camera follows the ball to the hoop.
- The court is a smooth 3D scene with a camera, lights, and Blender glTF models, drawn with React Three Fiber on the web and through Expo GL on Android and iOS. Stands and a cheering crowd wrap around the maple court under a roof with beams and lights.
- Makes swish the net, bring confetti, and make the crowd cheer. After three makes in a row, the ball catches fire until a miss.
- Scores are saved to the Fast Hoops leaderboard.

### Bullseye

- Throw darts in 3D from a first-person view. Move the mouse to aim; your hand sways a little and a red laser shows the aim point.
- Throw with the Throw dart button, Space, or by clicking the board. The camera follows the dart and zooms in where it lands.
- The bullseye is worth 50 and the outer bull only 7, so going for the bullseye is a gamble. Every segment scores its face value.
- You get 5 darts per game; the goal is the highest total. A bullseye sends the dart's fins fluttering down like flower petals.
- Throws and board hits play realistic dart sounds.

### Galaxy Blitz

- Fly a starfighter and blast asteroids and alien fighters. Fly with the mouse, arrow keys, or WASD, and hold the mouse button or Space to fire.
- Big asteroids split into smaller ones, alien fighters weave and shoot, and every third wave brings a mothership with a health bar.
- Catch power-ups: wide shot, rapid fire, shield, and hull repair. Your hull takes 3 hits.
- Press P to pause.

### Turbo Rush

- Race a red sports car along a coastal road at sunset. The car speeds up by itself; steer with the arrow keys, A/D, or by dragging.
- Hold Space, Up, or W to use nitro boost, which is faster and scores double for distance. Refill nitro with blue bottles or by passing close to other cars.
- Near misses score points and build combos of up to 5 times. A near-miss streak multiplies every point earned: 1.1x from 10 in a row, 1.2x from 25, and 1.5x from 100. It ends on a crash or after 10 seconds without a near miss. Every kilometre is a checkpoint worth 500 points, and the road gets faster and busier.
- Your car survives 2 crashes; the third ends the run.
- Open the Garage from the start or results screen to buy and choose cars with AC. A better car multiplies the whole Solo score: Dune GT 1.1x (75 AC), Midnight RS 1.25x (200 AC), Solar One 1.5x (500 AC). You keep the cars you buy. In online races you drive your chosen car, but every car scores the same.
- Online, two players race on the same road for 90 seconds with the same traffic. You see the rival's blue car and the gap to it. The cars pass through each other, and the highest score wins.

### Penalty Kings

- A 3D penalty shootout of 10 kicks against a diving keeper.
- Draw your shot: hold and drag toward the goal to draw a straight or curved path, then let go to lock the glowing path and target ring. Use Redraw to try another curve.
- Hold Space or SHOOT and release in the green to send the ball along your drawn path with spin and a glowing trail. The keeper reacts to the initial direction, so a well-timed curve can bend around the dive.
- Scores are saved to the Penalty Kings leaderboard, and each kick counts toward Penalty Kings daily challenges.

### Strike Zone

- Bowling over 10 frames. Set your starting position, aim, and hook; the dots show the ball's path, and a red dot means gutter risk. Power changes speed and impact.
- Aim with the left and right arrow keys and roll with Space, or tap the controls.
- Strikes and spares add bonus pins, and the 10th frame awards bonus throws. Two players can share the device and take turns.
- Live camera views switch during the roll: Classic, Follow, Rail, Above, Pins, and Fixed.
- Player 1's score is saved to the Strike Zone leaderboard, and Player 1's rolls count toward Strike Zone daily challenges.

### Cricket Smash

- Choose your team and opponent, and choose to bat or bowl first. Each innings lasts the chosen 2, 4, or 6 overs unless ten wickets fall; teams swap roles after the first innings, and the higher score wins.
- 360-degree batting: drag the joystick to aim anywhere, even behind you. Time your tap when the marker reaches green. Drive gives more room for error; Loft can clear the rope for six.
- Catches, appeals, bowled dismissals, and intelligent run-outs decide wickets. Fielders chase ground shots and throw to the end with the best chance of a run-out.
- Customizable field placements: accept a suggested field change or set the field yourself, and vary the line and delivery when bowling.
- Live player stats and full team scorecards.
- Scores are saved to the Cricket Smash leaderboard, and matches count toward Cricket Smash daily challenges.

## Across the arena

- **Per-game leaderboards.** Fast Hoops, Strike Zone, Cricket Smash, and Penalty Kings each keep their own leaderboard, stored in Postgres.
- **Daily challenges and Arena Currency.** Each game offers its own daily challenges that award Arena Currency (AC) when completed. The day resets at midnight Pacific time, and each reward is paid once per wallet per day. AC is shown with a gold AC coin.
- **Fullscreen play.** A maximize/minimize button expands a game to fill the window and brings it back.
- **Settings.** Music volume, Game volume, a custom player name, and signed-in account data export and deletion.
- **Top bar.** Each game's top bar gives quick access to Game Arena, Leaderboard, Feedback, Challenges, Settings, and How to play.
- **Lobby music.** The Game Arena home plays a rotating playlist of soft lobby music, with gentle crossfades between tracks.
- **Sign in.** On a first visit, Sign in to Game Arena offers Google, Facebook, or Continue as guest. Apple Sign-In is not offered in the current release. Signed-in visits restore the saved name and score history; guests enter a name once and it is remembered on the device.
- **Feedback.** Send a bug report or feature request from the arena or a game. Saved feedback records which screen it came from.
- **Winter look.** The arena home has Blender-rendered cabin wood walls, icicles, a garland with colored lights, glass ornaments, and falling snowflakes.

## Run

```bash
npm install
export DATABASE_URL=postgres://mini:mini@127.0.0.1:5432/minibasketball
npm start
```

The API and web game are then at [http://127.0.0.1:8000](http://127.0.0.1:8000). Scores, leaderboard data, score-submission limits, feedback, signed-in player accounts, Arena Currency, and daily challenge progress are stored in Postgres through `DATABASE_URL`.

Google and Facebook sign-in need these environment variables on the API:

| Variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `DEV_MASTER_EMAILS` | External comma-separated verified Google addresses with recovery access and permission to edit the developer list |
| `DEV_MODE_EMAILS` | Additional verified Google developers. Seeded from the environment and managed in Dev Secrets |
| `DEV_MAINTAINER_GITHUB_IDS` | Server-only JSON mapping from lowercase verified Developer emails to pinned GitHub user IDs, e.g. `{"maintainer@example.org":"12345"}`. **PR Dashboard → Cancelled → Close as obsolete** also requires an active maintainer record. Leave unset to disable dashboard closure. The MCP tool `close_obsolete_feedback` uses GitHub OAuth independently. |
| `DEV_AC_RELOAD_EMAILS` | Comma-separated emails allowed to use Developer > Reload AC, which adds AC to any signed-in account for production testing. Each email must also be a developer; leave empty to turn it off |
| `FACEBOOK_APP_ID` | Facebook app ID |
| `FACEBOOK_APP_SECRET` | Facebook app secret, kept on the server |

If Google or Facebook is not configured, choosing it reports that sign-in is not set up yet. Apple Sign-In is disabled for the current release and is not shown in the sign-in dialog, so `APPLE_CLIENT_ID` is not needed. Guest play does not need these values.

## Web model builds

Use Node 22.15+ for the web build. Both Docker and Vercel run `npm run build` to export the game, check startup chunks, pack full-quality models and verify the decoder. Original GLBs remain available as fallbacks. With `VERCEL=1`, the worker can inflate gzip-packed files directly. Docker generates additional gzip variants for FastAPI to serve through content negotiation.

## Docker

If you renamed an existing checkout to `Game-Arena`, keep the original Compose project name in your local `.env` before rebuilding. For example, use `COMPOSE_PROJECT_NAME=mini-basketball` if that was the previous project name. This keeps Compose connected to the existing Postgres volume. New checkouts can use the default project name.

```bash
docker compose up -d --build --wait
docker compose ps
```

Compose waits for Postgres to accept TCP connections before starting the FastAPI app. It sets `DATABASE_URL` for the app, which serves the Expo web game at [http://127.0.0.1:8000](http://127.0.0.1:8000).

With `--wait`, startup succeeds once `db` and `app` are both healthy. The app probe calls `/api/ready`, so a sustained database outage also marks the app unhealthy. Check `docker compose ps` for current health and `docker compose logs app db` to diagnose startup failures.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | FastAPI liveness |
| `GET` | `/api/ready` | Readiness (200 when Postgres answers, 503 otherwise) |
| `POST` | `/api/scores` | Save a finished game (`game`: `basketball`, `strike_zone`, `cricket`, or `penalty`) |
| `GET` | `/api/leaderboard?limit=10&game=basketball` | Top scores for one game |
| `GET` | `/api/cricket/leaderboard` | Top Cricket Smash scores |
| `GET` | `/api/stats` | Sessions played, best score, average |
| `GET` | `/api/scores/{id}` | One saved score |
| `GET` | `/api/auth/providers` | Which Google and Facebook logins are configured (Apple is reported too, but Apple Sign-In is disabled in the current release) |
| `POST` | `/api/auth/login` | Sign in and restore a returning player |
| `GET` | `/api/me` | Signed-in name, best score, and games played |
| `POST` | `/api/me/name` | Change the signed-in display name |
| `POST` | `/api/auth/logout` | End the current session |
| `GET` | `/api/account/data` | Download the signed-in player's own account data |
| `POST` | `/api/account/delete` | Delete the signed-in account after `{"confirm":"DELETE"}` |
| `GET` | `/api/wallet` | Arena Currency balance and today's Fast Hoops challenges |
| `POST` | `/api/wallet/play` | Return the wallet and today's challenges when a game starts |
| `POST` | `/api/wallet/streak` | Return the wallet (kept for older clients) |
| `POST` | `/api/wallet/shot` | Record one finished Fast Hoops shot toward today's challenges |
| `GET` / `POST` | `/api/wallet/bullseye` | Bullseye daily challenges |
| `GET` / `POST` | `/api/wallet/galaxy` | Galaxy Blitz daily challenges |
| `GET` / `POST` | `/api/wallet/turbo` | Turbo Rush daily challenges |
| `GET` | `/api/wallet/turbo/garage` | Turbo Rush cars: prices, cars owned and the car in use |
| `POST` | `/api/wallet/turbo/garage/buy` | Buy a car with AC and drive it. Repeating a purchase does not charge again |
| `POST` | `/api/wallet/turbo/garage/drive` | Choose an owned car |
| `GET` / `POST` | `/api/wallet/bowling` | Strike Zone daily challenges |
| `GET` / `POST` | `/api/wallet/cricket` | Cricket Smash daily challenges |
| `GET` / `POST` | `/api/wallet/penalty` | Penalty Kings daily challenges |

```json
{
  "player_name": "Jayesh",
  "score": 8,
  "platform": "web",
  "shots_made": 8,
  "shots_taken": 10
}
```

`platform` is `web`, `android`, or `ios`.

## Backend tools

Server tools live in `backend/tools/`. The first tool is feedback.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/feedback` | Save a bug report or feature request |
| `GET` | `/api/feedback` | List only the current reporter’s submissions (also available at `/api/feedback/mine`) |
| `POST` | `/api/feedback/private` | Submit any category privately, including audit findings |
| `GET` | `/api/feedback/private` | List private reports with reviewer credentials |
| `POST` | `/api/feedback/{id}/close` | Reviewer records a fix or closure with PR details |
| `POST` | `/api/feedback/{id}/triage` | Reviewer updates priority or moves a report to open, in_progress or deployed |

```json
{
  "kind": "ui",
  "priority": "P1",
  "message": "The shot meter froze after the third free throw.",
  "reporter": "Jayesh",
  "platform": "web",
  "source": "game"
}
```

All categories are private. Kinds are `bug`, `feature`, `ui`, `gameplay`, `accessibility`, `performance`, `security`, `privacy`, `compliance` and `operations`. Priority is P0 (critical), P1 (high), P2 (medium, default) or P3 (low).

The report names who filed it in `reporter`. Older clients may still send the legacy `player_name`, which is accepted as an alias for `reporter`; responses use `reporter`. A signed-in player's report name is tagged with the session's account provider, such as `Ada (Google)`; reports filed through the Feedback MCP are tagged `(GitHub)`. Guest names are stored as sent, so a tag on a guest report is not verified. Signed-in users see their own reports. Guests use a random UUID v4 in X-Feedback-Session held in app memory. Refreshing or leaving the guest session clears access. Submissions without an account or session key remain reviewer-only. Names, IPs and wallet IDs do not grant access. Earlier reports have no verified owner and remain reviewer-only. New submissions use a separate table with the original ID sequence. Retire old deployments connected to the same database, since their old endpoints can still expose legacy rows.

Set a separate random `FEEDBACK_REVIEW_TOKEN` on each API server. Without it, reviewer operations are disabled. Use the `X-Feedback-Review-Token` header over HTTPS for the complete backlog and all triage and resolution calls. Never put it in the web client or feedback text. The reporter sees PR and implementation details. For a PR from a fork, keep feedback `in_progress` until merge, mark it `fixed` after merge and `closed` after verification. Deploy the backend before the client. For private audit submissions use POST `/api/feedback/private` and never fall back to the legacy URL.

`source` is `arena` or `game` and records which screen sent the item. If `source` is omitted, it is stored as `game`. New feedback starts with `status` `open` and empty `pr_details` and `implementation` values. Feedback is stored in Postgres.

Close payload:

```json
{
  "status": "closed",
  "pr_details": "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/6",
  "implementation": "Arrow keys now set power and direction."
}
```

`implementation` is optional and may be at most 5 sentences.

## Tests

Tests truncate tables. Use a disposable local PostgreSQL database named `arena_test` with a dedicated role. Never use a forwarded port to a shared database. The test runner ignores the application’s `DATABASE_URL`. Adjust the credentials and port below for your test instance.

```bash
export TEST_DATABASE_URL=postgres://arena_ci:local_ci_only@127.0.0.1:5432/arena_test
npm test
```

GitHub Actions runs the mandatory, backend and Node tests on pull requests and
on pushes to `main`. Every push to `main` also checks the production alias and
restores the verified previous deployment after three production startup
failures. The full browser suite runs separately in
`.github/workflows/browser-tests.yml`, nightly and on manual dispatch; a failed
run on `main` opens or updates a GitHub issue and notifies CI Agent. See [docs/ci.md](docs/ci.md#path-scoped-pull-request-ci-and-post-merge-ci-on-main).

## Android

```bash
export ANDROID_HOME="$HOME/android-sdk"
npm run build:android
```

The release APK is `client/android/app/build/outputs/apk/release/app-release.apk`. It includes the Expo game bundle. On the emulator, keep the API URL at `http://10.0.2.2:8000` and run the backend on the development machine.

## iOS

The Expo iOS project is `client/ios/`. It is separate from the Swift app.

```bash
npm install
npm run build:ios
```

Building and running the app needs macOS and Xcode:

```bash
cd client
npm run ios
```

The simulator API URL defaults to `http://127.0.0.1:8000`. On a physical device, set the API URL to the development machine.

## Tools

| Command | What it does |
| --- | --- |
| `npm start` | Export the Expo web game and start the FastAPI server |
| `npm test` | Run FastAPI tests against Postgres |
| `npm run build` | Export the Expo TypeScript game for the browser |
| `npm run build:android` | Generate the Expo Android project if needed and build a release APK |
| `npm run build:ios` | Generate the Expo iOS project at `client/ios` |
| `docker compose up -d --build --wait` | Build and run the stack and wait for Postgres and FastAPI to be healthy |

### Send a collaborator PR

If your branch is on a personal fork, follow the [draft PR checklist](CONTRIBUTING.md#open-the-draft). When using the CLI helper in an isolated checkout, pass `--main-dir <isolated-main> --no-rebuild` when opening or resuming a fork PR.

Run `tools/send-collab-pr` from a committed feature branch with Python 3, Git, and an authenticated GitHub CLI (`gh auth login`). Use a GitHub HTTPS or SSH `origin` pointing to your fork or the main Game Arena repository. If you have an `upstream` remote, point it at Game Arena. Keep a local `main` branch.

```bash
tools/send-collab-pr
tools/send-collab-pr feature/example --no-rebuild
tools/send-collab-pr --pr 123
```

The command pushes the specified commit and opens or reuses its PR against Game Arena main. It uses the commit subject and body unless you supply `--title` and `--body`. Use `--sha` with at least seven characters to pin a reviewed revision. Leave the terminal open while it polls every 30 seconds. It never merges the PR. Resume with `--pr NUMBER` and repeat any checkout and rebuild options.

After a confirmed merge it fast-forwards the fork and local main, runs `bash tools/rebuild.sh`, and checks the revision and lobby on localhost port 8000. Use `--no-rebuild` to skip Docker and the server checks. It stops on conflicting history or tracked edits. With one checkout it switches to main after merge. With linked worktrees it finds the main worktree. For independent clones, supply `--repo /path/to/feature --main-dir /path/to/main` or set `ARENA_MAIN` for the main directory.

Run `python3 tools/test_send_collab_pr.py` to test the workflow offline.

## Build and update status

Use the [release readiness checklist](docs/release-readiness.md) to record evidence and approval for each candidate.

Use `bash tools/rebuild.sh` (or `npm run rebuild`) for a local Docker rebuild with the Git revision. An asterisk means the checkout had local changes. Plain Compose reads the revision from local Git refs during the build. Use the rebuild script to also detect uncommitted changes or when building from a linked worktree. Source archives without revision metadata fall back to a timestamp. Vercel builds using `npm run build` pick up the deployment ID, Git SHA and environment automatically when system variables are available. Serve the resulting web output with the matching API. Build time is the time the bundle was generated.

The Arena badge beside Cookies compares the loaded web bundle with the uncached `/api/version` response. Open Settings for full details and manual refresh. A different deployment ID means an update is available, even on a redeploy of the same commit. Change the protocol number in both the build generator and API fallback when introducing an incompatible API. Guest report access ends on refresh. Feedback records client-supplied and server-derived build identifiers separately.

For a reviewer-only comparison with upstream main, set FEEDBACK_REVIEW_TOKEN in your shell securely and run:

```sh
curl -fsS -H "X-Feedback-Review-Token: $FEEDBACK_REVIEW_TOKEN" https://game-arena-live.vercel.app/api/version/upstream
```

A false match indicates different code or local edits. A missing revision gives a null match. The public badge never calls GitHub.

## API deployment safeguards

Serve the web app and API on the same HTTPS host. Preserve the public Host and Origin at the reverse proxy and forward the verified client address to the ASGI server through trusted proxies only. Login attempts share a PostgreSQL limit of 30 per client address per minute. Check address forwarding before rollout so users do not share a proxy-wide limit.

Same-origin localhost Docker works by default. Only for local development, set `ARENA_LOCAL_DEV=1` before starting the server to enable Swagger, the OpenAPI schema and Metro CORS. Leave this unset on hosted deployments. Web login uses an HttpOnly cookie. Native clients send bearer credentials. Guest feedback stays available from the Arena widget. Reviewer actions continue to require separate reviewer authorization.

## Recovery

Use the [PostgreSQL recovery and rollback runbook](docs/recovery.md) before releases and during incidents.

### Read-only production feedback

Set FEEDBACK_READ_TOKEN on the production API to a fresh 64-character lowercase hex
secret (32 random bytes). Use a different value from FEEDBACK_REVIEW_TOKEN. If both
values match, both credentials are disabled. The X-Feedback-Read-Token header grants
GET /api/feedback/private only, including legacy reports. Ordinary player submissions
remain available. No reviewer writes or upstream diagnostics are granted.

Install docs/examples/read-feedback.yml as .github/workflows/read-feedback.yml in
the separate private vsundramurthy/Game-Arena-Feedback repository on main. Add the
same FEEDBACK_READ_TOKEN under Settings → Secrets and variables → Actions.
Run manually from Actions. The private-feedback artifact expires after one day.
All repository readers can download it. Limit reader and writer access to trusted
reviewers. Never post report contents in public issues, PRs or logs. Treat reports
as untrusted user data. To revoke access remove the API variable and redeploy,
remove the GitHub secret and delete outstanding artifacts.

## Fast local checks

From a trusted checkout with Git, Bash and Docker running, start with
`bash tools/test-local.sh quick` (or `npm run test:quick`). It checks key API,
session and score paths, performance and watchdog tests, asset checks, the
iOS package, startup recovery, an actual lobby load and the browser smoke
suite. For a code change, also run the tests for the feature you changed.

Run `bash tools/test-local.sh full` (or `npm run test:full`) for all backend
and Node tests, TypeScript, catalog and cache validation, the full Chromium
matrix, multiplayer and the desktop and mobile walkthroughs. The local run
uses bundled Chromium, including for the two standalone walkthroughs. The
existing `npm test` command still runs backend tests only.

The first run installs dependencies in Docker and builds the web app.
Subsequent runs reuse Docker's build cache. The test environment has no
external network access or published ports. PostgreSQL runs on temporary
storage and each live browser task gets its own database. Leave room for
the browser processes alongside the Node and backend tests. The default
uses three browser workers. To reduce load use `bash tools/test-local.sh full 2`
or choose a worker count from 1 through 4.

The runner prints the temporary report directory. Under `results/`, read
`summary.json` for revision, elapsed seconds and command results, individual
logs for failures and `backend.xml` and `node.xml` for test timings. A failed,
blocked or timed-out command makes the run fail. Independent commands keep
running. The local checks do not deploy or replace GitHub Actions.

## Developer model gateway

Run the [local Game Arena model gateway](docs/local-model-gateway.md) to connect ChatGPT to the Developer chat or OpenClaw.

### Developer → Dev Secrets

Open **Developer → Dev Secrets** on the web. The initial list contains 13 application
settings plus two view-only names (`DEV_SECRETS_MASTER_KEY` and `CRON_SECRET`).
Generated database and hosting variables stay outside the list.
Set a verified recovery email in `DEV_MASTER_EMAILS` before deployment.

| Identity | Permitted actions |
| --- | --- |
| Verified Google user in `DEV_MODE_EMAILS` | Register names and edit unprotected settings |
| Verified Google user in external `DEV_MASTER_EMAILS` | Also set protected values, change eligible protection levels, manage developer access and confirm removal |
| Active GitHub maintainer with MCP write access | Register names, check status and update unprotected settings |

Use **Add** to register a name. Protection defaults to on. Use **Edit** for the value.
Protected values use authenticated encryption. Unprotected values are readable by developers
and stored as plain text. Credentials and permission lists must stay protected. Changing
protection requires a replacement value. **Remove** clears the stored value, enables
environment fallback and stops imports until a master registers the name again.
Review the environment copy before removing a setting, especially `DEV_MODE_EMAILS`.
History records actions without values.

For an implementing agent with maintainer authorization, call `register_setting` with
`key`, `actor` and `is_protected`. For a protected key, ask a master developer to enter
the value in Dev Secrets. Never send secrets in MCP arguments. For non-secret settings,
use `get_setting_status` with `key` to obtain the current version, then
`set_unprotected_setting` with `key`, `actor`, `version` and `value`.
MCP responses contain no setting values.

- Provide `DEV_SECRETS_MASTER_KEY` through the deployment's secret manager. Use a stable, random
  32-byte key encoded with base64 for each environment. Keep a secure backup. Changing this key
  requires re-encrypting stored overrides. With no key the editor is read-only and the app uses
  the original environment. A mismatched key blocks access to encrypted overrides.
- For local Docker Compose, supply local-only settings in the ignored `.env.dev-secrets.local` file
  with owner-only permissions, then recreate the app container. Keep deployment keys and databases
  separate. On Vercel the server selects the environment from `VERCEL_ENV`. Self-hosted servers use
  `DEV_SECRETS_ENV` (local by default). Redeploy once for external bootstrap changes.

Startup imports only listed, eligible application settings from `app.runtime_config.DYNAMIC`
that have no stored value. Existing ciphertext survives the upgrade. Custom names require
manual values. Keep database connections, master emails, the encryption key and the Vercel
cron secret external. Coordinate changes to webhook credentials with their senders.
Verify sign-in and retain a recovery path before removing a provider setting from Vercel.

Saved values take effect on the next request. Refresh reloads the list. No server restart is
needed. Use `app.runtime_config.getenv("MY_SERVICE_TOKEN")` for custom names. Saving does
not update deployment settings, browser builds or third-party services.

#### Rotate the Dev Secrets master key

Only verified Google accounts in the external `DEV_MASTER_EMAILS` list can perform
[master key rotation](docs/PROJECT_SETUP_PLAYBOOK.md#rotate-the-dev-secrets-master-key).
Stage the new key externally alongside the current key. Never paste either key into Game Arena.
