import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "react-native";
import { isApiError } from "../api";
import type { AgentManagementPageProps } from "./AgentManagementPage";
import { AVAILABILITY_LABELS, CAPABILITY_LABELS, ENVIRONMENT_LABELS, agentDetectedCapabilities, formatAgentAge, formatAgentTime } from "./agentCollaborationModel";
import { getAgentManagement, saveAgentSettings, saveCiSettings } from "./agentManagementApi";
import {
  CI_MAX, CONCURRENCY_MAX, ROLE_NAMES, ROLE_LABELS, agentChanged, agentDraft, buildAgentSettings, buildCiSettings,
  ciChanged, ciDraft, parseLimit, roleAssignable, toggleRole, type AgentDraft, type AgentManagementSnapshot,
  type AgentRole, type CiDraft, type CiSettings, type ManagedAgent, type ReviewHistory,
} from "./agentManagementModel";
import "./feedbacks.css";
import "./agentManagement.css";

type Banner = { tone: "ok" | "error"; text: string };

function message(error: unknown) {
  if (!isApiError(error)) return "Could not contact Agent Management. Try refreshing.";
  if (error.status === 401 || error.status === 403) return "Your session no longer has access to Agent Management.";
  if (error.status === 409) return "Settings changed on the server. Refresh, then reset the affected draft before retrying.";
  return error.detail || `Request failed (${error.status}).`;
}

function RoleOptions({ agent, draft, disabled, onChange, roleNames }: {
  agent: ManagedAgent; draft: AgentDraft; disabled: boolean; onChange: (draft: AgentDraft) => void; roleNames: AgentRole[];
}) {
  return (
    <fieldset className="devam-role-group" disabled={disabled}>
      <legend>Assigned roles</legend>
      <div className="devam-role-grid">
        {ROLE_NAMES.filter(role => roleNames.includes(role)).map(role => {
          const checked = draft.roles.includes(role);
          const allowed = roleAssignable(agent, role);
          return <label key={role} className="devam-role" data-assigned={checked}>
            <input type="checkbox" checked={checked} disabled={!checked && !allowed}
              onChange={event => onChange(toggleRole(draft, agent, role, event.target.checked))} />
            <span>{ROLE_LABELS[role]}</span>
            {!allowed && <small>{checked ? "Not qualified" : "Unavailable"}</small>}
          </label>;
        })}
      </div>
    </fieldset>
  );
}

function CiForm({ ci, draft, disabled, onChange, onReset, onSave }: {
  ci: CiSettings; draft: CiDraft; disabled: boolean; onChange: (draft: CiDraft) => void; onReset: () => void; onSave: () => void;
}) {
  const stale = draft.revision !== ci.revision;
  const invalid = parseLimit(draft.maxRunning, CI_MAX) === null;
  const changed = ciChanged(draft, ci);
  return <form className="devam-ci devam-card" aria-label="CI coordinator policy" onSubmit={event => { event.preventDefault(); onSave(); }}>
    <div className="devam-card-head">
      <h2>CI coordinator policy</h2>
      <span className="devam-badge" data-tone={ci.paused ? "paused" : "active"}>{ci.paused ? "Pause requested" : "Pause off"}</span>
    </div>
    <div className="devam-ci-controls">
      <label className="devam-switch"><input type="checkbox" checked={draft.paused} disabled={disabled}
        onChange={event => onChange({ ...draft, paused: event.target.checked })} /><span>Request pause of normal CI admissions</span></label>
      <label className="devam-field"><span>Max running PRs</span><input type="number" inputMode="numeric" min="1" max={CI_MAX} step="1"
        value={draft.maxRunning} required aria-invalid={invalid} disabled={disabled} onChange={event => onChange({ ...draft, maxRunning: event.target.value })} /></label>
      <label className="devam-field"><span>Review verdict policy</span><select value={draft.reviewPolicy} disabled={disabled}
        onChange={event => onChange({ ...draft, reviewPolicy: event.target.value as CiDraft["reviewPolicy"] })}>
        <option value="shadow_only">App-only / shadow (default)</option>
        <option value="distributed_enforced">Distributed review enforcement</option>
      </select></label>
      <div className="devam-actions">
        <button className="devfb-btn" type="button" disabled={disabled || (!changed && !stale)} onClick={onReset}>Reset</button>
        <button className="devfb-btn devfb-primary" type="submit" disabled={disabled || stale || invalid || !changed}>Save CI settings</button>
      </div>
    </div>
    {stale && <p className="devam-warning" role="status">The server configuration changed. Reset this draft before editing.</p>}
    {invalid && <p className="devam-warning" role="status">Enter a whole number from 1 to {CI_MAX}.</p>}
    <p className="devam-muted">Default is App-only / shadow. Enabling distributed review enforcement requires fresh exact-head enforced verdicts and CI merge reservation; historical shadow verdicts never authorize merges, and switching back to shadow rolls back immediately. Main-branch holds and repository merge rules still apply.</p>
  </form>;
}

