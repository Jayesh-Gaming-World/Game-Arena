"""Versioned imports of verified GitHub history for feedback #432 and #437.

Only consume server-verified upstream PR bindings, under the lifecycle transaction
lock. GitHub creation and timeline dates describe time in Draft, never agent time.
No GitHub writes, feedback updates, claim grants or invented execution proofs.
"""
from datetime import datetime
from typing import NamedTuple

from app import pr_lifecycle as jobs
from app.pr_workflow import RETRY

OWNER = "vsundramurthy"
AUTHOR_ID = "1459567"


class Snapshot(NamedTuple):
    feedback_id: int
    head_sha: str
    owner_actor: str
    events: tuple[tuple[str, str], ...]


# /pulls/{number} and all pages of /issues/{number}/timeline. Each opening
# state follows from its first transition, or from the unchanged draft (#426).
# All observations identify the same GitHub account, with no agent attribution.
V1 = {
    422: Snapshot(411, "94798429f0518210f4f376bd59d6554a735fe6ff", "grok-bot", (
        ("2026-12-30T19:48:05Z", "opened_ready"),
        ("2026-12-30T20:07:32Z", "convert_to_draft"),
        ("2026-12-30T20:07:35Z", "ready_for_review"),
        ("2026-12-30T20:10:34Z", "convert_to_draft"),
        ("2026-12-30T20:10:36Z", "ready_for_review"),
        ("2026-12-31T07:16:08Z", "convert_to_draft"),
    )),
    423: Snapshot(412, "6ec497b918265024b0a787b9bcd7b415a9c2c55f", "chatgpt", (
        ("2026-12-30T20:13:21Z", "opened_draft"),
        ("2026-12-30T20:13:36Z", "ready_for_review"),
    )),
    424: Snapshot(413, "58448c1ea3ea011348a8f1789b0f676d78d4de5f", "chatgpt", (
        ("2026-12-30T21:50:19Z", "opened_draft"),
        ("2026-12-30T21:50:45Z", "ready_for_review"),
        ("2026-12-31T07:49:02Z", "convert_to_draft"),
        ("2026-12-31T09:25:28Z", "ready_for_review"),
    )),
    426: Snapshot(418, "80aaa3f2b7b0a268170151df015913a2bae54b06", "chatgpt", (
        ("2026-12-31T04:39:53Z", "opened_draft"),
    )),
    427: Snapshot(419, "c8fd8849e7dae14a966d717cdc57f994b399ce50", "chatgpt", (
        ("2026-12-31T05:19:52Z", "opened_draft"),
        ("2026-12-31T05:20:03Z", "ready_for_review"),
    )),
    429: Snapshot(421, "80ad6cc20c06e213a78a3e65d262fbdbc9868b82", "chatgpt", (
        ("2026-12-31T05:36:04Z", "opened_draft"),
        ("2026-12-31T05:36:26Z", "ready_for_review"),
        ("2026-12-31T07:51:56Z", "convert_to_draft"),
        ("2026-12-31T09:21:16Z", "ready_for_review"),
        ("2026-12-31T09:41:10Z", "convert_to_draft"),
    )),
    431: Snapshot(423, "f9f25154c4b34e22000210d5656c23838ff5b6d3", "chatgpt", (
        ("2026-12-31T05:56:10Z", "opened_draft"),
        ("2026-12-31T05:56:31Z", "ready_for_review"),
        ("2026-12-31T08:59:48Z", "convert_to_draft"),
    )),
    437: Snapshot(430, "4ffddbc0ae30ea42ad896a8efe40b96de42f25bd", "chatgpt", (
        ("2026-12-31T09:28:34Z", "opened_draft"),
        ("2026-12-31T09:28:46Z", "ready_for_review"),
        ("2026-12-31T09:57:47Z", "convert_to_draft"),
    )),
}


