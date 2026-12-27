# Age eligibility and child privacy

Status: product guidance drafted for feedback #13. This is not a legal opinion and
does not by itself complete the compliance review. The policy owner must approve
the decisions marked **Pending** in [release-readiness.md](release-readiness.md)
(Audience and Privacy rows) before a wider launch.

## Intended audience

Game Arena is a casual collection of arcade sports and action games (Fast Hoops,
Cricket Smash, Bullseye, Galaxy Blitz, Turbo Rush, Strike Zone, Penalty Kings and
Hyper Puck) for web, Android and iOS. It is a general-audience game, not directed
specifically at children, but children may play it.

- **Guest play:** open to players of any age, including children playing with a
  parent or guardian.
- **Account sign-in (Google or Facebook):** intended for players aged **13 or
  older**, or younger players who have a **parent or guardian's permission**.
- **Launch countries / markets:** **Pending.** The policy owner must define the
  launch countries and check each market's rules (for example COPPA in the United
  States, GDPR and national digital-consent ages in the EU/UK, and local rules
  elsewhere). Some markets require parental consent below ages higher than 13.

## Visible guidance

Settings shows an **Age & parents** section with this guidance, so it is visible
without signing in:

- Account sign-in is for players aged 13 or older, or younger players with a
  parent or guardian's permission. Younger players can play as a guest.
- Guest play does not ask for personal information. Use a nickname, not a real
  name, because player names can appear on public leaderboards.
- Parents and guardians can ask about or request deletion of a child's data
  through **Send feedback** with the **Privacy** category.

## Review of data flows

Findings from the current code (`client/` and `backend/app`). Each item lists
the child-safe default and any follow-up for the policy owner.

| Area | What happens today | Child-safe default / follow-up |
| --- | --- | --- |
| Guest identifiers | The client creates a random UUID (`arena-guest-id`) and sends it as `X-Guest-Id`. The server stores it with the guest wallet, coins and challenge progress. No name, email or contact detail is required. | Keep guest play free of personal-information prompts. Document the guest ID in the privacy notice and include guest wallets in deletion requests. |
| Sign-in | Google and Facebook sign-in store the provider and the provider's user ID, plus a neutral default display name (`Player-` followed by 4 random hex characters) that does not copy the provider profile name. The provider profile name is kept privately (`users.oauth_name`, returned only in the account export) and is never used as the public display name. The email address itself is not stored in the `users` table. Sessions are stored as token hashes. | Account sign-in is 13+ or with parent/guardian permission. **Pending:** decide whether an age or parental-permission confirmation is required before sign-in in each launch market. |
| Public names | Signed-in players confirm a unique Gamer ID (3 to 20 letters and numbers, with single `_` or `-` between them) at first sign-in, with neutral suggestions offered. Reserved and basic offensive words are refused, and changes are limited to 5 in any 30 days. Until then the account shows a neutral nickname (`Player-XXXX`) or, for older accounts, the name already saved. Guests choose a nickname of up to 24 characters on their device. | The word filter is basic; moderate names on request. |
| Leaderboards | Scores are public with the player name, score, platform and time. | Public names only; no other personal data is shown. Moderate names on request. |
| Feedback | Reports store the message, player name, category, priority, screen/platform, time, app and server versions, and the network address (to limit repeated submissions). Reports are private to the sender and authorized reviewers. | Private by default. The form warns never to include passwords or tokens. **Pending:** retention period for closed reports (see feedback #20). |
| Ads and tracking | No advertising, behavioral tracking or third-party analytics SDKs are included in the client dependencies. Startup diagnostics (`/api/client-error`) are aggregate counts without player identifiers. | Keep no behavioral ads or cross-site tracking, especially for guest play. |
| Rate limiting | Score posts, sign-in attempts and feedback use the network address as a rate-limit key. | Operational only; include in the privacy notice's description of network address use. |

## Parental consent and deletion contact path

Signed-in players can download their data or delete their account themselves
from **Settings → Player → Account & data**. **Download my data** exports the
data stored for that account, and **Delete my account** removes it after the
player types `DELETE` to confirm (feedback #6).

There is no separate parental consent flow yet. Guests, and parents or
guardians who cannot use the signed-in settings, can use the Privacy feedback
path:

1. A parent or guardian opens **Send feedback** in Game Arena and chooses the
   **Privacy** category.
2. They describe the request (access, correction or deletion) and include the
   player name or feedback report number if known. They should not include
   passwords, tokens or other sensitive details.
3. Authorized reviewers verify the request and act on the account, guest wallet,
   scores and reports involved.

**Pending:** the policy owner must name a monitored contact (for example a
support email) and a response time, and decide how parental authorization is
verified before data is disclosed or deleted.

## Before wider launch

- Define launch countries and intended ages with the policy owner.
- Decide whether parental authorization must be collected before account
  sign-in or any data collection from children in each market.
- Publish a full privacy notice covering guest IDs, sign-in, public names,
  leaderboards, feedback and network addresses.
- Provide account deletion / data request handling and a retention schedule.
