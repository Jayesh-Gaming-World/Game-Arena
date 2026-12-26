# Game Arena release decision

Copy this record into the private release tracker for each candidate. Keep evidence and personal information out of public pull requests. Start with **Hold**. A merged change alone does not establish that a control works on the deployed revision.

| Candidate | Value |
| --- | --- |
| Revision, deployment ID, UTC time | Pending |
| Supported platforms, markets and audience | Pending |
| Release owner and incident lead | Jayesh Venkatesan |
| Backup operator | Venkat Sundramurthy |
| Last verified rollback deployment | Pending |
| Decision and approver | Hold |

## Evidence required

For every row, name the responsible person, record a result and link dated evidence. Record failures as open follow-ups. Use staging with synthetic players for failure testing.

| Area | Acceptance check | Owner | Evidence and result |
| --- | --- | --- | --- |
| Build | Compare full release SHA with clean client and API versions. Check upgrade from the previous cached deployment. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Test coverage | Run backend tests with an isolated database, build the web client, review skips, run client suites and smoke test supported devices. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Accounts | Verify guest separation, account switching, sign-in and logout across refresh, offline recovery and private report visibility. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| API controls | Review isolated regression results for authorization, browser origin rules, cookies, throttling, input handling and headers. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Privacy | Approve collection notices, consent withdrawal, account requests, retention, transfer destinations and tracking inventory. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Audience | Record intended ages, markets, age eligibility and applicable parental approval decisions with the policy owner. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Games | Exercise each game, game-specific leaderboards, wallet transitions and reward replay after reconnect. Check multiplayer recovery on staging. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Accessibility | Verify keyboard and screen reader controls, focus, pause behavior, contrast and motion settings on supported platforms. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Content | Confirm distribution rights, attribution and currency terms. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |
| Operations | Verify alerts and escalation, database readiness, a timed isolated restore and a compatible rollback. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | Pending |

## Decision

Keep the release on hold while high-priority items or required approvals remain unresolved. Record the scope, owner, reason and expiry of accepted lower-priority exceptions. After deployment, compare the live version with the approved candidate, check a database-backed read and record the result. Reopen the decision if the revision or supported audience changes.

## Feedback #14 production readiness tracker

Feedback #14 asks that every readiness item has an **owner**, **evidence** and a **disposition** before it is closed, with follow-ups linked and exceptions documented. It also notes that "review items are not confirmed violations". This table records the engineering status of each item named in #14, updated on `main` `063c12e` (Dec 26, 2026) after the five engineering follow-ups merged. It is not a legal opinion and does not approve a wider launch.

Disposition values:

- `done`: the engineering work is merged and has linked evidence.
- `in_progress`: tracked by its own open feedback item that is being worked on.
- `human_signoff_required`: only a person (policy owner, legal reviewer or rights holder confirmation) can complete it.
- `follow_up`: an engineering or documentation gap remains and is linked below.

Owner and incident lead: **Jayesh Venkatesan**. Backup operator: **Venkat Sundramurthy** (Dec 26, 2026). Deferred owner decisions are linked to their open follow-up feedback items below.

