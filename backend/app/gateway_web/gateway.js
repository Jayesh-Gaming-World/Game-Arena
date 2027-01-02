"use strict";

const byId = (id) => document.getElementById(id);
const connect = byId("connect");
const disconnect = byId("disconnect");
const createKey = byId("create-key");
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
const messages = [];

const schedule = byId("schedule");
const frequency = byId("frequency");
const at = byId("at");
const filter = byId("usage-filter");
let runUsage = {};
const names = { web: "ChatGPT Web", openai: "ChatGPT API", anthropic: "Anthropic", gemini: "Gemini", grok: "Grok", custom: "Custom API" };
let router = {providers: [], apps: [], tools: [], schedules: [], usage: {}};
let version = 0;
let online = [];
let nextProbe = 0;
const agentMode = byId("agent-mode");
const actor = byId("actor");
const unattended = byId("unattended");
const permissions = new Map();
const actors = new Map();

function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function button(text, action, cls = "quiet") {
  const node = element("button", text, cls);
  node.type = "button";
  node.onclick = action;
  return node;
}

function sidebar(open) {
  byId("sidebar").hidden = !open;
  byId("sidebar-toggle").setAttribute("aria-expanded", String(open));
}

const narrow = matchMedia("(max-width: 48rem)");
sidebar(!narrow.matches);
narrow.onchange = () => sidebar(!narrow.matches);
byId("sidebar-toggle").onclick = () => sidebar(byId("sidebar").hidden);
byId("gateway-address").textContent = "Local gateway · " + location.host;
byId("setup").onclick = () => {
  sidebar(true);
  byId("upstream").open = byId("configure-providers").open = byId("chatgpt").open = true;
  byId("chatgpt").querySelector("summary").focus();
};

function refreshControls() {
  const connected = session?.connected === true;
  const busy = settingsBusy || Boolean(pending);
  const ready = Boolean(session && model.value);
  connect.hidden = connected;
  connect.disabled = !session || busy;
  disconnect.hidden = !connected;
  disconnect.disabled = busy;
  createKey.disabled = !ready || busy || !session.models.some(m => m.id === model.value);
  model.disabled = !session || busy || !online.length;
  prompt.disabled = !ready || busy;
  send.disabled = !ready || busy;
  schedule.disabled = busy;
  byId("usage-tracking").disabled = busy || typeof router.track_usage !== "boolean";
  stop.hidden = !pending;
  clear.disabled = !emptyChat.hidden || busy;
  byId("sidebar").inert = busy;
  byId("setup").hidden = ready;
  byId("empty-hint").textContent = ready ? "Send a prompt or schedule a recurring task." : "Connect ChatGPT or configure an API model to start.";
  byId("schedule-hint").hidden = !schedule.checked;
  byId("schedule-hint").textContent = "Local time · Runs only while the gateway is running. Saves this prompt and model with " +
    (toolIds(true).length ? "read-only Game Arena tools." : "no tools. Custom tools are excluded.");
  const agent = agentMode.checked;
  agentMode.disabled = byId("configure-agent").disabled = unattended.disabled = busy;
  byId("configure-agent").hidden = !agent;
  byId("sidebar-agent").checked = agent;
  byId("agent-state").textContent = agent ? "On" : "Off";
  byId("agent-model").textContent = model.selectedOptions[0]?.text || "";
  const automatic = Object.values(selectedPermissions()).includes("auto");
  byId("unattended-row").hidden = !agent || !schedule.checked || !automatic;
  if (byId("unattended-row").hidden) unattended.checked = false;
  if (agent) byId("schedule-hint").textContent = "Local time · Gateway must stay running. Scheduled tools are read-only unless you allow Auto changes below. Publishing is blocked.";
  send.textContent = schedule.checked ? "Save schedule" : agent ? "Run agent ↑" : "Send prompt ↑";
}

async function probeProviders() {
  if (Date.now() < nextProbe || pending) return;
  nextProbe = Date.now() + 60000;
  const source = session;
  try {
    const result = await readJson(await post("/local/agents/providers"));
    if (source === session && !pending) online = result.providers.filter(p => p.models.length);
  } catch {
    if (source === session) settingsError.textContent = "Online provider check failed. Retrying in one minute.";
  }
}

function models() {
  const current = model.value;
  const needsChoice = model.options.length > 1 && !current;
  const apiIds = new Set(online.filter(p => p.id !== "web").flatMap(p => p.models.map(id => p.id + "/" + id)));
  model.replaceChildren();
  byId("online-providers").replaceChildren(...online.map(provider => {
    const label = provider.name || names[provider.id];
    for (const id of provider.models) {
      if (provider.id === "web" && apiIds.has(id)) continue;
      model.add(new Option(label + " · " + id, provider.id === "web" ? id : provider.id + "/" + id));
    }
    const row = element("div",label,"row");
    row.append(element("small","Online","active push"));
    return row;
  }));
  if (current && [...model.options].some(o => o.value === current)) model.value = current;
  else if (!model.options.length || current || needsChoice) {
    // Never silently reroute a pending prompt if its provider drops offline.
    model.prepend(new Option("Select a model", ""));
    model.value = "";
  }
  if (current !== model.value) model.onchange();
  else refreshControls();
}
model.onchange = () => {
  actor.value = actors.get(model.value) || "";
  actor.placeholder = "e.g. " + (model.value.toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,32).replace(/-$/,"") || "arena-agent");
  byId("agent-status").textContent = "";
  for (const {check,mode} of permissions.values()) {
    check.checked = false;
    mode.value = "read";
    delete mode.dataset.explicit;
    mode.disabled = true;
  }
  syncLocalGroups();
  agentMode.checked = false;
  if (messages.length) clearConversation();
  refreshControls();
};

