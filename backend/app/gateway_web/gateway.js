"use strict";

const byId = (id) => document.getElementById(id);
const connect = byId("connect");
const disconnect = byId("disconnect");
const createKey = byId("create-key");
const openClawPicker = byId("openclaw-model-picker");
const openClawModels = byId("openclaw-models");
const openClawStatus = byId("openclaw-model-status");
const saveOpenClawModels = byId("save-openclaw-models");
const openClawSyncStatus = byId("openclaw-sync-status");
const retryOpenClawSync = byId("retry-openclaw-sync");
const model = byId("model");
const prompt = byId("prompt");
const send = byId("send");
const stop = byId("stop");
const clear = byId("clear-chat");
const settingsError = byId("settings-error");
const chatStatus = byId("chat-status");
const transcript = byId("transcript");
const emptyChat = byId("empty-chat");
const config = byId("config");

let session;
let pending;
let settingsBusy = false;
let openClawKey = "";
let savedOpenClawModels = [];
let openClawSyncResult = null;
const messages = [];

function selectedOpenClawModels() {
  return Array.from(openClawModels.querySelectorAll("input:checked"), input => input.value);
}

function hasOpenClawChanges() {
  const selected = selectedOpenClawModels();
  return selected.length !== savedOpenClawModels.length || selected.some(id => !savedOpenClawModels.includes(id));
}

function refreshControls() {
  const connected = session?.connected === true;
  const ready = connected && model.options.length > 0;
  const openClawChanged = hasOpenClawChanges();
  connect.hidden = connected;
  connect.disabled = !session || settingsBusy;
  disconnect.hidden = !connected;
  disconnect.disabled = settingsBusy || Boolean(pending);
  openClawPicker.hidden = !ready;
  openClawPicker.disabled = !ready || settingsBusy;
  saveOpenClawModels.disabled = !ready || settingsBusy || !openClawChanged;
  createKey.disabled = !ready || settingsBusy || openClawChanged || !savedOpenClawModels.length;
  openClawStatus.textContent = ready
    ? (openClawChanged ? "Save your changes to update OpenClaw access."
      : savedOpenClawModels.length === 1 ? "1 model allowed."
      : `${savedOpenClawModels.length} models allowed.`)
    : "";
  const syncEnabled = session?.openclaw_sync_enabled === true;
  const syncFailed = openClawSyncResult?.status === "failed";
  const showRetry = ready && syncEnabled && syncFailed;
  retryOpenClawSync.hidden = !showRetry;
  retryOpenClawSync.disabled = !showRetry || settingsBusy || openClawChanged;
  openClawSyncStatus.hidden = !ready || !(openClawSyncResult || syncEnabled);
  openClawSyncStatus.classList.toggle("error", !openClawChanged && syncFailed);
  if (openClawChanged && syncEnabled) {
    openClawSyncStatus.textContent = "Saving also updates OpenClaw on this Mac.";
  } else if (syncFailed) {
    const detail = typeof openClawSyncResult.message === "string" ? openClawSyncResult.message.slice(0, 300) : "";
    openClawSyncStatus.textContent = "Saved to Game Arena. OpenClaw sync failed." + (detail ? " " + detail : "");
  } else if (openClawSyncResult?.status === "synced") {
    openClawSyncStatus.textContent = "Synced to OpenClaw.";
  } else if (openClawSyncResult) {
    openClawSyncStatus.textContent = "Saved to Game Arena.";
  } else {
    openClawSyncStatus.textContent = "OpenClaw syncs automatically when you save.";
  }
  model.disabled = !ready || Boolean(pending);
  prompt.disabled = !ready || Boolean(pending);
  send.disabled = !ready || Boolean(pending);
  stop.hidden = !pending;
  clear.disabled = messages.length === 0 || Boolean(pending);
}

function showUsage(usage) {
  const totals = Object.values(usage ?? {}).reduce((sum, item) => ({
    requests: sum.requests + item.requests,
    input: sum.input + item.input_tokens,
    cached: sum.cached + item.cached_input_tokens,
    output: sum.output + item.output_tokens
  }), { requests: 0, input: 0, cached: 0, output: 0 });
  const label = byId("session-usage");
  label.hidden = !totals.requests;
  label.textContent = `This session · ${totals.input.toLocaleString()} input · ${totals.cached.toLocaleString()} cached input · ${totals.output.toLocaleString()} output tokens`;
}

