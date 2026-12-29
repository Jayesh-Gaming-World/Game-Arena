# Database schema startup boundaries

The database connection, readiness probe, and startup retry policy live in
`backend/app/db.py`. The explicit composition order now lives in
`backend/app/schema_registry.py`. Do not add migrations to HTTP handlers.
Schema initialization must finish before the app marks services ready.

| Module | Owns |
| --- | --- |
| `schema_club.py` | Club queue and live-match state, rematch and car columns |
| `schema_identity.py` | User identity, Gamer ID, sessions, and login throttling |
| `schema_scores.py` | Score storage, leaderboards, and score-submission throttling |
| `schema_registry.py` | Explicit core and feature initializer order |

The core sequence (game control, Test Suites, club, identity, scores, login
throttling) uses the same connection and transaction. The Gamer ID migration
retains its index sentinel guard: avoid re-acquiring migration locks on restart.
Only `init_db()` commits the core transaction. Feature initializers run *after*
the core connection closes, keep their own transaction semantics, and import
lazily in explicit order. Failures are still handled by the existing 20-attempt
startup retry loop. Do not move an initializer across the commit boundary or
reorder database dependencies without an explicit migration plan.

New migrations should live with their domain initializer rather than expand
`db.py`. Keep schema registry and extracted core DDL in the conservative full
test scope until a verified schema dependency mapping exists. Changes to
wallet, game, or other feature-owned DDL retain their existing coverage and
must include dependent integration tests. The full test suite remains required
on main and manual CI runs.