def matches(live):
    """Recognize an exact, still-open binding. Never use this as a claim check."""
    snapshot = V1.get(live.get("pr_number"))
    return (snapshot is not None and live.get("state") in ("draft", "ready")
            and live.get("feedback_id") == snapshot.feedback_id
            and live.get("head_sha") == snapshot.head_sha
            and live.get("owner_login") == live.get("author_login") == OWNER
            and live.get("owner_actor") == snapshot.owner_actor
            and live.get("author_github_user_id") == AUTHOR_ID and live.get("author_type") == "User")


def _feedback_status(conn, live):
    if not matches(live):
        return None
    fid = live["feedback_id"]
    row = jobs._feedback_row(conn, fid)
    if not row:
        return None
    # These reports were unassigned before rollout. Preserve their status.
    if fid in (411, 412) and row["status"] == "open" and not row["fixer"] and not row["fixer_actor"]:
        return "open"
    if ((row["fixer"] or "").casefold() == f"{OWNER} (github)"
            and row["fixer_actor"] == live["owner_actor"]
            and (row["status"] == "in_progress" or (fid == 430 and row["status"] == "fixed"))):
        return row["status"]
    return None


def report_matches(conn, live):
    return _feedback_status(conn, live) is not None


def backfill(conn, live, now):
    """Insert the snapshot and observations exactly once, or defer to ordinary discovery."""
    status = _feedback_status(conn, live)
    if not status:
        return None
    number, fid, head = live["pr_number"], live["feedback_id"], live["head_sha"]
    # Completed legacy fixes can coexist with a later send-back. Do not
    # supersede active/incomplete work, a current review, or an uncertain merge.
    if conn.execute("""
        SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s
        UNION ALL SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s
            AND (feedback_id<>%s OR completed_at IS NULL OR active_action IS NOT NULL)
        UNION ALL SELECT 1 FROM distributed_review_claims WHERE pr_number=%s
            AND (state='claimed' OR (state='verdict_submitted' AND head_sha=%s))
        UNION ALL SELECT 1 FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
        LIMIT 1
    """, (number, number, fid, number, head, number)).fetchone():
        return None
    blocked = {"open": "feedback_unassigned", "fixed": "feedback_fixed"}.get(status)
    reason = blocked or ("convert_to_draft" if live["state"] == "ready" else None)
    actor = live["owner_actor"]
    row = conn.execute("""
        INSERT INTO pr_workflow(pr_number,feedback_id,owner_login,owner_actor,fixer_login,fixer_actor,
                                head_sha,state,last_checked_at,next_check_at,reason,updated_at)
        VALUES (%s,%s,%s,%s,%s,%s,%s,'change_requested',%s,%s,%s,%s)
        ON CONFLICT (pr_number) DO NOTHING RETURNING *
    """, (number, fid, OWNER, actor, OWNER, actor, head, now, now + RETRY if blocked else now,
          reason, now)).fetchone()
    if not row:
        return None
    previous = None
    for timestamp, event in V1[number].events:
        state = "draft" if event in ("opened_draft", "convert_to_draft") else "ready"
        # The timeline gives no commit IDs. head_sha binds the import to the
        # checked snapshot only. No work duration or claim is inferred.
        conn.execute("""
            INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                                          github_login,performer_role,head_sha,details,created_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,'system',%s,%s,%s)
        """, (fid, number, "draft" if state == "draft" else "review", "backfill_github_" + event, previous, state,
              OWNER, head, "GitHub history v1. SHA identifies the import snapshot only.",
              datetime.fromisoformat(timestamp.replace("Z", "+00:00"))))
        previous = state
    conn.execute("""
        INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                                      performer_role,head_sha,details,created_at)
        VALUES (%s,%s,'change','backfill_v1',%s,'change_requested','system',%s,%s,%s)
    """, (fid, number, live["state"], head, reason, now))
    return row

# Feedback #437. Frozen GitHub observations, not claim proofs. The PR creation
# state follows the first Draft/Ready transition, or the unchanged draft flag.
# Each event records UTC time, GitHub action, login, event SHA and requested reviewer.
class Observed(NamedTuple):
    feedback_id: int
    head_sha: str
    merge_sha: str | None
    state: str
    owner_login: str
    owner_actor: str
    author_login: str
    author_type: str
    author_github_user_id: str
    events: tuple[tuple[str, str, str, str | None, str | None], ...]


