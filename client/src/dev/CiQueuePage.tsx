import { useCallback, useEffect, useRef, useState } from "react";
import { PanelHeader } from "../PanelHeader";
import { isApiError } from "../api";
import { getCiQueue, updateCiQueue, ciQueueError } from "./ciQueueApi";
import { CI_QUEUE_POLL_MS, CI_QUEUE_TIERS, queueTierLabel, queueEntries, validMetric, checkProgress, overrideValid,
  type CiQueueSnapshot, type QueueEntry, type QueueOverride, type EditableQueueTier, type BotHeartbeat } from "./ciQueueModel";
import "./ciQueue.css";

type Props = { apiBase: string; token: string; onBack: () => void; onClose: () => void };
const displayTime = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "Unknown";
const prLink = (number: number) => `https://github.com/Jayesh-Gaming-World/Game-Arena/pull/${number}`;
const PrLink = ({ number }: { number: number }) => <a className="devfb-prlink" href={prLink(number)} target="_blank" rel="noopener noreferrer">#{number}</a>;
const roleLabel = (role: string) => role.replace(/_/g, " ");

function CheckProgress({ entry }: { entry: QueueEntry }) {
  const result = checkProgress(entry);
  return <div className="devcq-progress"><small>{result.label}{validMetric(entry.active_checks) ? ` · ${entry.active_checks} active` : " · Active unknown"}</small>
    {result.value !== null && result.max !== null && <progress aria-label={result.label} value={result.value} max={result.max} />}
  </div>;
}
function OverrideControls({ entry, bots, disabled, onSubmit }: { entry: QueueEntry; bots: BotHeartbeat[]; disabled: boolean; onSubmit: (input: QueueOverride) => void }) {
  const [reason, setReason] = useState("");
  const [tier, setTier] = useState<EditableQueueTier>(entry.tier === "main" ? "standard" : entry.tier);
  const [target, setTarget] = useState("");
  const trusted = bots.filter(b => ["owner", "team_member"].includes(b.role) && bots.filter(other => other.bot_slug === b.bot_slug && ["owner", "team_member"].includes(other.role)).length === 1);
  const submit = (input: Omit<QueueOverride, "reason">) => {
    const value = { ...input, reason: reason.trim(), ...(target ? { target_bot_slug: target } : {}) };
    if (!disabled && overrideValid(value)) onSubmit(value);
  };
  return <div className="devcq-override">
    <label className="devfb-field"><span>Reason (required)</span><textarea rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="Why should this PR move?" /></label>
    <label className="devfb-field"><span>Target bot (optional)</span><select value={target} onChange={e => setTarget(e.target.value)}><option value="">Any eligible team member</option>{trusted.map(bot => <option key={bot.bot_slug} value={bot.bot_slug}>{bot.bot_slug} · {bot.owner_login} · {bot.status}</option>)}</select></label>
    <div className="devcq-actions">
      <label className="devfb-field"><span>Priority tier</span><select value={tier} onChange={e => setTier(e.target.value as EditableQueueTier)}>
        {CI_QUEUE_TIERS.filter(t => t !== "main").map(t => <option key={t} value={t}>{queueTierLabel(t)}</option>)}</select></label>
      <button className="devfb-btn" disabled={disabled || !reason.trim()} onClick={() => submit({ tier })}>Set tier</button>
      <button className="devfb-btn" disabled={disabled || !reason.trim()} onClick={() => submit({ move: "up" })}>Move up</button>
      <button className="devfb-btn" disabled={disabled || !reason.trim()} onClick={() => submit({ move: "down" })}>Move down</button>
      <button className="devfb-btn" disabled={disabled || !reason.trim()} onClick={() => submit({ reset: true })}>Reset</button>
    </div>
    <small>Changes request an audited queue work order; they do not directly modify GitHub.</small>
  </div>;
}

