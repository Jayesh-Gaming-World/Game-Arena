import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Modal } from "react-native";
import "./feedbacks.css";
import "./ciRunMap.css";
import { getCiPipeline, getCiPipelineMain, getCiPipelinePull, ciPipelineErrorMessage } from "./ciRunMapApi";
import {
  CI_RUN_MAP_POLL_MS, STATE_FILTERS, edgePath, formatDuration, layoutCards, matrixProgressLabel, nodeMatchesFilter,
  safeGithubUrl, shortSha, stateLabel,
  type GraphNode, type JobState, type MatrixEntry, type RunView,
} from "./ciRunMapModel";
import { canOpenRun, mergeableLabel, orderedGroups, ownerLabel, type CiPipelineQueue, type QueuePull } from "./ciPipelineModel";

export type CiRunMapPageProps = {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
};

type Selection = { kind: "queue" } | { kind: "main" } | { kind: "pr"; number: number };

function StatusIcon({ state }: { state: JobState }) {
  const label = stateLabel(state);
  if (state === "passed") {
    return <svg className="devcrm-icon" data-state={state} viewBox="0 0 16 16" role="img" aria-label={label}><circle cx="8" cy="8" r="8" fill="#3fb950" /><path d="M4.6 8.3l2.2 2.2 4.6-4.8" fill="none" stroke="#0d1117" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  }
  if (state === "failed" || state === "cancelled") {
    return <svg className="devcrm-icon" data-state={state} viewBox="0 0 16 16" role="img" aria-label={label}><circle cx="8" cy="8" r="8" fill="#f85149" /><path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" stroke="#0d1117" strokeWidth="1.8" strokeLinecap="round" /></svg>;
  }
  if (state === "running") {
    return <svg className="devcrm-icon devcrm-spin" data-state={state} viewBox="0 0 16 16" role="img" aria-label={label}><circle cx="8" cy="8" r="6.5" fill="none" stroke="#d29922" strokeWidth="2" opacity="0.35" /><path d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5" fill="none" stroke="#d29922" strokeWidth="2" strokeLinecap="round" /><circle cx="8" cy="8" r="3" fill="#d29922" /></svg>;
  }
  return <svg className="devcrm-icon" data-state={state} viewBox="0 0 16 16" role="img" aria-label={label}><circle cx="8" cy="8" r="6.5" fill="none" stroke="#8b949e" strokeWidth="1.8" />{state === "skipped" ? <path d="M4.5 8h7" stroke="#8b949e" strokeWidth="1.8" strokeLinecap="round" /> : null}</svg>;
}

