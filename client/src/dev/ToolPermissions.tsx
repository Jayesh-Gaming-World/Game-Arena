import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import { formatAgentTime } from "./agentCollaborationModel";

const endpoint = "/api/dev/agent-management/tool-policy";
const roles = ["contributor", "maintainer"] as const;
const modes = { disabled: "Disabled", read: "Read", ask: "Ask", auto: "Auto" };
const labels: Record<string, string> = {
  github: "GitHub", files: "Files", terminal: "Terminal", docker: "Docker", browser: "Browser", arena: "Game Arena",
};
type Role = typeof roles[number];
type Mode = keyof typeof modes;
type Draft = { revision: number; policies: Record<Role, Record<string, Mode>> };
type Policy = Draft & {
  role: Role;
  can_edit: boolean;
  groups: Record<string, string[]>;
  history: { actor: string; at: string; revision: number; changes: string[] }[];
};

export function ToolPermissions({ apiBase, token }: { apiBase: string; token: string }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<Policy | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const pending = useRef<AbortController | null>(null);

  const request = useCallback(async (change?: Draft) => {
    // A refresh must never interrupt a save. A save supersedes an in-flight poll.
    if (pending.current && !change) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    if (change) setSaving(true);
    try {
      const policy = await apiRequest<Policy>(apiBase, endpoint, {
        method: change ? "PUT" : "GET", cache: "no-store", signal: controller.signal,
        headers: { ...authHeaders(token), ...(change && { "Content-Type": "application/json" }) },
        body: change ? JSON.stringify(change) : undefined,
      });
      if (controller.signal.aborted) return;
      setCurrent(policy);
      if (change || !policy.can_edit) setDraft(null);
      setError("");
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isApiError(cause) && (cause.status === 401 || cause.status === 403)) {
        setCurrent(null);
        setDraft(null);
        setError("Your session no longer has access to tool permissions.");
      } else if (isApiError(cause) && cause.status === 409) {
        setError("Another maintainer changed these permissions. Refresh to see the latest revision.");
      } else {
        setError(change ? "Could not save permissions. Refresh before retrying." : "Cannot verify tool permissions. Try refreshing.");
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSaving(false);
      }
    }
  }, [apiBase, token]);

  useEffect(() => {
    if (!open) return;
    void request();
    const refresh = () => { if (!document.hidden) void request(); };
    const id = window.setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [open, request]);
  useEffect(() => () => pending.current?.abort(), []);

  const stale = draft && current && draft.revision !== current.revision;
  const locked = !current?.can_edit || saving || Boolean(error || stale);
  const rules = draft?.policies ?? current?.policies;
  const search = query.trim().toLowerCase();

  function controls(group: string, tool?: string) {
    if (!current || !rules) return null;
    const key = tool ? group + "." + tool : group;
    return roles.map(role => {
      const inherited = tool && rules[role][group];
      const value = rules[role][key] ?? "";
      return <label key={role}>
        <span>{role}</span>
        <select disabled={locked} value={value} aria-label={role + " permission for " + (tool || labels[group] || group)}
          data-active={Boolean(value)} onChange={event => {
            const next = { ...rules[role] };
            if (event.target.value) next[key] = event.target.value as Mode;
            else delete next[key];
            const policies = { ...rules, [role]: next };
            const changed = roles.some(r => Object.keys({ ...current.policies[r], ...policies[r] })
              .some(k => current.policies[r][k] !== policies[r][k]));
            setDraft(changed ? { policies, revision: current.revision } : null);
          }}>
          <option value="">{inherited ? "Inherit · " + modes[inherited] : "Inherit"}</option>
          {Object.entries(modes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
        </select>
      </label>;
    });
  }

  const groups = Object.entries(current?.groups ?? {}).map(([id, tools]) => {
    const name = labels[id] ?? id;
    const visible = name.toLowerCase().includes(search) ? tools : tools.filter(t => t.toLowerCase().includes(search));
    return { id, name, visible };
  }).filter(g => g.visible.length);
  return <section className="devam-card devam-tools" aria-labelledby="devam-tool-heading">
    <h2 id="devam-tool-heading">
      <button type="button" className="devam-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        Tool permissions
        {draft && <span className="devam-badge" data-tone="paused">Unsaved changes</span>}
      </button>
    </h2>
    {open && <>
      <div className="devam-tool-bar">
        {current && <>
          <span className="devam-badge" data-tone={current.can_edit ? "active" : "inactive"}>
            {current.can_edit ? "Maintainer" : "🔒 Read only"} · Revision {current.revision}
          </span>
          <input type="search" placeholder="Find a group or tool" aria-label="Find a group or tool"
            value={query} onChange={event => setQuery(event.target.value)} />
        </>}
        <div className="devam-actions">
          <button className="devfb-btn" type="button" disabled={saving} onClick={() => void request()}>Refresh permissions</button>
          {current?.can_edit && <>
            <button className="devfb-btn" type="button" disabled={!draft || saving} onClick={() => setDraft(null)}>Reset</button>
            <button className="devfb-btn devfb-primary" type="button" disabled={!draft || locked}
              onClick={() => draft && void request(draft)}>{saving ? "Saving…" : "Save permissions"}</button>
          </>}
        </div>
      </div>
      {error && <p role="alert" className="devam-warning">{error}</p>}
      {stale && <p role="alert" className="devam-warning">Permissions changed elsewhere. Your edits are still visible. Reset to load revision {current.revision} before editing again.</p>}
      {!current && !error && <p role="status">Loading permissions…</p>}
      {current && <>
        <p className="devam-muted">Expand a group to set exceptions. Inherit uses its group setting or the existing gateway rules. Contributors can only restrict access further. Mandatory approvals always apply.</p>
        <div className="devam-tool-list">
          <div className="devam-tool-grid devam-tool-titles" aria-hidden="true"><span>Tool group</span><span>Contributor</span><span>Maintainer</span></div>
          {groups.map(({ id, name, visible }) => {
            const show = Boolean(search || expanded[id]);
            return <div className="devam-tool-group" key={id}>
              <div className="devam-tool-grid">
                <button className="devam-disclosure" type="button" aria-expanded={show} disabled={Boolean(search)}
                  onClick={() => setExpanded(prev => ({ ...prev, [id]: !prev[id] }))}>
                  {name} <span className="devam-muted">({visible.length})</span>
                </button>
                {controls(id)}
              </div>
              {show && visible.map(tool => <div className="devam-tool-grid devam-tool-item" key={tool}>
                <code>{tool}</code>{controls(id, tool)}
              </div>)}
            </div>;
          })}
          {!groups.length && <p className="devam-empty">No matching tools</p>}
        </div>
        <details className="devam-tool-history">
          <summary>Permission history ({current.history.length})</summary>
          {current.history.length ? <ol className="devam-audit">{current.history.map(event =>
            <li key={event.revision}>
              <div><strong>{event.actor} · Revision {event.revision}</strong><time dateTime={event.at}>{formatAgentTime(event.at)}</time></div>
              {event.changes.map(change => <span key={change}>{change}</span>)}
            </li>)}</ol> : <p className="devam-muted">No changes yet.</p>}
        </details>
      </>}
    </>}
  </section>;
}