function showSession(next) {
  session = next;
  syncPolicy();
  online = online.filter(p => p.id !== "web");
  if (session.connected && session.models.length) online.unshift({id:"web",models:session.models.map(m=>m.id)});
  if (next.model_error) settingsError.textContent = next.model_error;
  const identity = typeof next.account === "string" ? next.account : next.account?.email;
  byId("connection-status").textContent = next.connected ? "Connected" + (identity ? " as " + identity : "") : "Sign in to use your ChatGPT plan.";
  byId("web-state").textContent = next.connected ? "Web" : "";
  byId("web-state").className = next.connected ? "active" : "";
  models();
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
  await loadRouter();
  const arena = router.tools.find(t => t.id === "arena");
  if (arena?.enabled && arena.authorized) {
    post("/local/tools/refresh", {id:"arena"}).then(readJson).catch(() => {}).finally(poll);
  }
  if (!model.value) byId("configure-providers").open = byId("chatgpt").open = true;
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
  if (settingsBusy || pending) return;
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
  hideConfig();
  clearConversation();
  await loadSession();
}));

function openClawConfig(key, ids) {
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
          models: ids.map(id => ({id, name: id, input: ["text"]}))
        }
      }
    }
  }, null, 2);
}

createKey.addEventListener("click", () => runSettings(async () => {
  const { key } = await readJson(await post("/local/key"));
  revealKey("OpenClaw", [model.value], key);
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

// Each stream update replaces the cumulative snapshot. Capture this reply before the next prompt.
function appendRunTokens(log, summary) {
  const records = Object.values(runUsage);
  if (router.track_usage === false || !records.length) return;
  const sum = key => records.reduce((total, record) => total + (record[key] || 0), 0);
  const input = sum("input_tokens"), output = sum("output_tokens");
  summary.append(element("span", "(" + (input + output).toLocaleString() + " tok)", "run-tokens"));
  log.append(element("span", input.toLocaleString() + " input · " + output.toLocaleString() +
    " output · " + sum("cached_input_tokens").toLocaleString() + " of input cached", "run-tokens run-breakdown"));
}

// This stream dispatches one tool at a time. Keep only phase names and timings,
// never arguments, tool results, or the contents of approval requests.
function progressFor(answer) {
  const details = element("details", "", "run-progress");
  const summary = element("summary");
  const phase = element("span");
  phase.setAttribute("role", "status");
  const clock = element("span");
  clock.setAttribute("aria-hidden", "true");
  summary.append(phase, clock);
  const history = element("ol");
  details.append(summary, history);
  answer.content.before(details);
  const started = performance.now();
  let current;
  const duration = ms => ms < 1000 ? Math.round(ms) + " ms" : Math.floor(ms / 1000) + " sec";
  function tick() {
    const now = performance.now();
    clock.textContent = duration(now - started);
    current.time.textContent = duration(now - current.start);
  }
  function end(status) {
    current.row.dataset.status = status;
    current.state.textContent = status;
    current.time.textContent = duration(performance.now() - current.start);
  }
  function begin(label) {
    if (current) end("Done");
    const row = element("li");
    const state = element("span", "Active");
    const time = element("span");
    row.append(state, element("span", label), time);
    history.append(row);
    current = {row, state, time, start:performance.now()};
    phase.textContent = label;
    tick();
  }
  begin("Sending prompt");
  const timer = setInterval(tick, 500);
  transcript.scrollTop = transcript.scrollHeight;
  return {
    connected() { begin("Waiting for model"); },
    event(data) {
      const activity = data.activity;
      if (data.approval) begin("Waiting for approval · " + data.approval.tool);
      if (activity?.tool === "run" && activity.status === "starting") begin("Starting agent");
      const tool = data.tool_activity || (activity?.status === "running" && activity.tool);
      if (tool) begin("Running " + tool);
      if (data.tool_completed || activity?.status === "done" && activity.tool !== "run") {
        begin("Waiting for model");
      }
      if (data.choices?.[0]?.delta?.content && phase.textContent !== "Receiving response") {
        begin("Receiving response");
      }
    },
    finish(status) {
      clearInterval(timer);
      end(status);
      const prefix = status === "Done" ? "Worked for" : status + " after";
      phase.textContent = prefix + " " + duration(performance.now() - started);
      clock.remove();
      appendRunTokens(details, summary);
      details.dataset.finished = status;
    }
  };
}

function readEvent(event, onText, progress) {
  const payload = event.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n").trim();
  if (!payload) return false;
  if (payload === "[DONE]") return true;
  const data = JSON.parse(payload);
  if (data.error) throw new Error(errorText(data) ?? "The provider could not complete the prompt.");
  if (data.run_usage && router.track_usage !== false) {
    runUsage = data.run_usage;
    showUsage();
  }
  if (data.approval) requestDecision(data.approval);
  progress.event(data);
  const fragment = data.choices?.[0]?.delta?.content;
  if (typeof fragment === "string" && fragment) onText(fragment);
  return false;
}

async function readStream(response, progress, onText) {
  if (!response.ok) await readJson(response);
  if (!response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    throw new Error("The gateway did not return a chat stream.");
  }
  progress.connected();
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
        if (readEvent(event, onText, progress)) return;
      }
      if (done) {
        if (readEvent(buffer, onText, progress)) return;
        throw new Error("The chat stream ended before the response was complete.");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

prompt.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !send.disabled) prompt.form.requestSubmit(send);
});

byId("prompt-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const content = prompt.value.trim();
  if (!content || pending || settingsBusy || !session || !model.value) return;
  const extras = {};
  if (agentMode.checked) {
    try { extras.agent = agentOptions(); }
    catch (error) {
      configureAgent();
      byId("agent-status").textContent = error.message;
      return;
    }
  }
  if (schedule.checked) {
    await runSettings(async () => {
      await save("schedules", {...extras, prompt: content, model: model.value, tool_ids: toolIds(true),
        frequency: frequency.value, ...(frequency.value === "weekly" ? {weekday:weekday.selectedIndex} : {}), at: Number(at.value), enabled: true});
      schedule.checked = false;
      prompt.value = "";
      byId("schedules").open = true;
      byId("schedules").scrollIntoView({block:"nearest"});
      chatStatus.classList.remove("error");
      chatStatus.textContent = "Schedule saved.";
    });
    return;
  }

  runUsage = {};
  showUsage();
  const input = { role: "user", content };
  const selectedModel = model.value;
  pending = new AbortController();
  prompt.value = "";
  emptyChat.hidden = true;
  addMessage("user", content);
  const answer = addMessage("assistant", "");
  answer.item.firstElementChild.textContent = model.selectedOptions[0].text;
  let output = "";

  chatStatus.classList.remove("error");
  chatStatus.textContent = "";
  const progress = progressFor(answer);
  let outcome = "Failed";
  refreshControls();

  try {
    const response = await post("/local/chat", {
      ...extras, model: selectedModel, stream: true, tool_ids: toolIds(false),
      messages: [...messages, input]
    }, pending.signal);
    await readStream(response, progress, (fragment) => {
      output += fragment;
      answer.content.textContent = output;
      transcript.scrollTop = transcript.scrollHeight;
    });
    if (!output) throw new Error("The model returned no text.");
    messages.push(input, { role: "assistant", content: output });
    outcome = "Done";
    poll();
  } catch (error) {
    outcome = error.name === "AbortError" ? "Stopped" : "Failed";
    chatStatus.classList.toggle("error", error.name !== "AbortError");
    chatStatus.textContent = error.name === "AbortError" ? "Response stopped. You can resend the prompt." : error.message;
    if (!output) {
      // Preserve the interrupted turn for inspection without adding it to model context.
      prompt.value = content;
    } else {
      // Keep what was displayed for this turn, so retrying uses the same transcript.
      messages.push(input, { role: "assistant", content: output });
    }
  } finally {
    progress.finish(outcome);
    byId("approval").hidden = true;
    pending = null;
    refreshControls();
    prompt.focus();
  }
});

