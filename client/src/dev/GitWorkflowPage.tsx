import { useCallback, useEffect, useRef, useState } from "react";
import { isApiError } from "../api";
import { PanelHeader } from "../PanelHeader";
import { gitWorkflowErrorMessage, listGitWorkflow, setRepairDelegation, WORKFLOW_PAGE_LIMIT } from "./gitWorkflowApi";
import {
  CLAIM_LABELS, claimResultLabel, claimShowsTick, derivePostReadySteps, derivePreReady, orderedClaims, reviewCommentsUrl, showPreReadyRowPill, workflowJobLabel, EMPTY_WORKFLOW_FILTERS, WORKFLOW_FILTER_TILES, ACTIVE_WORK_TOOLTIP, effectiveClaimState,
  elapsedLabel, filterWorkflowRows, leaseLabel, ownerActorLabel, parsedTime, safePrUrl, workerLabel, workflowExpandedKey,
  githubObservationLagsLifecycle, reconcileWorkflowSnapshot,
  DEFAULT_WORKFLOW_SORT, WORKFLOW_SORT_OPTIONS, sortWorkflowRows, workflowPriorityLabel, workflowPriorityTier,
  type WorkflowSort,
  workflowActionLabel, workflowRowKey, workflowStageLabel, updatedWorkflowRows, WORKFLOW_POLL_MS, WORKFLOW_STALE_MS,
  deriveAgentAction, deriveAgentLog, type AgentAction,
  type ClaimState, type PreReadyStepStatus, type PreReadySummary, type WorkflowClaim, type WorkflowFilters, type WorkflowFilterStage, type WorkflowRow, type WorkflowSnapshot,
} from "./gitWorkflowModel";
import "./gitWorkflow.css";

type Props = { apiBase: string; token: string; onBack: () => void; onFeedbacks: () => void; onClose: () => void; onCiQueue?: () => void };
type ObservedSnapshot = { data: WorkflowSnapshot; observedAt: number; serverMs: number | null; changedUntil: Map<number, number> };

const displayTime = (value: string | null | undefined) => {
  const time = parsedTime(value);
  return time === null ? "Unknown" : new Date(time).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  });
};

const claimStatus = (claim: WorkflowClaim, now: number | null) => effectiveClaimState(claim, now);
const stageTone = (stage: string) => (({
  pr_draft: "in_progress", pr_ready: "open", merged: "fixed", post_merge: "deployed", unknown: "closed",
} as Record<string, string>)[stage] ?? stage);
const claimTone = (status: ClaimState) => ({
  active: "deployed", recovery_needed: "urgent", expired: "urgent", completed: "closed",
  unclaimed: "closed", unknown: "closed",
}[status]);

function StagePill({ stage }: { stage: WorkflowRow["stage"] }) {
  return <span className="devfb-status" data-tone={stageTone(stage)}>{workflowStageLabel(stage)}</span>;
}

function PreReadyPill({ preReady }: { preReady: PreReadySummary }) {
  return <span className="devfb-status devgw-pre-pill" data-tone={preReady.summary_tone} data-pre-ready-summary={preReady.summary_key}>
    {preReady.summary_label}
  </span>;
}

function stepGlyph(status: PreReadyStepStatus) {
  if (status === "completed") return "✓";
  if (status === "active") return "●";
  if (status === "failed") return "!";
  if (status === "optional") return "○";
  return "·";
}

function DoneTick() {
  return <span className="devgw-done-tick" role="img" aria-label="Completed" title="Completed">✓</span>;
}

function ClaimPill({ status, tick = false, claim }: { status: ClaimState; tick?: boolean; claim?: WorkflowClaim }) {
  if (status === "completed" && tick) return <span className="devfb-status devgw-done-pill" data-tone="completed"><DoneTick /></span>;
  if (status === "completed" && claim?.job_type === "pr_review" && claim.review_outcome === "changes_requested")
    return <span className="devfb-status" data-tone="urgent">Changes requested</span>;
  return <span className="devfb-status" data-tone={claimTone(status)}>{CLAIM_LABELS[status]}</span>;
}

function JobLine({ claim, now }: { claim: WorkflowClaim; now: number | null }) {
  return <small className="devgw-job">{claimShowsTick(claim, now) ? <><DoneTick />{" "}</> : null}{`${workflowJobLabel(claim.job_type)} · ${claimResultLabel(claim, now, displayTime)}`}</small>;
}

function ReviewCommentsLink({ claim, row }: { claim: WorkflowClaim; row: WorkflowRow }) {
  if (claim.job_type !== "pr_review") return null;
  const href = reviewCommentsUrl(claim, row);
  if (!href) return null;
  const pr = claim.pr_number ?? row.pr_number;
  return <a className="devfb-btn devgw-comments" href={href} target="_blank" rel="noopener noreferrer"
    aria-label={`PR comments for PR #${pr} (opens in a new tab)`}>PR comments <span aria-hidden="true">↗</span></a>;
}

