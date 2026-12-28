import { Modal } from "react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { PanelHeader } from "../PanelHeader";
import { apiRequest, isApiError } from "../api";
import { authHeaders } from "../auth";
import type { CodeReviewProps } from "./CodeReviewTool";
import "./feedbacks.css";
import "./codeReview.css";

type Review = {
  review_id: number; reviewer: string | null; reviewer_type: string | null; reviewer_actor?: string | null; review_state: string;
  review_url: string | null; summary: string | null; reviewed_head_sha: string | null; submitted_at: string | null; rules_applied?: AppliedRule[];
};
type AppliedRule = { rule_id: number | string; rule: string; source_url: string | null };
type ReadyEvent = { event: "ready_for_review" | "converted_to_draft"; occurred_at: string | null };
type ReviewRow = {
  pr_number: number; title: string; pr_url: string | null; feedback_id: number | null;
  author: string | null; actor: string | null; priority: string | null; current_head_sha: string | null;
  pr_state: "draft" | "ready" | "merged"; review_state: "awaiting_review" | "changes_requested" | "approved" | "merged" | "unknown";
  review_observed_at: string | null; review_stale: boolean; review_complete: boolean; latest_review: Review | null;
  converted_to_draft: boolean | null; checks: { expected: number | null; completed: number | null; active: number | null; observed_at: string | null };
  rounds: Review[]; rules_applied: AppliedRule[]; ready_events: ReadyEvent[]; merged_at: string | null;
};
type Snapshot = { server_time: string; github_status: "ok" | "stale" | "unavailable"; github_observed_at: string | null; github_complete: boolean; rows: ReviewRow[] };
const states = [
  ["awaiting_review", "Awaiting review"], ["changes_requested", "Changes requested"], ["approved", "Approved"], ["merged", "Merged"], ["unknown", "Unknown"],
] as const;
const label = (value: string) => states.find(([s]) => s === value)?.[1] ?? value.replace(/[_-]/g, " ").replace(/^./, c => c.toUpperCase());
const stamp = (time: string | null) => time && Number.isFinite(Date.parse(time)) ? new Date(time).toLocaleString() : "Unknown";
const validCount = (n: number | null): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const githubRoot = "https://github.com/Jayesh-Gaming-World/Game-Arena";
function safePr(number: number) {
  return Number.isSafeInteger(number) && number > 0 ? githubRoot + "/pull/" + number : null;
}
function safeReview(raw: string | null, number: number) {
  const pr = safePr(number);
  if (!pr || !raw) return null;
  try {
    const url = new URL(raw);
    return url.origin === "https://github.com" && url.pathname === new URL(pr).pathname && !url.search
      && /^#(?:pullrequestreview-\d+|discussion_r\d+|issuecomment-\d+)$/.test(url.hash) ? url.href : null;
  } catch { return null; }
}
function safeSource(raw: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.origin === "https://github.com" && /^\/Jayesh-Gaming-World\/Game-Arena\/(?:pull|issues)\/\d+$/.test(url.pathname)
      && !url.search && (!url.hash || /^#(?:pullrequestreview-\d+|discussion_r\d+|issuecomment-\d+)$/.test(url.hash)) ? url.href : null;
  } catch { return null; }
}
function errorMessage(e: unknown) {
  if (isApiError(e) && e.status === 401) return "Your session has expired. Sign in again.";
  if (isApiError(e) && e.status === 403) return "This account does not have developer access.";
  return "Could not load code reviews. Try again shortly.";
}