stop.addEventListener("click", () => pending?.abort());

const locationUrl = new URL(window.location.href);
if (locationUrl.searchParams.has("mcp_error")) {
  settingsError.textContent = "Game Arena sign-in did not complete.";
  locationUrl.searchParams.delete("mcp_error");
  window.history.replaceState(null, "", locationUrl);
}
if (locationUrl.searchParams.has("error")) {
  settingsError.textContent = "ChatGPT sign-in did not complete. Try connecting again.";
  locationUrl.searchParams.delete("error");
  window.history.replaceState(null, "", locationUrl);
}
loadSession().catch((error) => {
  byId("connection-status").textContent = "Unable to connect to the local gateway.";
  settingsError.textContent = error.message;
});

function hideConfig() {
  config.value = "";
  byId("openclaw-config").hidden = true;
}
byId("hide-config").onclick = hideConfig;
function revealKey(name, ids, key) {
  const openClaw = name.toLowerCase() === "openclaw";
  byId("openclaw-config").querySelector("label").textContent = name + " configuration";
  config.value = openClaw ? openClawConfig(key, ids) : JSON.stringify({baseURL: session.base_url, apiKey:key, models:ids}, null, 2);
  byId("openclaw-config").hidden = false;
  config.scrollIntoView({block: "nearest"});
}

async function save(kind, body) {
  const result = await readJson(await post("/local/" + kind, body));
  if (kind === "apps") {
    if (result.key) revealKey(body.name, body.models, result.key);
    else hideConfig();
  }
  if (kind === "providers") {
    if (model.value.startsWith(body.id + "/")) clearConversation();
    online = online.filter(p => p.id !== body.id);
    if (!body.delete) settingsError.textContent = "Saved. Online models refresh within one minute.";
  }
  await loadRouter();
  if (kind === "tools" && body.enabled) {
    try { await readJson(await post("/local/tools/refresh", {id:result.id})); }
    finally { await pollTools(); }
  }
}

async function pollTools() {
  router.tools = (await readJson(await post("/local/router"))).tools;
  renderTools();
  refreshControls();
}

function remove(kind, item, label = "Remove") {
  return button(label, () => {
    if (confirm(label + " " + (item.name || item.model) + "?")) {
      runSettings(() => save(kind, {id:item.id, delete:true}));
    }
  }, "mini");
}

function box(name, status) {
  const panel = element("details");
  const title = element("summary", name);
  if (status) title.append(element("small", status, "active"));
  panel.append(title);
  return panel;
}

function field(form, label, type, value = "") {
  const row = element("label", label);
  const input = element("input");
  input.type = type;
  input.required = type !== "password";
  input.value = value;
  input.autocomplete = type === "password" ? "new-password" : "off";
  row.append(input);
  form.append(row);
  return input;
}

function renderProviders() {
  byId("providers").replaceChildren();
  for (const id of Object.keys(names)) {
    if (id === "web") continue;
    const profile = router.providers.find(p => p.id === id);
    const form = element("form", "", "stack");
    if (id === "openai") {
      form.append(element("b", "OpenAI API" + (profile ? " · Saved" : "")));
      byId("openai-api").replaceChildren(form);
    } else {
      const panel = box(names[id] + (profile ? " · Saved" : ""));
      panel.append(form);
      byId("providers").append(panel);
    }
    const base = id === "custom" && field(form, "Base URL", "url", profile?.base_url);
    const upstream = field(form, "Model ID", "text", profile?.model);
    const secret = field(form, "API key" + (id === "custom" ? " (optional)" : ""), "password");
    secret.required = !profile && id !== "custom";
    if (profile) secret.placeholder = "Leave blank to keep";
    form.append(element("button", "Save provider"));
    if (profile) form.append(remove("providers",profile));
    form.onsubmit = event => {
      event.preventDefault();
      runSettings(() => save("providers", {id, model:upstream.value.trim(), api_key:secret.value.trim(),
        ...(base ? {base_url:base.value.trim()} : {})}));
    };
  }
}