V2 = {
    352: Observed(338, "e30398cb357ff6a2fadb6050004aec9555b2431a",
                  "cb93833f50097f10bc51a229ffcdc9e2d8e751ba", "merged", "jayeshvenkat", "grok-bot",
                  "jayeshvenkat", "User", "372518574", (
        ("2026-12-29T08:43:55Z", "opened_draft", "jayeshVenkat", None, None),
        ("2026-12-29T19:38:35Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-29T20:03:52Z", "convert_to_draft", "jayeshVenkat", None, None),
        ("2026-12-29T20:29:41Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-29T20:55:26Z", "commented", "jayeshVenkat", "e2c51d0e554c37dd5b8b478615a80aa3da6aaf44", None),
        ("2026-12-29T20:56:10Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-29T21:02:59Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T00:35:28Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T02:54:18Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T03:26:54Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T04:27:42Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T04:32:01Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T04:46:21Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T06:23:19Z", "approved", "game-arena-grok-bot", "e30398cb357ff6a2fadb6050004aec9555b2431a", None),
        ("2026-12-30T06:24:11Z", "merged", "jayeshVenkat", "cb93833f50097f10bc51a229ffcdc9e2d8e751ba", None),
    )),
    372: Observed(362, "500e55080c35f6df69d52228c544ae424f2a28c7",
                  "2a66d4bc1ecd21ca67324eb747f06e517b77a955", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-29T20:49:07Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-29T20:49:10Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-29T20:49:11Z", "review_requested", "game-arena-grok-bot", None, "jayeshVenkat"),
        ("2026-12-29T20:53:13Z", "convert_to_draft", "jayeshVenkat", None, None),
        ("2026-12-30T00:57:38Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T01:00:36Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T01:03:38Z", "approved", "jayeshVenkat", "c1a983bfa761acdfc8e5e535b7f22d1d0f3f27bf", None),
        ("2026-12-30T01:57:47Z", "approved", "jayeshVenkat", "c1a983bfa761acdfc8e5e535b7f22d1d0f3f27bf", None),
        ("2026-12-30T02:18:42Z", "approved", "jayeshVenkat", "c1a983bfa761acdfc8e5e535b7f22d1d0f3f27bf", None),
        ("2026-12-30T02:19:05Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T02:24:08Z", "commented", "game-arena-grok-bot", "500e55080c35f6df69d52228c544ae424f2a28c7", None),
        ("2026-12-30T03:16:20Z", "approved", "jayeshVenkat", "500e55080c35f6df69d52228c544ae424f2a28c7", None),
        ("2026-12-30T03:18:49Z", "approved", "jayeshVenkat", "500e55080c35f6df69d52228c544ae424f2a28c7", None),
        ("2026-12-30T03:19:48Z", "merged", "jayeshVenkat", "2a66d4bc1ecd21ca67324eb747f06e517b77a955", None),
    )),
    392: Observed(379, "e071586839d61e311868f3283ffdfee8d96ff375",
                  "08575639d84f32f89a177ec961f778f21b28e724", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T04:18:50Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T04:19:02Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T04:19:02Z", "review_requested", "game-arena-grok-bot", None, "jayeshVenkat"),
        ("2026-12-30T04:21:56Z", "convert_to_draft", "jayeshVenkat", None, None),
        ("2026-12-30T04:23:01Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T04:31:23Z", "commented", "game-arena-grok-bot", "e071586839d61e311868f3283ffdfee8d96ff375", None),
        ("2026-12-30T04:33:32Z", "approved", "jayeshVenkat", "e071586839d61e311868f3283ffdfee8d96ff375", None),
        ("2026-12-30T04:34:19Z", "merged", "jayeshVenkat", "08575639d84f32f89a177ec961f778f21b28e724", None),
    )),
    399: Observed(386, "357b435165d7c6247dcbe372e2955cc88ffb3d5d",
                  "08ab8e637903e71895156eb6a9861d870f3fbfb6", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T06:42:14Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T06:44:30Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T06:44:30Z", "review_requested", "game-arena-grok-bot", None, "jayeshVenkat"),
        ("2026-12-30T06:57:02Z", "commented", "game-arena-grok-bot", "357b435165d7c6247dcbe372e2955cc88ffb3d5d", None),
        ("2026-12-30T07:17:47Z", "approved", "jayeshVenkat", "357b435165d7c6247dcbe372e2955cc88ffb3d5d", None),
        ("2026-12-30T10:56:35Z", "merged", "game-arena-grok-bot", "08ab8e637903e71895156eb6a9861d870f3fbfb6", None),
    )),
    400: Observed(387, "ffef3e2c4b509768aa018ccf1b7959a4a2809e93",
                  "e53e299ffcbd517998ba0923a9e9d1e6305d4a28", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T06:42:17Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T06:44:31Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T06:44:32Z", "review_requested", "game-arena-grok-bot", None, "jayeshVenkat"),
        ("2026-12-30T06:52:40Z", "commented", "game-arena-grok-bot", "ffef3e2c4b509768aa018ccf1b7959a4a2809e93", None),
        ("2026-12-30T07:10:34Z", "approved", "jayeshVenkat", "ffef3e2c4b509768aa018ccf1b7959a4a2809e93", None),
        ("2026-12-30T07:11:44Z", "merged", "vsundramurthy", "e53e299ffcbd517998ba0923a9e9d1e6305d4a28", None),
    )),
    402: Observed(389, "08828f9e2cde8c4b7ccd67e81948f6fa6d72470b",
                  "fe76a4380f1b97a5c2300c693151f3dba959b892", "merged", "jayeshvenkat", "grok-bot",
                  "jayeshvenkat", "User", "372518574", (
        ("2026-12-30T06:44:07Z", "opened_draft", "jayeshVenkat", None, None),
        ("2026-12-30T06:51:17Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T06:59:32Z", "approved", "game-arena-grok-bot", "08828f9e2cde8c4b7ccd67e81948f6fa6d72470b", None),
        ("2026-12-30T06:59:54Z", "merged", "game-arena-grok-bot", "fe76a4380f1b97a5c2300c693151f3dba959b892", None),
    )),
    403: Observed(390, "f523482c4321fe93e1682022a060e3721ab9e570",
                  "0e9854ae93101ff878af2e9188e4c04ae5de54a8", "merged", "jayeshvenkat", "grok-bot",
                  "jayeshvenkat", "User", "372518574", (
        ("2026-12-30T06:47:11Z", "opened_draft", "jayeshVenkat", None, None),
        ("2026-12-30T07:18:49Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T07:41:23Z", "approved", "game-arena-grok-bot", "f523482c4321fe93e1682022a060e3721ab9e570", None),
        ("2026-12-30T07:41:53Z", "merged", "game-arena-grok-bot", "0e9854ae93101ff878af2e9188e4c04ae5de54a8", None),
    )),
    404: Observed(393, "26de4ae666669a4fb347252d73b4fb938f36cf2b",
                  "0f0f32875d49ec712031fe783bc509f2cae773a0", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T07:51:13Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T08:10:25Z", "approved", "jayeshVenkat", "17129bff8f0ec644da465f6af9861ca8fe1741a6", None),
        ("2026-12-30T08:43:08Z", "approved", "jayeshVenkat", "da4e009d3ef099fd1618c0fdce462c1a3998d3b6", None),
        ("2026-12-30T09:06:06Z", "approved", "jayeshVenkat", "686ecce12206a178ca5d9391e12257387b1ec689", None),
        ("2026-12-30T09:10:36Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T09:12:21Z", "approved", "jayeshVenkat", "7329b3b73a4c4233ba0f6b1319bf49dbc67c09c4", None),
        ("2026-12-30T09:41:32Z", "convert_to_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T09:41:57Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T09:42:44Z", "approved", "jayeshVenkat", "26de4ae666669a4fb347252d73b4fb938f36cf2b", None),
        ("2026-12-30T10:29:13Z", "merged", "game-arena-grok-bot", "0f0f32875d49ec712031fe783bc509f2cae773a0", None),
    )),
    405: Observed(396, "71173b8ea12542413c4fb9fd77349f6538ebab1a",
                  "6319605918894a9758fa5aa59859f6a2964d72b8", "merged", "jayeshvenkat", "grok-bot",
                  "jayeshvenkat", "User", "372518574", (
        ("2026-12-30T08:30:41Z", "opened_draft", "jayeshVenkat", None, None),
        ("2026-12-30T08:30:45Z", "ready_for_review", "jayeshVenkat", None, None),
        ("2026-12-30T09:40:20Z", "approved", "game-arena-grok-bot", "71173b8ea12542413c4fb9fd77349f6538ebab1a", None),
        ("2026-12-30T10:00:29Z", "merged", "game-arena-grok-bot", "6319605918894a9758fa5aa59859f6a2964d72b8", None),
    )),
    412: Observed(399, "8fceb15bbf7e9a9cfde676997daea6712b6420fc",
                  "a1205a66423df47018b33e0410a405f964eeb42a", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T10:58:52Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T10:59:10Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T10:59:10Z", "review_requested", "game-arena-grok-bot", None, "jayeshVenkat"),
        ("2026-12-30T10:59:51Z", "approved", "jayeshVenkat", "8fceb15bbf7e9a9cfde676997daea6712b6420fc", None),
        ("2026-12-30T11:09:10Z", "merged", "game-arena-grok-bot", "a1205a66423df47018b33e0410a405f964eeb42a", None),
    )),
    415: Observed(402, "4d95a387d625d47cb24b061de0a9f356d7f9ae0e",
                  "c12321d1e37a10e3bb5e7ac05fd180423cbfdfdc", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T13:09:48Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T13:11:12Z", "approved", "jayeshVenkat", "9fe6de422b854699b102c46f1c6598e188e551b6", None),
        ("2026-12-30T13:11:48Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T13:11:51Z", "merged", "game-arena-grok-bot", "c12321d1e37a10e3bb5e7ac05fd180423cbfdfdc", None),
    )),
    416: Observed(403, "84aab7af6b5ba110c7ff7ac4f94be364a7b4f35d",
                  "8f58d7b3dc3e053a193c80e0edb1d2ac66c00b46", "merged", "jayeshvenkat", "grok-bot",
                  "game-arena-grok-bot[bot]", "Bot", "374928987", (
        ("2026-12-30T13:25:57Z", "opened_draft", "game-arena-grok-bot", None, None),
        ("2026-12-30T13:27:27Z", "approved", "jayeshVenkat", "2ca55f21da4209b43874a1f81378292a72ca14e3", None),
        ("2026-12-30T13:28:42Z", "ready_for_review", "game-arena-grok-bot", None, None),
        ("2026-12-30T14:23:58Z", "approved", "jayeshVenkat", "84aab7af6b5ba110c7ff7ac4f94be364a7b4f35d", None),
        ("2026-12-30T14:25:25Z", "merged", "game-arena-grok-bot", "8f58d7b3dc3e053a193c80e0edb1d2ac66c00b46", None),
    )),
    422: Observed(411, "94798429f0518210f4f376bd59d6554a735fe6ff",
                  None, "draft", "vsundramurthy", "grok-bot",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-30T19:48:05Z", "opened_ready", "vsundramurthy", None, None),
        ("2026-12-30T19:48:06Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-30T20:07:32Z", "convert_to_draft", "vsundramurthy", None, None),
        ("2026-12-30T20:07:35Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-30T20:10:34Z", "convert_to_draft", "vsundramurthy", None, None),
        ("2026-12-30T20:10:36Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T07:16:08Z", "convert_to_draft", "vsundramurthy", None, None),
    )),
    423: Observed(412, "6ec497b918265024b0a787b9bcd7b415a9c2c55f",
                  None, "ready", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-30T20:13:21Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-30T20:13:36Z", "ready_for_review", "vsundramurthy", None, None),
    )),
    424: Observed(413, "58448c1ea3ea011348a8f1789b0f676d78d4de5f",
                  None, "ready", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-30T21:50:19Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-30T21:50:45Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T07:49:02Z", "convert_to_draft", "vsundramurthy", None, None),
        ("2026-12-31T09:25:28Z", "ready_for_review", "vsundramurthy", None, None),
    )),
    426: Observed(418, "80aaa3f2b7b0a268170151df015913a2bae54b06",
                  None, "draft", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T04:39:53Z", "opened_draft", "vsundramurthy", None, None),
    )),
    427: Observed(419, "c8fd8849e7dae14a966d717cdc57f994b399ce50",
                  None, "ready", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T05:19:52Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T05:20:03Z", "ready_for_review", "vsundramurthy", None, None),
    )),
    429: Observed(421, "80ad6cc20c06e213a78a3e65d262fbdbc9868b82",
                  None, "draft", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T05:36:04Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T05:36:26Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T05:36:27Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T07:51:56Z", "convert_to_draft", "vsundramurthy", None, None),
        ("2026-12-31T09:21:16Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T09:41:10Z", "convert_to_draft", "vsundramurthy", None, None),
    )),
    431: Observed(423, "f9f25154c4b34e22000210d5656c23838ff5b6d3",
                  None, "draft", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T05:56:10Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T05:56:31Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T05:56:31Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T08:59:48Z", "convert_to_draft", "vsundramurthy", None, None),
    )),
    436: Observed(430, "e62c85beebb0fd0009fd8ed98555bc5d00272db7",
                  "715cff0c6382bb005acde907ed568161db8b2da2", "merged", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T08:41:00Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T08:41:09Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T08:41:10Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T09:02:47Z", "merged", "vsundramurthy", "715cff0c6382bb005acde907ed568161db8b2da2", None),
    )),
    437: Observed(430, "4ffddbc0ae30ea42ad896a8efe40b96de42f25bd",
                  None, "draft", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T09:28:34Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T09:28:46Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T09:28:46Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T09:57:47Z", "convert_to_draft", "vsundramurthy", None, None),
    )),
    438: Observed(432, "f14049aa78ef4ff65105d14462dcfd8c888444cf",
                  "27dc1196e2d834737f90f5024c1f7202316110aa", "merged", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T10:43:56Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T10:46:25Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T10:46:25Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T10:47:20Z", "merged", "vsundramurthy", "27dc1196e2d834737f90f5024c1f7202316110aa", None),
    )),
    441: Observed(433, "d6ac81c55c5e0a3d5b60c0e3541e9856b20e9fed",
                  None, "draft", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T11:01:47Z", "opened_draft", "vsundramurthy", None, None),
    )),
    443: Observed(436, "0deb9bbf28e18b76705d2bac08bf4873094db333",
                  "e46ef4ce0d0250cb615f473df0ff6021e3793ec1", "merged", "vsundramurthy", "chatgpt",
                  "vsundramurthy", "User", "1459567", (
        ("2026-12-31T11:24:11Z", "opened_draft", "vsundramurthy", None, None),
        ("2026-12-31T11:26:17Z", "ready_for_review", "vsundramurthy", None, None),
        ("2026-12-31T11:26:17Z", "review_requested", "vsundramurthy", None, "jayeshVenkat"),
        ("2026-12-31T11:36:49Z", "merged", "vsundramurthy", "e46ef4ce0d0250cb615f473df0ff6021e3793ec1", None),
    )),
}


