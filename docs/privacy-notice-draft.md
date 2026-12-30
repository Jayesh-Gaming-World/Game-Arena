# Game Arena privacy notice (draft)

> **Draft, pending legal review.** This draft describes what the Game Arena code does as of `main` `4aafe48`. It is not published to players and is not a legal opinion. The policy owner must approve the wording, name a privacy contact, and confirm launch markets before it is published (feedback #14).

## Who we are

Game Arena is a collection of casual browser, Android and iOS games from the repository owner. **Privacy contact: to be named by the policy owner.**

## What we collect

| When | What | Why |
| --- | --- | --- |
| Playing as a guest | A random guest ID created on your device (`X-Guest-Id`), your guest Arena Currency wallet, challenge progress, and a guest name you choose. | Save guest progress and show scores. Guest play does not ask for your name, email or contact details. |
| Signing in with Google or Facebook | The sign-in provider, the provider's user ID for your account, your display name from the provider profile, and the email address and email-verified status the provider returns. The email is stored privately and is never shown in public responses. | Create and restore your account, keep your progress, and recognise approved developer accounts. |
| Choosing a player name | Guests: the name typed on the device (up to 24 characters). Signed-in players: a Gamer ID (3 to 20 letters and numbers, with single `_` or `-` between them), unique regardless of letter case. New accounts show a neutral placeholder (`Player-` followed by 4 random hex characters) until the player confirms a Gamer ID. Changes are limited to 5 in any 30 days, and the old ID, new ID and time of each change are kept with the account. | Identify you in the game and on leaderboards, and limit repeated renaming. |
| Signing in | The name and email address that Google, Facebook or Apple send with the sign-in. They are kept privately with the account, are never shown to other players, and are included in your data download. | Run your account. |
| Saving scores | Game, score, platform (web, Android or iOS) and time. | Game leaderboards. |
| Sending feedback | Your message, category, priority, player name, platform, screen, time, app and server versions, and network address. | Review and fix reports, and limit repeated submissions. |
| Browser errors | Bounded error reports (error kind, phase, retry flag and build) sent to `/api/client-error`. | Detect broken deployments. |

## Leaderboards

Leaderboards are public. They show the player name, score, platform and time. Use a nickname rather than a real name, especially for children.

## Feedback is private

Feedback reports can be read only by the person who sent them and by authorized reviewers. Reports are not shown publicly. Please do not include passwords, tokens or other sensitive details.

## Cookies and local storage

- **Sign-in cookie (web):** after sign-in, an HttpOnly session cookie keeps you signed in. The prompt "Cookies to stay signed in?" lets you **Accept** or **Decline**. If you decline, the cookie lasts only until you close the browser.
- **Changing your choice:** use **Cookies** in the lobby footer to accept or decline later.
- **Preferences:** graphics quality and volume settings are saved on your device and mirrored to first-party cookies on the web.
- Game Arena does not use advertising or analytics cookies.

## How long we keep data

- Expired sign-in sessions are deleted. Signing out deletes the session immediately.
- Closed feedback reports are deleted 90 days after closure unless a retention hold is set. Open, in-progress, fixed and deployed reports are kept until closed.
- Account data is kept until you delete the account.
- See [data-retention.md](data-retention.md).

## Your choices: download or delete your data

- **Signed-in players:** open **Settings → Player → Account & data** to download your data or delete your account. Deletion asks you to type `DELETE` to confirm. It removes your profile, linked sign-in identities, sessions, account wallet and challenge progress, and account scores. Some feedback reports may be kept for a limited time without being linked to you, as described in [data-retention.md](data-retention.md).
- **Guests:** guest play has no server account. Clearing site or app data on your device removes local guest data.
- **Parents and guardians:** see **Settings → Age & parents**. You can also open **Send feedback**, choose **Privacy**, and describe your request. See [age-eligibility.md](age-eligibility.md).

## Where data is processed

Game Arena runs on hosted infrastructure. **The hosting and database providers, their regions and any cross-border transfers must be confirmed by the policy owner before this notice is published.**

## Children

Account sign-in is intended for players aged 13 or older, or younger players with a parent or guardian's permission. Younger players can play as a guest. Launch markets and parental consent rules are pending. See [age-eligibility.md](age-eligibility.md).

## Changes

We will update this notice when the game's data practices change.
