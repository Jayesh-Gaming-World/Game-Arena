import { useEffect, useState } from "react";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import { PanelHeader } from "../PanelHeader";
import { gitWorkflowErrorMessage } from "./gitWorkflowApi";
import { durationLabel, feedbackClaimSummary } from "./gitWorkflowModel";
import type { GitWorkflowToolProps } from "./GitWorkflowTool";
import "./workflowDashboard.css";

type Event = {
  cursor: string; stage: string; round_no: number; rounds: number; detail: string | null;
  started_at: string | null; finished_at: string | null; expired_at: string | null;
  state: string; action: string; at: string; login: string | null; actor: string | null;
  role: string; duration: number | null; outcome: string | null;
};
type Work = {
  feedback_status: string; head_sha: string | null; can_close_obsolete: boolean;
  feedback_id: number; message: string; pr_number: number | null; state: string;
  github_login: string | null; actor: string | null; performer_role: string | null;
  started_at: string | null; lease_expires_at: string | null; next_check_at: string | null;
  reason: string | null; updated_at: string; duration_seconds: number | null; dropped_count: number;
  fixer?: string | null; claimed_at?: string | null; author_phase?: string | null; author_branch?: string | null;
};
const summaries = ["open", "pending", "closed"] as const;
type FeedbackCounts = Record<typeof summaries[number] | "in_progress" | "fixed", number>;
type Snapshot = { feedback_counts: FeedbackCounts; server_time: string; counts: Record<string, number>; rows: Work[]; total: number };
const limit = 50;
const stages = ["draft", "review", "change", "merge", "validation"];
const queues = ["requested", "in_progress"];
const words = (key: string) => key.replace(/^validation_/, "post-validation_").replaceAll("_", " ");
const labels: Record<string, string> = {
  change_requested: "Change Requested",
  backfill_v1: "Imported into workflow", backfill_github_opened_draft: "Opened as Draft",
  backfill_github_opened_ready: "Opened as Ready", backfill_github_ready_for_review: "Marked ready for review",
  backfill_github_convert_to_draft: "Moved to Draft", backfill_github_review_requested: "Review requested",
  backfill_github_review_approved: "Review approved", backfill_github_review_commented: "Review comment added",
  backfill_github_merged: "PR merged",
  feedback_unassigned: "Feedback needs a fixer",
  feedback_fixed: "Feedback already marked fixed", closed_obsolete: "Closed as obsolete",
};
const label = (key: string) => labels[key] ?? words(key.replace(/^backfill_github_/, "")).replace(/^./, c => c.toUpperCase());
const time = (value: string) => new Date(value).toLocaleString(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
});
const identity = (login: string | null, actor: string | null, role: string | null) =>
  [login && "@" + login, actor, role].filter(Boolean).join(" · ") || "Unassigned";

const actions: Record<string, string> = {
  open: "Start a draft", feedback_in_progress: "Build and open a draft", draft_requested: "Claim draft", draft_in_progress: "Build and test",
  review_requested: "Review current head", review_in_progress: "Submit verdict",
  change_requested: "Check and fix", change_in_progress: "Test and request review",
  merge_requested: "Verify merge gates", merge_in_progress: "Confirm merge",
  validation_requested: "Verify merged build", validation_in_progress: "Report validation",
  closed: "None", cancelled: "None", follow_up_required: "Start follow-up work",
};
const blockedActions: Record<string, string> = {
  convert_to_draft: "Ready on GitHub · Move to Draft before editing",
  feedback_unassigned: "Feedback needs a fixer", feedback_fixed: "Feedback already marked fixed",
  feedback_mismatch: "Verify which feedback item the PR resolves",
  fixer_mismatch: "Verify the assigned fixer against the PR owner",
  on_hold: "Wait for the hold to be lifted",
};
type HistoryPage = { events: Event[]; older: string | null };
type Access = Pick<GitWorkflowToolProps, "apiBase" | "token">;