function showSession(next) {
  session = next;
  openClawSyncResult = null;
  showUsage(next.usage);
  if (next.model_error) settingsError.textContent = next.model_error;
  const identity = typeof next.account === "string" ? next.account : next.account?.email;
  const status = next.connected ? "Connected to ChatGPT" + (identity ? " as " + identity : "") : "ChatGPT account disconnected.";
  byId("connection-status").textContent = status;
  model.replaceChildren();
  if (next.connected && Array.isArray(next.models)) {
    for (const item of next.models) {
      if (typeof item?.id === "string" && item.id) model.add(new Option(item.id, item.id));
    }
  }
  const available = Array.from(model.options, option => option.value);
  savedOpenClawModels = Array.isArray(next.openclaw_models) ? next.openclaw_models.filter(id => available.includes(id)) : [];
  renderOpenClawModels(available);
  emptyChat.textContent = next.connected
    ? (model.options.length ? "Send a prompt to start the conversation." : "No models available for this ChatGPT connection.")
    : "Connect your ChatGPT account to start a conversation.";
  if (!next.connected || !model.options.length) {
    openClawKey = "";
  }
  showOpenClawConfig();
  refreshControls();
}

function errorText(data) {
  const message = data?.error?.message ?? data?.detail;
  return typeof message === "string" && message.length <= 400 ? message : null;
}

async function readJson(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new Error(errorText(data) ?? "Gateway request failed. HTTP " + response.status + ".");
  }
  return data;
}

async function loadSession() {
  showSession(await readJson(await fetch("/local/session", { cache: "no-store" })));
}

function post(path, body, signal) {
  return fetch(path, {
    method: "POST",
    headers: { "X-Gateway-CSRF": session.csrf, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    cache: "no-store",
    signal
  });
}

async function runSettings(action) {
  settingsBusy = true;
  settingsError.textContent = "";
  refreshControls();
  try {
    await action();
  } catch (error) {
    settingsError.textContent = error.message;
  } finally {
    settingsBusy = false;
    refreshControls();
  }
}

connect.addEventListener("click", () => runSettings(async () => {
  const { url } = await readJson(await post("/local/connect"));
  const authorization = new URL(url);
  if (authorization.origin !== "https://auth.openai.com") throw new Error("Unexpected authorization address.");
  window.location.assign(authorization.href);
}));

function clearConversation() {
  messages.length = 0;
  transcript.replaceChildren(emptyChat);
  emptyChat.hidden = false;
  chatStatus.textContent = "";
  chatStatus.classList.remove("error");
  refreshControls();
}

clear.addEventListener("click", clearConversation);

disconnect.addEventListener("click", () => runSettings(async () => {
  const response = await post("/local/disconnect");
  if (!response.ok) await readJson(response);
  clearConversation();
  await loadSession();
}));

function renderOpenClawModels(models) {
  openClawModels.replaceChildren(...models.map(id => {
    const row = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = id;
    input.checked = savedOpenClawModels.includes(id);
    row.append(input, id);
    return row;
  }));
}

function openClawConfig(key, models) {
  if (typeof key !== "string" || !key) throw new Error("The gateway did not return a key.");
  const base = new URL(session.base_url ?? "/v1", window.location.origin);
  if (base.origin !== window.location.origin) throw new Error("Unexpected gateway address.");
  const baseUrl = base.href.replace(/\/+$/, "");
  return JSON.stringify({
    models: {
      mode: "merge",
      providers: {
        "game-arena": {
          baseUrl,
          apiKey: key,
          api: "openai-completions",
          models: models.map(id => ({ id, name: id, input: ["text"] }))
        }
      }
    }
  }, null, 2);
}

function showOpenClawConfig() {
  const show = Boolean(openClawKey && savedOpenClawModels.length);
  config.value = show ? openClawConfig(openClawKey, savedOpenClawModels) : "";
  byId("openclaw-config").hidden = !show;
}

function updateSavedOpenClawModels(models) {
  if (!Array.isArray(models) || models.some(id => typeof id !== "string")) {
    throw new Error("The gateway did not return the allowed model list.");
  }
  savedOpenClawModels = models;
  renderOpenClawModels(Array.from(model.options, option => option.value));
  showOpenClawConfig();
}

openClawModels.addEventListener("change", refreshControls);

function applyOpenClawSave({ models, sync }) {
  updateSavedOpenClawModels(models);
  openClawSyncResult = sync ?? { status: "saved" };
}

saveOpenClawModels.addEventListener("click", () => runSettings(async () => {
  applyOpenClawSave(await readJson(await post("/local/openclaw/models", { models: selectedOpenClawModels() })));
}));

retryOpenClawSync.addEventListener("click", () => runSettings(async () => {
  applyOpenClawSave(await readJson(await post("/local/openclaw/sync")));
}));

createKey.addEventListener("click", () => runSettings(async () => {
  const { key, models } = await readJson(await post("/local/key"));
  if (typeof key !== "string" || !key) throw new Error("The gateway did not return a key.");
  openClawKey = key;
  updateSavedOpenClawModels(models);
}));

byId("copy-config").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(config.value);
    settingsError.textContent = "";
  } catch {
    config.focus();
    config.select();
  }
});