export function CiQueuePage({ apiBase, token, onBack, onClose }: Props) {
  const [data, setData] = useState<CiQueueSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const loadRef = useRef<AbortController | null>(null);
  const saveRef = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (loadRef.current || saveRef.current || document.hidden) return;
    const controller = new AbortController();
    loadRef.current = controller;
    setLoading(true);
    try {
      const next = await getCiQueue(apiBase, token, controller.signal);
      if (!controller.signal.aborted) { setData(next); setError(""); }
    } catch (e) {
      if (!controller.signal.aborted) {
        if (isApiError(e) && (e.status === 401 || e.status === 403)) setData(null);
        setError(ciQueueError(e));
      }
    } finally {
      if (loadRef.current === controller) { loadRef.current = null; setLoading(false); }
    }
  }, [apiBase, token]);
  useEffect(() => {
    setData(null); setError(""); setSelected(null); setNotice(""); setSaving(false); setLoading(false);
    void load();
    const timer = setInterval(() => void load(), CI_QUEUE_POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer); document.removeEventListener("visibilitychange", load);
      loadRef.current?.abort(); loadRef.current = null;
      saveRef.current?.abort(); saveRef.current = null;
    };
  }, [load]);
  const submit = async (pr: number, override: QueueOverride) => {
    if (saveRef.current || error || !overrideValid(override)) return;
    loadRef.current?.abort(); loadRef.current = null;
    setLoading(false);
    const controller = new AbortController();
    saveRef.current = controller; setSaving(true); setNotice("");
    try {
      await updateCiQueue(apiBase, token, pr, override, controller.signal);
      if (!controller.signal.aborted) { setNotice(`Override for PR #${pr} recorded. See work orders for execution status.`); setSelected(null); }
    } catch (e) {
      if (!controller.signal.aborted) setNotice(ciQueueError(e, true));
    } finally {
      if (saveRef.current === controller) { saveRef.current = null; setSaving(false); void load(); }
    }
  };
  const owners = data?.bots.filter(bot => bot.is_queue_owner) ?? [];
  const githubLimited = !!data && (data.github_status !== "ok" || data.github_complete === false);
  const observationLimited = data?.observation_stale === true;
  return <div className="devfb devgw devcq" id="dev-ci-queue">
    <header className="devfb-bar"><PanelHeader label="Close Live CI Queue" onClose={onClose}>
      <div className="devfb-heading">
        <button className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Git Workflow"><span aria-hidden="true">←</span><em>Git Workflow</em></button>
        <h1>Live CI Queue</h1>
        <button className="devfb-btn devfb-refresh" onClick={() => void load()} disabled={loading || saving} aria-label="Refresh CI queue"><span aria-hidden="true">↻</span><em>Refresh</em></button>
      </div>
    </PanelHeader></header>
    <div className="devgw-body" aria-busy={!data && loading}>
      <div className="devgw-live-line"><span className="devgw-muted">Auto-refresh 5s · Times shown in your local timezone</span>
        <span className="devgw-live-status" data-live-state={error || !data || githubLimited || observationLimited ? "stale" : "live"} role="status">{error ? "Refresh failed" : !data ? "Connecting" : githubLimited ? "GitHub observation limited" : observationLimited ? "Queue observation stale" : "Live"}</span>
      </div>
      {error && <div className="devfb-banner" data-tone="error" role="alert"><span>{error}{data ? " Showing last successful snapshot; overrides are disabled until refreshed." : ""}</span></div>}
      {notice && <div className="devfb-banner" role="status"><span>{notice}</span></div>}
      {data && <>
        {githubLimited && <div className="devfb-banner"><span>GitHub observation is {data.github_complete === false && data.github_status === "ok" ? "incomplete" : data.github_status}. Last observed {displayTime(data.github_observed_at)}.</span></div>}
        {observationLimited && <div className="devfb-banner"><span>Queue owner observation is stale or unavailable. Missing runner and check measurements are unknown.</span></div>}
        <div className="devcq-summary">
          <section className="devcq-panel"><h2>Runner utilization</h2><strong>{validMetric(data.runner_active) ? data.runner_active : "Unknown"} / {data.runner_capacity}</strong>
            {validMetric(data.runner_active) && validMetric(data.runner_capacity) && data.runner_capacity > 0 &&
              <progress aria-label="Runner utilization" value={Math.min(data.runner_active, data.runner_capacity)} max={data.runner_capacity} />}
            <small>Queue metrics observed {displayTime(data.observed_at ?? null)}</small><small>GitHub inventory observed {displayTime(data.github_observed_at)}</small>
          </section>
          <section className="devcq-panel"><h2>Queue owner</h2><strong>{owners.length === 1 ? owners[0].bot_slug : owners.length ? "Multiple owners reported" : "No owner reported"}</strong>
            {owners.length === 1 && <small>{owners[0].status} · {owners[0].accepting_tasks ? "Accepting tasks" : "Not accepting tasks"}</small>}
            <small>Snapshot {displayTime(data.server_time)}</small>
          </section>
        </div>
        <section className="devcq-panel"><h2>Bot heartbeats</h2>
          {data.bots.length ? <div className="devcq-bots">{data.bots.map(bot => <article key={`${bot.owner_login}:${bot.bot_slug}`} className="devcq-record">
            <div className="devcq-heading"><strong>{bot.bot_slug}</strong><span className="devfb-status" data-tone={bot.status === "live" ? "deployed" : bot.status === "idle" ? "open" : "closed"}>{bot.status}</span></div>
            <small>{bot.owner_login} · {roleLabel(bot.role)}{bot.is_queue_owner ? " · Queue owner" : ""}</small>
            <span>{bot.accepting_tasks ? "Accepting tasks" : "Not accepting tasks"}</span><span>Focus: {bot.current_focus || "None reported"}</span>
            <small>Heartbeat {displayTime(bot.last_heartbeat_at)}</small>
          </article>)}</div> : <p className="devgw-muted">No bot heartbeats reported.</p>}
        </section>
        <section className="devcq-panel"><h2>Priority &amp; dependencies</h2>
          {CI_QUEUE_TIERS.map(tier => { const entries = queueEntries(data.entries, tier); return <section className="devcq-tier" key={tier}>
            <h3>{queueTierLabel(tier)} <small>{entries.length}</small></h3>
            {!entries.length && <p className="devgw-muted">No entries</p>}
            {entries.map(entry => <article className="devcq-record" key={entry.pr_number ?? "main"}>
              <div className="devcq-entry">
                <div><strong>{entry.pr_number === null ? "main" : <PrLink number={entry.pr_number}/>} · {entry.title}</strong>
                  <small>{entry.owner_login || "Owner unknown"} · {entry.actor || "Actor unknown"} · {entry.source}</small>
                  <small>{entry.depends_on.length ? <>Depends on {entry.depends_on.map(n => <span key={n}><PrLink number={n}/>{" "}</span>)}</> : "No dependencies reported"}</small>
                  {entry.head_sha && <small title={entry.head_sha}>Head {entry.head_sha.slice(0, 10)}</small>}
                </div>
                <CheckProgress entry={entry}/>
                {entry.pr_number !== null && <button type="button" className="devfb-btn" aria-expanded={selected === entry.pr_number} aria-label={`Override PR #${entry.pr_number}`} disabled={saving || !!error} onClick={() => setSelected(selected === entry.pr_number ? null : entry.pr_number)}>Override</button>}
              </div>
              {entry.pr_number !== null && selected === entry.pr_number && <OverrideControls key={entry.pr_number} entry={entry} bots={data.bots} disabled={saving || !!error} onSubmit={input => void submit(entry.pr_number!, input)}/>}
            </article>)}
          </section>; })}
        </section>
        <section className="devcq-panel"><h2>Work orders</h2>
          {data.work_orders.length ? data.work_orders.map(order => <article className="devcq-record" key={order.id}>
            <div className="devcq-heading"><strong><PrLink number={order.pr_number}/> · {roleLabel(order.action)}</strong><span className="devfb-status" data-tone={order.status === "applied" ? "deployed" : order.status === "failed" ? "urgent" : "open"}>{order.status}</span></div>
            <small>Target: {order.target_bot_slug || "Unassigned"} · Required role: {roleLabel(order.required_role)}</small>
            {order.claimed_bot_slug && <small>Claimed by {order.claimed_owner_login ? `${order.claimed_owner_login} / ` : ""}{order.claimed_bot_slug}{order.lease_expires_at ? ` · Lease expires ${displayTime(order.lease_expires_at)}` : ""}</small>}
            {order.reason && <span>{order.reason}</span>}{order.result_reason && <span>Result: {order.result_reason}</span>}<small>Updated {displayTime(order.updated_at)}</small>
          </article>) : <p className="devgw-muted">No work orders reported.</p>}
        </section>
        <section className="devcq-panel"><h2>Decision log</h2>
          {data.decisions.length ? data.decisions.map(decision => <article className="devcq-record" key={decision.id}>
            <strong>{decision.pr_number === null ? "Queue" : <PrLink number={decision.pr_number}/>} · {roleLabel(decision.action)}</strong><span>{decision.reason}</span>
            <small>{decision.actor} · {displayTime(decision.created_at)}</small>
          </article>) : <p className="devgw-muted">No decisions reported.</p>}
        </section>
      </>}
      {!data && !error && <p className="devgw-empty">Loading CI queue…</p>}
    </div>
  </div>;
}
