# Security verification matrix

This matrix maps the security areas named in feedback #14 to the isolated tests and CI jobs that cover them, as of `main` `64dfdd6`. Tests run against a disposable local `arena_test` Postgres database only (`backend/tests/conftest.py` rejects any other database). Since feedback #250, `tools/test-backend.sh` runs the suite in parallel with `pytest-xdist` (`-n auto`) on the same single `security` runner; each worker uses its own disposable database `arena_test_<worker>` on the same server, created from the validated `arena_test` URL by `backend/tests/conftest.py`, and single-process runs still use `arena_test` (see [Parallel backend tests in `security`](ci.md#parallel-backend-tests-in-security)).

## CI jobs

| Workflow | Job | What it runs |
| --- | --- | --- |
| `.github/workflows/lobby-smoke.yml` | `security` | `npm ci --ignore-scripts` at root and client, `npm run build`, `tools/check_db_guard.py`, `tools/test-backend.sh` (all `backend/tests`, in parallel with `pytest-xdist` and one `arena_test_<worker>` database per worker), a JUnit report guard that every cache-header test passed in the full suite (no duplicate test run), and `node --test tools/*.test.mjs`. Runs on every pull request and on pushes to `main`. |
| `.github/workflows/lobby-smoke.yml` | `lobby`, `game-performance`, `watchdog`, `browser` | Startup, performance and production lobby checks; guarded rollback after repeated production startup failures. A fast `plan` job builds a dynamic matrix of only the browser checks a pull request needs, and the browser checks start alongside the four mandatory checks, with the run cancelled if a mandatory check fails, at most 4 at a time on pull requests and 4 on `main` (at most 7 runners for each admitted pull request; up to 3 admitted pull requests run at once); pushes to `main` run the full suite. |
| `.github/workflows/multiplayer-browser.yml` | `two-players` | Two-player multiplayer browser checks. Pull requests run them only when the changed files affect multiplayer or shared code; pushes to `main` always run them. |

## Coverage matrix

