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
Generating another key, signing in again, disconnecting or restarting the CLI
invalidates the previous OpenClaw key.

Use `--routes routes.json` to map task names to available model IDs.
For example, `{"review":"YOUR_AVAILABLE_MODEL_ID"}` exposes the `review`
alias after you replace the placeholder with an ID shown in the gateway.

The process serves streaming `POST /v1/chat/completions` and
`GET /v1/models`. Pass the gateway key as a Bearer token and set
`stream: true` on chat requests. If you set `--port PORT`, open the
loopback URL printed by the CLI.

ChatGPT credentials use a private file at
`~/.config/game-arena/chatgpt.json`. The gateway tracks provider-reported
input, cached input and output tokens for the process session. Use ChatGPT
usage settings for your plan allowance. A plan restriction or limit appears
as an error without switching billing paths.

Disconnect from the local page or revoke access in ChatGPT settings.
Hosted Game Arena usage requires separate OpenAI approval.