function addMessage(role, text) {
  const item = document.createElement("article");
  item.className = "message message-" + role;
  const label = document.createElement("strong");
  label.className = "message-label";
  label.textContent = role === "user" ? "You" : "Assistant";
  const content = document.createElement("p");
  content.textContent = text;
  item.append(label, content);
  transcript.append(item);
  transcript.scrollTop = transcript.scrollHeight;
  return { item, content };
}

function readEvent(event, onText) {
  const payload = event.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n").trim();
  if (!payload) return false;
  if (payload === "[DONE]") return true;
  const data = JSON.parse(payload);
  if (data.error) throw new Error(errorText(data) ?? "The provider could not complete the prompt.");
  const fragment = data.choices?.[0]?.delta?.content;
  if (typeof fragment === "string" && fragment) onText(fragment);
  return false;
}

async function readStream(response, onText) {
  if (!response.ok) await readJson(response);
  if (!response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    throw new Error("The gateway did not return a chat stream.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let delimiter;
      while ((delimiter = /\r?\n\r?\n/.exec(buffer))) {
        const event = buffer.slice(0, delimiter.index);
        buffer = buffer.slice(delimiter.index + delimiter[0].length);
        if (readEvent(event, onText)) return;
      }
      if (done) {
        if (readEvent(buffer, onText)) return;
        throw new Error("The chat stream ended before the response was complete.");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

byId("prompt-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = prompt.value.trim();
  if (!content || pending || !session?.connected || !model.value) return;

  const input = { role: "user", content };
  const selectedModel = model.value;
  pending = new AbortController();
  prompt.value = "";
  emptyChat.hidden = true;
  const user = addMessage("user", content);
  const answer = addMessage("assistant", "");
  let output = "";

  chatStatus.classList.remove("error");
  chatStatus.textContent = "Generating response…";
  refreshControls();

  try {
    const response = await post("/local/chat", {
      model: selectedModel,
      messages: [...messages, input]
    }, pending.signal);
    await readStream(response, (fragment) => {
      output += fragment;
      answer.content.textContent = output;
      transcript.scrollTop = transcript.scrollHeight;
    });
    if (!output) throw new Error("The model returned no text.");
    messages.push(input, { role: "assistant", content: output });
    chatStatus.textContent = "";
    fetch("/local/session", { cache: "no-store" }).then(readJson)
      .then((next) => showUsage(next.usage)).catch(() => {});
  } catch (error) {
    chatStatus.classList.toggle("error", error.name !== "AbortError");
    chatStatus.textContent = error.name === "AbortError" ? "Response stopped. You can resend the prompt." : error.message;
    if (!output) {
      user.item.remove();
      answer.item.remove();
      emptyChat.hidden = messages.length > 0;
      prompt.value = content;
    } else {
      // Keep what was displayed for this turn, so retrying uses the same transcript.
      messages.push(input, { role: "assistant", content: output });
    }
  } finally {
    pending = null;
    refreshControls();
    prompt.focus();
  }
});

stop.addEventListener("click", () => pending?.abort());

const locationUrl = new URL(window.location.href);
if (locationUrl.searchParams.has("error")) {
  settingsError.textContent = "ChatGPT sign-in did not complete. Try connecting again.";
  locationUrl.searchParams.delete("error");
  window.history.replaceState(null, "", locationUrl);
}
loadSession().catch((error) => {
  byId("connection-status").textContent = "Unable to connect to the local gateway.";
  settingsError.textContent = error.message;
});
