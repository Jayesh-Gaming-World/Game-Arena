# Game Arena release decision

Copy this record into the private release tracker for each candidate. Keep evidence and personal information out of public pull requests. Start with **Hold**. A merged change alone does not establish that a control works on the deployed revision.

| Candidate | Value |
| --- | --- |
| Revision, deployment ID, UTC time | Pending |
| Supported platforms, markets and audience | Pending |
| Release owner and incident lead | Unassigned |
| Last verified rollback deployment | Pending |
| Decision and approver | Hold |

## Evidence required

For every row, name the responsible person, record a result and link dated evidence. Record failures as open follow-ups. Use staging with synthetic players for failure testing.

| Area | Acceptance check | Owner | Evidence and result |
| --- | --- | --- | --- |
| Build | Compare full release SHA with clean client and API versions. Check upgrade from the previous cached deployment. | Unassigned | Pending |
| Test coverage | Run backend tests with an isolated database, build the web client, review skips, run client suites and smoke test supported devices. | Unassigned | Pending |
| Accounts | Verify guest separation, account switching, sign-in and logout across refresh, offline recovery and private report visibility. | Unassigned | Pending |
| API controls | Review isolated regression results for authorization, browser origin rules, cookies, throttling, input handling and headers. | Unassigned | Pending |
| Privacy | Approve collection notices, consent withdrawal, account requests, retention, transfer destinations and tracking inventory. | Unassigned | Pending |
| Audience | Record intended ages, markets, age eligibility and applicable parental approval decisions with the policy owner. | Unassigned | Pending |
| Games | Exercise each game, game-specific leaderboards, wallet transitions and reward replay after reconnect. Check multiplayer recovery on staging. | Unassigned | Pending |
| Accessibility | Verify keyboard and screen reader controls, focus, pause behavior, contrast and motion settings on supported platforms. | Unassigned | Pending |
| Content | Confirm distribution rights, attribution and currency terms. | Unassigned | Pending |
| Operations | Verify alerts and escalation, database readiness, a timed isolated restore and a compatible rollback. | Unassigned | Pending |

## Decision

Keep the release on hold while high-priority items or required approvals remain unresolved. Record the scope, owner, reason and expiry of accepted lower-priority exceptions. After deployment, compare the live version with the approved candidate, check a database-backed read and record the result. Reopen the decision if the revision or supported audience changes.