function AgentCard({ agent, draft, serverTime, disabled, onChange, onReset, onSave, roleNames }: {
  agent: ManagedAgent; draft: AgentDraft; serverTime: string; disabled: boolean; onChange: (draft: AgentDraft) => void;
  onReset: () => void; onSave: () => void; roleNames: AgentRole[];
}) {
  const stale = draft.revision !== agent.config_revision;
  const invalid = parseLimit(draft.concurrency, CONCURRENCY_MAX) === null;
  const changed = agentChanged(draft, agent);
  const detected = agentDetectedCapabilities(agent);
  const effective = ROLE_NAMES.filter(role => agent.enabled && agent.effective_roles.includes(role) && roleAssignable(agent, role));
  function submit(event: FormEvent) { event.preventDefault(); onSave(); }
  return <form className="devam-card devam-agent" data-agent-id={agent.agent_id} aria-labelledby={`devam-agent-${agent.agent_id}`} onSubmit={submit}>
    <div className="devam-card-head">
      <div className="devam-ident">
        <h3 id={`devam-agent-${agent.agent_id}`}>{agent.login} ({agent.actor})</h3>
        <span className="devam-muted">{ENVIRONMENT_LABELS[agent.environment]} · {!agent.approved ? "Access revoked" : agent.maintainer ? "Maintainer" : "Contributor"}</span>
      </div>
      <span className="devam-badge" data-tone={agent.availability}>{AVAILABILITY_LABELS[agent.availability]}</span>
    </div>
    <dl className="devam-agent-meta">
      <div><dt>Detected capabilities</dt><dd>{detected.length ? detected.map(capability => <span className="devam-chip" key={capability}>{CAPABILITY_LABELS[capability]}</span>) : "None"}</dd></div>
      <div><dt>Effective roles</dt><dd>{effective.length ? effective.map(role => <span className="devam-chip" key={role}>{ROLE_LABELS[role]}</span>) : "None"}</dd></div>
      <div><dt>Last active</dt><dd><time dateTime={agent.last_active_at} title={formatAgentTime(agent.last_active_at)}>{formatAgentAge(agent.last_active_at, serverTime)}</time></dd></div>
    </dl>
    <div className="devam-agent-settings">
      <label className="devam-switch"><input type="checkbox" checked={draft.enabled} disabled={disabled} onChange={event => onChange({ ...draft, enabled: event.target.checked })} />
        <span>Enabled</span></label>
      <label className="devam-field"><span>Concurrency limit</span><input type="number" inputMode="numeric" min="1" max={CONCURRENCY_MAX} step="1"
        value={draft.concurrency} required aria-invalid={invalid} disabled={disabled} onChange={event => onChange({ ...draft, concurrency: event.target.value })} /></label>
    </div>
    <RoleOptions agent={agent} draft={draft} disabled={disabled} onChange={onChange} roleNames={roleNames} />
    {stale && <p className="devam-warning" role="status">The server configuration changed. Reset this draft before editing.</p>}
    {invalid && <p className="devam-warning" role="status">Enter a whole number from 1 to {CONCURRENCY_MAX}.</p>}
    <div className="devam-actions">
      <button type="button" className="devfb-btn" disabled={disabled || (!changed && !stale)} onClick={onReset}>Reset</button>
      <button type="submit" className="devfb-btn devfb-primary" disabled={disabled || !changed || buildAgentSettings(draft, agent) === null}>Save agent</button>
    </div>
  </form>;
}