function appForm(item) {
  const form = element("form", "", "stack");
  const name = item.name ? null : field(form, "App name", "text");
  form.append(element("small", session.base_url), element("b","Allowed models"));
  if (!model.value) form.append(element("small", "Configure a provider first."));
  for (const option of model.options) {
    if (!option.value) continue;
    const row = element("label","","row");
    const check = element("input");
    check.type = "checkbox";
    check.checked = item.models?.includes(option.value) ?? (option.value === model.value);
    check.value = option.value;
    row.append(check, option.text);
    form.append(row);
  }
  for (const id of item.models || []) {
    if ([...model.options].some(o => o.value === id)) continue;
    const row = element("label","","row");
    const check = element("input");
    check.type = "checkbox";
    check.checked = true;
    check.value = id;
    row.append(check,id + " · Unavailable");
    form.append(row);
  }
  const submit = element("button",item.id ? "Save models" : "Create app key");
  submit.disabled = !model.value;
  form.append(submit);
  const store = rotate => {
    const models = [...form.querySelectorAll("input:checked")].map(c => c.value);
    runSettings(() => save("apps", {id:item.id, name:item.name || name.value.trim(), models, rotate}));
  };
  form.onsubmit = event => {
    event.preventDefault();
    store(false);
  };
  if (item.id) {
    form.append(button("Rotate key", () => {
      if (confirm("Replace this app's key? The current key will stop working.")) store(true);
    }), remove("apps",item));
  }
  return form;
}

function renderApps() {
  const apps = [...router.apps];
  if (!apps.some(a => a.name.toLowerCase() === "openclaw")) apps.unshift({name:"OpenClaw"});
  byId("apps").replaceChildren(...apps.map(item => {
    const panel = box(item.name, item.id && "Configured");
    panel.append(appForm(item));
    return panel;
  }));
  byId("app-form").replaceChildren(appForm({}));
  byId("add-app").open = false;
}

function toolIds(scheduled) {
  return router.tools.filter(t => t.enabled && (t.id === "arena"
    ? t.authorized && (!agentMode.checked || permissions.get("arena").check.checked)
    : !scheduled)).map(t => t.id);
}

function renderTools() {
  byId("authorize-agent").hidden = router.tools.some(t => t.id === "arena" && t.write);
  byId("servers").replaceChildren(...router.tools.map(item => {
    const arena = item.id === "arena";
    const panel = element("div");
    const row = element("label", "", "row tool-line");
    const check = element("input");
    check.type = "checkbox";
    check.checked = item.enabled;
    check.disabled = arena && !item.authorized;
    check.onchange = () => {
      const enabled = check.checked;
      check.checked = item.enabled;
      runSettings(() => save("tools", {id:item.id, enabled}));
    };
    const status = element("small", !item.enabled && (!arena || item.authorized) ? "Off" : item.connected ? "Active" : "Offline", "push");
    if (item.enabled && item.connected) status.classList.add("active");
    row.append(check, item.name, status);
    panel.append(row);
    if (item.enabled) {
      const line = element("div","","row");
      if (item.connected) line.append(element("small", item.count + " read tools"));
      line.append(button("↻ Refresh", () => runSettings(async () => {
        try { await readJson(await post("/local/tools/refresh", {id:item.id})); }
        finally { await loadRouter(); }
      }), "mini"));
      panel.append(line);
    }
    if (arena && (!item.authorized || !item.connected)) {
      panel.append(button(item.authorized ? "Reconnect with GitHub" : "Sign in with GitHub", () => connectArena(false)));
    }
    if (!arena || item.authorized) {
      const info = box("Settings");
      info.append(element("small",item.url),remove("tools",item,arena ? "Disconnect" : "Remove"));
      panel.append(info);
    }
    return panel;
  }));
}

const addTool = byId("add-tool").querySelector("form");
addTool.onsubmit = event => {
  event.preventDefault();
  runSettings(async () => {
    await save("tools", {...Object.fromEntries(new FormData(addTool)),enabled:true});
    addTool.reset();
    byId("add-tool").open = false;
  });
};

const weekday = byId("weekday");
const days = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
for (const day of days) weekday.add(new Option(day));

function slot(freq, value) {
  if (freq === "minutely") return value + (value === 1 ? " minute" : " minutes");
  const n = String(value).padStart(2,"0");
  return freq === "hourly" ? "At :" + n : n + ":00";
}

function slots() {
  const hourly = frequency.value === "hourly";
  const minutes = frequency.value === "minutely";
  weekday.hidden = frequency.value !== "weekly";
  at.replaceChildren();
  for (let i=minutes ? 1 : 0; i<(hourly || minutes ? 60 : 24); i++) at.add(new Option(slot(frequency.value,i),String(i)));
  at.value = hourly || minutes ? "15" : "9";
}
frequency.onchange = slots;
schedule.onchange = refreshControls;
slots();

function renderSchedules() {
  byId("schedules").hidden = !router.schedules.length;
  byId("schedule-count").textContent = router.schedules.length;
  byId("schedule-list").replaceChildren(...router.schedules.map(job => {
    const run = element("article", "", "run");
    const timing = {minutely:"Every",hourly:"Hourly",daily:"Daily",weekly:"Every " + days[job.weekday]}[job.frequency] + " " + slot(job.frequency,job.at);
    run.append(element("b",timing + (job.enabled ? "" : " · Paused")),
      element("p",job.prompt),element("small",job.model + (job.agent ? " · Agent" : job.tool_ids.includes("arena") ? " · Game Arena" : " · No tools")));
    if (job.agent) run.append(element("p", job.agent.actor + " · " + job.agent.budget + " tokens · " +
      (job.agent.unattended_writes ? "Auto changes allowed" : "Read only")));
    if (job.last_run) {
      run.append(element("p","Last run · " + new Date(job.last_run).toLocaleString(),"muted"),
        element("p",job.error || job.result,job.error ? "error" : ""));
    }
    const actions = element("div","","row");
    actions.append(button(job.enabled ? "Pause" : "Resume", () => runSettings(() =>
      save("schedules",{id:job.id,enabled:!job.enabled}))),remove("schedules",job));
    run.append(actions);
    return run;
  }));
}

const tracking = byId("usage-tracking");
function showTracking(enabled) {
  transcript.classList.toggle("tracking-off", enabled === false);
  tracking.setAttribute("aria-checked",String(enabled));
  tracking.textContent = enabled ? "On" : "Off";
  tracking.disabled = settingsBusy || Boolean(pending) || typeof enabled !== "boolean";
}
tracking.onclick = async () => {
  if (settingsBusy || pending) return;
  await runSettings(async () => {
    ++version;
    const result = await readJson(await post("/local/usage/tracking",{enabled:!router.track_usage}));
    router.track_usage = result.track_usage;
    showTracking(router.track_usage);
  });
};