| Area | Protection in code | Tests | CI job | Status |
| --- | --- | --- | --- | --- |
| API authentication | Provider tokens are verified server-side (Google token audience check, Facebook and Apple verification). Sessions are stored as token hashes and expire. `/api/me` requires sign-in. | `test_me_requires_sign_in`, `test_google_login_without_setup_is_unavailable`, `test_login_restores_returning_player` (`backend/tests/test_api.py`); `backend/tests/test_oauth_email.py` | `security` | Covered |
| Authorization | Private feedback is scoped to its owner. Reviewer, read-only and developer access are separated. Account export and deletion only touch the signed-in account. Developer endpoints require a verified whitelisted email. | `test_feedback_guest_isolation`, `test_feedback_account_isolation`, `test_feedback_read_only_access` (`test_api.py`); `test_account_export_and_delete_require_sign_in`, `test_account_export_returns_only_the_signed_in_users_data`, `test_cross_user_cannot_delete_another_account` (`backend/tests/test_account.py`); `test_signed_out_and_guest_requests_get_401`, `test_other_logins_are_not_dev` (`backend/tests/test_dev_mode.py`); `test_reader_cannot_write`, `test_scopes_by_role` (`backend/tests/test_feedback_mcp.py`); `test_seats_are_bound_to_owner_and_room_and_cannot_post_results` (`backend/tests/test_club_live.py`) | `security` | Covered |
| CORS / browser origin rules | `permitted_write` in `backend/app/api_security.py` accepts writes only from the same HTTPS origin (or explicit local dev origins), rejects `Origin: null`, look-alike origins, multiple Origin headers and `Sec-Fetch-Site: cross-site`. No cross-origin `Access-Control-Allow-Origin` is returned outside local dev. | `test_api_browser_policy`, `test_browser_cookie_login_and_guest_feedback` (`test_api.py`); `test_cookie_edits_need_a_trusted_origin` (`test_dev_mode.py`) | `security` | Covered |
| Session cookies | Web sessions use an HttpOnly, SameSite=Lax cookie, marked Secure on HTTPS. Without cookie acceptance the cookie is a browser-session cookie. Logout and account deletion clear it. | `test_browser_cookie_login_and_guest_feedback` (`test_api.py`); `test_account_delete_clears_browser_session_cookie` (`test_account.py`); `tools/cookie-banner.test.mjs` | `security` | Covered |
| Rate limits | Login attempts are limited to 30 per client per 60 seconds (`limit_login`). Score submissions are limited to 20 per window (`_enforce_rate_limit`). The feedback MCP OAuth endpoints return 429 when overloaded. | `test_login_throttle` (`test_api.py`) | `security` | Covered for login; score-submission limit has no dedicated test |
| SQL / query injection | Queries pass values as bound parameters (`%s`, `%(name)s`). SQL built with f-strings inserts only fixed identifiers chosen in code (table names, `host`/`guest` column prefixes, filter clauses built from fixed column lists), and developer search uses `strpos` with a bound value. | `backend/tests/test_hostile_inputs.py`: hostile score names, SQL-keyword names stored literally, leaderboard/stats `game` and `limit`, score ids, feedback reporters, reviewer filters and ids, developer `q`/`fixer` search (including `%` and `_` wildcards), developer reporter/fixer edits, session tokens, cookies, login provider/tokens and logout tokens | `security` | Covered |
| XSS | React and React Native render text as text; no `dangerouslySetInnerHTML` or `innerHTML` use was found in `client/`. Player names are restricted to letters, numbers, spaces, `_` and `-` (`_safe_display_name`, schema `max_length=24`). The MCP consent page escapes client names. CSP limits framing, base URI and objects. | `test_rejects_invalid_name` rejects `<script>` as a score name (`test_api.py`); `test_sign_in_and_consent` checks escaping (`test_feedback_mcp.py`); `backend/tests/test_hostile_inputs.py` rejects markup in score names, reporters, fixers and display names, stores `<script>`, `<img onerror>`, `javascript:` and `<svg onload>` feedback text and confirms player, reviewer and developer responses return it as JSON data with `Content-Type: application/json` and `X-Content-Type-Options: nosniff`, and checks provider profile names drop markup | `security` | Covered |
| Browser headers | Every response gets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'; base-uri 'self'; object-src 'none'`. Private API responses are `no-store`; HTML entry pages are `no-store`. Hosted `/docs`, `/redoc` and `/openapi.json` return 404. | `test_api_browser_policy` (`test_api.py`); `backend/tests/test_cache_headers.py` | `security` | Covered |
| Phishing / OAuth redirect protection | Web sign-in uses a same-tab redirect with a random `state` (prefixed by provider) and, for Google, a `nonce`. On return, a mismatched or missing `state` is rejected, a pending sign-in older than the allowed age is rejected, and a Google `id_token` whose `nonce` differs is rejected (`client/src/auth.ts`). The server checks the Google token audience. Native sign-in callbacks are bound to the app scheme (commit `4231c2d`). Feedback MCP OAuth validates redirect URIs, binds sign-in to the browser that started it, and uses PKCE with single-use codes. | `test_registration_validates_redirect_uris`, `test_sign_in_is_bound_to_the_browser_that_started_it`, `test_pkce_and_single_use_code`, `test_client_metadata_rejects_private_hosts` (`test_feedback_mcp.py`); `tools/project-name.test.mjs` (native callback binding) | `security` | Partial: MCP OAuth and native callbacks are tested; the web `state`/`nonce` checks in `client/src/auth.ts` have no dedicated Node test |

## Live checks

Run against production after each release:

```bash
for p in / /health /api/ready /api/version /docs /openapi.json; do
  echo "--- $p"; curl -s -o /dev/null -D - "https://game-arena-live.vercel.app$p"
done
```

Expect `nosniff`, `X-Frame-Options: DENY`, the CSP above, `Referrer-Policy`, and `Strict-Transport-Security` (added by Vercel), and 404 for `/docs` and `/openapi.json`. Results for `4aafe48` are recorded in [release-readiness.md](release-readiness.md).

## Follow-ups

1. Hostile-input regression tests for SQL/query injection and stored XSS are in `backend/tests/test_hostile_inputs.py` (feedback #107, follow-up for #14 row 8).
2. Add a Node test for the web sign-in `state` and `nonce` checks.
3. Add a test for the score-submission rate limit.