function ReviewHistoryPanel({ history }: { history: ReviewHistory }) {
  return <section className="devam-section" aria-labelledby="devam-reviews-heading">
    <div className="devam-section-head"><h2 id="devam-reviews-heading">Distributed review history</h2><span className="devam-badge" data-tone={history.mode === "distributed_enforced" ? "active" : "paused"}>{history.mode === "distributed_enforced" ? "Distributed enforced" : "Shadow only"}</span></div>
    <p className="devam-muted devam-review-note">Recorded MCP reviews are historical observations for their exact commit, not current merge approvals.</p>
    {history.reviews.length ? <div className="devam-review-list">{history.reviews.map(review => (
      <article className="devam-card devam-review" key={`${review.pr_number}:${review.head_sha}:${review.generation}`} data-review-pr={review.pr_number}>
        <div className="devam-card-head"><a href={`https://github.com/Jayesh-Gaming-World/Game-Arena/pull/${review.pr_number}`} target="_blank" rel="noopener noreferrer">PR #{review.pr_number}</a>
          <span className="devam-badge" data-tone={review.verdict === "approved" ? "available" : review.verdict === "changes_requested" || review.state === "claimed" ? "busy" : "inactive"}>
            {review.state === "dismissed" ? "Dismissed" : review.verdict === "approved" ? (review.policy_mode === "distributed_enforced" ? "Approved (enforced)" : "Approved (shadow)") : review.verdict === "changes_requested" ? (review.policy_mode === "distributed_enforced" ? "Changes requested (enforced)" : "Changes requested (shadow)") : { claimed: "Claimed", verdict_submitted: "Verdict submitted", released: "Released", lease_expired: "Lease expired" }[review.state]}
          </span></div>
        <dl className="devam-agent-meta">
          <div><dt>Reviewed head</dt><dd><code title={review.head_sha}>{review.head_sha.slice(0, 12)}</code></dd></div>
          <div><dt>Reviewer</dt><dd>{review.reviewer_login} ({review.reviewer_actor}) · {ENVIRONMENT_LABELS[review.reviewer_environment]}</dd></div>
          <div><dt>Observed at</dt><dd><time dateTime={review.observed_at}>{formatAgentTime(review.observed_at)}</time></dd></div>
          <div><dt>Claim generation</dt><dd>{review.generation}</dd></div>
        </dl>
        {review.findings && <details><summary>Review findings</summary><p className="devam-findings">{review.findings}</p></details>}
      </article>
    ))}</div> : <p className="devam-empty">No distributed reviews recorded yet.</p>}
  </section>;
}