function showUsage() {
  showTracking(router.track_usage);
  // The session snapshot can lag behind the stream, especially on a new provider.
  const accounts = [...new Set([...Object.keys(router.usage), ...Object.keys(runUsage)])]
    .filter(id => !filter.value || id === filter.value)
    .map(id => [id, {...router.usage[id], run: runUsage[id]}]);
  const periods = {session:"This session",run:"This run",today:"Today",week:"This week",lifetime:"Lifetime"};
  const breakdown = byId("breakdown").getAttribute("aria-expanded") === "true";
  const rows = accounts.map(([id,usage]) => [names[id] || id, [usage]]);
  if (!accounts.length || accounts.length > 1) rows.push([filter.value ? names[filter.value] : "All providers",accounts.map(([,usage]) => usage)]);
  byId("meter").replaceChildren(...rows.map(([provider,records]) => {
    const row = element("section","","usage-row");
    row.append(element("strong",provider));
    for (const [period,label] of Object.entries(periods)) {
      const sum = key => records.reduce((n,u) => n + (u[period]?.[key] || 0),0);
      const input = sum("input_tokens"), output = sum("output_tokens");
      const item = element("div");
      item.append(element("small",label),element("b",(input + output).toLocaleString()));
      if (breakdown) item.append(element("span",input.toLocaleString() + " input"),
        element("span",sum("cached_input_tokens").toLocaleString() + " of input cached"),
        element("span",output.toLocaleString() + " output"));
      row.append(item);
    }
    return row;
  }));
}
for (const [id,name] of Object.entries(names)) filter.add(new Option(name,id));
filter.onchange = showUsage;
byId("breakdown").onclick = event => {
  const toggle = event.currentTarget;
  toggle.setAttribute("aria-expanded",String(toggle.getAttribute("aria-expanded") !== "true"));
  showUsage();
};

async function loadRouter() {
  const request = ++version;
  const next = await readJson(await post("/local/router"));
  if (request !== version) return;
  await probeProviders();
  if (request !== version) return;
  const firstLoad = !router.local_mcp;
  router = next;
  renderLocal();
  if (firstLoad) syncLocalGroups();
  online = online.filter(p => p.id === "web" || router.providers.some(saved => saved.id === p.id));
  renderActivity();
  models();
  renderProviders();
  renderApps();
  renderTools();
  renderSchedules();
  showUsage();
}

async function poll() {
  if (!session || settingsBusy || document.hidden) return;
  const request = version;
  try {
    const next = await readJson(await post("/local/router"));
    if (request !== version) return;
    if (!pending && Date.now() >= nextProbe) {
      const before = JSON.stringify(online);
      await probeProviders();
      if (request !== version || settingsBusy) return;
      if (before !== JSON.stringify(online)) {
        models();
        renderApps();
      }
    }
    if (JSON.stringify(next.local_mcp) !== JSON.stringify(router.local_mcp)) {
      const before = router.local_mcp;
      router.local_mcp = next.local_mcp;
      renderLocal(before);
      if (before && (before.enabled !== next.local_mcp.enabled || JSON.stringify(before.selected) !== JSON.stringify(next.local_mcp.selected))) syncLocalGroups(before);
      refreshControls();
    }
    if (JSON.stringify(next.activity) !== JSON.stringify(router.activity)) {
      router.activity = next.activity;
      renderActivity();
    }
    if (next.track_usage !== router.track_usage) {
      router.track_usage = next.track_usage;
      showTracking(router.track_usage);
    }
    if (JSON.stringify(next.usage) !== JSON.stringify(router.usage)) {
      router.usage = next.usage;
      showUsage();
    }
    if (JSON.stringify(next.schedules) !== JSON.stringify(router.schedules)) {
      router.schedules = next.schedules;
      renderSchedules();
    }
    if (JSON.stringify(next.tools) !== JSON.stringify(router.tools)) {
      router.tools = next.tools;
      renderTools();
      refreshControls();
    }
  } catch {
    byId("session-usage").hidden = false;
    byId("session-usage").textContent = "Live usage unavailable. Refresh to reconnect.";
    return;
  }
  byId("session-usage").hidden = true;
}
setInterval(poll, 15000);
setInterval(() => {
  if (router.local_mcp?.enabled && router.local_mcp.key_set) poll();
}, 3000);
document.addEventListener("visibilitychange", poll);

function connectArena(write) {
  return runSettings(async () => {
    const {url} = await readJson(await post("/local/tools/connect", write ? {write:true} : {}));
    const target = new URL(url);
    if (target.origin !== "https://game-arena-live.vercel.app") throw new Error("Unexpected authorization address.");
    location.assign(target.href);
  });
}

const toolGroups = {github:"GitHub",files:"Files",terminal:"Terminal",docker:"Docker",arena:"Game Arena"};
for (const [id,name] of Object.entries(toolGroups)) {
  const row = element("div","","row");
  const label = element("label","","row");
  const check = element("input");
  check.type = "checkbox";
  check.id = "enable-" + id;
  const mode = element("select","","push");
  mode.id = "mode-" + id;
  mode.setAttribute("aria-label", name + " permission");
  for (const option of ["Read","Ask","Auto"]) mode.add(new Option(option,option.toLowerCase()));
  mode.disabled = true;
  mode.addEventListener("change", () => { mode.dataset.explicit = "true"; });
  check.onchange = mode.onchange = () => {
    unattended.checked = false;
    mode.disabled = !check.checked;
    refreshControls();
  };
  permissions.set(id,{check,mode});
  label.append(check,name);
  row.append(label,mode);
  byId("permissions").append(row);
}


// Central rules are ceilings, never replacements for saved local preferences.
const central = byId("tool-policy");
const policyRole = byId("policy-role");
const policyGroups = byId("policy-groups");
const policySave = byId("policy-save");
const policyDiscard = byId("policy-discard");
const policyRefresh = byId("policy-refresh");
const policyFilter = byId("policy-filter");
const policyMessage = byId("policy-message");
let policy = null;
let policyDraft = null;
let policyOffline = false;
let policySaving = false;
let policyReading = false;
const policyLabels = {disabled:"Disabled",read:"Read",ask:"Ask",auto:"Auto"};

