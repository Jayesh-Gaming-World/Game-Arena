import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-native";
import { getAgentCollaboration } from "./agentCollaborationApi";
import {
  AVAILABILITY_LABELS, CAPABILITY_LABELS, ENVIRONMENT_LABELS, PREFLIGHT_CHECKS,
  REQUEST_CAPABILITY_LABELS, REQUEST_FILTERS, REQUEST_STATUS_LABELS, RESULT_LABELS,
  agentCapabilityMatrix, agentEffectiveCapabilities, agentLabel,
  formatAgentAge, formatAgentTime, hasExpiredLease, matchesRequestFilter, requestBlockedReason,
  type AgentCollaborationSnapshot, type AgentWorkRequest, type RegisteredAgent, type RequestFilter,
} from "./agentCollaborationModel";
import "./feedbacks.css";
import "./agentCollaboration.css";

interface AgentCollaborationPageProps {
  apiBase: string;
  token: string;
  onBack: () => void;
  onOpenManagement?: () => void;
  onClose: () => void;
}

const PR_ROOT = "https://github.com/Jayesh-Gaming-World/Game-Arena/pull/";
const TABS = [["requests", "Work Requests"], ["agents", "Agent Registry"]] as const;
type View = typeof TABS[number][0];

function WorkCard({ work, agents, serverTime }: {
  work: AgentWorkRequest;
  agents: ReadonlyMap<number, RegisteredAgent>;
  serverTime: string;
}) {
  const label = (id: number) => agentLabel(agents.get(id), id);
  const expired = hasExpiredLease(work, serverTime);
  const blockedReason = requestBlockedReason(work);
  return (
    <article className="devac-work-card" data-work-request={work.request_id}>
      <div className="devac-card-head">
        <h3>{work.title}</h3>
        <span className="devac-pill" data-tone={expired ? "warning" : work.status}>{expired ? "Pending · Lease expired" : REQUEST_STATUS_LABELS[work.status]}</span>
      </div>
      <div className="devac-chips">
        <span className="devac-kind">{REQUEST_CAPABILITY_LABELS[work.capability]}</span>
        {blockedReason && <span className="devac-pill" data-tone="blocked">Blocked</span>}
        {work.feedback_id !== null && <span className="devac-kind">Feedback #{work.feedback_id}</span>}
        {work.pr_number !== null && <a className="devac-pr-link" href={`${PR_ROOT}${work.pr_number}`} target="_blank" rel="noopener noreferrer">PR #{work.pr_number} ↗</a>}
        {work.head_sha && <code className="devac-kind" title={work.head_sha}>Head {work.head_sha.slice(0, 7)}</code>}
        {work.outcome && <span className="devac-pill" data-tone={work.outcome}>{RESULT_LABELS[work.outcome]}</span>}
      </div>
      <dl className="devac-request-meta">
        <div><dt>Requester</dt><dd>{label(work.requester_agent_id)}</dd></div>
        <div><dt>Target</dt><dd>{work.target_agent_id === null ? `Any qualified ${REQUEST_CAPABILITY_LABELS[work.capability]} agent` : label(work.target_agent_id)}</dd></div>
        {blockedReason && <div className="devac-blocked-row" data-blocked-reason><dt>Blocked</dt><dd>{blockedReason}</dd></div>}
        {!expired && work.executor_agent_id !== null && <div><dt>Executor</dt><dd>{label(work.executor_agent_id)}</dd></div>}
        {(work.status === "in_progress" || expired) && <div><dt>Claim</dt><dd>{expired ? `Previous generation ${work.generation} expired — reconcile before retrying` : work.lease_expires_at ? `Generation ${work.generation} · expires ${formatAgentTime(work.lease_expires_at)}` : `Generation ${work.generation}`}</dd></div>}
      </dl>
      <details className="devac-details">
        <summary>Request details{work.result !== null ? " and result" : ""}</summary>
        <div className="devac-detail-body">
          <h4>Instructions</h4>
          <p>{work.instructions}</p>
          {!expired && work.progress !== null && <><h4>Progress</h4><p>{work.progress}</p></>}
          {work.result !== null && <><h4>Result</h4><p>{work.result}</p></>}
        </div>
      </details>
      <div className="devac-card-foot">
        <span title={formatAgentTime(work.created_at)}>Requested {formatAgentAge(work.created_at, serverTime).toLowerCase()}</span>
        <span title={formatAgentTime(work.updated_at)}>Updated {formatAgentAge(work.updated_at, serverTime).toLowerCase()}</span>
      </div>
    </article>
  );
}

function RegistryCard({ agent, serverTime }: { agent: RegisteredAgent; serverTime: string }) {
  const effective = agentEffectiveCapabilities(agent);
  const matrix = agentCapabilityMatrix(agent);
  const disabled = agent.enabled === false;
  const revoked = agent.approved === false;
  return (
    <article className="devac-agent-card" data-agent-id={agent.agent_id}>
      <div className="devac-card-head">
        <div className="devac-agent-ident">
          <span className="devac-agent-icon" aria-hidden="true">✦</span>
          <div><h3>{agent.login}({agent.actor})</h3><span className="devac-muted">{ENVIRONMENT_LABELS[agent.environment]}</span></div>
        </div>
        <span className="devac-pill" data-tone={agent.availability}>{AVAILABILITY_LABELS[agent.availability]}</span>
      </div>
      <div className="devac-chips" aria-label="Effective capabilities">
        {revoked && <span className="devac-pill" data-tone="failed">Revoked</span>}
        {!revoked && disabled && <span className="devac-pill" data-tone="warning">Disabled</span>}
        {effective.length === 0 ? <span className="devac-muted">No effective capabilities</span> : effective.map(cap => (
          <span className="devac-pill" data-tone="available" key={cap}>{CAPABILITY_LABELS[cap]}</span>
        ))}
      </div>
      <div className="devac-perm-matrix" aria-label="Effective capability permissions">
        <div className="devac-perm-row devac-perm-head">
          <span>Capability</span><span>Detected</span><span>Allowed</span><span>Effective</span>
        </div>
        {matrix.map(row => (
          <div className="devac-perm-row" key={row.capability} data-capability-row={row.capability}>
            <span className="devac-perm-name">{row.label}</span>
            <span className="devac-check" data-pass={row.detected}>{row.detected ? "✓ Passed" : "× Failed"}</span>
            <span className="devac-perm-state" data-allowed={row.allowed}>{row.allowedLabel}</span>
            <span className="devac-perm-state" data-effective={row.effective}>{row.effective ? "Active" : "Blocked"}</span>
          </div>
        ))}
      </div>
      <ul className="devac-preflight" aria-label="Preflight checks">
        {PREFLIGHT_CHECKS.map(([key, text]) => (
          <li key={key} data-check={key}><span>{text}</span><span className="devac-check" data-pass={agent[key]}>{agent[key] ? "✓ Passed" : "× Failed"}</span></li>
        ))}
      </ul>
      <div className="devac-card-foot"><span>Last active: <time dateTime={agent.last_active_at} title={formatAgentTime(agent.last_active_at)}>{formatAgentAge(agent.last_active_at, serverTime)}</time></span></div>
    </article>
  );
}

export function AgentCollaborationPage({ apiBase, token, onBack, onOpenManagement, onClose }: AgentCollaborationPageProps) {
  const [view, setView] = useState<View>("requests");
  const [filter, setFilter] = useState<RequestFilter>("all");
  const [snapshot, setSnapshot] = useState<AgentCollaborationSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const tabsRef = useRef<Record<View, HTMLButtonElement | null>>({ requests: null, agents: null });
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await getAgentCollaboration(apiBase, token, controller.signal);
      if (!controller.signal.aborted) setSnapshot(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        // Do not continue displaying private data after failed authorization or a bad response.
        setSnapshot(null);
        setError(err instanceof Error ? err.message : "Could not load Agent Collaboration.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [apiBase, token]);

  useEffect(() => {
    setSnapshot(null);
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  useEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const byId = useMemo(() => new Map((snapshot?.agents ?? []).map(agent => [agent.agent_id, agent])), [snapshot]);
  const requests = snapshot?.requests ?? [];
  const filteredRequests = requests.filter(work => matchesRequestFilter(work, filter));
  const registeredAgents = snapshot?.agents ?? [];
  const activeCount = registeredAgents.filter(agent => agent.availability !== "inactive").length;
  const canOpenManagement = Boolean(snapshot?.can_manage_agents && onOpenManagement);

  return (
    <Modal visible animationType="none" transparent onRequestClose={onClose}>
      <div className="devfb devac" id="dev-agent-collaboration" role="dialog" aria-modal="true" aria-label="Developer Agent Collaboration" aria-busy={loading}>
        <header className="devac-header">
          <button type="button" className="devfb-btn devac-back" aria-label="Back to Developer tools" onClick={onBack}>← Developer</button>
          <h1>Agent Collaboration</h1>
          <div className="devac-controls">
            <button type="button" className="devfb-btn" disabled={loading} onClick={() => void load()}>{loading ? "Loading…" : "Refresh"}</button>
            <button type="button" className="devfb-btn devac-close" ref={closeRef} aria-label="Close agent collaboration" onClick={onClose}>✕</button>
          </div>
        </header>
        <div className="devac-nav">
          <div className="devac-tabs" role="tablist" aria-label="Agent collaboration views">
            {TABS.map(([key, label]) => (
              <button type="button" role="tab" id={`devac-tab-${key}`} aria-selected={view === key} aria-controls={`devac-panel-${key}`}
                tabIndex={view === key ? 0 : -1} key={key} ref={el => { tabsRef.current[key] = el; }} onClick={() => setView(key)}
                onKeyDown={event => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const next = event.key === "Home" ? "requests" : event.key === "End" ? "agents" : key === "requests" ? "agents" : "requests";
                  setView(next);
                  tabsRef.current[next]?.focus();
                }}>{label}</button>
            ))}
          </div>
          {snapshot && <span className="devac-muted devac-asof">As of <time dateTime={snapshot.server_time}>{formatAgentTime(snapshot.server_time)}</time></span>}
        </div>
        {error && <div className="devfb-banner" data-tone="error" role="alert"><span>{error}</span></div>}
        {loading && !snapshot && <p className="devac-empty" role="status">Loading agent collaboration…</p>}
        {snapshot && <>
          <section className="devac-panel" role="tabpanel" id="devac-panel-requests" aria-labelledby="devac-tab-requests" hidden={view !== "requests"}>
            <div className="devac-summary" role="group" aria-label="Work request filters">
              {REQUEST_FILTERS.map(([key, text]) => (
                <button key={key} type="button" aria-pressed={filter === key} data-work-filter={key}
                  onClick={() => setFilter(previous => previous === key ? "all" : key)}>
                  <span>{text}</span><strong>{requests.filter(request => matchesRequestFilter(request, key)).length}</strong>
                </button>
              ))}
            </div>
            <div className="devac-section-title"><h2>Work Requests</h2><span className="devac-muted">{filteredRequests.length} shown</span></div>
            <div className="devac-work-grid">
              {filteredRequests.map(work => <WorkCard key={work.request_id} work={work} agents={byId} serverTime={snapshot.server_time} />)}
            </div>
            {!filteredRequests.length && <p className="devac-empty">{filter === "all" ? "No agent work requests yet." : "No work requests match this filter."}</p>}
          </section>
          <section className="devac-panel" role="tabpanel" id="devac-panel-agents" aria-labelledby="devac-tab-agents" hidden={view !== "agents"}>
            <div className="devac-section-title">
              <h2>Registered Agents</h2>
              <div className="devac-section-actions">
                <span className="devac-pill" data-tone="available">{activeCount} active</span>
                {canOpenManagement && (
                  <button type="button" className="devfb-btn devac-manage-link" data-open-agent-management onClick={onOpenManagement}>
                    Manage permissions →
                  </button>
                )}
              </div>
            </div>
            <div className="devac-agent-grid">
              {registeredAgents.map(agent => <RegistryCard key={agent.agent_id} agent={agent} serverTime={snapshot.server_time} />)}
            </div>
            {!registeredAgents.length && <p className="devac-empty">No agents have registered yet.</p>}
            <p className="devac-muted">Build &amp; Test and Fix each require repository access, workspace write access, Docker and permission in Agent Management.</p>
          </section>
          <p className="devac-muted devac-readonly">Read-only view. Edit capability permissions in Agent Management; agents create, claim and update work through Feedback MCP.</p>
        </>}
      </div>
    </Modal>
  );
}