function JobLink({ url, children, className }: { url: string; children: ReactNode; className?: string }) {
  const safe = safeGithubUrl(url);
  if (!safe) return <span className={className}>{children}</span>;
  return <a className={className} href={safe} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function FailedStepLine({ step }: { step: NonNullable<MatrixEntry["failed_step"]> }) {
  return <span className="devcrm-failed">Failed step: {step.name}{safeGithubUrl(step.log_url) ? <> · <a href={step.log_url} target="_blank" rel="noopener noreferrer">log</a></> : null}</span>;
}

function entryDim(entry: MatrixEntry, filter: "all" | JobState): boolean {
  if (filter === "all") return false;
  return !nodeMatchesFilter({ kind: "job", state: entry.state } as GraphNode, filter);
}

function JobBox({ node, expanded, onToggle, filter }: { node: GraphNode; expanded: boolean; onToggle: () => void; filter: "all" | JobState }) {
  const dim = !nodeMatchesFilter(node, filter);
  if (node.kind === "matrix") {
    return <div className={`devcrm-job devcrm-matrix${dim ? " devcrm-dim" : ""}`} data-node={node.id} data-state={node.state}>
      <div className="devcrm-matrix-title">{node.label}</div>
      <div className="devcrm-row">
        <StatusIcon state={node.state} />
        <span className="devcrm-name">{matrixProgressLabel(node)}</span>
      </div>
      <button type="button" className="devcrm-showall" aria-expanded={expanded} onClick={onToggle}>
        {expanded ? "Hide jobs" : "Show all jobs"}
      </button>
      {expanded ? <ul className="devcrm-entries" aria-label={`${node.label} jobs`}>
        {(node.entries ?? []).map((entry) => <EntryRow key={entry.id ?? entry.name} entry={entry} dim={entryDim(entry, filter)} />)}
        {!node.entries?.length ? <li className="devcrm-entry devcrm-muted">Not started</li> : null}
      </ul> : null}
      {node.failed_step && !expanded ? <FailedStepLine step={node.failed_step} /> : null}
    </div>;
  }
  return <div className={`devcrm-job${dim ? " devcrm-dim" : ""}`} data-node={node.id} data-state={node.state}>
    <div className="devcrm-row">
      <StatusIcon state={node.state} />
      <JobLink url={node.url} className="devcrm-name">{node.label}</JobLink>
      <span className="devcrm-duration">{node.state === "pending" ? "Not started" : formatDuration(node.duration_seconds)}</span>
    </div>
    {node.failed_step ? <FailedStepLine step={node.failed_step} /> : null}
  </div>;
}

function EntryRow({ entry, dim }: { entry: MatrixEntry; dim: boolean }) {
  return <li className={`devcrm-entry${dim ? " devcrm-dim" : ""}`} data-state={entry.state}>
    <StatusIcon state={entry.state} />
    <JobLink url={entry.url} className="devcrm-name">{entry.name}</JobLink>
    <span className="devcrm-duration">{formatDuration(entry.duration_seconds)}</span>
    {entry.failed_step ? <FailedStepLine step={entry.failed_step} /> : null}
  </li>;
}

function RunGraph({ run, filter }: { run: RunView; filter: "all" | JobState }) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const nodes = useMemo(() => new Map(run.graph.nodes.map((n) => [n.id, n])), [run]);
  const layout = useMemo(() => layoutCards(run.graph.cards, nodes, expanded), [run, nodes, expanded]);
  const placed = new Map(layout.placed.map((p) => [p.id, p]));
  const toggle = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  if (!run.graph.cards.length) return <p className="devcrm-empty" role="status">The workflow file for this run's head commit could not be read, so its graph is not shown.</p>;
  return <div className="devcrm-graph-scroll" tabIndex={0} aria-label={`${run.label} run graph`}>
    <div className="devcrm-graph" style={{ width: layout.width, height: layout.height }}>
      <svg className="devcrm-edges" width={layout.width} height={layout.height} aria-hidden="true">
        {run.graph.edges.map((edge) => {
          const a = placed.get(edge.from); const b = placed.get(edge.to);
          return a && b ? <path key={`${edge.from}>${edge.to}`} d={edgePath(a, b)} /> : null;
        })}
      </svg>
      {layout.placed.map((card) => <div key={card.id} className={`devcrm-card${card.nodes.length > 1 ? " devcrm-card-group" : ""}`} data-card={card.id} data-column={card.column}
        style={{ left: card.x, top: card.y, width: card.width, minHeight: card.height }}>
        {card.nodes.map((id) => { const node = nodes.get(id); return node ? <JobBox key={id} node={node} expanded={expanded.has(id)} onToggle={() => toggle(id)} filter={filter} /> : null; })}
      </div>)}
    </div>
  </div>;
}

function RunSection({ run, filter, heading }: { run: RunView; filter: "all" | JobState; heading?: string }) {
  const s = run.summary;
  const holders = run.slot_holders;
  return <section className="devcrm-run" aria-label={`${heading ?? run.workflow ?? run.label} run`} data-run-kind={run.kind}>
    <div className="devcrm-run-head">
      <h2>{heading ?? run.workflow ?? run.label}</h2>
      {run.run_id && safeGithubUrl(run.run_url) ? <a className="devcrm-link" href={run.run_url} target="_blank" rel="noopener noreferrer">Run {run.run_id}</a> : null}
      {shortSha(run.head_sha) ? (safeGithubUrl(run.commit_url) ? <a className="devcrm-sha" href={run.commit_url} target="_blank" rel="noopener noreferrer">{shortSha(run.head_sha)}</a> : <code className="devcrm-sha">{shortSha(run.head_sha)}</code>) : null}
      <span className="devcrm-status" data-state={run.conclusion ?? run.status}>{run.conclusion ?? run.status}</span>
    </div>
    <div className="devcrm-metrics" aria-label="Job counts">
      <div className="devcrm-metric"><strong>{s.passed}/{s.counted}</strong><span>Jobs passed</span></div>
      <div className="devcrm-metric"><strong>{s.running}</strong><span>Running now</span></div>
      <div className="devcrm-metric"><strong>{s.waiting}</strong><span>Waiting for a runner</span></div>
      <div className="devcrm-metric" data-tone={s.failed ? "danger" : undefined}><strong>{s.failed}</strong><span>Failed</span></div>
    </div>
    <div className="devcrm-progress" role="progressbar" aria-label="Run progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.passed_percent}>
      <div className="devcrm-progress-passed" style={{ width: `${s.passed_percent}%` }} />
      <div className="devcrm-progress-running" style={{ width: `${s.running_percent}%` }} />
    </div>
    <p className="devcrm-slot">{holders.length ? <>Running on a runner: {holders.map((h, i) => <span key={h.name}>{i ? ", " : ""}<JobLink url={h.url}>{h.name}</JobLink></span>)}</> : "No job is running on a runner right now."}</p>
    <RunGraph run={run} filter={filter} />
  </section>;
}

