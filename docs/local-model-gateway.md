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

In **OpenClaw**, check the eligible models and task aliases you want the
local gateway key to allow, then select **Save models**. GPT-6 Luna is
selected by default when available. Clear all selections and save to block
key-authenticated inference. Your selection persists across restarts.
Developer Chat continues to show every available model.

Select **Create gateway key** to copy an OpenClaw provider configuration
with only the selected models. Merge its provider entry into your OpenClaw
settings and select one of those models. Run OpenClaw and the CLI on the
same host. The gateway applies the saved selection to model discovery and
new requests over both HTTP and WebSocket. Saving models keeps the current
key valid.

### Automatically sync OpenClaw

Start the gateway with the path to your local OpenClaw CLI:

```sh
tools/game-arena gateway --port 9000 --sync-openclaw /path/to/openclaw
```

Configure the `game-arena` provider in OpenClaw once with this gateway's
loopback base URL and current local key. After that, **Save models** updates
OpenClaw's provider list and model selector. The sync preserves your
current key, default model, other providers, and settings for models you
keep. If you deselect your current default, the gateway blocks calls to
it and you can choose another allowed model in OpenClaw.

If synchronization fails, the gateway keeps enforcing your saved
selections. Use **Retry sync** after resolving the reported problem. When
auto-sync is disabled, copy the updated provider configuration into
OpenClaw manually.

Auto-sync stores the current local gateway key in
`~/.config/game-arena/chatgpt.openclaw-key`, a separate owner-only file. The
key survives gateway restarts in this mode. Without auto-sync, the gateway
key remains in memory and expires on restart. Creating a replacement key,
signing in again, or disconnecting invalidates the previous key in either
mode. Keep the key file private and update OpenClaw if you rotate it.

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