function History({ apiBase, token, number, updated }: Access & { number: number; updated: string }) {
  const [history, setHistory] = useState<HistoryPage>();
  const [before, setBefore] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const [retry, setRetry] = useState(0);
  const version = before ? "" : updated;
  useEffect(() => {
    const controller = new AbortController();
    const query = before ? "?before=" + encodeURIComponent(before) : "";
    apiRequest<HistoryPage>(apiBase, "/api/dev/git-workflow/dashboard/" + number + "/history" + query,
      { headers: authHeaders(token), cache: "no-store", signal: controller.signal })
      .then(page => {
        if (controller.signal.aborted) return;
        setError("");
        setHistory(prev => before && prev ? { events: [...prev.events, ...page.events], older: page.older } : page);
      }).catch(e => {
        if (!controller.signal.aborted) {
          setError(gitWorkflowErrorMessage(e));
          if (isApiError(e) && (e.status === 401 || e.status === 403)) setHistory(undefined);
        }
      }).finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [apiBase, token, number, before, version, retry]);

  const groups = new Map<string, Map<number, Event[]>>();
  for (const event of history?.events ?? []) {
    const rounds = groups.get(event.stage) ?? new Map<number, Event[]>();
    const events = rounds.get(event.round_no) ?? [];
    events.push(event);
    rounds.set(event.round_no, events);
    groups.set(event.stage, rounds);
  }
  return <div className="prdash-history">
    <div className="prdash-line">
      <a href={"https://github.com/Jayesh-Gaming-World/Game-Arena/pull/" + number} target="_blank" rel="noopener noreferrer">Open PR #{number} ↗</a>
      <small>Newest first · Local time</small>
    </div>
    {error && <p role="alert">{error} <button className="devfb-btn" onClick={() => { setPending(true); setRetry(n => n + 1); }}>Try again</button></p>}
    {before && <button className="devfb-btn" onClick={() => { setPending(true); setBefore(""); }}>Return to latest</button>}
    {pending && <small>Loading history…</small>}
    {history?.events.length === 0 && <small>No events recorded yet.</small>}
    {[...groups].map(([stage, rounds]) => {
      const latest = [...rounds.values()][0][0];
      return <details className="prdash-stage" key={stage} open={stage === history?.events[0]?.stage}>
        <summary>{label(stage)} · Rounds ({latest.rounds})</summary>
        {[...rounds].map(([round, events]) => <section key={round}>
          <strong>Round {round}</strong>
          <ol>{events.map(event => <li key={event.cursor}>
            <time dateTime={event.at}>{time(event.at)}</time>
            <span>{label(event.action)}{event.detail && " · " + (event.action === "closed_obsolete" ? event.detail : words(event.detail))}
              <small>{label(event.state)}{event.outcome && " · " + words(event.outcome)}</small></span>
            <span>{event.action.startsWith("backfill_github_")
              ? event.login ? "GitHub · @" + event.login : "GitHub"
              : identity(event.login, event.actor, event.role)}</span>
            <span>{event.duration !== null ? durationLabel(event.duration) : "—"}
              {event.started_at && event.duration !== null && <small>Started {time(event.started_at)}</small>}
              {event.expired_at && <small>Expired {time(event.expired_at)}</small>}
              {event.finished_at && <small>Finished {time(event.finished_at)}</small>}
            </span>
          </li>)}</ol>
        </section>)}
      </details>;
    })}
    {history?.older && <button className="devfb-btn" disabled={pending} onClick={() => { setPending(true); setBefore(history.older!); }}>Load older events</button>}
  </div>;
}

function CloseObsolete({ row, apiBase, token, onClosed }: Access & { row: Work; onClosed: () => void }) {
  const [reason, setReason] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (!reason?.trim() || saving || closed) return;
    setSaving(true);
    setError("");
    try {
      const result = await apiRequest<{ id: number; status: string }>(apiBase,
        `/api/dev/git-workflow/dashboard/${row.pr_number}/close-obsolete`, {
          method: "POST", headers: { ...authHeaders(token), "Content-Type": "application/json" },
          body: JSON.stringify({ feedback_id: row.feedback_id, head_sha: row.head_sha, reason: reason.trim() }),
        });
      if (result.id !== row.feedback_id || result.status !== "closed") throw new Error();
      setClosed(true);
      onClosed();
    } catch (e) {
      setError(isApiError(e) && [400, 403, 409].includes(e.status) ? e.detail :
        "Could not confirm closure. Refresh the dashboard before trying again.");
    } finally {
      setSaving(false);
    }
  }

  if (closed) return <p role="status">Feedback #{row.feedback_id} closed as obsolete.</p>;
  if (reason === null) return <button type="button" className="devfb-btn" onClick={() => setReason("")}>Close as obsolete</button>;
  return <form className="prdash-obsolete" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <strong>Close feedback #{row.feedback_id} as obsolete?</strong>
    <small>PR #{row.pr_number} will stay cancelled. The reason will be recorded in the work history.</small>
    <label>Reason for closure
      <textarea required maxLength={500} rows={3} value={reason} disabled={saving}
        onChange={e => setReason(e.target.value)} />
    </label>
    {error && <span role="alert" className="prdash-drop">{error}</span>}
    <div className="prdash-line">
      <button type="button" disabled={saving} className="devfb-btn" onClick={() => { setReason(null); setError(""); }}>Cancel</button>
      <button type="submit" disabled={saving || !reason.trim()} className="devfb-btn devfb-danger">
        {saving ? "Closing…" : "Confirm closure"}
      </button>
    </div>
  </form>;
}