function QueueRow({ pull, onOpen }: { pull: QueuePull; onOpen: (n: number) => void }) {
  const open = canOpenRun(pull);
  const body = <>
    <span className="devcrm-pr-number">#{pull.number}</span>
    <span className="devcrm-pr-title-cell">{pull.title}</span>
    <span className="devcrm-owner">{ownerLabel(pull.lifecycle_owner)}</span>
    <code className="devcrm-sha">{shortSha(pull.head_sha)}</code>
    <span className="devcrm-row-state" data-state={pull.state}>{pull.admitted ? "Admitted · ci:admitted" : pull.draft ? "Draft" : "Ready"}{pull.mergeable_state === "dirty" ? " · conflicts" : ""}</span>
  </>;
  return <li className={`devcrm-queue-row${pull.admitted ? " devcrm-queue-admitted" : ""}`} data-pr={pull.number} data-queue-state={pull.state}>
    {open
      ? <button type="button" className="devcrm-queue-button" onClick={() => onOpen(pull.number)} aria-label={`Open live run for pull request #${pull.number}`}>{body}<span aria-hidden="true" className="devcrm-chevron">›</span></button>
      : <div className="devcrm-queue-button devcrm-queue-static">{body}<a className="devcrm-link" href={pull.url} target="_blank" rel="noopener noreferrer" aria-label={`Pull request #${pull.number} on GitHub`}>GitHub</a></div>}
  </li>;
}

function QueueView({ queue, onOpenPr, onOpenMain }: { queue: CiPipelineQueue; onOpenPr: (n: number) => void; onOpenMain: () => void }) {
  const groups = orderedGroups(queue.groups);
  return <div className="devcrm-queue">
    {queue.main ? <section className="devcrm-group" aria-label="main">
      <h2 className="devcrm-group-title">main</h2>
      <ul className="devcrm-queue-list">
        <li className="devcrm-queue-row devcrm-queue-admitted" data-queue-state="main">
          <button type="button" className="devcrm-queue-button" onClick={onOpenMain} aria-label="Open live run for main">
            <span className="devcrm-pr-number">main</span>
            <span className="devcrm-pr-title-cell">Latest Lobby startup run on main</span>
            <span className="devcrm-owner" />
            <code className="devcrm-sha">{shortSha(queue.main.head_sha)}</code>
            <span className="devcrm-row-state">{queue.main.conclusion ?? queue.main.status}</span>
            <span aria-hidden="true" className="devcrm-chevron">›</span>
          </button>
        </li>
      </ul>
    </section> : null}
    {groups.map((group) => <section key={group.key} className={`devcrm-group${group.key === "admitted" ? " devcrm-group-admitted" : ""}`} aria-label={group.label} data-group={group.key}>
      <h2 className="devcrm-group-title">{group.label} <span className="devcrm-group-count">{group.count}</span></h2>
      {group.pulls.length ? <ul className="devcrm-queue-list">{group.pulls.map((pull) => <QueueRow key={pull.number} pull={pull} onOpen={onOpenPr} />)}</ul>
        : <p className="devcrm-muted devcrm-note">No pull request holds ci:admitted right now.</p>}
    </section>)}
    {!queue.open_count ? <p className="devcrm-empty" role="status">No open pull requests.</p> : null}
  </div>;
}

