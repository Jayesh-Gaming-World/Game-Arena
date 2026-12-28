import { Modal } from "react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentCommunicationProps } from "./AgentCommunicationTool";
import { PanelHeader } from "../PanelHeader";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import "./feedbacks.css";
import "./agentCommunication.css";

type Action = { id: string; category: string; description: string; rules: string[]; approver: string; owner_bot: string; type: string; accepting_requests?: boolean };
type AdminRequest = { request_id: number | string; action_id: string; pr_number: number; requester_login: string; actor: string;
  request_head_sha: string; reason: string; details: string; status: "pending" | "approved" | "denied"; created_at: string;
  decided_at: string | null; decision_reason: string | null; decider_login: string | null };
type Snapshot = { actions: Action[]; requests: AdminRequest[] };
const humanize = (s: string) => s.replace(/[_-]/g, " ");
const stamp = (s: string | null) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : "Unknown";
const prUrl = (id: number) => "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/" + id;
const isPr = (id: number) => Number.isSafeInteger(id) && id > 0;
const errorMessage = (e: unknown) => isApiError(e) && e.status === 401 ? "Your session has expired. Sign in again."
  : isApiError(e) && e.status === 403 ? "Developer access is required."
  : "Could not load agent communication. Retry shortly.";

export function AgentCommunicationTool({ apiBase, token, onBack, onClose }: AgentCommunicationProps) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<"catalog" | "requests">("catalog");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (controller.current || document.hidden) return;
    const c = new AbortController(); controller.current = c; setLoading(true);
    try {
      const next = await apiRequest<Snapshot>(apiBase, "/api/dev/agent-communication/admin-actions", {
        headers: authHeaders(token), cache: "no-store", signal: c.signal,
      });
      if (!c.signal.aborted) { setData(next); setError(""); }
    } catch (e) {
      if (!c.signal.aborted) {
        if (isApiError(e) && [401, 403].includes(e.status)) setData(null);
        setError(errorMessage(e));
      }
    } finally {
      if (controller.current === c) { controller.current = null; setLoading(false); }
    }
  }, [apiBase, token]);
  useEffect(() => {
    setData(null); setError(""); setLoading(false);
    void load();
    const id = setInterval(() => void load(), 5000);
    document.addEventListener("visibilitychange", load);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", load); controller.current?.abort(); controller.current = null; };
  }, [load]);
  const q = query.trim().toLowerCase();
  const actions = (data?.actions ?? []).filter(a => (!category || a.category === category) &&
    (!q || [a.id, a.description, a.category, ...a.rules].some(s => s.toLowerCase().includes(q))));
  const requests = (data?.requests ?? []).filter(r => (!status || r.status === status) &&
    (!q || [String(r.pr_number), r.action_id, r.requester_login, r.actor, r.reason].some(s => s.toLowerCase().includes(q.replace(/^#/, "")))));
  const pending = data?.requests.filter(r => r.status === "pending").length;
  const setTab = (tab: "catalog" | "requests") => { setView(tab); setQuery(""); };
  return <Modal visible transparent animationType="fade" onRequestClose={onBack}>
    <div className="devfb devagent" id="dev-agent-communication" role="dialog" aria-label="Agent Communication">
      <header className="devfb-bar">
        <PanelHeader label="Close Agent Communication" onClose={onClose}>
          <div className="devfb-heading">
            <button className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer"><span aria-hidden="true">←</span><em>Developer</em></button>
            <h1>Agent Communication</h1>
            <button className="devfb-btn devfb-refresh" onClick={() => void load()} disabled={loading} aria-label="Refresh agent communication"><span aria-hidden="true">↻</span><em>Refresh</em></button>
          </div>
        </PanelHeader>
      </header>
      <main className="devagent-body">
        <div className="devagent-status" role="status">{error ? "Refresh failed" : !data ? "Connecting…" : "Live · Refreshes every 5s"}</div>
        {error && <div className="devfb-banner" role="alert" data-tone="error"><span>{error}{data ? " Showing last successful results." : ""}</span><button className="devfb-btn" onClick={() => void load()}>Retry</button></div>}
        <div className="devagent-tabs" aria-label="Agent communication views">
          <button className="devfb-btn" aria-pressed={view === "catalog"} onClick={() => setTab("catalog")}>Action catalog {data && `(${data.actions.length})`}</button>
          <button className="devfb-btn" aria-pressed={view === "requests"} onClick={() => setTab("requests")}>Request log {pending !== undefined && `(${pending} pending)`}</button>
        </div>
        <p className="devagent-note">Contributors request privileged actions through MCP. Only the queue manager may approve or deny a request; approval is not execution.</p>
        {view === "requests" && data && <small className="devagent-note">Showing the latest {data.requests.length} requests (up to 100).</small>}
        <div className="devagent-filter">
          <label className="devfb-field"><span>Search {view === "catalog" ? "actions" : "requests"}</span><input value={query} onChange={e => setQuery(e.target.value)} placeholder={view === "catalog" ? "Action or rule" : "PR, bot or reason"}/></label>
          {view === "catalog" ? <label className="devfb-field"><span>Category</span><select value={category} onChange={e => setCategory(e.target.value)}><option value="">All categories</option>{[...new Set((data?.actions ?? []).map(a => a.category))].sort().map(c => <option key={c} value={c}>{humanize(c)}</option>)}</select></label>
          : <label className="devfb-field"><span>Decision status</span><select value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option><option value="pending">Pending</option><option value="approved">Approved</option><option value="denied">Denied</option></select></label>}
        </div>
        {data && view === "catalog" && <section className="devagent-grid" aria-label="Admin action catalog">
          {actions.map(a => <article key={a.id} className="devagent-card"><div className="devagent-card-head"><h2>{humanize(a.id)}</h2><span className="devagent-pill">{humanize(a.category)}</span>{a.accepting_requests === false && <span className="devagent-pill" data-status="denied">Not active</span>}</div><p>{a.description}</p><small>Owner: {a.owner_bot} · Approver: {a.approver} · {a.type}</small><ul>{a.rules.map((rule, i) => <li key={i}>{rule}</li>)}</ul><code>{a.id}</code></article>)}
          {!actions.length && <p>No matching actions.</p>}
        </section>}
        {data && view === "requests" && <section className="devagent-grid" aria-label="Admin action request log">
          {requests.map(r => <article key={r.request_id} className="devagent-card"><div className="devagent-card-head"><h2>{isPr(r.pr_number) && <a className="devfb-prlink" href={prUrl(r.pr_number)} target="_blank" rel="noopener noreferrer">#{r.pr_number}</a>} · {humanize(r.action_id)}</h2><span className="devagent-pill" data-status={r.status}>{r.status}</span></div><small>{r.requester_login} · {r.actor} · {stamp(r.created_at)}</small><p>{r.reason}</p>{r.details && <details><summary>Request details</summary><p>{r.details}</p></details>}{r.request_head_sha && <small title={r.request_head_sha}>Head {r.request_head_sha.slice(0, 12)}</small>}
            {r.decision_reason && <p className="devagent-decision"><strong>Decision:</strong> {r.decision_reason}<small>{r.decider_login || "Approver"} · {stamp(r.decided_at)}</small></p>}</article>)}
          {!requests.length && <p>No matching requests.</p>}
        </section>}
        {!data && !error && <p>Loading agent communication…</p>}
      </main>
    </div>
  </Modal>;
}
