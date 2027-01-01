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
  removable: boolean;
  is_protected: boolean;
  can_change_protection: boolean;
  version: number;
};
type Settings = {
  environment: "local" | "production" | "preview";
  writable: boolean;
  rotation?: { status: "needs_key" | "ready" | "complete" | "blocked" | "empty"; token: string | null };
  master: boolean;
  entries: Entry[];
  history: { name: string; action: string; actor: string; at: string }[];
};
const sources = { environment: "Environment", imported: "Imported", override: "Override", unset: "Unset" };
const path = "/api/dev/secrets";

function Editor({ apiBase, token, entry, data, removing, onDone, onCancel }: Pick<DevSecretsProps, "apiBase" | "token"> & {
  entry: Entry | null;
  data: Settings;
  removing: boolean;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(entry?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const developerList = entry?.name === "DEV_MODE_EMAILS" && entry.editable && !entry.sensitive;
  const [protectedValue, setProtectedValue] = useState(entry?.is_protected ?? true);
  const protectionChanged = !!entry && protectedValue !== entry.is_protected;
  const masked = protectedValue && (entry?.sensitive !== false || protectionChanged);
  const duplicate = !entry && data.entries.some(item => item.name === name);
  const valid = /^[A-Z][A-Z0-9_]{0,95}$/.test(name);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid || duplicate) return;
    if (!entry || removing) {
      if (removing && (!data.master || !entry?.removable)) return;
      setBusy(true);
      setError("");
      try {
        const result = await apiRequest<{ name: string }>(apiBase, path + "/" + name, {
          method: removing ? "DELETE" : "POST",
          headers: { ...authHeaders(token), "Content-Type": "application/json" },
          body: JSON.stringify(removing && entry
            ? { version: entry.version, confirm: true } : { is_protected: protectedValue }),
          cache: "no-store", redirect: "error",
        });
        if (result.name !== name) throw new Error();
        onDone(name + (removing ? " removed." : " added."));
      } catch (err) {
        const status = isApiError(err) ? err.status : 0;
        if (status === 401 || status === 403) return onDone("");
        setError(status === 422 ? "Check the name. Credentials require protection and platform names are reserved."
          : "Could not confirm the change. Cancel and refresh before retrying.");
      } finally {
        setBusy(false);
      }
      return;
    }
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
    const body = JSON.stringify({ value, version: entry.version, is_protected: protectedValue });
    if (masked) input.value = "";
    try {
      const result = await apiRequest<{ name: string; version: number }>(apiBase, path + "/" + name, {
        method: "PUT", headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body, cache: "no-store", redirect: "error",
      });
      if (result.name !== name || result.version <= entry.version) throw new Error();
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
    <h2>{removing ? "Remove variable?" : entry ? "Edit variable" : "Add variable"}</h2>
    <label>Variable name
      <input readOnly={!!entry} disabled={busy} autoFocus={!entry} value={name}
        onChange={e => setName(e.target.value)} spellCheck={false} autoCapitalize="characters" placeholder="EXAMPLE_KEY" />
    </label>
    {!entry && <small>{duplicate ? "Already listed. Use Edit to change its value."
      : "Start with a letter. Use up to 96 uppercase letters, digits or underscores."}</small>}
    {!removing && (!entry || (data.master && entry.can_change_protection)) && <>
      <label>Value protection
        <select value={protectedValue ? "protected" : "public"} disabled={busy}
          onChange={event => setProtectedValue(event.target.value === "protected")}>
          <option value="protected">Protected · encrypted</option>
          <option value="public">Unprotected · readable</option>
        </select>
      </label>
      <small>{protectedValue ? "Only master developers can enter protected values."
        : "All developers can read and edit this value. Never enter credentials here."}</small>
      {protectionChanged && <small>Enter a replacement value to change protection.</small>}
    </>}
    {removing ? <>
      <p>This deletes the saved value for <strong>{name}</strong> in {data.environment}.
        The app will use the environment value if available. Otherwise the setting will be unset.</p>
      {name === "DEV_MODE_EMAILS" && <p>Developers listed in the environment may regain access.</p>}
      <small>Automatic import stops until a master developer adds this name again.</small>
    </> : !entry ? <small>Supported app settings import their existing environment value if available.
      For a new custom name, use Edit after adding it to set the value.</small> : <>
    <label>{developerList ? "Developer emails" : entry?.configured && masked ? "Replacement value" : "Value"}
      <input type={masked ? "password" : "text"} key={String(protectedValue)} name="value" required={!developerList} autoFocus={!!entry}
        onChange={() => setConfirmClear(false)}
        disabled={busy} autoComplete={masked ? "new-password" : "off"} spellCheck={false} autoCapitalize="none"
        defaultValue={masked || protectionChanged ? "" : entry?.value ?? ""}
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
    </>}
    {error && <div role="alert">{error}</div>}
    <div className="devsec-row">
      <button className="devfb-btn" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      <button className="devfb-btn devfb-primary" disabled={busy || !valid || duplicate} type="submit">
        {busy ? "Saving…" : removing || confirmClear ? "Confirm removal" : entry ? "Save variable" : "Add variable"}
      </button>
    </div>
  </form>;
}

function Rotation({ apiBase, token, data, onDone }: Pick<DevSecretsProps, "apiBase" | "token"> & {
  data: Settings;
  onDone: (message?: string, failed?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const rotation = data.rotation;
  if (!rotation) return null;
  const ready = rotation.status === "ready" && data.writable && rotation.token;

  async function rotate() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const result = await apiRequest<{ count: number }>(apiBase, path + "/rotate", {
        method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify({ token: ready }), cache: "no-store", redirect: "error",
      });
      if (!Number.isInteger(result.count) || result.count < 1) throw new Error();
      onDone("Master key rotated. Verified " + result.count + (result.count === 1 ? " setting." : " settings."));
    } catch (err) {
      onDone(isApiError(err) && err.status === 409
        ? "Rotation settings changed. Review the current status before trying again."
        : "Could not confirm rotation. Keep both keys and check the latest status before retrying.", true);
    }
  }

  return <section className="devsec-panel devsec-editor" aria-label="Master key rotation">
    <h2>Rotate Master Key</h2>
    <strong>{data.environment}</strong>
    {rotation.status === "complete" ? <p>Rotation complete. In one deployment, replace DEV_SECRETS_MASTER_KEY
      with the staged key and remove DEV_SECRETS_NEXT_KEY. Redeploy all instances and verify access
      before retiring the old key.</p>
      : rotation.status === "blocked" ? <p role="alert">Rotation blocked. Keep both keys and verify the server configuration.</p>
      : rotation.status === "empty" ? <p>No encrypted settings to rotate.</p>
      : <>
        <p>Keep DEV_SECRETS_MASTER_KEY in place. Back up both keys securely and set DEV_SECRETS_NEXT_KEY
          to a new Base64-encoded 32-byte key in Vercel or your server environment.</p>
        <p>Redeploy all instances with both keys before rotating. Never enter key values here.</p>
        {ready && <strong>Confirm that every instance has both keys. This will re-encrypt all stored protected settings
          in {data.environment} and verify each value.</strong>}
      </>}
    <div className="devsec-row">
      <button className="devfb-btn" disabled={busy} onClick={() => onDone()}>{ready ? "Cancel" : "Back"}</button>
      {ready && <button className="devfb-btn devfb-primary" disabled={busy} onClick={rotate}>
        {busy ? "Rotating…" : "Confirm rotation"}
      </button>}
    </div>
  </section>;
}

export function DevSecretsPage({ apiBase, token, onBack, onClose }: DevSecretsProps) {
  const [data, setData] = useState<Settings | null>(null);
  const [editing, setEditing] = useState<Entry | null | undefined>(undefined);
  const [rotating, setRotating] = useState(false);
  const [removing, setRemoving] = useState(false);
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

  const [noticeFailed, setNoticeFailed] = useState(false);

  function reload(notice = "", failed = false) {
    setNoticeFailed(failed);
    setRotating(false);
    setEditing(undefined);
    setRemoving(false);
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
        : rotating && data.master && data.rotation ? <Rotation apiBase={apiBase} token={token} data={data} onDone={reload} />
        : editing !== undefined ? <Editor apiBase={apiBase} token={token} key={editing?.name ?? "add"} entry={editing} data={data} removing={removing}
            onCancel={() => { setEditing(undefined); setRemoving(false); }} onDone={reload} />
        : <div className="devsec-grid">
          <section className="devsec-panel" aria-label="Runtime variables">
            <div className="devsec-row">
              <h2>Variables · {data.entries.length}</h2>
              {data.writable && <button className="devfb-btn devfb-primary" onClick={() => setEditing(null)}>+ Add</button>}
            </div>
            <small>Add a name to request a setting. Only master developers can set protected values or remove names.
              Refresh reads the latest settings.</small>
            {!data.writable && <p role="status">Read only. Check the server encryption key and environment setup to enable editing.</p>}
            {message && (noticeFailed
              ? <div role="alert">{message}</div>
              : <strong role="status">{message}</strong>)}
            {data.master && data.rotation && <>
              {data.rotation.status === "complete" && <small>Rotation complete. Promote the staged key before retiring the old key.</small>}
              <button className="devfb-btn" onClick={() => setRotating(true)}>Rotate Master Key</button>
            </>}
            <div className="devsec-row">
              <input type="search" aria-label="Search variables" placeholder="Search by name" value={query}
                onChange={e => setQuery(e.target.value)} />
              <button className="devfb-btn" onClick={() => reload()}>Refresh</button>
            </div>
            <ul>{visible.map(item => <li key={item.name} className="devsec-row">
              <div>
                <code>{item.name}</code>
                <small>{item.is_protected ? "Protected" : "Unprotected"}</small>
                <small>{sources[item.source]} · {!item.configured ? "Not configured" :
                  item.sensitive ? "••••••••" : item.name === "DEV_MODE_EMAILS" && !item.value ? "Empty list" : item.value}</small>
              </div>
              <div className="devsec-actions">
              {data.writable && item.editable ? <button className="devfb-btn" aria-label={"Edit " + item.name}
                onClick={() => setEditing(item)}>Edit</button> : <small>{item.editable ? "Read only" : "View only"}</small>}
              {data.writable && data.master && item.removable && <button className="devfb-btn"
                aria-label={"Remove " + item.name} onClick={() => { setRemoving(true); setEditing(item); }}>Remove</button>}
              </div>
            </li>)}</ul>
            {!visible.length && <p>{query ? "No matching variables." : "No variables yet."}</p>}
          </section>
          <section className="devsec-panel" aria-label="Recent changes">
            <h2>Recent changes</h2>
            {!data.history.length && <small>No changes yet.</small>}
            <ul>{data.history.map((event, index) => <li key={index}>
              <code>{event.name}</code>
              <small>{event.action === "import" ? "Imported" : event.action === "rotate" ? "Rotated" : event.action} · {event.actor}</small>
              <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
            </li>)}</ul>
          </section>
        </div>}
    </div>
  </Modal>;
}
