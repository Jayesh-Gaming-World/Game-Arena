import { useEffect, useState, type FormEvent } from "react";
import { Modal } from "react-native";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import { PanelHeader } from "../PanelHeader";
import type { DevSecretsProps } from "./DevSecretsPage";
import "./feedbacks.css";
import "./devSecrets.css";

type Entry = {
  name: string;
  configured: boolean;
  sensitive: boolean;
  value: string | null;
  source: "environment" | "imported" | "override" | "unset";
  editable: boolean;
  version: number;
};
type Settings = {
  environment: "local" | "production" | "preview";
  writable: boolean;
  entries: Entry[];
  history: { name: string; action: string; actor: string; at: string }[];
};
const sources = { environment: "Environment", imported: "Imported", override: "Override", unset: "Unset" };
const path = "/api/dev/secrets";

function Editor({ apiBase, token, entry, data, onDone, onCancel }: Pick<DevSecretsProps, "apiBase" | "token"> & {
  entry: Entry | null;
  data: Settings;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(entry?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const developerList = entry?.name === "DEV_MODE_EMAILS" && entry.editable && !entry.sensitive;
  const masked = entry?.sensitive !== false;
  const duplicate = !entry && data.entries.some(item => item.name === name);
  const valid = /^[A-Z][A-Z0-9_]{0,95}$/.test(name);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid || duplicate) return;
    const input = event.currentTarget.elements.namedItem("value") as HTMLInputElement;
    const value = developerList ? input.value.trim() : input.value;
    if (developerList && !value && !confirmClear) {
      setConfirmClear(true);
      setError("");
      return;
    }
    if ((!developerList && !value.trim()) || value.length > 8192) {
      setError("Enter a nonempty value of up to 8,192 characters.");
      return;
    }
    setBusy(true);
    setError("");
    // Never store credentials in React state, persistent storage or error messages.
    const body = JSON.stringify({ value, version: entry?.version ?? 0 });
    if (masked) input.value = "";
    try {
      const result = await apiRequest<{ name: string; version: number }>(apiBase, path + "/" + name, {
        method: "PUT", headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body, cache: "no-store", redirect: "error",
      });
      if (result.name !== name || result.version <= (entry?.version ?? 0)) throw new Error();
      onDone(name + " saved.");
    } catch (err) {
      const status = isApiError(err) ? err.status : 0;
      if (status === 401 || status === 403) return onDone("");
      setError(status === 409 ? "This variable changed. Cancel and refresh before editing again."
        : status === 422 || status === 400 ? "Check the name and value, then try again."
        : "Could not confirm the save. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="devsec-panel devsec-editor" onSubmit={save} autoComplete="off">
    <h2>{entry ? "Edit variable" : "Add variable"}</h2>
    <label>Variable name
      <input readOnly={!!entry} disabled={busy} autoFocus={!entry} value={name}
        onChange={e => setName(e.target.value)} spellCheck={false} autoCapitalize="characters" placeholder="EXAMPLE_KEY" />
    </label>
    {!entry && <small>{duplicate ? "Already listed. Use Edit to change its value."
      : "Start with a letter. Use up to 96 uppercase letters, digits or underscores."}</small>}
    <label>{developerList ? "Developer emails" : entry?.configured && masked ? "Replacement value" : "Value"}
      <input type={masked ? "password" : "text"} name="value" required={!developerList} autoFocus={!!entry}
        onChange={() => setConfirmClear(false)}
        disabled={busy} autoComplete={masked ? "new-password" : "off"} spellCheck={false} autoCapitalize="none"
        defaultValue={masked ? "" : entry?.value ?? ""}
        onPaste={e => {
          if (/[\r\n\0]/.test(e.clipboardData.getData("text"))) {
            e.preventDefault();
            setError("Use a single line without line breaks.");
          }
        }} />
    </label>
    {developerList ? <>
      <small>Enter verified Google emails separated by commas. Only master developers can edit this list.
        Changes apply to {data.environment} on the next request. DEV_MASTER_EMAILS stays active.</small>
      {confirmClear && <div role="alert">Remove access for all developers outside DEV_MASTER_EMAILS?</div>}
    </> : <>
    <small>{masked ? "Secret values stay hidden after saving." : "Developers can see this value."}
      {" "}Changes apply to {data.environment} only.</small>
    <small>Game Arena uses saved settings on the next request. If another service sends this credential, update it there too.</small>
    </>}
    {error && <div role="alert">{error}</div>}
    <div className="devsec-row">
      <button className="devfb-btn" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      <button className="devfb-btn devfb-primary" disabled={busy || !valid || duplicate} type="submit">
        {busy ? "Saving…" : confirmClear ? "Confirm removal" : "Save variable"}
      </button>
    </div>
  </form>;
}

export function DevSecretsPage({ apiBase, token, onBack, onClose }: DevSecretsProps) {
  const [data, setData] = useState<Settings | null>(null);
  const [editing, setEditing] = useState<Entry | null | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<Settings>(apiBase, path, {
      headers: authHeaders(token), cache: "no-store", redirect: "error", signal: controller.signal,
    }).then(settings => {
      if (!controller.signal.aborted) setData(settings);
    }).catch(err => {
      if (!controller.signal.aborted) setError(isApiError(err) && [401, 403].includes(err.status)
        ? "Developer access required." : "Unable to load variables.");
    });
    return () => controller.abort();
  }, [apiBase, token, revision]);

  function reload(notice = "") {
    setEditing(undefined);
    setQuery("");
    setMessage(notice);
    setError("");
    setData(null);
    refresh(n => n + 1);
  }

  const visible = data?.entries.filter(item => item.name.includes(query.trim().toUpperCase())) ?? [];
  return <Modal visible transparent animationType="fade" onRequestClose={onBack}>
    <div className="devfb devsec" id="dev-secrets">
      <PanelHeader label="Close developer tools" onClose={onClose}>
        <div className="devfb-heading">
          <button className="devfb-btn" aria-label="Back to Developer tools" onClick={onBack}>
            <span aria-hidden="true">←</span><em>Developer</em>
          </button>
          <h1>Dev Secrets</h1>
          {data && <span className="devfb-count" data-env={data.environment}>{data.environment}</span>}
        </div>
      </PanelHeader>
      {error ? <div role="alert">{error} <button className="devfb-btn" onClick={() => reload()}>Retry</button></div>
        : !data ? <p role="status">Loading variables…</p>
        : editing !== undefined ? <Editor apiBase={apiBase} token={token} entry={editing} data={data}
            onCancel={() => setEditing(undefined)} onDone={reload} />
        : <div className="devsec-grid">
          <section className="devsec-panel" aria-label="Runtime variables">
            <div className="devsec-row">
              <h2>Variables · {data.entries.length}</h2>
              {data.writable && <button className="devfb-btn devfb-primary" onClick={() => setEditing(null)}>+ Add</button>}
            </div>
            <small>Imported values are encrypted in the database. Saving a change creates an override.
              Refresh reads the latest settings.</small>
            {!data.writable && <p role="status">Read only. Check the server encryption key and environment setup to enable editing.</p>}
            {message && <strong role="status">{message}</strong>}
            <div className="devsec-row">
              <input type="search" aria-label="Search variables" placeholder="Search by name" value={query}
                onChange={e => setQuery(e.target.value)} />
              <button className="devfb-btn" onClick={() => reload()}>Refresh</button>
            </div>
            <ul>{visible.map(item => <li key={item.name} className="devsec-row">
              <div>
                <code>{item.name}</code>
                <small>{sources[item.source]} · {!item.configured ? "Not configured" :
                  item.sensitive ? "••••••••" : item.name === "DEV_MODE_EMAILS" && !item.value ? "Empty list" : item.value}</small>
              </div>
              {data.writable && item.editable ? <button className="devfb-btn" aria-label={"Edit " + item.name}
                onClick={() => setEditing(item)}>Edit</button> : <small>{item.editable ? "Read only" : "View only"}</small>}
            </li>)}</ul>
            {!visible.length && <p>{query ? "No matching variables." : "No variables yet."}</p>}
          </section>
          <section className="devsec-panel" aria-label="Recent changes">
            <h2>Recent changes</h2>
            {!data.history.length && <small>No changes yet.</small>}
            <ul>{data.history.map((event, index) => <li key={index}>
              <code>{event.name}</code>
              <small>{event.action === "import" ? "Imported" : event.action} · {event.actor}</small>
              <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            </li>)}</ul>
          </section>
        </div>}
    </div>
  </Modal>;
}