# These reports link to a PR whose header or fixer disagrees. Store history
# against the header, and surface the conflict on the fixed report separately.
HISTORY_ONLY = {372: (364, "feedback_mismatch"), 412: (399, "fixer_mismatch")}


def seed_v2(conn):
    """Schedule a bounded set once. Startup performs no network or queue transitions."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS pr_history_imports (
            pr_number INTEGER PRIMARY KEY, report_id INTEGER NOT NULL,
            imported_at TIMESTAMPTZ, blocked_reason TEXT
        )
    """)
    conn.execute("""
        WITH scheduled AS (
            INSERT INTO pr_history_imports(pr_number,report_id)
            SELECT n, fid FROM unnest(%s::integer[],%s::integer[]) AS candidates(n,fid)
            WHERE EXISTS (SELECT 1 FROM private_feedback WHERE id=fid
                          UNION ALL SELECT 1 FROM feedback WHERE id=fid)
            ON CONFLICT DO NOTHING RETURNING pr_number
        )
        INSERT INTO pr_workflow_hints(pr_number)
        SELECT pr_number FROM scheduled ON CONFLICT DO NOTHING
    """, (list(V2), [HISTORY_ONLY[n][0] if n in HISTORY_ONLY else s.feedback_id for n, s in V2.items()]))


