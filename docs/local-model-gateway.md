# Local model gateway

The Game Arena CLI starts a FastAPI process on your computer. It runs
independently of the game server and uses the official open-source Sign in
with ChatGPT flow for eligible Responses API requests.

Activate a Python virtual environment with the
[backend dependencies](../backend/requirements.txt), then run from the repo root:

```sh
tools/game-arena gateway
```

Open **Developer → Local Model Gateway** in Game Arena web, or visit
[the local Developer page](http://127.0.0.1:8765/). Select **Continue with
ChatGPT** and authorize plan usage. Pick an available model and send a message.

Select **Create gateway key** on the local page to copy the OpenClaw provider
configuration. Merge its provider entry into your OpenClaw settings and select
the shown provider and model. Run OpenClaw and the CLI on the same host.
Generating another legacy key, signing in again, disconnecting or restarting the CLI
invalidates the previous legacy key.

Use `--routes routes.json` to map task names to available model IDs.
For example, `{"review":"YOUR_AVAILABLE_MODEL_ID"}` exposes the `review`
alias after you replace the placeholder with an ID shown in the gateway.

The process serves streaming `POST /v1/chat/completions` and
`GET /v1/models`. Pass the gateway key as a Bearer token and set
`stream: true` on chat requests. If you set `--port PORT`, open the
loopback URL printed by the CLI.

## WebSocket clients

Connect to `ws://127.0.0.1:9000/ws` when you run the gateway with
`--port 9000`. The default CLI port uses `ws://127.0.0.1:8765/ws`.
Developer Chat and OpenClaw continue to use the HTTP routes above.

Send the local gateway key in the WebSocket handshake as
`Authorization: Bearer <gateway key>`. A browser client on the gateway's
own origin can instead send this first JSON message after opening the socket:

```json
{"type":"auth","key":"YOUR_LOCAL_GATEWAY_KEY"}
```

After receiving `{"type":"ready"}`, send a Chat Completions request as one
JSON message. Use a model or alias from the gateway's model list:

```json
{"model":"review","messages":[{"role":"user","content":"Summarize this change."}],"stream":true}
```

Each completion chunk arrives as its own JSON text message. A literal
`[DONE]` marks the end of the turn. A failed turn sends an `error` JSON
object before `[DONE]`. Send a new request on the same socket after
`[DONE]`, or send `{"type":"cancel"}` during a turn to cancel it.
Run one turn at a time per connection.

The local gateway key authorizes access to the socket. Inference uses the
ChatGPT account connected in Developer Chat. If you regenerate the gateway
key, reconnect with the new key.

ChatGPT credentials use a private file at
`~/.config/game-arena/chatgpt.json`. The gateway tracks provider-reported
input, cached input and output tokens for the process session. Use ChatGPT
usage settings for your plan allowance. A plan restriction or limit appears
as an error without switching billing paths.

Disconnect from the local page or revoke access in ChatGPT settings.
Hosted Game Arena usage requires separate OpenAI approval.

## Model Router Chat

Use the sidebar button to hide all settings or expand each group independently.
The browser and CLI must use the same loopback address. For a second instance
with independent accounts and jobs, use a separate local user or config home.
Instances using the same home share settings even if their ports differ.

* **Upstream models.** ChatGPT Web uses the current plan sign-in. For an API
  model, save its exact model ID and an API key under ChatGPT API, Anthropic,
  Gemini or Grok. Custom API accepts an OpenAI-compatible streaming Chat
  Completions base URL over HTTPS or loopback HTTP, for example
  `http://127.0.0.1:11434/v1`. Each API provider has one editable profile.
  API calls can incur separate charges. Switching models clears the chat.
* **Ollama.** Start Ollama and open **Upstream models → Configure providers →
  Ollama → Add connection**. Give each server a unique name and enter a
  loopback or private network IP and a port (defaults
  `127.0.0.1` and `11434`). Use **Test connection** before **Save connection**.
  The router checks `/v1/models` without sending a prompt or API key. Choose
  a discovered model in the prompt picker. **Refresh models** reloads the
  list after installing or removing a model. Compatible models can use
  selected tools. Uncheck a saved connection to stop discovery and new requests, including scheduled prompts.
  Check it again to resume. Settings and usage history are retained. Existing connections start active.
  Each connection has its own model list, status and token totals.
  Identical model names on different servers remain separate. Renaming
  preserves the route, permissions, schedules and usage history. Updating
  an address redirects that connection's existing jobs and clients. Add a
  new connection for a different server. Removing a connection leaves its
  historical totals and disables its routes. The original Ollama entry
  keeps its existing `ollama/` prefix. Earlier usage cannot be split by IP.
  On a LAN, HTTP sends
  prompts and tool results unencrypted. Use a trusted network.
  The browser remembers expanded panels and sidebar visibility locally.
  Desktop and narrow screens have separate sidebar preferences.
* **Downstream apps.** Select OpenClaw or add an app, check its allowed models,
  and create its key. Copy the configuration when shown. Save models keeps
  that key. Rotation or removal revokes it for future requests and socket
  turns. These named keys survive restarts and authorize the model IDs
  selected for the app, including future sign-ins for those models. Review
  them before sharing the machine or switching accounts. The original
  temporary key remains under Legacy OpenClaw key for Web models only.
* **Tools.** Connect Game Arena separately through GitHub. It starts selected
  after authorization. Check or uncheck each server for local browser chat.
  Add trusted Streamable HTTP MCP servers by endpoint and optional bearer token.
  Enabled tools can send arguments to that server and return private content
  to the chosen model. Custom servers declare their own read-only annotations.
  A green indicator shows an authorized Arena connection or successful tool
  discovery for an enabled custom server. External chat clients supply and
  execute their own tools.

Use the model picker in the prompt box. Online providers appear after
successful discovery. Enter submits and Shift+Enter inserts a newline.

### Local development agent

Enable **Agent**. Choose a saved profile or **New profile**. The profile
name is the actor name, such as `ollama-builder`. Use lowercase letters,
digits and single hyphens, starting with a letter, up to 32 characters.
Expand the profile under **Development agent** to verify identity, set up
the actor workspace, select tools, choose permissions and set a per-run
token budget. Click **Save profile**. The browser remembers the selected
name across reloads and keeps it when switching models.

Choose **Edit profile** or expand the profile in the sidebar, change the
selections and click **Save changes**. Saving unchanged settings keeps the
same revision. To use a different actor, create another profile. Deleting
a profile leaves the workspace on disk and does not revoke credentials.
Profiles live in the local router database. They contain no secrets,
authorization results or unattended consent. Access is checked again at
execution. Local tool choices must also be enabled under **localhost/mcp**.
Custom MCP servers are interactive only. Each scheduled job is tied to
the saved profile revision. Recreate schedules after changing a profile
to confirm the new permissions and any unattended changes.

Verify the GitHub CLI login and set up a separate workspace for the actor. Use **Sign in with GitHub for
Arena writes** to request write scope, then verify and register the actor
for the chosen model. A read-only grant cannot establish maintainer access.
Refresh checks the connection and reloads tools without widening the grant.
Registration cannot grant roles that the Arena service has not approved.

Choose only trusted tools. Read exposes inspection functions, Ask pauses for
confirmation on changes, and Auto permits eligible changes. Publishing and
PR state changes require interactive confirmation. Existing PR edits require
a live claim on a writable fork Draft. The router renews claims during a run.
External clients get no browser agent tools.

The GitHub group includes two interactive tools for registered maintainers.
Pass the PR number and full current head SHA to `github_check_merge_pr` for
a read-only preflight. It reports blockers without claiming a job. A passing
preflight still requires server authorization and final GitHub App checks.

With explicit confirmation, `github_merge_pr` checks the live CI and Merge
roles, approved App driver, feedback ownership, queue, independent approval,
PR checks and green main. It reserves the exact revision through Arena and
dispatches `app-merge.yml` on upstream main through the local GitHub CLI.
The private key stays in GitHub Actions. After dispatch the gateway verifies
the merged head before reporting success. If confirmation times out, check
the workflow and reconcile the reservation before retrying. Scheduled turns
and external MCP clients have no merge tool.

The model sees selected tool results and applicable project instructions.
The activity log records the actor, model, tool, status and timing.

App processes, builds and tests execute in disposable offline Docker snapshots. Prepare
the trusted project checks image locally under the tag `game-arena-agent:local`
and pre-pull `postgres:16` for backend tests. Shell changes disappear on exit.
Use the file tools to edit the isolated checkout. A turn can issue at most
32 calls across 24 model requests. Reported usage is checked between model
calls. A single completion may exceed the budget. Missing usage stops tool
execution. Only models with compatible function calling can run tools.

### Agent sandbox

Start the gateway on port 9000 with `tools/game-arena gateway --port 9000`.
After registering a local agent, use its name in place of `ryan`.
Each CLI command accepts a trailing `--port` for a different loopback port.
The CLI uses the same Python environment as the gateway.

```sh
tools/game-arena sandbox status
tools/game-arena agent start ryan
tools/game-arena sandbox status --agent ryan
tools/game-arena exec --agent ryan "ls docs/agents"
tools/game-arena exec --agent ryan "git status"
tools/game-arena build --agent ryan
tools/game-arena test --agent ryan tools/accountData.test.mjs
tools/game-arena sandbox logs --agent ryan
```

`agent start` prepares or verifies the isolated checkout. It leaves registration,
online status and job ownership unchanged. Open the portal for pending approvals.
Gateways without saved permission profiles ask for every CLI execution.
Logs contain recent operation names, timestamps and outcomes. Commands and output
are excluded. The catalog in `sandbox status` describes installed operations.
Availability still depends on selection, identity, profile and approval rules.

```text
Agent Portal and Game Arena CLI
└── Sandbox and permissions
    ├── Filesystem
    │   └── files_list, files_read, files_search, files_write
    ├── Local terminal
    │   └── terminal_run (pwd, ls, cat, head, wc -l, grep)
    ├── Git and GitHub
    │   ├── git_status, git_diff, git_branch, git_checkout_pr, git_commit, git_push
    │   ├── github_list_prs, github_get_pr, github_checks, github_open_draft
    │   └── Optional review and merge tools depend on the installed portal
    ├── Docker
    │   └── docker_build, docker_test, terminal_run for app commands
    ├── Browser (when installed)
    │   ├── browser_open, browser_read, browser_click, browser_type, browser_scroll
    │   └── browser_screenshot, browser_tabs, browser_switch, browser_wait, browser_close
    └── Game Arena MCP (examples from the connected server)
        ├── who_am_i, list_feedback, get_agent_management_policy
        └── list_pr_workflow, claim_pr_job, renew_pr_claim, complete_pr_job
```

The CLI adapter lives in `backend/app/cli/`, the HTTP route in
`backend/app/gateway/`, and command parsing, routing and permissions in
`backend/app/agent_sandbox/`. Portal tools reuse the workspace handler directly.
`exec` accepts one workspace inspection command, `git status`, `git diff`, or
a supported application command. Use the named tools for writes, GitHub,
browser and MCP actions. Supplying a shell, a pipe or a credential path is
rejected. `pwd` reports a virtual root. Source reads are limited to visible
regular files up to 256,000 bytes. No arbitrary program runs on the host.

### Automatic read batching

Each agent asks its provider to group independent reads in one response.
The gateway dispatches up to three eligible calls at a time per turn and
returns their results in request order. Calls arriving in different model
responses cannot overlap. Browser actions, Docker jobs, writes, unknown
tools and approvals run one at a time after preceding reads finish.

Local `terminal_run` calls qualify only when the installed sandbox parses
the full command as a supported workspace inspection. Without that sandbox,
terminal calls remain sequential. Existing selection and permission checks
still apply. Parallel execution never grants a tool or an approval.

### localhost/mcp

Open **Tools → localhost/mcp**, turn on **Enable**, check individual
functions and choose **Save tools**. **Refresh** restores the saved selection.
The server starts disabled. Browser chat needs Agent mode and a workspace
created under **Development agent**. Its Read, Ask and Auto permissions
further restrict the selection. Start with `files_list` and `files_read`.

| Group | Functions | Scope |
| --- | --- | --- |
| Filesystem | `files_list`, `files_read`, `files_search`, `files_write` | Actor checkout only. Writes need a dedicated work branch. |
| Terminal | `terminal_run` | Read-only inspection in the CLI sandbox. Supported app and test commands run in Docker. |
| Docker | `docker_build`, `docker_test` | Build the web project or run one supported test file in isolation. |

For an external client, expand **External MCP clients**, enter an existing
workspace actor and choose **Create MCP key**. Copy the one-time value to
the client's secret store. Use the HTTP endpoint displayed on the page
(`http://127.0.0.1:9000/mcp` on port 9000) and a bearer authorization header.
The key is separate from model keys. Replacing or revoking it invalidates
the previous key. Only its digest is stored.

The stateless endpoint accepts JSON-RPC POST requests. Initialize the
connection, send the initialized notification and request `tools/list`.
Refresh the client’s tool list after changes. Each external key holder can
read selected workspace files. Every external write, command, build or
test requires a one-time decision in the router within two minutes. Review
the arguments before allowing it. Changing the selection cancels pending
requests. A running command can finish. External clients cannot edit a
PR-bound workspace or call GitHub or Game Arena through this endpoint.

Saved agents use the intersection of tools selected at save time and tools
currently enabled. Recreate older scheduled agents that need local tools
to capture an explicit selection. Ordinary chat schedules are unchanged.

### Scheduled prompts

Check **Schedule** and select Minute (every 1–59 minutes from save),
Hourly (minute), Daily (hour) or Weekly (weekday and hour), then save.
Scheduled agents allow changes only with explicit unattended permission
and Auto for the relevant tool group. Publishing stays disabled. The CLI uses the host clock, including local time changes. It runs
the saved prompt, model and permitted tools without the
chat transcript or custom tools. Close the browser freely. Keep the CLI
running and the computer awake. Missed runs are skipped. A repeated local
minute is claimed only once. Expand schedules to check the most recent
result or error, pause, resume or remove a job. Removing a job discards
its saved prompt and result. A run already sent cannot be recalled.

**Token usage** sums reported input and output once per upstream completion
across browser, scheduler, HTTP and socket requests. Cached input is part
of input. Each provider has a separate row. The provider filter changes the displayed totals only. Session
starts with this gateway process or Web sign-in reset, today uses local
midnight, and weeks start Monday. Lifetime begins with local recording.
A provider that omits usage contributes no tokens to the counters.

The CLI stores private user-only files next to `chatgpt.json`. API and MCP
credentials are in `chatgpt.providers.json` and `chatgpt.mcp.json`.
The local `chatgpt.router.sqlite3` database stores hashed app keys, daily
totals, scheduled prompts and latest results. These files use filesystem
permissions, without additional encryption. Avoid secrets in saved prompts.

### Agent checkout recovery

Check Git status before claiming work. For local Draft PRs the gateway verifies
the claim, branch, fork access and exact head, then uses a separate clone under
`.jobs/<actor>/pr-<number>/<head>` beside the profile workspace. Later calls
in the turn use that clone. A matching checkout can resume with uncommitted
edits. A changed binding or unexpected local commit requires inspection.
The gateway never stashes or resets the original branch.

Recoverable reads and failed sandbox commands return a code, a reason and a
suggested next step. Pending writes in that batch are deferred. The model must
reassess before trying again. An immediate identical retry stops, as does a
second identical failure or a fifth recoverable failure in one run. Permission
loss, stale claims and uncertain writes stop execution. Publishing still
requires confirmation.