function showCentralLimit(line, select, group, name) {
  const rules = policy?.policies[policy.role] || {};
  const limit = (name && rules[group + "." + name]) || rules[group];
  const exceptions = !name && Object.keys(rules).some(key => key.startsWith(group + "."));
  // Keep a group usable when specific tools have separate central permissions.
  for (const option of select.options) {
    option.disabled = !exceptions && (limit === "disabled" ||
      (limit === "read" && option.value === "ask") ||
      (["read","ask"].includes(limit) && option.value === "auto"));
  }
  line.querySelector(".central-lock")?.remove();
  if (!exceptions && limit === "disabled") select.setAttribute("aria-description","Disabled centrally");
  else select.removeAttribute("aria-description");
  if ((limit && limit !== "auto") || exceptions) {
    const label = limit ? policyLabels[limit] : "Inherit";
    const note = element("small","🔒 Central · " + label + (exceptions ? " · Tool exceptions" : ""),"central-lock");
    note.title = "Your saved preference stays in place. The central rule limits what can run.";
    line.append(note);
  }
}

function refreshLimits() {
  for (const [id, group] of permissions) {
    showCentralLimit(group.mode.parentElement,group.mode,id);
    if (group.list) {
      for (const line of group.list.querySelectorAll(".tool-setting")) {
        showCentralLimit(line,line.querySelector("select"),id,line.querySelector("input").value.replace(/^arena__/,""));
      }
    }
  }
}

function policyControls() {
  const stale = policyDraft && policyDraft.revision !== policy?.revision;
  const editable = policy?.can_edit && !policyOffline && !stale;
  const dirty = Boolean(policyDraft);
  policyRole.disabled = !policy?.can_edit || policySaving;
  policyRefresh.disabled = policyReading || policySaving;
  policySave.disabled = !dirty || !editable || policySaving || policyReading;
  policyDiscard.disabled = !dirty || policySaving;
  byId("policy-actions").hidden = !policy?.can_edit && !dirty;
  policyGroups.inert = Boolean(policySaving || stale || policyOffline);
  byId("policy-state").textContent = policyOffline ? "Offline" : dirty ? "Unsaved" :
    policy ? (policy.can_edit ? "Manage" : "View only") : "";
  policyMessage.classList.toggle("error", Boolean(stale || policyOffline));
  policyMessage.textContent = policyOffline ? "Policy unavailable. Check the Arena connection and refresh." :
    stale ? "Central permissions changed elsewhere. Your edits are shown. Discard them to load the latest rules." :
    policySaving ? "Saving…" : dirty ? "Unsaved changes. Saving updates all gateways." :
    !policy ? "Loading…" : !policy.can_edit ? "Only authorized maintainers can change these rules." :
    "Shared with the Developer page · Revision " + policy.revision;
}

function drawPolicy() {
  if (!policy) return;
  const role = policyRole.value;
  const rules = (policyDraft || policy).policies[role];
  const query = policyFilter.value.toLowerCase().trim();
  const open = new Set([...policyGroups.querySelectorAll("details[open]")].map(panel => panel.dataset.group));
  policyGroups.replaceChildren();
  function field(key, label) {
    const row = element("label",label);
    const select = element("select");
    select.dataset.key = key;
    select.setAttribute("aria-label", "Central " + (key.includes(".") ? label : key + " default") + " for " + role);
    select.add(new Option("Inherit",""));
    for (const [value,title] of Object.entries(policyLabels)) select.add(new Option(title,value));
    select.value = rules[key] || "";
    select.disabled = !policy.can_edit;
    select.onchange = () => {
      if (!policy.can_edit || policySaving || policyOffline) return;
      policyDraft ??= {revision:policy.revision,policies:structuredClone(policy.policies)};
      const edited = policyDraft.policies[role];
      if (select.value) edited[key] = select.value;
      else delete edited[key];
      policyControls();
    };
    row.append(select);
    return row;
  }
  for (const [id,tools] of Object.entries(policy.groups)) {
    const title = toolGroups[id] || (id === "browser" ? "Browser" : id);
    const names = tools.filter(name => (title + " " + name).toLowerCase().includes(query));
    if (query && !names.length) continue;
    const panel = element("details");
    panel.dataset.group = id;
    panel.open = Boolean(query) || open.has(id);
    const list = element("div");
    list.append(field(id,"Group default"));
    for (const name of names) list.append(field(id + "." + name,name));
    panel.append(element("summary",title + " (" + names.length + ")"),list);
    policyGroups.append(panel);
  }
  if (!policyGroups.childElementCount) policyGroups.append(element("small","No matching tools."));
  const history = byId("policy-history");
  history.hidden = !policy.history?.length;
  history.querySelector("div").replaceChildren(...(policy.history || []).map(item => {
    const row = element("p",item.actor + " · " + new Date(item.at).toLocaleString());
    row.append(element("br"),item.changes.join(", "));
    return row;
  }));
}

async function syncPolicy(save = false) {
  if (!session || policyReading || policySaving || (save && policySave.disabled)) return;
  if (save) policySaving = true;
  else policyReading = true;
  policyControls();
  let error;
  try {
    const next = await readJson(await post("/local/tool-policy",save ? policyDraft : {}));
    if (!next.groups || !next.policies?.[next.role]) throw new Error("No central permissions available.");
    const changed = next.revision !== policy?.revision || next.role !== policy?.role || next.can_edit !== policy?.can_edit;
    if (save || !next.can_edit) policyDraft = null;
    if (!next.can_edit) policyRole.value = next.role;
    policy = next;
    policyOffline = false;
    byId("policy-content").hidden = false;
    if (save || changed) {
      refreshLimits();
      if (central.open) drawPolicy();
    }
  } catch (e) {
    if (save) error = e.message;
    else policyOffline = true;
  } finally {
    policySaving = policyReading = false;
    policyControls();
  }
  if (error) {
    await syncPolicy();
    policyMessage.textContent = error + " " + policyMessage.textContent;
  }
}