function Item({ row, now, apiBase, token, onClosed }: Access & { row: Work; now: string; onClosed: () => void }) {
  const canClose = row.state === "cancelled" && row.can_close_obsolete && row.feedback_status === "in_progress" && row.pr_number && row.head_sha;
  const [expanded, setExpanded] = useState(false);
  const waiting = row.next_check_at && Date.parse(row.next_check_at) > Date.parse(now);
  const finished = ["closed", "cancelled"].includes(row.state);
  // Not a lifecycle stage: a claim has no lease, so it does not show an agent is working.
  const claim = row.state === "feedback_in_progress" ? feedbackClaimSummary(row, Date.parse(now)) : null;
  const mismatch = row.reason === "feedback_mismatch" || row.reason === "fixer_mismatch";
  const status = mismatch ? "Validation blocked" : row.reason === "on_hold" ? "On hold" : label(row.state);
  const agent = claim ? "Claimed" : finished ? "All Finished" : row.state.endsWith("_in_progress") ? "Agent Working" :
    mismatch || row.reason === "on_hold" ? "No active claim" : "Awaiting Agent";
  const nextAction = row.reason && blockedActions[row.reason];
  return <article>
    <button className="prdash-item" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <span>
        <span className="prdash-refs">{expanded ? "▾" : "▸"} {row.pr_number && "PR #" + row.pr_number + " · "}Feedback #{row.feedback_id}{row.state !== "cancelled" && " · " + label(row.feedback_status)}</span>
        <strong className="prdash-title">{row.message}</strong>
      </span>
      <span>
        <strong data-state={row.state}>{status}</strong>
        {row.state === "cancelled" && row.feedback_status && <small>Feedback · {label(row.feedback_status)}</small>}
        {claim ? <>
          <small className={claim.old ? "prdash-drop" : undefined}>{claim.age}{claim.old && " · Old claim"}</small>
          {row.claimed_at && <small>{time(row.claimed_at)}</small>}
        </> : <small>{time(row.updated_at)}</small>}
      </span>
      <span>
        <strong>{canClose ? "Review for closure" : nextAction || actions[row.state]}</strong>
        {row.lease_expires_at ? <small>Lease ends {time(row.lease_expires_at)}</small> :
          waiting && row.next_check_at ? <small>Next check {time(row.next_check_at)}</small> : null}
      </span>
      <span>
        <strong>{agent}</strong>
        {claim && <small>{[claim.fixer, row.performer_role].filter(Boolean).join(" · ")}</small>}
        {claim?.progress && <small>{claim.progress}</small>}
        {!claim && row.github_login && <small>{identity(row.github_login, row.actor, row.performer_role)}</small>}
        {row.duration_seconds !== null && <small>{row.started_at ? "Elapsed " : "Last attempt "}{durationLabel(row.duration_seconds)}</small>}
        {!!row.dropped_count && <small className="prdash-drop">Dropped attempts · {row.dropped_count}</small>}
      </span>
    </button>
    {expanded && canClose && <CloseObsolete key={row.head_sha} row={row} apiBase={apiBase} token={token} onClosed={onClosed} />}
    {expanded && (row.pr_number ? <History key={row.feedback_status} apiBase={apiBase} token={token} number={row.pr_number} updated={row.updated_at} /> :
      <p>{claim ? "Claimed, with no linked PR yet." : "No PR history yet."} {row.message}</p>)}
  </article>;
}

