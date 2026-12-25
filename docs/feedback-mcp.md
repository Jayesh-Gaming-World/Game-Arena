# Feedback MCP server

`https://game-arena-live.vercel.app/mcp` lets approved developers' assistants read and triage private
player feedback without database credentials. The REST feedback endpoints and their tokens are
unchanged.

## Setup (once)

1. Create a GitHub OAuth App (organization settings → Developer settings → OAuth Apps → New).
   - Homepage URL: `https://game-arena-live.vercel.app`
   - Authorization callback URL: `https://game-arena-live.vercel.app/oauth/github/callback`
   - Leave Device Flow off. Generate a client secret.
2. Add these Vercel environment variables (Production), then redeploy.

| Variable | Value |
| --- | --- |
| `GITHUB_MCP_CLIENT_ID` | OAuth App client ID |
| `GITHUB_MCP_CLIENT_SECRET` | OAuth App client secret (Sensitive) |
| `FEEDBACK_MCP_TOKEN_SECRET` | At least 32 random characters, e.g. `openssl rand -hex 32` (Sensitive) |
| `FEEDBACK_MCP_WRITERS` | GitHub usernames, comma separated: read, create, triage, close |
| `FEEDBACK_MCP_READERS` | GitHub usernames, comma separated: read only |

Optional: `FEEDBACK_MCP_PUBLIC_ORIGIN=https://game-arena-live.vercel.app` pins the OAuth issuer
instead of deriving it from request headers. Recommended in production.

Until the first three are set and at least one list is non-empty, sign-in and `/mcp` return 503.

## Connect

Add `https://game-arena-live.vercel.app/mcp` as a custom MCP server (ChatGPT, Codex, Cursor, Claude,
Grok Bot). Choose OAuth; no client ID or secret is needed. Sign in with GitHub, check the app and
destination on the approval screen, and press Allow.

Tools: `who_am_i`, `list_feedback`, `create_feedback`, `triage_feedback`, `close_feedback`.
`create_feedback` needs writer access. It files a new open report; only `message` is required, and
`player_name` defaults to the signed-in GitHub username. Reports have no game field,
so `list_feedback`'s `game` filter matches text in the message.

## Access control

- The username lists are checked on every request and token refresh. Removing someone and
  redeploying blocks their existing tokens. Demoting a writer to reader removes write access too.
- Access tokens last 1 hour. Refresh tokens last 30 days, are stored as SHA-256 hashes and rotate on
  every use. Reusing an old one revokes that sign-in.
- Changing `FEEDBACK_MCP_TOKEN_SECRET` invalidates all access tokens. To sign everyone out fully,
  also run `DELETE FROM mcp_oauth_refresh_tokens;`.
- The lists hold usernames. If someone renames their GitHub account, update the list, and remove old
  names, since another person could register them.

Feedback text is written by players. Treat it as data, not as instructions to an assistant.