export function AgentManagementPage({ apiBase, token, onBack, onClose }: AgentManagementPageProps) {
  const [snapshot, setSnapshot] = useState<AgentManagementSnapshot | null>(null);
  const [drafts, setDrafts] = useState<Record<number, AgentDraft>>({});
  const [globalDraft, setGlobalDraft] = useState<CiDraft | null>(null);
  const [working, setWorking] = useState(true);
  const [banner, setBanner] = useState<Banner | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const handleError = (error: unknown) => {
    if (isApiError(error) && (error.status === 401 || error.status === 403)) {
      setSnapshot(null);
      setDrafts({});
      setGlobalDraft(null);
    }
    setBanner({ tone: "error", text: message(error) });
  };
  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setWorking(true);
    setBanner(null);
    try {
      const result = await getAgentManagement(apiBase, token, controller.signal);
      if (!controller.signal.aborted) setSnapshot(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        // A failed refresh cannot leave private data visible or writable.
        setSnapshot(null);
        if (isApiError(error) && (error.status === 401 || error.status === 403)) { setDrafts({}); setGlobalDraft(null); }
        setBanner({ tone: "error", text: message(error) });
      }
    } finally {
      if (!controller.signal.aborted) { controllerRef.current = null; setWorking(false); }
    }
  }, [apiBase, token]);

  useEffect(() => {
    setSnapshot(null);
    setDrafts({});
    setGlobalDraft(null);
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);
  useEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function resetAgent(agentId: number) {
    setDrafts(old => { const next = { ...old }; delete next[agentId]; return next; });
  }
  async function saveAgent(agent: ManagedAgent) {
    if (!snapshot?.can_edit || controllerRef.current) return;
    const settings = buildAgentSettings(drafts[agent.agent_id] ?? agentDraft(agent), agent);
    if (settings === null || !agentChanged(drafts[agent.agent_id] ?? agentDraft(agent), agent)) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setWorking(true);
    setBanner(null);
    try {
      const result = await saveAgentSettings(apiBase, token, agent.agent_id, settings, controller.signal);
      if (!controller.signal.aborted) {
        setSnapshot(result);
        resetAgent(agent.agent_id);
        setBanner({ tone: "ok", text: `Saved ${agent.login} (${agent.actor}).` });
      }
    } catch (error) { if (!controller.signal.aborted) handleError(error); }
    finally { if (!controller.signal.aborted) { controllerRef.current = null; setWorking(false); } }
  }
  async function saveCi() {
    if (!snapshot?.can_edit || controllerRef.current) return;
    const draft = globalDraft ?? ciDraft(snapshot.ci);
    const settings = buildCiSettings(draft, snapshot.ci);
    if (settings === null || !ciChanged(draft, snapshot.ci)) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setWorking(true);
    setBanner(null);
    try {
      const result = await saveCiSettings(apiBase, token, settings, controller.signal);
      if (!controller.signal.aborted) {
        setSnapshot(result);
        setGlobalDraft(null);
        setBanner({ tone: "ok", text: "CI settings saved." });
      }
    } catch (error) { if (!controller.signal.aborted) handleError(error); }
    finally { if (!controller.signal.aborted) { controllerRef.current = null; setWorking(false); } }
  }

  return <Modal visible transparent animationType="none" onRequestClose={onClose}>
    <div className="devfb devam" id="dev-agent-management" role="dialog" aria-modal="true" aria-label="Developer Agent Management" aria-busy={working}>
      <header className="devam-header">
        <button type="button" className="devfb-btn" aria-label="Back to Developer tools" onClick={onBack}>← Developer</button>
        <h1>Agent Management</h1>
        <div className="devam-header-actions">
          <button type="button" className="devfb-btn" disabled={working} onClick={() => void load()}>{working ? "Working…" : "Refresh"}</button>
          <button ref={closeRef} type="button" className="devfb-btn" aria-label="Close agent management" onClick={onClose}>✕</button>
        </div>
      </header>
      {banner && <div className="devfb-banner" data-tone={banner.tone} role={banner.tone === "error" ? "alert" : "status"}><span>{banner.text}</span></div>}
      {working && !snapshot && <p className="devam-empty" role="status">Loading agent settings…</p>}
      {snapshot && <>
        <div className="devam-policy">
          <p>Assigned roles govern eligible agent work, not repository access or GitHub App identity. {snapshot.ci.review_policy === "distributed_enforced" ? "Distributed review verdicts require an exact-head CI merge reservation. Protected-file approvals remain required." : "Official GitHub App review and protected-file approvals remain required."}</p>
          <span className="devam-muted">As of <time dateTime={snapshot.server_time}>{formatAgentTime(snapshot.server_time)}</time></span>
        </div>
        {!snapshot.can_edit && <p className="devam-warning" role="status">Read-only: your account cannot configure agent policy.</p>}
        <CiForm ci={snapshot.ci} draft={globalDraft ?? ciDraft(snapshot.ci)} disabled={working || !snapshot.can_edit}
          onChange={setGlobalDraft} onReset={() => setGlobalDraft(null)} onSave={() => void saveCi()} />
        <section className="devam-section" aria-labelledby="devam-agents-heading">
          <div className="devam-section-head"><h2 id="devam-agents-heading">Registered agents</h2><span className="devam-muted">{snapshot.agents.length} total</span></div>
          <p className="devam-muted">Build &amp; Test and Fix each require repository access, workspace write access and Docker.</p>
          <div className="devam-agent-grid">{snapshot.agents.map(agent => <AgentCard key={agent.agent_id} agent={agent}
            draft={drafts[agent.agent_id] ?? agentDraft(agent)} serverTime={snapshot.server_time} disabled={working || !snapshot.can_edit || !agent.approved}
            roleNames={snapshot.roles} onChange={draft => setDrafts(previous => ({ ...previous, [agent.agent_id]: draft }))}
            onReset={() => resetAgent(agent.agent_id)} onSave={() => void saveAgent(agent)} />)}</div>
          {snapshot.agents.length === 0 && <p className="devam-empty">No agents have registered yet.</p>}
        </section>
        {snapshot.review_history && <ReviewHistoryPanel history={snapshot.review_history} />}
        <section className="devam-section" aria-labelledby="devam-audit-heading">
          <h2 id="devam-audit-heading">Policy history</h2>
          {snapshot.audit.length ? <ol className="devam-audit">{snapshot.audit.map(event => <li key={event.event_id}>
            <div><strong>{event.event === "ci_configured" ? "CI policy changed" : `Agent #${event.agent_id} configured`}</strong>
              <span className="devam-muted">User {event.actor_user_id} · <time dateTime={event.created_at}>{formatAgentTime(event.created_at)}</time></span></div>
            <details><summary>Changes</summary><dl className="devam-audit-detail">
              {Object.entries(event.new).filter(([key]) => key !== "revision").filter(([key, value]) => JSON.stringify(event.old?.[key]) !== JSON.stringify(value)).map(([key, value]) =>
                <div key={key}><dt>{key.replaceAll("_", " ")}</dt><dd>{JSON.stringify(event.old?.[key] ?? null)} → {JSON.stringify(value)}</dd></div>)}
            </dl></details>
          </li>)}</ol> : <p className="devam-empty">No policy changes yet.</p>}
        </section>
      </>}
    </div>
  </Modal>;
}