function PriorityMarks({ row }: { row: WorkflowRow }) {
  if (!row.pr_number) return null;
  const tier = workflowPriorityTier(row);
  const label = workflowPriorityLabel(tier);
  const running = typeof row.running_checks === "number" && row.running_checks > 0 ? row.running_checks : 0;
  if (!label && !running) return null;
  return <span className="devgw-pr-meta">
    {label ? <span className="devgw-priority" data-tier={tier}>{label}</span> : null}
    {running ? <span className="devgw-moving" title={`${running} CI ${running === 1 ? "check" : "checks"} running`}>{running} running</span> : null}
  </span>;
}

function PrLink({ row }: { row: WorkflowRow }) {
  const href = safePrUrl(row);
  if (!row.pr_number) return <span className="devgw-muted">No PR linked</span>;
  if (!href) return <span className="devgw-muted">PR #{row.pr_number} · not verified</span>;
  return <a className="devfb-prlink" href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open PR #${row.pr_number} on GitHub`}>
    PR #{row.pr_number} <span aria-hidden="true">↗</span>
  </a>;
}

function SelectFilter({ label, value, options, onChange }: {
  label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void;
}) {
  return <label className="devfb-field">
    <span>{label}</span>
    <select value={value} aria-label={label} data-active={Boolean(value)} onChange={(event) => onChange(event.target.value)}>
      <option value="">All</option>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

function ClaimGroup({ claim, row, now }: { claim: WorkflowClaim; row: WorkflowRow; now: number | null }) {
  const state = claimStatus(claim, now);
  const done = state === "completed";
  const actor = claim.actor ?? row.actor;
  const owner = claim.owner_login ?? row.owner_login;
  return <div className="devgw-claim-row" data-claim-status={state} data-job-type={claim.job_type}>
    <div>
      <strong className="devgw-owner">{ownerActorLabel(owner, actor)}</strong>
      {claim.executor_login ? <small>Delegate: {ownerActorLabel(claim.executor_login, claim.executor_actor)}</small> : null}
      <JobLine claim={claim} now={now} />
      <ReviewCommentsLink claim={claim} row={row} />
      {claim.worker_id ? <small>Held {elapsedLabel(claim.claimed_at, now)}</small> : null}
    </div>
    <div>
      <span className="devgw-mobile-label">{done ? "Result" : "Agent Action"}</span>
      {done ? null : <strong>{claim.active_action ? workflowActionLabel(claim.active_action) : "No action locked"}</strong>}
      {claim.active_action ? <small>Elapsed {elapsedLabel(claim.action_started_at, now)}</small> : null}
      <ClaimPill status={state} tick={claimShowsTick(claim, now)} claim={claim} />
    </div>
    {done ? null : <div>
      <span className="devgw-mobile-label">Lease remaining</span>
      <strong className="devgw-lease" data-tone={claimTone(state)}>{leaseLabel(claim, now)}</strong>
      {claim.lease_expires_at ? <small>{displayTime(claim.lease_expires_at)}</small> : null}
      {state === "recovery_needed" && claim.recovery_eligible_at ? <small>Recovery eligible {displayTime(claim.recovery_eligible_at)}</small> : null}
    </div>}
  </div>;
}

function EmptyClaim({ row }: { row: WorkflowRow }) {
  return <div className="devgw-claim-row" data-claim-status="unclaimed">
    <div>
      <span className="devgw-mobile-label">Assigned actor</span>
      <strong className="devgw-owner">{ownerActorLabel(row.owner_login, row.actor)}</strong>
      <small>No recorded claim</small>
    </div>
    <div>
      <span className="devgw-mobile-label">Agent Action</span>
      <strong>Not tracked</strong>
      <small>No recorded lifecycle action</small>
    </div>
    <div><span className="devgw-mobile-label">Lease remaining</span><strong>—</strong></div>
  </div>;
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd>{sub ? <dd className="devgw-muted">{sub}</dd> : null}</div>;
}

function WorkflowDetail({ row, now, repairPending, repairError, repairDisabled, onRepairChange }: {
  row: WorkflowRow; now: number | null; repairPending: boolean; repairError: string; repairDisabled: boolean;
  onRepairChange: (prNumber: number, enabled: boolean) => void;
}) {
  const preReady = derivePreReady(row);
  const postReadySteps = derivePostReadySteps(row, now);
  const preMeta: string[] = [];
  if (preReady.head_ref) preMeta.push(`Branch: ${preReady.head_ref}`);
  if (preReady.author_note) preMeta.push(preReady.author_note);
  if (preReady.ci && preReady.ci.total > 0) {
    const parts = [`${preReady.ci.passed}/${preReady.ci.total} passed`];
    if (preReady.ci.failed > 0) parts.push(`${preReady.ci.failed} failed`);
    if (preReady.ci.pending > 0) parts.push(`${preReady.ci.pending} running`);
    preMeta.push(`CI: ${parts.join(", ")}`);
  }
  if (preReady.pass_count > 1) preMeta.push(`Pass ${preReady.pass_count}`);
  if (preReady.draft_created_at) preMeta.push(`Draft opened ${displayTime(preReady.draft_created_at)}`);

  return <section className="devgw-detail" id="devgw-detail" aria-label={`Workflow details for feedback #${row.feedback_id}`}>
    <div className="devgw-detail-heading"><h2>Feedback #{row.feedback_id}</h2><PrLink row={row} /><StagePill stage={row.stage} /></div>
    <p>{row.message}</p>
    {row.pr_number !== null && typeof row.repair_delegation_enabled === "boolean" ? <div className="devgw-repair-setting">
      <div>
        <strong id="devgw-repair-label">Cross-maintainer CI repair</strong>
        <p className="devgw-muted" id="devgw-repair-help">For maintainer-owned upstream branches. Allow an authorized maintainer or the PR owner to claim CI repair. Turning off blocks new delegated claims, not an existing lease.</p>
      </div>
      <button type="button" className="devgw-repair-switch" role="switch" aria-labelledby="devgw-repair-label" aria-describedby="devgw-repair-help"
        aria-checked={row.repair_delegation_enabled} disabled={repairPending || repairDisabled}
        onClick={() => onRepairChange(row.pr_number!, !row.repair_delegation_enabled)}>
        <span className="devgw-repair-track" aria-hidden="true" /><span>{repairPending ? "Saving…" : row.repair_delegation_enabled ? "On" : "Off"}</span>
      </button>
      {repairError ? <p className="devgw-warning devgw-repair-error" role="alert">{repairError}</p> : null}
    </div> : null}
    <div className="devgw-tracks" aria-label="Workflow stages">
      <div className="devgw-track" data-track="pre-ready">
        <div className="devgw-track-head">
          <span className="devgw-track-title">Pre-ready · Author workflow</span>
          <PreReadyPill preReady={preReady} />
        </div>
        <ol aria-label="Pre-ready workflow steps" className="devgw-timeline devgw-stepper">
          {preReady.steps.map((step) => (
            <li key={step.key} data-step={step.key} data-step-status={step.status} data-current={step.status === "active"} aria-current={step.status === "active" ? "step" : undefined}>
              <span className="devgw-timeline-dot" aria-hidden="true">{stepGlyph(step.status)}</span>
              <span className="devgw-step-label">
                {step.label}
                {step.badge ? <span className="devgw-step-badge" title={`${preReady.pass_count} fix/sync passes`}>{step.badge}</span> : null}
              </span>
              {step.detail ? <span className="devgw-step-detail">{step.detail}</span> : null}
            </li>
          ))}
        </ol>
        {preMeta.length ? <p className="devgw-track-meta">{preMeta.join(" · ")}</p> : null}
      </div>
      <div className="devgw-track" data-track="post-ready">
        <div className="devgw-track-head">
          <span className="devgw-track-title">Post-ready · Review &amp; release</span>
          <StagePill stage={row.stage} />
        </div>
        <ol aria-label="Post-ready workflow steps" className="devgw-timeline devgw-stepper">
          {postReadySteps.map((step) => (
            <li key={step.key} data-step={step.key} data-step-status={step.status} data-current={step.status === "active"} aria-current={step.status === "active" ? "step" : undefined}>
              <span className="devgw-timeline-dot" aria-hidden="true">{stepGlyph(step.status)}</span>
              <span className="devgw-step-label">{step.label}</span>
              {step.detail ? <span className="devgw-step-detail">{step.detail}</span> : null}
            </li>
          ))}
        </ol>
      </div>
    </div>
    <p className="devgw-muted">Optional Build &amp; Verify steps stay muted when omitted. Current observed stage reflects feedback, claims, and GitHub PR state.</p>
    <dl className="devgw-metrics">
      <Metric label="Feedback status" value={workflowActionLabel(row.feedback_status)} />
      <Metric label="GitHub PR state" value={row.pr_state ? workflowActionLabel(row.pr_state) : "Not known"} />
      <Metric label="Lifecycle owner" value={ownerActorLabel(row.owner_login, row.actor)} />
    </dl>
    {githubObservationLagsLifecycle(row) ? <p className="devgw-muted" data-github-observation="lagging">GitHub observation still shows {row.pr_state === "ready" ? "ready" : "draft"}. The stage follows the feedback lifecycle until that observation refreshes.</p> : null}
    {row.claims.length ? orderedClaims(row.claims, now).map((claim, index) => {
      const state = claimStatus(claim, now);
      const done = state === "completed";
      return <div className="devgw-claim-detail" data-claim-status={state} key={`${claim.pr_number ?? row.pr_number}:${claim.job_type}:${index}`}>
        <div className="devgw-detail-heading">
          <h3>{claimShowsTick(claim, now) ? <><DoneTick />{" "}</> : null}{workflowJobLabel(claim.job_type)}{claim.pr_number && claim.pr_number !== row.pr_number ? ` · PR #${claim.pr_number}` : ""}</h3>
          <ClaimPill status={state} tick={claimShowsTick(claim, now)} claim={claim} />
        </div>
        {claim.job_type === "pr_review" ? <p className="devgw-review-summary">{claimResultLabel(claim, now, displayTime)} <ReviewCommentsLink claim={claim} row={row} /></p> : null}
        <dl className="devgw-metrics">
          {done ? null : <>
          <Metric label="Claim holder" value={claim.worker_id ? [(claim.executor_login ? ownerActorLabel(claim.executor_login, claim.executor_actor) : ownerActorLabel(claim.owner_login ?? row.owner_login, claim.actor ?? row.actor)), workerLabel(claim.worker_id)].join(" · ") : "None"} />
          <Metric label="Agent Action" value={claim.active_action ? workflowActionLabel(claim.active_action) : "No action locked"} />
          <Metric label="Claim held for" value={claim.worker_id ? elapsedLabel(claim.claimed_at, now) : "—"} sub={claim.claimed_at ? `Since ${displayTime(claim.claimed_at)}` : undefined} />
          <Metric label="Action elapsed" value={claim.active_action ? elapsedLabel(claim.action_started_at, now) : "—"} sub={claim.action_started_at ? `Since ${displayTime(claim.action_started_at)}` : undefined} />
          <Metric label="Lease expires" value={leaseLabel(claim, now)} sub={claim.lease_expires_at ? displayTime(claim.lease_expires_at) : undefined} />
          <Metric label="Last renewal" value={claim.last_renewed_at ? displayTime(claim.last_renewed_at) : "Unknown"} />
          </>}
          {claim.executor_login ? <Metric label="Delegated executor" value={ownerActorLabel(claim.executor_login, claim.executor_actor)} /> : null}
          <Metric label="Claim generation" value={String(claim.generation)} />
          <Metric label="Latest verified action" value={workflowActionLabel(claim.last_verified_action)} />
          <Metric label="Head SHA" value={claim.head_sha} />
          {claim.recovery_eligible_at ? <Metric label="Recovery eligible" value={displayTime(claim.recovery_eligible_at)} /> : null}
          {claim.cloud_eligible_at && !done ? <Metric label="Cloud eligible" value={displayTime(claim.cloud_eligible_at)} /> : null}
          {claim.completed_at ? <Metric label="Completed at" value={displayTime(claim.completed_at)} /> : null}
        </dl>
        {claim.active_action && state === "recovery_needed" ? <p className="devgw-warning">Unresolved action lock remains reserved; expiry alone does not authorize a retry.</p> : null}
        <div className="devgw-checkpoint"><b>Latest checkpoint</b><p>{claim.checkpoint || "No checkpoint recorded."}</p></div>
      </div>;
    }) : <p className="devgw-muted">No PR lifecycle job has been recorded for this feedback.</p>}
  </section>;
}

function AgentActionIcon({ state }: { state: AgentAction["state"] }) {
  if (state === "agent_working") return <span className="devgw-agent-spinner" aria-hidden="true" />;
  if (state === "waiting_for_agent") return <span className="devgw-agent-icon" aria-hidden="true">🕒</span>;
  if (state === "waiting_for_ci") return <span className="devgw-agent-icon" aria-hidden="true">⏳</span>;
  if (state === "waiting_for_maintainer") return <span className="devgw-agent-icon" aria-hidden="true">👤</span>;
  if (state === "blocked") return <span className="devgw-agent-icon" aria-hidden="true">⛔</span>;
  return <span className="devgw-agent-icon devgw-agent-check" aria-hidden="true">✓</span>;
}

function AgentActionBadge({ row, now }: { row: WorkflowRow; now: number | null }) {
  const action = deriveAgentAction(row, now);
  return <span className="devgw-agent-action" data-agent-action={action.state} title={action.reason}>
    <AgentActionIcon state={action.state} />
    {action.state === "done"
      ? <span className="devgw-sr-only">{action.label}</span>
      : <span>{action.label}</span>}
  </span>;
}

function AgentLogButton({ row, now, open, onToggle, controls }: {
  row: WorkflowRow; now: number | null; open: boolean; onToggle: () => void; controls: string;
}) {
  const count = deriveAgentLog(row, now).length;
  const target = row.pr_number ? `PR #${row.pr_number}` : `feedback #${row.feedback_id}`;
  return <button type="button" className="devgw-agent-log-btn" aria-expanded={open} aria-controls={open ? controls : undefined}
    aria-label={`Agent Log for ${target}: ${count} ${count === 1 ? "step" : "steps"}`} onClick={onToggle}>
    <span aria-hidden="true">{open ? "▾" : "▸"}</span>
    <span>Agent Log</span>
    <span className="devgw-agent-log-count" aria-hidden="true">{count}</span>
  </button>;
}

function AgentLogPanel({ row, now, id }: { row: WorkflowRow; now: number | null; id: string }) {
  const entries = deriveAgentLog(row, now);
  const target = row.pr_number ? `PR #${row.pr_number}` : `feedback #${row.feedback_id}`;
  return <section className="devgw-agent-log" id={id} aria-label={`Agent Log for ${target}`}>
    <div className="devgw-detail-heading"><h2>Agent Log · {target}</h2><span className="devgw-muted">Recent agent steps, newest first</span></div>
    {entries.length ? <ol className="devgw-agent-log-list">
      {entries.map((entry) => <li key={entry.key} data-log-step={entry.key}>
        <time className="devgw-agent-log-time" dateTime={entry.at ?? undefined}>{entry.at ? displayTime(entry.at) : "Time not recorded"}</time>
        <span className="devgw-agent-log-agent">{entry.agent}</span>
        <span className="devgw-agent-log-step">{entry.step}{entry.detail ? <small>{entry.detail}</small> : null}</span>
      </li>)}
    </ol> : <p className="devgw-muted">No agent steps recorded yet.</p>}
  </section>;
}

function parseFeedbackId(input: string): number | null | undefined {
  const value = input.trim().replace(/^#/, "");
  if (!input.trim()) return null;
  if (!/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 && number <= 2147483647 ? number : undefined;
}

export function GitWorkflowPage({ apiBase, token, onBack, onFeedbacks, onClose, onCiQueue }: Props) {
  const [snapshot, setSnapshot] = useState<ObservedSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [idInput, setIdInput] = useState("");
  const [feedbackId, setFeedbackId] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const [filters, setFilters] = useState<WorkflowFilters>(EMPTY_WORKFLOW_FILTERS);
  const [sort, setSort] = useState<WorkflowSort>(DEFAULT_WORKFLOW_SORT);
  const [selected, setSelected] = useState<string | null>(null);
  const [logKey, setLogKey] = useState<string | null>(null);
  const [tick, setTick] = useState(() => performance.now());
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const inFlight = useRef<AbortController | null>(null);
  const repairWriting = useRef(false);
  const [repairPending, setRepairPending] = useState<number | null>(null);
  const [repairError, setRepairError] = useState<{ prNumber: number; message: string } | null>(null);
  const parsedId = parseFeedbackId(idInput);
  const invalidId = parsedId === undefined;

  useEffect(() => {
    if (parsedId === undefined || parsedId === feedbackId) return;
    const timeout = window.setTimeout(() => {
      setFeedbackId(parsedId);
      // An explicit ID searches all feedback, even a closed/open report.
      setFilters(current => ({ ...current, stage: parsedId !== null ? "" : "active" }));
      setOffset(0);
      setSelected(null);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [parsedId, feedbackId]);

  const scope = filters.stage === "active" || filters.stage === "in_progress" || filters.stage === "fixed" ? filters.stage : "";
  const load = useCallback(async (showLoading = true) => {
    if (document.hidden || inFlight.current || repairWriting.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    if (showLoading) setLoading(true);
    try {
      const data = reconcileWorkflowSnapshot(await listGitWorkflow(apiBase, token, feedbackId, offset, controller.signal, scope));
      if (controller.signal.aborted) return;
      // A report may close while we are viewing the last active page.
      if (offset > 0 && offset >= data.total) {
        setOffset(Math.max(0, Math.floor((data.total - 1) / WORKFLOW_PAGE_LIMIT) * WORKFLOW_PAGE_LIMIT));
        setSelected(null);
        return;
      }
      const observedAt = performance.now();
      setSnapshot(previous => ({
        data, observedAt, serverMs: parsedTime(data.server_time),
        changedUntil: updatedWorkflowRows(previous?.data.rows ?? null, data.rows, observedAt, previous?.changedUntil ?? new Map()),
      }));
      setTick(observedAt);
      setError("");
    } catch (failure) {
      if (controller.signal.aborted) return;
      const status = (failure as { status?: number } | null)?.status;
      // Do not retain privileged data on an explicit access denial.
      if (status === 401 || status === 403) setSnapshot(null);
      setError(gitWorkflowErrorMessage(failure));
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [apiBase, token, feedbackId, offset, scope]);

  const changeRepair = async (prNumber: number, enabled: boolean) => {
    if (repairWriting.current) return;
    repairWriting.current = true;
    setRepairPending(prNumber);
    setRepairError(null);
    // A GET issued before this PUT must not overwrite its confirmed response.
    inFlight.current?.abort();
    inFlight.current = null;
    setLoading(false);
    try {
      const result = await setRepairDelegation(apiBase, token, prNumber, enabled);
      if (result.pr_number !== prNumber || typeof result.enabled !== "boolean") {
        throw new Error("Invalid policy response");
      }
      setSnapshot(current => current ? { ...current, data: { ...current.data,
        rows: current.data.rows.map(row => row.pr_number === prNumber && typeof row.repair_delegation_enabled === "boolean"
          ? { ...row, repair_delegation_enabled: result.enabled } : row),
      } } : current);
    } catch (failure) {
      if (isApiError(failure) && (failure.status === 401 || failure.status === 403)) {
        setSnapshot(null);
        setError(gitWorkflowErrorMessage(failure));
      } else {
        const detail = isApiError(failure) && failure.status === 409 ? failure.detail : "";
        setRepairError({ prNumber, message: detail || "Could not confirm the change. The next refresh will check the current setting." });
      }
    } finally {
      repairWriting.current = false;
      setRepairPending(null);
    }
  };

  useEffect(() => {
    setSnapshot(null);
    setError("");
    if (!document.hidden) void load();
    else setLoading(false);
    const timer = window.setInterval(() => { if (!document.hidden) void load(false); }, WORKFLOW_POLL_MS);
    const onVisibility = () => {
      setHidden(document.hidden);
      if (document.hidden) {
        inFlight.current?.abort();
        inFlight.current = null;
        setLoading(false);
      } else {
        setTick(performance.now());
        void load(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setTick(performance.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const data = snapshot?.data;
  const rows = data?.rows ?? [];
  const ageMs = snapshot ? Math.max(0, tick - snapshot.observedAt) : null;
  const liveState = hidden ? "paused" : error || (ageMs !== null && ageMs >= WORKFLOW_STALE_MS) ? "stale" : data ? "live" : "loading";
  const liveText = liveState === "paused" ? "Paused · tab hidden" : liveState === "stale" ? "Updates delayed" : liveState === "loading" ? "Connecting…" : "Live · 5s";
  const liveLabel = liveState === "live" ? "Feedback and claims auto-refresh every 5 seconds while visible. GitHub PR data has its own observation time." : liveText;
  const connecting = !data && !error && !hidden;
  const now = snapshot?.serverMs == null ? null : snapshot.serverMs + Math.max(0, tick - snapshot.observedAt);
  const visible = sortWorkflowRows(filterWorkflowRows(rows, filters, now), sort);
  const actors = [...new Set(rows.flatMap((row) => row.claims.length ? row.claims.flatMap((claim) => [claim.actor ?? row.actor, claim.executor_actor]) : [row.actor]).filter((actor): actor is string => Boolean(actor)))].sort();
  const workers = [...new Set(["local-primary", "cloud-standby", "unclaimed", ...rows.flatMap((row) => row.claims.map((claim) => claim.worker_id ?? "unclaimed"))])];
  const states = rows.flatMap((row) => row.claims.map((claim) => claimStatus(claim, now)));
  const active = states.filter((state) => state === "active").length;
  const attention = states.filter((state) => state === "expired" || state === "recovery_needed" || state === "unknown").length;
  const waiting = rows.filter((row) => row.stage === "merged" && !row.claims.some((claim) => ["active", "recovery_needed", "unknown"].includes(claimStatus(claim, now)))).length;
  const closed = rows.filter((row) => row.stage === "closed").length;
  const selectedKey = workflowExpandedKey(selected, visible.map(workflowRowKey));
  const updateFilter = <K extends keyof WorkflowFilters>(key: K, value: WorkflowFilters[K]) => {
    setSelected(null);
    setFilters(current => ({ ...current, [key]: value }));
  };
  const chooseStage = (stage: WorkflowFilterStage) => {
    setOffset(0);
    updateFilter("stage", stage);
  };
  const tileCount = (stage: WorkflowFilterStage): number => {
    if (!data) return 0;
    if (stage === "") return data.all_total ?? data.total;
    if (stage === "active") return data.active_total ?? rows.filter(row => row.feedback_status === "in_progress" || row.feedback_status === "fixed").length;
    if (stage === "in_progress") return data.in_progress_total ?? rows.filter(row => row.feedback_status === stage).length;
    if (stage === "fixed") return data.fixed_total ?? rows.filter(row => row.feedback_status === stage).length;
    return data.stage_counts?.[stage] ?? rows.filter(row => row.stage === stage).length;
  };
  const clear = () => { setIdInput(""); setFeedbackId(null); setOffset(0); setFilters(EMPTY_WORKFLOW_FILTERS); setSort(DEFAULT_WORKFLOW_SORT); setSelected(null); };
  const total = data?.total ?? 0;
  const end = Math.min(offset + rows.length, total);

  return <div className="devfb devgw" id="dev-git-workflow">
    <header className="devfb-bar">
      <PanelHeader label="Close Git Workflow" onClose={onClose}>
        <div className="devfb-heading">
          <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer"><span aria-hidden="true">←</span><em>Developer</em></button>
          <h1>Git Workflow</h1>
          <button type="button" className="devfb-btn devfb-switch" onClick={onFeedbacks} aria-label="Feedbacks" title="Production Feedbacks"><span aria-hidden="true">✎</span><em>Feedbacks</em></button>
          <button type="button" className="devfb-btn devfb-refresh" onClick={() => void load()} disabled={loading} aria-label="Refresh workflow"><span aria-hidden="true" className={loading ? "devfb-spin" : undefined}>↻</span><em>Refresh</em></button>
        </div>
      </PanelHeader>
    </header>
    <div className="devgw-body">
      <div className="devgw-live-line">
        <span className="devgw-muted">Lifecycle monitor · All actors · Times shown in your local timezone</span>
        <span className="devgw-live-status" data-live-state={liveState} role="status" title={liveLabel} aria-label={liveLabel}>{liveText}</span>
      </div>
      {onCiQueue && <div><button type="button" className="devfb-btn" onClick={onCiQueue}>Live CI Queue</button></div>}
      <div className="devgw-summary" aria-label="Summary of loaded feedback">
        {[["Active claims", data?.summary_counts?.active_claims ?? active, "deployed"], ["Needs attention", data?.summary_counts?.needs_attention ?? attention, "urgent"], ["Awaiting verification", data?.summary_counts?.awaiting_verification ?? waiting, "open"], ["Closed feedback", data?.summary_counts?.closed_feedback ?? closed, "closed"]].map(([label, count, tone]) =>
          <div className="devfb-stat" data-tone={tone} key={label}><strong>{data ? count : "–"}</strong><span>{label}</span></div>)}
      </div>
      <div className="devgw-stages" role="group" aria-label="Workflow stage filters">
        {WORKFLOW_FILTER_TILES.map(([value, label]) => <button type="button" className="devfb-stat" data-tone={stageTone(value)}
          aria-label={value === "" ? "All stages" : label} key={value} aria-pressed={filters.stage === value}
          title={value === "active" ? ACTIVE_WORK_TOOLTIP : undefined}
          aria-description={value === "active" ? ACTIVE_WORK_TOOLTIP : undefined}
          onClick={() => chooseStage(filters.stage === value && value !== "active" ? "" : value)}><strong>{data ? tileCount(value) : "–"}</strong><span>{label}</span></button>)}
      </div>
      <div className="devgw-filters">
        <label className="devfb-field"><span>Feedback ID</span><input value={idInput} onChange={(event) => setIdInput(event.target.value)} type="search" inputMode="numeric" aria-label="Feedback ID" placeholder="e.g. 195" aria-invalid={invalidId} /></label>
        <SelectFilter label="Actor" value={filters.actor} options={[...new Set([...actors, ...(filters.actor ? [filters.actor] : [])])].map((actor) => ({ value: actor, label: actor }))} onChange={(value) => updateFilter("actor", value)} />
        <SelectFilter label="Worker" value={filters.worker} options={[...new Set([...workers, ...(filters.worker ? [filters.worker] : [])])].map((worker) => ({ value: worker, label: workerLabel(worker) }))} onChange={(value) => updateFilter("worker", value)} />
        <SelectFilter label="Claim status" value={filters.claim} options={Object.entries(CLAIM_LABELS).map(([value, label]) => ({ value, label }))} onChange={(value) => updateFilter("claim", value as ClaimState | "")} />
        <label className="devfb-field"><span>Sort</span>
          <select value={sort} aria-label="Sort pull requests" data-sort={sort} onChange={(event) => { setSelected(null); setSort(event.target.value as WorkflowSort); }}>
            {WORKFLOW_SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <button type="button" className="devfb-btn" onClick={clear}>Clear filters</button>
      </div>
      {invalidId ? <p className="devgw-warning" role="alert">Enter a valid positive feedback ID. Search has not changed.</p> : null}
      {error ? <div className="devfb-banner" data-tone="error" role="alert"><span>{error}{data ? " Showing the last successful snapshot; lease renewals may be missing." : ""}</span><button type="button" className="devfb-btn" onClick={() => void load()} disabled={loading}>Try again</button></div> : null}
      {data && (data.github_status !== "ok" || data.github_complete === false) ? <div className="devfb-banner" role="status"><span>{data.github_status === "stale" ? "GitHub PR data is stale." : data.github_status === "unavailable" ? "GitHub PR data is unavailable." : "GitHub PR inventory is incomplete."} Unknown PR states are not inferred from claims. {data.github_observed_at ? `Last observed ${displayTime(data.github_observed_at)}.` : ""}</span></div> : null}
      <div className="devgw-list-info">
        <span aria-live="polite">{data ? `${visible.length} of ${rows.length} loaded · ${total} total` : connecting ? "Loading workflow…" : "No snapshot"}</span>
        {data ? <span className="devgw-muted">Feedback &amp; claims {displayTime(data.server_time)} · {error ? "refresh failed" : liveState === "paused" ? "paused" : liveState === "stale" ? "refresh delayed" : "auto-refresh 5s"} · GitHub observed {displayTime(data.github_observed_at)}{parsedTime(data.github_observed_at) !== null && now !== null ? ` (${elapsedLabel(data.github_observed_at, now)} ago)` : ""}</span> : null}
      </div>
      <div className="devgw-list" aria-busy={loading || connecting}>
        <div className="devgw-tablehead" aria-hidden="true"><span>Feedback / PR</span><span>Workflow stage</span><span>Agent Log</span><span>Agent Action</span><span>Lease remaining</span></div>
        {visible.map((row) => {
          const key = workflowRowKey(row);
          const expanded = selectedKey === key;
          const preReady = derivePreReady(row);
          const showPrePill = showPreReadyRowPill(row, preReady);
          return <article className="devgw-row" key={key} data-feedback-id={row.feedback_id} data-stage={row.stage} data-selected={expanded} data-changed={(snapshot?.changedUntil.get(row.feedback_id) ?? 0) > tick}>
            <div className="devgw-row-main">
              <div>
                <button type="button" className="devgw-inspect" aria-label={`Inspect feedback #${row.feedback_id}`} aria-expanded={expanded} aria-controls={expanded ? "devgw-detail" : undefined} onClick={() => setSelected(expanded ? "" : key)}>
                  <span className="devfb-id">#{row.feedback_id}</span><span>{row.message}</span><span className="devgw-muted" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                </button>
                <div className="devgw-pr-line"><PrLink row={row} /><PriorityMarks row={row} /></div>
              </div>
              <div className="devgw-stage-cell"><span className="devgw-mobile-label">Workflow stage</span><div className="devgw-stage-pills"><StagePill stage={row.stage} />{showPrePill ? <PreReadyPill preReady={preReady} /> : null}</div>{row.pr_state === "unknown"
                ? <span className="devgw-unknown-feedback" data-unknown-feedback={row.feedback_status} title="GitHub PR state is unknown; showing the feedback status instead"><span className="devfb-status" data-tone={row.feedback_status}>Feedback: {workflowActionLabel(row.feedback_status)}</span></span>
                : <small>Feedback: {workflowActionLabel(row.feedback_status)}</small>}</div>
              <div className="devgw-claims">
                <div className="devgw-agent-strip">
                  <AgentLogButton row={row} now={now} open={logKey === key} onToggle={() => setLogKey(logKey === key ? null : key)} controls={`devgw-agent-log-${row.feedback_id}`} />
                  <AgentActionBadge row={row} now={now} />
                </div>
                {row.claims.length ? orderedClaims(row.claims, now).map((claim, index) =>
                <ClaimGroup key={`${claim.pr_number ?? row.pr_number}:${claim.job_type}:${index}`} row={row} claim={claim} now={now} />) : <EmptyClaim row={row} />}</div>
            </div>
            {logKey === key ? <AgentLogPanel row={row} now={now} id={`devgw-agent-log-${row.feedback_id}`} /> : null}
            {expanded ? <WorkflowDetail row={row} now={now}
              repairPending={repairPending === row.pr_number} repairDisabled={repairPending !== null || liveState !== "live" || data?.github_status !== "ok"}
              repairError={repairError && repairError.prNumber === row.pr_number ? repairError.message : ""}
              onRepairChange={(prNumber, enabled) => void changeRepair(prNumber, enabled)} /> : null}
          </article>;
        })}
        {!visible.length ? <p className="devgw-empty" role="status">{connecting ? "Loading workflow…" : error && !data ? "Workflow could not be loaded." : "No feedback matches these filters."}</p> : null}
      </div>
      {data && total > WORKFLOW_PAGE_LIMIT ? <nav className="devgw-pagination" aria-label="Workflow pages">
        <button className="devfb-btn" disabled={loading || offset === 0} onClick={() => { setSelected(null); setOffset(Math.max(0, offset - WORKFLOW_PAGE_LIMIT)); }}>Previous</button>
        <span>{rows.length ? offset + 1 : 0}–{end} of {total}</span>
        <button className="devfb-btn" disabled={loading || end >= total} onClick={() => { setSelected(null); setOffset(offset + WORKFLOW_PAGE_LIMIT); }}>Next</button>
      </nav> : null}
      <p className="devgw-muted devgw-note">Active Work, In progress, Fixed and All totals reflect matching feedback; other stage and summary counts reflect the reference page. An exact feedback ID searches all records. Active and unresolved claims are prioritized. Claim clocks reflect the last server snapshot, not bot heartbeats.</p>
    </div>
  </div>;
}