def _linked(conn, fid, number):
    import re
    record = conn.execute("""
        SELECT pr_details,0 AS priority FROM private_feedback WHERE id=%s
        UNION ALL SELECT pr_details,1 AS priority FROM feedback WHERE id=%s ORDER BY priority LIMIT 1
    """, (fid, fid)).fetchone()
    return record and re.search(rf"(?:https://github.com/{jobs.REPOSITORY}/pull/|^#){number}(?![0-9])",
                                record["pr_details"] or "", re.I)


def _history(conn, n, snapshot):
    # V1 may already contain Draft/Ready transitions. Reuse those observations.
    seen = {(r["created_at"], r["action"]) for r in conn.execute("""
        SELECT created_at,action FROM dev_lifecycle_log WHERE pr_number=%s
        AND action LIKE 'backfill_github_%%'
    """, (n,)).fetchall()}
    previous = None
    for timestamp, event, login, commit, reviewer in snapshot.events:
        at = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        if event in ("approved", "commented"):
            event = "review_" + event
        action = "backfill_github_" + event
        state = {"opened_draft": "draft", "convert_to_draft": "draft", "opened_ready": "ready",
                 "ready_for_review": "ready", "merged": "merged"}.get(event, previous)
        stage = "merge" if state == "merged" else "draft" if state == "draft" and event in (
            "opened_draft", "convert_to_draft") else "review"
        if (at, action) not in seen:
            conn.execute("""
                INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                    github_login,performer_role,head_sha,details,created_at)
                VALUES (%s,%s,%s,%s,%s,%s,%s,'system',%s,%s,%s)
            """, (snapshot.feedback_id, n, stage, action, previous, state, login,
                  commit or snapshot.head_sha, "Requested " + reviewer if reviewer else
                  "GitHub event commit" if commit else "SHA identifies import snapshot only", at))
        previous = state