| # | Item (from feedback #14) | Current status | Evidence | Owner | Disposition |
| --- | --- | --- | --- | --- | --- |
| 1 | Resolve #12 test DB isolation | Closed. Tests require a disposable local `arena_test` database through `TEST_DATABASE_URL` and reject the app database before any writes. | PR #36 (`05e1b85`), PR #39 (`cc92c2e`); `backend/tests/conftest.py`; `tools/check_db_guard.py` runs in the `security` job. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 2 | Resolve #5 collection notices | Closed. The feedback privacy notice is shown in the Send feedback modal and in Settings. | Commit `4c3d90a`; `FeedbackPrivacy` in `client/App.tsx`; live check recorded on `7b28563`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 3 | Resolve #13 age eligibility | Closed as guidance. `docs/age-eligibility.md` and the Settings **Age & parents** section exist. Launch countries and the parental-permission decision are still **Pending** in that document. | Commit `ed7a738`; `docs/age-eligibility.md`; `client/src/SettingsPanel.tsx`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` (guidance); market decisions tracked in row 16 |
| 4 | Verify #4 build labels | Closed. Production shows **PROD** with the deployed revision in Settings → Build information. | PR #50 (`074c5d1`, `47ee285`); `tools/version.test.mjs`; live Settings on `4aafe48` showed "Current version · v2.0.0 · 4aafe48 · PROD" on Dec 26, 2026. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 5 | Verify #7–#9 feedback UX | Closed. My reports keeps existing rows while refreshing, the form shows an accessible 0 / 1,000 character counter, and send errors distinguish rate limits, sign-in, validation, server and offline failures while keeping the draft. | Commit `5bb89b1`; `tools/feedback-ux.test.mjs`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 6 | Security: verify #10 / PR #34 on the release SHA | Closed. Hosted API docs are disabled, browser writes need a trusted Origin, web sessions use HttpOnly cookies, security headers are sent and login attempts are throttled. | PR #34 (`bf689e5`, fix `cde1a41`); `backend/app/api_security.py`; `test_api_browser_policy`, `test_browser_cookie_login_and_guest_feedback`, `test_login_throttle` in `backend/tests/test_api.py`. Live header check on `4aafe48`: see "Verification record" below. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 7 | Security: verify #11 CI on the release SHA | Closed. The `security` job runs on every pull request and on pushes to `main` with disposable Postgres, builds the web output first, fails if cache-header tests skip, and runs the Node suites (gap from #26 closed by PR #55). | Commit `c173a99`; PR #55 (`deb8e9f`); `.github/workflows/backend-security.yml`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 8 | Security: isolated tests for authentication/authorization, CORS, session cookies, rate limits, SQL/query injection, XSS, phishing and browser headers | Done. Dedicated isolated hostile-input regression tests now send SQL/query injection and XSS payloads through the real FastAPI app against the disposable `arena_test` database, covering player names, leaderboard and stats queries, score ids, feedback, reviewer filters, developer search and edits, and auth and session endpoints. Each case checks that payloads are rejected or stored as literal data, core tables stay intact, no database error text leaks, and responses are JSON with `nosniff`. Follow-up tests confirm that a new account signing in with a raw SQL or XSS provider name receives a neutral `Player-XXXX` nickname and never stores or returns the payload. See [security-verification.md](security-verification.md). | Feedback #107: PR #154 (`72c9a08`) and follow-up PR #161 (`063c12e`); PR #160 (`6db0623`, feedback #122) checks the neutral public nickname separately from provider-name sanitization; `backend/tests/test_hostile_inputs.py`; [security-verification.md](security-verification.md) maps each area to test files and CI jobs. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 9 | Privacy: #6 account deletion and data requests | Fixed. Signed-in **Settings → Player → Account & data** offers data export (`GET /api/account/data`, including the player's own stored OAuth email) and verified deletion (`POST /api/account/delete`, typed `DELETE`), which also removes account-keyed multiplayer queue rows. `docs/age-eligibility.md` points to this path. Feedback #6 is `fixed` pending its final verification. | PR #57 (`c3760d1`); PR #102 (`ffca819`); `backend/app/account.py`; `backend/tests/test_account.py`; `tools/accountData.test.mjs`; `docs/data-retention.md`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 10 | Privacy: cookie consent/withdrawal | Web shows a "Cookies to stay signed in?" prompt with **Accept** and **Decline**. Without acceptance the session cookie lasts only for the browser session. A **Cookies** link in the lobby footer reopens the choice so it can be withdrawn or changed. | Commits `18a026c`, `b7d19d3`, `214da69`; PR #73 (`8f9824d`); `set_session_cookie` in `backend/app/auth.py`; `tools/cookie-banner.test.mjs`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` (engineering); consent wording to be confirmed in legal review (row 16) |
| 11 | Privacy: retention | Done. Expired sessions and closed private reports older than 90 days (unless on hold) are purged by `backend/tools/cleanup_retention.py`. The production schedule is recorded: Vercel Cron calls `GET /api/internal/cleanup-retention` daily at `15 3 * * *` UTC (7:15 PM PT). The endpoint fails closed and safely returns 503 until `CRON_SECRET` is configured in Vercel Production, so nothing is deleted by the daily job until the owner sets it. | Commit `da49847`; feedback #108: PR #150 (`4fda9a3`); `vercel.json` (`crons`); `docs/data-retention.md`; `backend/tests/test_retention.py`. Live check on `063c12e` (Dec 26, 2026, 3:29 PM PT): `GET /api/internal/cleanup-retention` returned 503 `{"detail":"Scheduled cleanup is not configured"}`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 12 | Privacy: cross-border transfers | Hosting and database providers and their regions are not documented in the repository. No transfer assessment exists. | Deferred to open feedback #113 (owner decision, Dec 26, 2026 sign-off). | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `human_signoff_required` (deferred to feedback #113) |
| 13 | Privacy: tracking and ads | Code review of `client/` and `backend/app` found no analytics, advertising or third-party tracking SDKs. Browser storage also holds functional preferences (graphics quality and music/game volume are mirrored to first-party cookies when changed, and the cookie choice is kept in local storage). | Source review on `4aafe48`; no analytics or ad dependencies in `package.json` or `client/package.json`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` (inventory); confirm in privacy notice review |
| 14 | Release: WCAG 2.2 AA | Done for the engineering fixes. Earlier accessibility fixes are closed (#1 keyboard/button semantics, #22 Settings pauses games, #23 slider actions), and the sign-in, Settings and Send feedback dialogs and the guest name field are named. The focused audit below found remaining focus, target-size and contrast gaps, which are now fixed: the Settings backdrop and card are out of the Tab order and accessibility tree and Settings opens with focus on **Close settings**; the sign-in Tab order follows the visual order (Close sign in, Google, Facebook, Continue as guest); **Continue as guest** is 36 px tall (about 6.4:1 contrast); cookie Accept/Decline are 32 px tall. Screen reader output was not part of this focused check. | PR #30 (`37f1fd6`); commits `7b28563`, `ca026e1`; feedback #109: PR #155 (`f48d4b6`); `tools/settings-slider-a11y.test.mjs`; `tools/wcag-dialog-a11y.test.mjs`; "Verification record" below. Verified on merged `main` at desktop 1280×800 and phone 390×844. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 15 | Release: currency/rewards | Arena Currency (AC) is an in-game currency. The lobby labels Guest wallet vs Account wallet and explains transfers (#25). Challenge rewards are queued and retried with stable event IDs so each pays once (#18). No purchase flow exists. Written Arena Currency terms are now published in `docs/currency-terms.md` (in-game only, no real-money value, marked subject to final legal review), and the AC dialog shows them behind a collapsed-by-default **Currency terms** disclosure. | Commits `5502539` (#25), `7381e2d` (#18); PR #62 (`d57b5e3`) guest AC transfer; feedback #111: PR #149 (`13cf7a4`); `docs/currency-terms.md`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 16 | Release: asset licensing | Register exists (#21): of 98 files in `client/assets`, 71 are traced to project generators, 21 have no recorded origin and 6 are Expo template icons recommended for review. | Commit `8eec6e0`; `docs/asset-provenance.md`. Rights confirmation deferred to open feedback #115 (Dec 26, 2026 sign-off). | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `human_signoff_required` (rights for the 21 unrecorded files and 6 template icons; deferred to feedback #115) |
| 17 | Release: incident response and monitoring | `/health` (liveness), `/api/ready` (bounded database readiness, #16), `/api/client-error` (bounded, redacted browser failure reports) and automatic rollback after repeated production startup failures exist. This change adds [incident-response.md](incident-response.md) with signals, proposed severity levels, response steps, rollback and recovery pointers, and escalation contacts (owner / incident lead Jayesh Venkatesan and backup operator Venkat Sundramurthy are named; contact channels are still to be added). No external uptime monitor or alert routing is configured. | Commit `c874468` (#16); PR #53 (`5a891c9`); `backend/app/client_errors.py`; `.github/workflows/lobby-smoke.yml`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `follow_up` (runbook and alert contacts) |
| 18 | Release: recovery and rollback | Runbook `docs/recovery.md` names the recovery owner (Jayesh Venkatesan), baseline RPO ≤ 24 h and RTO ≤ 2 h, and Neon/Vercel provider steps. A read-only aggregate restore verification tool exists, and an isolated PostgreSQL 17 restore plus previous-release rollback drill with synthetic data passed. Feedback #17 is `fixed`. The backup operator is now Venkat Sundramurthy. Still open: confirm the Neon PITR window in the provider console and research and approve the RPO ≤ 24 h / RTO ≤ 2 h baselines, deferred to open feedback #114 (Dec 26, 2026 sign-off). | PR #41 (`aa64950`); PR #101 (`b269130`); `docs/recovery.md`; `docs/recovery-drill-2026-12-26.md`; `backend/tools/verify_restore.py`; `tools/rollback.mjs`; `tools/rollback.test.mjs`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` (drill recorded); `human_signoff_required` for PITR confirmation and RPO/RTO approval (deferred to feedback #114) |
| 19 | Terms, privacy policy and parental consent by country | No terms of use or full privacy policy is published. This change adds [privacy-notice-draft.md](privacy-notice-draft.md), a draft player-facing notice pending legal review. Launch markets and parental consent rules are **Pending**. | `docs/age-eligibility.md` ("Before wider launch"); deferred to open feedback #113 (Dec 26, 2026 sign-off). | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `human_signoff_required` (deferred to feedback #113) |
| 20 | Protect minors' names, leaderboards and feedback by default | Done. Guest guidance says to use a nickname. New signed-in accounts now start with a neutral default nickname (`Player-` followed by 4 random hex characters) instead of the provider profile name, which may be a real name. Existing accounts keep the display name they already saved, and players can rename in Settings. Feedback is private to the sender and authorized reviewers. | Feedback #112: PR #151 (`2729b9e`); `docs/age-eligibility.md`; `_safe_display_name` in `backend/app/auth.py`; `test_feedback_guest_isolation`, `test_feedback_account_isolation`; `backend/tests/test_hostile_inputs.py`. | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `done` |
| 21 | Legal review for launch markets | Not started. Requires a qualified reviewer for the chosen launch markets. | Deferred to open feedback #113 (Dec 26, 2026 sign-off). | Jayesh Venkatesan (owner); backup: Venkat Sundramurthy | `human_signoff_required` (deferred to feedback #113) |

### Linked follow-ups

- Feedback #6: account deletion and data requests (fixed in PR #57 and PR #102).
- Feedback #17: recovery and rollback drill (fixed in PR #41 and PR #101; Neon PITR window confirmation remains an owner check).
- Feedback #107: hostile-input regression tests for SQL/query injection and XSS (row 8; done in PR #154 and PR #161, with PR #160).
- Feedback #108: daily production retention cleanup schedule (row 11; done in PR #150; runs only after `CRON_SECRET` is set in Vercel Production).
- Feedback #109: WCAG 2.2 AA focus, target size and contrast fixes (row 14; done in PR #155).
- Feedback #111: written Arena Currency terms (row 15; done in PR #149).
- Feedback #112: neutral default `Player-XXXX` nicknames (row 20; done in PR #151).
- Feedback #113 (open): deferred owner decisions for launch markets, age and parental-consent rules, Vercel/Neon regions and cross-border transfers, final Terms of Use and Privacy Policy, and legal review (rows 12, 19 and 21).
- Feedback #114 (open): deferred Neon PITR window confirmation and RPO ≤ 24 h / RTO ≤ 2 h baseline research and approval (row 18).
- Feedback #115 (open): deferred asset provenance rights for the 21 unrecorded files and 6 Expo template icons in `docs/asset-provenance.md` (row 16).

### Exceptions

None accepted yet. Any exception needs a scope, owner, reason and expiry recorded in the release decision above.

## Verification record (Dec 26, 2026)

Recorded while preparing the feedback #14 tracker. Times are Pacific Time (PT).

### Local checks on this branch

| Check | Result |
| --- | --- |
| `tools/check_db_guard.py` | Passed |
| Backend tests (`tools/test-backend.sh`) against a dedicated local PostgreSQL 17 `arena_test` database, after `npm run build` | 325 passed, 0 skipped |
| `node --test tools/*.test.mjs` | 296 passed, 0 failed |
| `cd client && npx tsc --noEmit` | Passed |
| `tools/dialogs.browser.mjs` | Desktop checks passed. The phone case "lobby feedback / button" timed out locally on both this branch and unmodified `main` `4aafe48` with the system Chrome, so it is not a regression from this change; CI runs it with Playwright's Chromium shell. |

### Live security header check

`https://game-arena-live.vercel.app`, production revision `4aafe48`, Dec 26, 2026, 01:27 PT. Checked `/`, `/health`, `/api/ready`, `/api/version`, `/docs` and `/openapi.json`.

| Header / path | Observed |
| --- | --- |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |
| `Content-Security-Policy` | `frame-ancestors 'none'; base-uri 'self'; object-src 'none'` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `/` cache | `no-store, no-cache, must-revalidate` |
| `/docs`, `/openapi.json` | 404 |
| `/health` | 200 `{"status":"ok"}` |
| `/api/leaderboard` | 200 (database-backed read works) |
| `/api/ready`, `/ready` | **503** `{"status":"unavailable"}` on repeated checks at that time, although database-backed reads succeed. Still 503 at 01:36 PT on revision `b269130`. **Resolved since:** the probe passed `statement_timeout` as a libpq startup option that Neon's pooled endpoint rejects; it now sets the timeout inside the probe transaction (feedback #78, PR #112, `a3efb8b`). Both paths return 200 on the current revision (see below). |

### WCAG 2.2 AA focused audit

Method: headless Chrome at 1366×850 (and 390×844 for target sizes) against production `4aafe48`, as a guest. Keyboard Tab order, focus indicator styles, dialog semantics, accessible names, Escape and focus return, and sampled text contrast from screenshots were checked on the sign-in dialog, guest name screen, lobby, Settings and Send feedback. Screen reader output (VoiceOver, TalkBack, NVDA) and in-game canvas play were **not** tested.

| Check | Finding |
| --- | --- |
| Keyboard access (2.1.1) | All lobby tiles, header controls, Send arena feedback, cookie Accept/Decline, sign-in buttons, Settings controls and feedback form controls are reachable with Tab. |
| Focus visible (2.4.7, 2.4.11) | Buttons show a 3 px solid outline in a light or game accent color. Text inputs and the feedback message box use a brighter border plus a 3 px glow instead of an outline, which is visible. |
| Focus order (2.4.3) | Lobby order follows the visual layout. In the sign-in dialog the order is Facebook, Continue as guest, then Google, which differs from the visual top-to-bottom order (Google, Facebook, guest) but stays within the dialog. |
| Dialog focus (2.4.3) | The sign-in dialog keeps Tab inside its three buttons. Settings and Send feedback keep focus inside the dialog, Escape closes them, and focus returns to the control that opened them. |
| Dialog names (4.1.2) | **Fixed in this change.** The sign-in, Settings and Send feedback dialogs had `role="dialog"` and `aria-modal="true"` but no accessible name. They now expose "Sign in to Game Arena", "Settings" and "Send feedback". |
| Input labels (3.3.2, 4.1.2) | **Fixed in this change.** The guest name field had only a visible "Name" label and placeholder, with no programmatic name. It now has `accessibilityLabel="Name"`. The Settings player name field ("Player name") and feedback message ("Message") were already named. |
| Settings backdrop | The Settings backdrop is a tab stop labelled "Close settings" without a button role. It was left unchanged because the dialog focus trap moves focus to it. Follow-up: review whether it should be exposed to assistive technology. |
| Contrast (1.4.3) | Sampled: Google label about 18:1, Facebook label about 4.7:1, sign-in explanatory text about 8:1 to 9.5:1, cookie Accept about 6.2:1, cookie Decline about 8.9:1, Send arena feedback about 14:1, name placeholder about 4.5:1. "Continue as guest" measured about 4.5:1, at the threshold for normal text. No clear failures found in sampled lobby, Settings and feedback text. |
| Target size (2.5.8) | "Continue as guest" is 398×16 px and cookie Accept/Decline are about 60×23 px. Both appear to meet the spacing exception because neighbouring targets are far enough apart; confirm during a full audit. |
| Status messages (4.1.3) | The feedback character counter is a polite live region. |

The findings above describe the audit as recorded on `4aafe48`. Since then, PR #155 (feedback #109, `f48d4b6`) fixed the remaining gaps: the Settings backdrop is no longer a tab stop and is hidden from assistive technology, the sign-in Tab order follows the visual order, **Continue as guest** grew to 36 px tall with about 6.4:1 contrast, and cookie Accept/Decline grew to 32 px tall. Row 14 is `done` for these engineering fixes. Screen reader output (VoiceOver, TalkBack, NVDA) was not tested in this focused check.

### Live production check (Dec 26, 2026, 3:29 PM PT)

`https://game-arena-live.vercel.app`, production revision `063c12e39d3b00e5e2352d1bd23ccbb59913bd62` (`commitCount` 493, built 3:24 PM PT).

| Path | Observed |
| --- | --- |
| `/health` | 200 `{"status":"ok"}` |
| `/api/ready` | 200 `{"status":"ready"}` |
| `/ready` | 200 `{"status":"ready"}` |
| `/api/version` | 200, revision `063c12e`, environment `production`, `dirty: false` |
| `/api/leaderboard` | 200 (database-backed read works) |
| `/api/internal/cleanup-retention` (no token) | 503 `{"detail":"Scheduled cleanup is not configured"}`, the expected fail-closed response until `CRON_SECRET` is set in Vercel Production |

The release decision above stays **Hold**: the deferred owner, legal and rights decisions in feedback #113, #114 and #115 remain open.