export function WorkflowDashboard({ apiBase, token, onBack, onClose }: Omit<GitWorkflowToolProps, "onFeedbacks">) {
  const [state, setState] = useState("pending");
  const [offset, setOffset] = useState(0);
  const [revision, refresh] = useState(0);
  const [result, setResult] = useState<{ key: string; data: Snapshot }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const key = state + "/" + offset;
  const data = result?.key === key ? result.data : null;
  const counts = result?.data.counts;
  const feedback = result?.data.feedback_counts;
  const hints = {
    open: "Open reports",
    pending: feedback ? feedback.in_progress + " in progress + " + feedback.fixed + " fixed" : "In progress + fixed",
    closed: "All finished",
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let active = false;
    const load = async () => {
      if (document.hidden || active) return;
      active = true;
      setLoading(true);
      try {
        const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        if (state) query.set("state", state === "open" || state === "closed" ? "feedback_" + state : state);
        const snapshot = await apiRequest<Snapshot>(apiBase, "/api/dev/git-workflow/dashboard?" + query,
          { headers: authHeaders(token), cache: "no-store", signal });
        if (signal.aborted) return;
        setResult({ key, data: snapshot });
        if (offset && offset >= snapshot.total) setOffset(0);
        setError("");
      } catch (e) {
        if (signal.aborted) return;
        if (isApiError(e) && (e.status === 401 || e.status === 403)) setResult(undefined);
        setError(gitWorkflowErrorMessage(e));
      } finally {
        active = false;
        if (!signal.aborted) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 15000);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [apiBase, token, state, offset, revision, key]);

  const select = (next: string) => { setState(next === state ? "" : next); setOffset(0); };

  return <div className="devfb prdash" id="dev-pr-dashboard">
    <header className="devfb-bar">
      <PanelHeader label="Close PR Dashboard" onClose={onClose}>
        <div className="devfb-heading">
          <button className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer">←<em>Developer</em></button>
          <h1>PR Dashboard</h1>
          <button className="devfb-btn devfb-refresh" onClick={() => refresh(r => r + 1)} disabled={loading} aria-label="Refresh dashboard">↻<em>Refresh</em></button>
        </div>
      </PanelHeader>
    </header>
    <main>
      <div className="prdash-line">
        <strong>Workflow overview</strong>
        <small role="status">{error ? "Updates paused" : result ? "Live · 15s · " + time(result.data.server_time) : "Loading…"}</small>
      </div>
      {error && <div role="alert" className="devfb-banner" data-tone="error">{error}{data && " Showing the last successful update."}</div>}
      <section aria-label="Filter by feedback status" className="prdash-counts">
        {summaries.map(s => <button key={s} data-state={s} onClick={() => select(s)} aria-pressed={s === state}>
          <span>{label(s)}<b>{feedback?.[s] ?? "–"}</b></span>
          <small>{hints[s]}</small>
        </button>)}
        <button className="prdash-claimed" data-state="feedback_in_progress" onClick={() => select("feedback_in_progress")}
          aria-pressed={state === "feedback_in_progress"}>
          <span>{label("feedback_in_progress")}<b>{counts?.feedback_in_progress ?? "–"}</b></span>
          <small>Claimed, no PR yet · Included in Pending</small>
        </button>
      </section>
      <section aria-label="Filter by workflow state" className="prdash-queues">
        {queues.map(queue => <div key={queue}>
          <h3>{queue === "requested" ? "Requested" : "In Progress"}
            <b>{counts ? stages.reduce((sum, stage) => sum + (counts[stage + "_" + queue] ?? 0), 0) : "–"}</b>
          </h3>
          {stages.map(stage => {
            const id = stage + "_" + queue;
            const count = counts ? counts[id] ?? 0 : "–";
            return <button key={id} data-state={id} onClick={() => select(id)}
              aria-label={label(id) + ", " + count} aria-pressed={id === state}>
              {stage === "validation" ? "Post-validation" : label(stage)}<b>{count}</b>
            </button>;
          })}
        </div>)}
      </section>
      {(!!counts?.follow_up_required || state === "follow_up_required") &&
        <button className="devfb-btn" data-state="follow_up_required" aria-pressed={state === "follow_up_required"}
          onClick={() => select("follow_up_required")}>Follow-up required · {counts?.follow_up_required ?? 0}</button>}
      <div className="prdash-line">
        <h2>{state ? label(state) : "All work"}{data && " · " + data.total}</h2>
        {state && <button className="devfb-btn" onClick={() => select("")}>Show all</button>}
      </div>
      {data && data.rows.length === 0 && <p>No items in this state.</p>}
      {!!data?.rows.length && <div className="prdash-columns"><span>PR & feedback</span><span>Status</span><span>Next action</span><span>Agent</span></div>}
      {data?.rows.map(row => <Item apiBase={apiBase} token={token} key={row.feedback_id + "-" + row.pr_number} row={row} now={data.server_time} onClosed={() => refresh(r => r + 1)} />)}
      {data && data.total > limit && <nav className="prdash-line" aria-label="Pages">
        <button className="devfb-btn" disabled={!offset} onClick={() => setOffset(offset - limit)}>Previous</button>
        <span>{offset + 1}–{offset + data.rows.length} of {data.total}</span>
        <button className="devfb-btn" disabled={offset + limit >= data.total} onClick={() => setOffset(offset + limit)}>Next</button>
      </nav>}
    </main>
  </div>;
}