function Filter({ name, value, onChange, options }: { name: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return <label className="devfb-field"><span>{name}</span><select aria-label={name} value={value} onChange={e => onChange(e.target.value)}>
    <option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select></label>;
}
function Pill({ value }: { value: string }) {
  return <span className="devcr-pill" data-state={value}>{label(value)}</span>;
}
function CheckProgress({ checks }: { checks: ReviewRow["checks"] }) {
  const hasExpected = validCount(checks.expected) && checks.expected > 0;
  const hasCompleted = validCount(checks.completed);
  const consistent = hasExpected && hasCompleted && checks.completed! <= checks.expected!;
  return <div className="devcr-checks">
    <strong>CI check progress</strong>
    <span>{hasCompleted ? checks.completed : "Unknown"} / {hasExpected ? checks.expected : "unknown"} completed</span>
    {consistent && <progress value={checks.completed!} max={checks.expected!} aria-label="Completed checks out of expected checks" />}
    {!consistent && <small>{hasExpected ? "Progress not verified" : "Expected count unavailable"}</small>}
    {validCount(checks.active) && <small>{checks.active} active</small>}
    <small>Observed {stamp(checks.observed_at)}</small>
  </div>;
}
function ReviewDetail({ review, current, number }: { review: Review; current: string | null; number: number }) {
  const href = safeReview(review.review_url, number);
  const exact = current && review.reviewed_head_sha ? current === review.reviewed_head_sha : null;
  return <div className="devcr-review">
    <div className="devcr-inline"><Pill value={review.review_state} />
      <strong>{review.reviewer || "Unknown reviewer"}{review.reviewer_actor ? " · " + review.reviewer_actor + " (recorded actor)" : review.reviewer_type ? " · " + review.reviewer_type : ""}</strong>
      <small>{stamp(review.submitted_at)}</small>
    </div>
    <p>{review.summary || "No review summary provided."}</p>
    <small>Reviewed head <code>{review.reviewed_head_sha || "Unknown"}</code></small>
    <small className="devcr-head-match" data-mismatch={exact === false}>{exact === true ? "Reviewed current head" : exact === false ? "Review is for a previous head" : "Reviewed head not verified"}</small>
    {href && <a className="devfb-prlink" href={href} target="_blank" rel="noopener noreferrer" aria-label={"Open review " + review.review_id + " on GitHub"}>Review on GitHub ↗</a>}
    {(review.rules_applied?.length ?? 0) > 0 && <div className="devcr-review-rules"><strong>Rules applied in this review</strong><ul>{review.rules_applied!.map(rule=>{ const url=safeSource(rule.source_url); return <li key={rule.rule_id}>{rule.rule}{url && <> · <a href={url} target="_blank" rel="noopener noreferrer">Review evidence</a></>}</li>; })}</ul></div>}
  </div>;
}
function ReviewCard({ row, expanded, toggle }: { row: ReviewRow; expanded: boolean; toggle: () => void }) {
  const href = safePr(row.pr_number);
  const events = [
    ...row.rounds.map((review, i) => ({ key: "review-" + review.review_id + "-" + i, at: review.submitted_at, review })),
    ...row.ready_events.map((event, i) => ({ key: "event-" + i, at: event.occurred_at, event: event.event })),
    ...(row.merged_at ? [{ key: "merged", at: row.merged_at, event: "merged" }] : []),
  ].sort((a, b) => (Date.parse(a.at || "") || 0) - (Date.parse(b.at || "") || 0));
  const decisionRounds = row.rounds.filter(r => ["changes_requested", "approved"].includes(r.review_state.toLowerCase())).length;
  return <article className="devcr-card" data-pr-number={row.pr_number}>
    <header className="devcr-card-header">
      <div className="devcr-pr-title"><h2>{href ? <a href={href} className="devfb-prlink" target="_blank" rel="noopener noreferrer">PR #{row.pr_number} ↗</a> : "Unknown PR"} {row.title}</h2>
        <span>{row.author || "Unknown author"} · {row.actor || "Unknown actor"}</span></div>
      <div className="devcr-chips"><Pill value={row.review_state} /><Pill value={row.pr_state} />{row.priority && <Pill value={row.priority} />}</div>
    </header>
    <div className="devcr-overview">
      <div className="devcr-facts">
        <small>{row.feedback_id ? "Feedback #" + row.feedback_id : "No feedback linked"}</small>
        <small>Current head <code>{row.current_head_sha || "Unknown"}</code></small>
        <small>Returned to draft: {row.converted_to_draft === null ? "Unknown" : row.converted_to_draft ? "Yes" : "No"}</small>
        <small>{row.review_stale || !row.review_complete ? "Review data incomplete or stale" : "Review data observed"} · {stamp(row.review_observed_at)}</small>
      </div>
      <CheckProgress checks={row.checks} />
    </div>
    <section className="devcr-latest" aria-label={"Latest review for PR #" + row.pr_number}>
      <h3>Latest review</h3>
      {row.latest_review ? <ReviewDetail review={row.latest_review} current={row.current_head_sha} number={row.pr_number} /> : <p>No review observed.</p>}
    </section>
    <button className="devfb-btn devcr-expand" aria-expanded={expanded} aria-label={"Review timeline for PR #" + row.pr_number} onClick={toggle}>
      {expanded ? "Hide timeline" : "Review timeline"} · {decisionRounds}{!row.review_complete ? "+" : ""} decisions <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
    </button>
    {expanded && <section className="devcr-timeline" aria-label={"Review rounds for PR #" + row.pr_number}>
      <h3>Review rounds and lifecycle events</h3>
      {!events.length && <p>No events observed.</p>}
      <ol>{events.map(event => <li key={event.key}>{"review" in event && event.review
        ? <ReviewDetail review={event.review} current={row.current_head_sha} number={row.pr_number} />
        : <><strong>{label("event" in event ? event.event || "unknown" : "unknown")}</strong><small>{stamp(event.at)}</small></>}</li>)}</ol>
      <h3>Review knowledge applied</h3>
      {!row.rules_applied.length ? <p>No applied rules recorded.</p> : <ul>{row.rules_applied.map(rule => {
        const url = safeSource(rule.source_url);
        return <li key={rule.rule_id}><span>{rule.rule}</span>{url && <a href={url} target="_blank" rel="noopener noreferrer">Source ↗</a>}</li>;
      })}</ul>}
    </section>}
  </article>;
}

export function CodeReviewTool({ apiBase, token, onBack, onClose }: CodeReviewProps) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [author, setAuthor] = useState("");
  const [actor, setActor] = useState("");
  const [state, setState] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (active.current || document.hidden) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    try {
      const snapshot = await apiRequest<Snapshot>(apiBase, "/api/dev/code-review", {
        headers: authHeaders(token), cache: "no-store", signal: controller.signal,
      });
      if (!controller.signal.aborted) { setData(snapshot); setError(""); }
    } catch (e) {
      if (!controller.signal.aborted) {
        if (isApiError(e) && [401, 403].includes(e.status)) setData(null);
        setError(errorMessage(e));
      }
    } finally {
      if (active.current === controller) { active.current = null; setLoading(false); }
    }
  }, [apiBase, token]);
  useEffect(() => {
    setData(null); setLoading(false); setError("");
    const stop = () => { active.current?.abort(); active.current = null; };
    const visibility = () => {
      if (document.hidden) { stop(); setLoading(false); } else void refresh();
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    document.addEventListener("visibilitychange", visibility);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", visibility); stop(); };
  }, [refresh]);
  const all = data?.rows ?? [];
  const options = (key: "author" | "actor"): [string, string][] =>
    [...new Set(all.map(r => r[key]).filter((v): v is string => Boolean(v)))].sort().map(v => [v, v]);
  const rows = all.filter(r => (!author || r.author === author) && (!actor || r.actor === actor) && (!state || r.review_state === state));
  const stale = data && (data.github_status !== "ok" || !data.github_complete);
  return <Modal visible transparent animationType="fade" onRequestClose={onClose}>
    <div className="devfb devcr" id="dev-code-review" role="dialog" aria-label="Code Review">
      <header className="devfb-bar"><PanelHeader label="Close Code Review" onClose={onClose}><div className="devfb-heading">
        <button className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer"><span aria-hidden="true">←</span><em>Developer</em></button>
        <h1>Code Review</h1>
        <button className="devfb-btn devfb-refresh" onClick={() => void refresh()} disabled={loading} aria-label="Refresh code reviews"><span aria-hidden="true">↻</span><em>Refresh</em></button>
      </div></PanelHeader></header>
      <main className="devcr-body">
        <div className="devcr-source" role="status">{error ? "Refresh failed" : !data ? "Connecting…" : stale ? "GitHub data stale, partial or unavailable" : "Live · Refreshes every 5s"}
          {data && <small>GitHub observed {stamp(data.github_observed_at)} · {rows.length} of {all.length} PRs</small>}</div>
        {error && <div className="devfb-banner" role="alert" data-tone="error"><span>{error}{data && " Showing last successful results."}</span><button className="devfb-btn" onClick={() => void refresh()}>Retry</button></div>}
        <div className="devcr-filters">
          <Filter name="Author" value={author} onChange={setAuthor} options={options("author")} />
          <Filter name="Actor" value={actor} onChange={setActor} options={options("actor")} />
          <Filter name="Review state" value={state} onChange={setState} options={states.map(([v, l]) => [v, l])} />
        </div>
        <div className="devcr-grid">{rows.map(row => <ReviewCard key={row.pr_number} row={row} expanded={expanded === row.pr_number}
          toggle={() => setExpanded(old => old === row.pr_number ? null : row.pr_number)} />)}</div>
        {data && !rows.length && <p>No matching pull requests.</p>}
        {!data && !error && <p>Loading code reviews…</p>}
      </main>
    </div>
  </Modal>;
}