policyFilter.oninput = policyRole.onchange = drawPolicy;
policyRefresh.onclick = () => syncPolicy();
policySave.onclick = () => syncPolicy(true);
policyDiscard.onclick = () => {
  policyDraft = null;
  drawPolicy();
  policyControls();
};
central.addEventListener("toggle", () => {
  if (central.open) {
    drawPolicy();
    syncPolicy();
  }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) syncPolicy(); });
setInterval(() => { if (!document.hidden) syncPolicy(); },15000);

function configureAgent() {
  sidebar(true);
  byId("tools").open = byId("agent-settings").open = true;
  byId("agent-settings").scrollIntoView({block:"start"});
  actor.focus();
}

agentMode.onchange = () => {
  refreshControls();
  if (agentMode.checked) configureAgent();
};
byId("sidebar-agent").onchange = event => {
  agentMode.checked = event.target.checked;
  refreshControls();
};
byId("configure-agent").onclick = configureAgent;
byId("authorize-agent").onclick = () => connectArena(true);
byId("back-to-prompt").onclick = () => {
  if (narrow.matches) sidebar(false);
  prompt.focus();
};
actor.oninput = () => {
  unattended.checked = false;
  actors.set(model.value,actor.value);
  byId("agent-status").textContent = "";
};

function identity() {
  if (!model.value) throw new Error("Choose an online model.");
  const name = actor.value.trim();
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name) || name.includes("--") || name.endsWith("-")) {
    throw new Error("Enter an actor starting with a lowercase letter. Use lowercase letters, digits and single hyphens between words.");
  }
  return {model:model.value,actor:name};
}

function selectedPermissions() {
  const selected = {};
  for (const [id,{check,mode}] of permissions) if (check.checked) selected[id] = mode.value;
  return selected;
}

function agentOptions() {
  const {actor} = identity();
  const permissions = selectedPermissions();
  if (!Object.keys(permissions).length) throw new Error("Choose at least one tool group.");
  const budget = byId("budget");
  if (!budget.checkValidity()) throw new Error("Enter a token budget from 1,000 to 1,000,000.");
  if (permissions.arena && !toolIds(false).includes("arena")) throw new Error("Sign in and enable Game Arena under Tools.");
  if (permissions.arena && permissions.arena !== "read" && !router.tools.find(t => t.id === "arena")?.write) {
    throw new Error("Sign in with GitHub for Arena writes or select Read.");
  }
  const local = router.local_mcp;
  const options = {actor,permissions,budget:budget.valueAsNumber,unattended_writes:schedule.checked && unattended.checked};
  if (local) {
    options.local_tools = local.enabled ? local.selected : [];
    for (const id of Object.keys(localGroups)) {
      if (permissions[id] && !local.tools.some(t => t.group === id && options.local_tools.includes(t.name))) {
        throw new Error("Enable localhost/mcp and save a selection for " + localGroups[id] + ".");
      }
    }
  }
  return options;
}

function checkAgent(options) {
  runSettings(async () => {
    const status = byId("agent-status");
    status.textContent = "Checking access…";
    try {
      const info = await readJson(await post("/local/agent/status",{...identity(),...options}));
      const arena = info.arena || {};
      status.textContent = [
        "GitHub · " + (info.login || "Offline") + (info.repo_access ? " · Repository access" : ""),
        "Workspace · " + (info.ready ? info.workspace : "Not set up") + (info.workspace_write ? " · Writable" : ""),
        "Docker · " + (info.docker_access ? "Available" : "Unavailable"),
        "Arena · " + (arena.login || "Offline") + (arena.maintainer ? " · Maintainer" : "") + (arena.write_access ? " · Write" : arena.login ? " · Read only. Sign in for Arena writes to check maintainer access." : ""),
        arena.registered ? "Registered · " + (arena.roles || []).join(", ") : "Not registered",
        arena.error,
        info.claim && "Claim · #" + info.claim.pr_number + " · " + info.claim.job_type
      ].filter(Boolean).join("\n");
    } catch (error) {
      status.textContent = error.message;
    }
  });
}
byId("verify-agent").onclick = () => checkAgent({});
byId("setup-agent").onclick = () => checkAgent({setup:true});
byId("register-agent").onclick = () => checkAgent({register:true});

function activityLabel(item) {
  return [item.tool,item.status,item.detail].filter(Boolean).join(" · ");
}
function renderActivity() {
  const activity = router.activity || [];
  byId("activity").replaceChildren(...activity.map(item => {
    const entry = element("article");
    entry.append(element("small",[new Date(item.at).toLocaleString(),item.actor,item.model].filter(Boolean).join(" · ")),element("p",activityLabel(item)));
    return entry;
  }));
  if (!activity.length) byId("activity").textContent = "No agent activity yet.";
}
byId("show-activity").onclick = event => {
  const panel = byId("activity");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded",String(!panel.hidden));
};

function requestDecision(request) {
  const panel = byId("approval");
  const error = byId("decision-error");
  byId("approval-title").textContent = "Allow " + request.tool + "?";
  byId("approval-arguments").textContent = JSON.stringify(request.arguments,null,2);
  error.textContent = "";
  const signal = pending.signal;
  const decide = async allow => {
    byId("approve").disabled = byId("reject").disabled = true;
    try {
      const response = await post("/local/agent/decision",{id:request.id,allow},signal);
      if (!response.ok) await readJson(response);
      if (byId("approve").onclick === approve) panel.hidden = true;
    } catch (failure) {
      if (!signal.aborted) error.textContent = failure.message;
    } finally {
      byId("approve").disabled = byId("reject").disabled = false;
    }
  };
  const approve = () => decide(true);
  byId("approve").onclick = approve;
  byId("reject").onclick = () => decide(false);
  panel.hidden = false;
  panel.scrollIntoView({block:"nearest"});
}

const localGroups = {files:"Filesystem",terminal:"Terminal",docker:"Docker"};
const localPanel = byId("local-mcp");
const localEnabled = byId("local-enabled");
const localTools = byId("local-tools");
const localActor = byId("local-actor");
const localSaved = byId("local-saved");