export function CiRunMapPage({ apiBase, token, onBack, onClose }: CiRunMapPageProps) {
  const [selection, setSelection] = useState<Selection>({ kind: "queue" });
  const [queue, setQueue] = useState<CiPipelineQueue | null>(null);
  const [detail, setDetail] = useState<{ title: string; subtitle: string; runs: { run: RunView; heading: string }[]; admitted?: boolean } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const [filter, setFilter] = useState<"all" | JobState>("all");
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setLoading(true);
    try {
      if (selection.kind === "queue") {
        const next = await getCiPipeline(apiBase, token, controller.signal);
        if (controller.signal.aborted) return;
        setQueue(next);
        setError(next.stale && next.error ? next.error : "");
      } else if (selection.kind === "main") {
        const next = await getCiPipelineMain(apiBase, token, controller.signal);
        if (controller.signal.aborted) return;
        const runs = [
          ...(next.run ? [{ run: next.run, heading: next.run.workflow || "Lobby startup" }] : []),
          ...(next.other_runs ?? []).map((run: RunView) => ({ run, heading: run.workflow || "Browser tests" })),
        ];
        setDetail({ title: "main", subtitle: "Latest Lobby startup and Browser tests runs on main", runs });
        setError((next.stale && next.error) || next.other_runs_error || "");
      } else {
        const next = await getCiPipelinePull(apiBase, token, selection.number, controller.signal);
        if (controller.signal.aborted) return;
        const runs = [
          ...(next.run ? [{ run: next.run, heading: next.run.workflow || "Lobby startup" }] : []),
          ...next.other_runs.map((run: RunView) => ({ run, heading: run.workflow || "Workflow" })),
        ];
        setDetail({
          title: `PR #${next.pull.pr_number}`,
          subtitle: `${next.pull.pr_title} · ${ownerLabel(next.pull.lifecycle_owner)} · ${shortSha(next.pull.head_sha)}${next.pull.admitted ? " · Admitted" : ""}`,
          runs,
          admitted: next.pull.admitted,
        });
        setError(next.stale && next.error ? next.error : "");
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      const status = (failure as { status?: number } | null)?.status;
      if (status === 401 || status === 403) { setQueue(null); setDetail(null); }
      setError(ciPipelineErrorMessage(failure));
    } finally {
      if (inFlight.current === controller) { inFlight.current = null; setLoading(false); }
    }
  }, [apiBase, token, selection]);

  useEffect(() => {
    if (!document.hidden) void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, CI_RUN_MAP_POLL_MS);
    const onVisibility = () => {
      setHidden(document.hidden);
      if (document.hidden) { inFlight.current?.abort(); inFlight.current = null; setLoading(false); }
      else void load();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [load]);

  const back = () => { if (selection.kind === "queue") onBack(); else { setDetail(null); setSelection({ kind: "queue" }); } };
  const live = hidden ? "Paused · tab hidden" : error ? "Updates delayed" : (queue || detail) ? "Live · 20s" : "Connecting…";
  const inDetail = selection.kind !== "queue";

  return <Modal visible transparent animationType="none" onRequestClose={back}>
    <div className="devfb devcrm" role="dialog" aria-modal="true" aria-label="Developer CI Pipeline">
      <div className="devfb-bar">
        <div className="devfb-heading">
          <button type="button" className="devfb-btn devcrm-back" onClick={back}>{selection.kind === "queue" ? "← Developer" : "← CI Pipeline"}</button>
          <h1>{inDetail && detail ? detail.title : "CI Pipeline"}</h1>
          <span className="devcrm-live" data-live={hidden ? "paused" : error ? "stale" : "live"} role="status">{live}</span>
          <div className="devcrm-controls">
            <button type="button" className="devfb-btn" onClick={() => void load()} disabled={loading || hidden}>Refresh</button>
            <button type="button" className="devfb-btn" aria-label="Close CI Pipeline" onClick={onClose}>✕</button>
          </div>
        </div>
      </div>
      {error ? <div className="devcrm-notice" role="alert">{error}</div> : null}
      {inDetail ? <div className="devcrm-toolbar">
        <span className="devcrm-muted devcrm-detail-subtitle">{detail?.subtitle ?? ""}</span>
        <div className="devcrm-filters" role="group" aria-label="Filter jobs by status">
          {STATE_FILTERS.map((f) => <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>{f.label}</button>)}
        </div>
      </div> : <p className="devcrm-muted devcrm-note">{queue ? `${queue.open_count} open pull requests · ${queue.admitted_count} admitted. Click an admitted pull request to open its live run.` : ""}</p>}
      <div className="devcrm-scroll">
        {!inDetail && queue ? <QueueView queue={queue} onOpenPr={(n) => setSelection({ kind: "pr", number: n })} onOpenMain={() => setSelection({ kind: "main" })} /> : null}
        {inDetail && detail ? <>
          {detail.admitted === false ? <p className="devcrm-notice" role="status">This pull request no longer holds ci:admitted.</p> : null}
          {detail.runs.map(({ run, heading }) => <RunSection key={run.run_id ?? heading} run={run} filter={filter} heading={heading} />)}
          {!detail.runs.length ? <p className="devcrm-empty" role="status">No workflow run has started for this head yet.</p> : null}
        </> : null}
        {!queue && !detail && !error ? <p className="devcrm-empty" role="status">{hidden ? "Updates paused while the tab is hidden." : "Loading CI pipeline…"}</p> : null}
      </div>
    </div>
  </Modal>;
}

export { mergeableLabel };