def backfill_v2(conn, live, now):
    """Import exact live bindings once under jobs._lock. Never create a claim or change a report."""
    n = live["pr_number"]
    s = V2.get(n)
    if not s or any(live.get(k) != v for k, v in s._asdict().items() if k != "events"):
        return None
    if conn.execute("SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s AND action='backfill_v2'", (n,)).fetchone():
        return None
    fid, reason = HISTORY_ONLY.get(n, (s.feedback_id, None))
    report = jobs._feedback_row(conn, fid)
    # #443 merged during this import. Normal post-merge validation includes
    # marking its still-in-progress report fixed under the verification claim.
    fresh_merge = n == 443 and report and report["status"] == "in_progress"
    if not report or (s.merge_sha and not fresh_merge and
                      (report["status"] != "fixed" or not _linked(conn, fid, n))):
        return None
    owner = (s.owner_login, s.owner_actor)
    if n == 372:
        original = jobs._feedback_row(conn, s.feedback_id)
        if not original or original["status"] != "closed" or not _linked(conn, s.feedback_id, n):
            return None
    elif n == 412:
        if (report["fixer"] or "").casefold() != "vsundramurthy (github)" or report["fixer_actor"] != "chatgpt":
            return None
    elif n in V1:
        if not _feedback_status(conn, live):
            return None
    elif (report["status"] != ("fixed" if s.merge_sha and not fresh_merge else "in_progress")
          or (report["fixer"] or "").casefold() != s.owner_login + " (github)"
          or report["fixer_actor"] != s.owner_actor):
        return None

    row = conn.execute("SELECT * FROM pr_workflow WHERE pr_number=%s FOR UPDATE", (n,)).fetchone()
    head = s.merge_sha or s.head_sha
    target = "validation_requested" if s.merge_sha else "change_requested"
    if row and (row["feedback_id"] != s.feedback_id or (row["owner_login"], row["owner_actor"]) != owner
                or row["head_sha"] != head or row["lease_expires_at"]):
        return None
    if conn.execute("""
        SELECT 1 FROM pr_lifecycle_jobs WHERE pr_number=%s AND (feedback_id<>%s OR active_action IS NOT NULL
            OR lease_expires_at>%s OR (completed_at IS NULL AND (worker_id IS NOT NULL
                OR last_verified_action IN ('mark_ready','merge','close_feedback'))))
        UNION ALL SELECT 1 FROM distributed_review_claims WHERE pr_number=%s
            AND (state='claimed' OR (state='verdict_submitted' AND head_sha=%s))
        UNION ALL SELECT 1 FROM distributed_merge_reservations WHERE pr_number=%s AND state='reserved'
        LIMIT 1
    """, (n, s.feedback_id, now, n, s.head_sha, n)).fetchone():
        return None

    _history(conn, n, s)
    if not s.merge_sha:
        reason = {"open": "feedback_unassigned", "fixed": "feedback_fixed"}.get(report["status"])
        reason = reason or ("on_hold" if n == 441 else "convert_to_draft" if s.state == "ready" else None)
    if not row and n not in HISTORY_ONLY:
        due = now + RETRY if reason in ("feedback_unassigned", "feedback_fixed") else now
        row = conn.execute("""
            INSERT INTO pr_workflow(pr_number,feedback_id,owner_login,owner_actor,fixer_login,fixer_actor,
                                    head_sha,state,last_checked_at,next_check_at,reason,updated_at)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *
        """, (n, fid, *owner, *owner, head, target, now, due, reason, now)).fetchone()
    # A prior discovery may already have recorded the unchanged draft/ready
    # head. Never rewind a handoff, a completed stage, or work on a newer head.
    elif (row and not s.merge_sha and (row["state"] in ("draft_requested", "review_requested")
                                      or (n == 441 and row["state"] == "change_requested"))
          and (row["fixer_login"], row["fixer_actor"]) == owner and row["reason"] != "cooldown"
          and not conn.execute("""SELECT 1 FROM dev_lifecycle_log WHERE pr_number=%s
                    AND action NOT IN ('discovered','checked','deferred') AND action NOT LIKE 'backfill_%%'""",
                               (n,)).fetchone()):
        row = conn.execute("""UPDATE pr_workflow SET state=%s,reason=%s,next_check_at=%s,updated_at=%s
                              WHERE pr_number=%s RETURNING *""", (target, reason, now, now, n)).fetchone()
    state = row["state"] if row else "validation_blocked"
    conn.execute("""
        INSERT INTO dev_lifecycle_log(feedback_id,pr_number,stage,action,from_state,to_state,
                                      performer_role,head_sha,details,created_at)
        VALUES (%s,%s,%s,'backfill_v2',%s,%s,'system',%s,%s,%s)
    """, (s.feedback_id, n, state.split("_")[0], s.state, state, head, reason, now))
    conn.execute("""
        INSERT INTO pr_history_imports(pr_number,report_id,imported_at,blocked_reason)
        VALUES (%s,%s,%s,%s) ON CONFLICT (pr_number) DO UPDATE
        SET imported_at=EXCLUDED.imported_at, blocked_reason=EXCLUDED.blocked_reason
    """, (n, fid, now, reason if n in HISTORY_ONLY else None))
    return row