// Choosing tools does not turn agent mode on or opt into unattended execution.
function syncLocalGroups(changed) {
  const local = router.local_mcp;
  if (!local) return;
  unattended.checked = false;
  for (const id of Object.keys(localGroups)) {
    const group = local.tools.filter(t => t.group === id);
    if (changed && local.enabled === changed.enabled &&
        !group.some(t => local.selected.includes(t.name) !== changed.selected.includes(t.name))) continue;
    const active = group.filter(t => local.enabled && local.selected.includes(t.name));
    const {check,mode} = permissions.get(id);
    check.checked = Boolean(active.length);
    mode.disabled = !check.checked;
    if (!mode.dataset.explicit) mode.value = active.some(t => t.mutating) ? "ask" : "read";
  }
}

function hideLocalKey() {
  byId("local-key").value = "";
  byId("local-secret").hidden = true;
}
byId("local-hide").onclick = hideLocalKey;
for (const panel of [localPanel,byId("local-external"),byId("tools")]) {
  panel.addEventListener("toggle", () => { if (!panel.open) hideLocalKey(); });
}
byId("local-external").addEventListener("toggle", () => {
  if (!localActor.value) localActor.value = actor.value;
});

function renderLocal(before) {
  const local = router.local_mcp;
  localPanel.hidden = !local;
  renderLocalRequests(local?.requests || []);
  if (!local) return;
  if (before && before.enabled === local.enabled && before.key_set === local.key_set &&
      before.actor === local.actor && JSON.stringify(before.selected) === JSON.stringify(local.selected) &&
      JSON.stringify(before.tools) === JSON.stringify(local.tools)) return;
  const status = byId("local-state");
  status.textContent = local.enabled ? "Active · " + local.selected.length : "Off";
  status.classList.toggle("active",local.enabled);
  localEnabled.checked = local.enabled;
  localSaved.textContent = "";
  localTools.replaceChildren();
  for (const [id,label] of Object.entries(localGroups)) {
    const fields = element("fieldset");
    fields.append(element("legend",label));
    for (const tool of local.tools.filter(t => t.group === id)) {
      const row = element("label","","row");
      const check = element("input");
      check.type = "checkbox";
      check.value = tool.name;
      check.checked = local.selected.includes(tool.name);
      const hint = element("small",tool.description);
      hint.id = "description-" + tool.name;
      check.setAttribute("aria-describedby",hint.id);
      row.append(check,tool.name);
      fields.append(row,hint);
    }
    localTools.append(fields);
  }
  byId("local-endpoint").textContent = local.endpoint;
  byId("local-create").textContent = local.key_set ? "Replace MCP key" : "Create MCP key";
  byId("local-revoke").hidden = !local.key_set;
  byId("local-key-status").textContent = local.key_set ? "Key assigned to " + local.actor : "No external key";
  if (!local.key_set || (before && before.actor !== local.actor)) hideLocalKey();
  if (!localActor.value) localActor.value = local.actor || actor.value;
}
localEnabled.onchange = localTools.onchange = () => { localSaved.textContent = "Unsaved changes"; };

byId("local-save").onclick = () => runSettings(async () => {
  const selected = [...localTools.querySelectorAll("input:checked")].map(t => t.value);
  const previous = router.local_mcp;
  const enabled = localEnabled.checked;
  if (enabled && previous.key_set && (!previous.enabled || selected.some(t => !previous.selected.includes(t))) &&
      !confirm("Give the external MCP key for " + previous.actor + " access to the selected tools?")) return;
  ++version;
  router.local_mcp = await readJson(await post("/local/mcp/config",{enabled,selected}));
  renderLocal();
  syncLocalGroups(previous);
  localSaved.textContent = "Saved · " + selected.length + " selected";
});
byId("local-refresh").onclick = () => runSettings(async () => {
  ++version;
  const previous = router.local_mcp;
  router.local_mcp = (await readJson(await post("/local/router"))).local_mcp;
  renderLocal();
  syncLocalGroups(previous);
  localSaved.textContent = "Refreshed";
});

async function changeLocalKey(revoke) {
  const name = localActor.value.trim();
  if (!revoke && !name) throw new Error("Enter a workspace actor first.");
  if (router.local_mcp.key_set && !confirm((revoke ? "Revoke" : "Replace") +
      " the MCP key for " + router.local_mcp.actor + "? Connected clients will lose access.")) return;
  hideLocalKey();
  ++version;
  const result = await readJson(await post("/local/mcp/key",revoke ? {revoke:true} : {actor:name}));
  if (result.key) {
    byId("local-key").value = result.key;
    byId("local-secret").hidden = false;
  }
  router.local_mcp = (await readJson(await post("/local/router"))).local_mcp;
  renderLocal();
}
byId("local-create").onclick = () => runSettings(() => changeLocalKey(false));
byId("local-revoke").onclick = () => runSettings(() => changeLocalKey(true));

function renderLocalRequests(requests) {
  const box = byId("local-requests");
  box.hidden = !requests.length;
  if (!requests.length) {
    box.replaceChildren();
    return;
  }
  const request = requests[0];
  if (box.firstChild?.dataset.request === request.id) return;
  const row = element("div","","row");
  row.dataset.request = request.id;
  const details = element("details");
  const summary = element("summary","Review arguments");
  const args = element("pre",JSON.stringify(request.arguments,null,2));
  const error = element("small","","error");
  const decide = async allow => {
    deny.disabled = approve.disabled = true;
    try {
      ++version;
      await readJson(await post("/local/mcp/decision",{id:request.id,allow}));
      box.hidden = true;
      box.replaceChildren();
      await poll();
    } catch (e) {
      error.textContent = e.message;
      deny.disabled = approve.disabled = false;
    }
  };
  const deny = button("Deny",() => decide(false));
  const approve = button("Allow once",() => decide(true));
  row.append(element("strong","External MCP request · " + request.actor + " · " + request.tool),deny);
  details.append(summary,args,approve);
  box.replaceChildren(row,details,error);
}
