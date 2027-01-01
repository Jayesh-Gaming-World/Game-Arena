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
const names = { web: "ChatGPT Web", openai: "ChatGPT API", anthropic: "Anthropic", gemini: "Gemini", grok: "Grok", custom: "Custom API" };
let router = {providers: [], apps: [], tools: [], schedules: [], usage: {}};
let version = 0;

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
  byId("upstream").open = byId("chatgpt").open = true;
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
  model.disabled = !ready || busy;
  prompt.disabled = !ready || busy;
  send.disabled = !ready || busy;
  schedule.disabled = busy;
  stop.hidden = !pending;
  clear.disabled = messages.length === 0 || busy;
  byId("sidebar").inert = busy;
  byId("setup").hidden = ready;
  byId("empty-hint").textContent = ready ? "Send a prompt or schedule a recurring task." : "Connect ChatGPT or configure an API model to start.";
  byId("schedule-hint").hidden = !schedule.checked;
  byId("schedule-hint").textContent = "Local time · Runs only while the gateway is running. Saves this prompt and model with " +
    (toolIds(true).length ? "read-only Game Arena tools." : "no tools. Custom tools are excluded.");
  send.textContent = schedule.checked ? "Save schedule" : "Send prompt ↑";
}

function models() {
  const current = model.value;
  model.replaceChildren();
  const apiIds = new Set(router.providers.map(p => p.id + "/" + p.model));
  for (const m of session.models) {
    if (!apiIds.has(m.id)) model.add(new Option("ChatGPT Web · " + m.id, m.id));
  }
  for (const p of router.providers) model.add(new Option(names[p.id] + " · " + p.model, p.id + "/" + p.model));
  if (!model.options.length) model.add(new Option("Select a model", ""));
  if ([...model.options].some(o => o.value === current)) model.value = current;
  if (current && current !== model.value) clearConversation();
  refreshControls();
}
model.onchange = () => {
  if (messages.length) clearConversation();
  refreshControls();
};

function showSession(next) {
  session = next;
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
  if (!model.value) byId("chatgpt").open = true;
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

function readEvent(event, onText) {
  const payload = event.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n").trim();
  if (!payload) return false;
  if (payload === "[DONE]") return true;
  const data = JSON.parse(payload);
  if (data.error) throw new Error(errorText(data) ?? "The provider could not complete the prompt.");
  if (data.tool_activity) {
    const answer = transcript.lastElementChild;
    answer.insertBefore(element("small", "Tool · " + data.tool_activity, "active"), answer.lastElementChild);
  }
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
  if (!content || pending || settingsBusy || !session || !model.value) return;
  if (schedule.checked) {
    await runSettings(async () => {
      await save("schedules", {prompt: content, model: model.value, tool_ids: toolIds(true),
        frequency: frequency.value, at: Number(at.value), enabled: true});
      schedule.checked = false;
      prompt.value = "";
      byId("schedules").open = true;
      byId("schedules").scrollIntoView({block:"nearest"});
      chatStatus.classList.remove("error");
      chatStatus.textContent = "Schedule saved.";
    });
    return;
  }

  const input = { role: "user", content };
  const selectedModel = model.value;
  pending = new AbortController();
  prompt.value = "";
  emptyChat.hidden = true;
  const user = addMessage("user", content);
  const answer = addMessage("assistant", "");
  answer.item.firstElementChild.textContent = model.selectedOptions[0].text;
  let output = "";

  chatStatus.classList.remove("error");
  chatStatus.textContent = "Generating response…";
  refreshControls();

  try {
    const response = await post("/local/chat", {
      model: selectedModel, stream: true, tool_ids: toolIds(false),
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
    poll();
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
  if (kind === "providers" && model.value.startsWith(body.id + "/")) clearConversation();
  await loadRouter();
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
      const panel = box(names[id], profile && "Saved");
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
  return router.tools.filter(t => t.enabled && (t.id === "arena" ? t.connected : !scheduled)).map(t => t.id);
}

function renderTools() {
  byId("servers").replaceChildren(...router.tools.map(item => {
    const arena = item.id === "arena";
    const panel = element("div");
    const row = element("label", "", "row tool-line");
    const check = element("input");
    check.type = "checkbox";
    check.checked = item.enabled;
    check.disabled = arena && !item.connected;
    check.onchange = () => {
      const enabled = check.checked;
      check.checked = item.enabled;
      runSettings(() => save("tools", {id:item.id, enabled}));
    };
    const status = element("small", !item.enabled ? "Off" : item.connected ? "Active" : "Enabled", "push");
    if (item.enabled && item.connected) status.classList.add("active");
    row.append(check, item.name, status);
    panel.append(row);
    if (arena && !item.connected) {
      panel.append(button("Connect Game Arena", () => runSettings(async () => {
        const {url} = await readJson(await post("/local/tools/connect"));
        const target = new URL(url);
        if (target.origin !== "https://game-arena-live.vercel.app") throw new Error("Unexpected authorization address.");
        location.assign(target.href);
      })));
    } else {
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

function slot(freq, value) {
  const n = String(value).padStart(2,"0");
  return freq === "hourly" ? "At :" + n : n + ":00";
}

function slots() {
  const hourly = frequency.value === "hourly";
  at.replaceChildren();
  for (let i=0; i<(hourly ? 60 : 24); i++) at.add(new Option(slot(frequency.value,i),String(i)));
  at.selectedIndex = hourly ? 15 : 9;
}
frequency.onchange = slots;
schedule.onchange = refreshControls;
slots();

function renderSchedules() {
  byId("schedules").hidden = !router.schedules.length;
  byId("schedule-count").textContent = router.schedules.length;
  byId("schedule-list").replaceChildren(...router.schedules.map(job => {
    const run = element("article", "", "run");
    const timing = (job.frequency === "hourly" ? "Hourly " : "Daily ") + slot(job.frequency,job.at);
    run.append(element("b",timing + (job.enabled ? "" : " · Paused")),
      element("p",job.prompt),element("small",job.model + (job.tool_ids.includes("arena") ? " · Game Arena" : " · No tools")));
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

function showUsage() {
  const accounts = Object.entries(router.usage).filter(([id]) => !filter.value || id === filter.value);
  const periods = {session:"Session",today:"Today",week:"This week",lifetime:"Lifetime"};
  const breakdown = byId("breakdown").getAttribute("aria-expanded") === "true";
  byId("meter").replaceChildren(...Object.entries(periods).map(([period,label]) => {
    const sum = key => accounts.reduce((n,[,u]) => n + (u[period]?.[key] || 0),0);
    const input = sum("input_tokens"), output = sum("output_tokens");
    const item = element("div");
    item.append(element("small",label),element("b",(input + output).toLocaleString()));
    if (breakdown) item.append(element("span",input.toLocaleString() + " input"),
      element("span",sum("cached_input_tokens").toLocaleString() + " of input cached"),
      element("span",output.toLocaleString() + " output"));
    return item;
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
  router = next;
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
document.addEventListener("visibilitychange", poll);
