import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./feedbacks.css";
import "./botActions.css";
import type { BotActionsPageProps } from "./BotActionsPage";
import { getBotActionCatalog, type BotActionCatalog, type RequestStatus } from "./botActionsApi";

type Tab = "catalog" | "requests";
const STATUSES: RequestStatus[] = ["pending", "accepted", "done", "declined"];

function when(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export function BotActionsPage({ apiBase, token, onBack, onClose }: BotActionsPageProps) {
  const [tab, setTab] = useState<Tab>("catalog");
  const [category, setCategory] = useState<string>("all");
  const [status, setStatus] = useState<RequestStatus | "all">("all");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [data, setData] = useState<BotActionCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const requestController = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await getBotActionCatalog(apiBase, token, controller.signal, status);
      if (!controller.signal.aborted) setData({ ...result, request_status: status });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load the bot action catalog.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [apiBase, token, status]);

  useEffect(() => {
    void load();
    return () => requestController.current?.abort();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const categories = data?.categories ?? [];
  const actions = useMemo(
    () => (data?.actions ?? []).filter((action) => category === "all" || action.category === category),
    [data, category],
  );
  const adminActions = actions.filter((action) => action.bot_type === "admin");
  const contributorActions = actions.filter((action) => action.bot_type === "contributor");
  const requests = (data?.requests ?? []).filter((request) => status === "all" || request.status === status);
  const totalRequests = data ? STATUSES.reduce((sum, item) => sum + (data.request_counts[item] ?? 0), 0) : 0;
  const matchingRequests = data ? (status === "all" ? totalRequests : data.request_counts[status] ?? 0) : 0;
  const currentResults = data !== null && (data.request_status ?? "all") === status;

  const renderActions = (title: string, list: typeof actions, empty: string) => (
    <section className="devba-section" aria-label={title}>
      <h2>{title}</h2>
      {list.length === 0 ? <p className="devba-empty">{empty}</p> : null}
      <ul className="devba-list">
        {list.map((action) => (
          <li key={action.action_id} className="devba-card" data-bot-type={action.bot_type}>
            <div className="devba-card-head">
              <strong className="devba-title">{action.title}</strong>
              <code className="devba-id">{action.action_id}</code>
            </div>
            <div className="devba-meta">
              <span className="devba-pill">{action.category_label ?? action.category}</span>
              <span className="devba-pill" data-bot-type={action.bot_type}>{action.bot_type}</span>
              {action.publisher_actor ? <span className="devba-pill">{action.publisher_actor}</span> : null}
            </div>
            <p>{action.description}</p>
            {action.rules ? <p className="devba-rules"><b>Rules:</b> {action.rules}</p> : null}
            {action.approver ? <p className="devba-rules"><b>Approves:</b> {action.approver}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <div className="devfb devba" role="dialog" aria-modal="true" aria-label="Developer Agent Communication: Bot Actions">
      <div className="devfb-bar">
        <div className="devfb-heading">
          <button type="button" className="devfb-btn" onClick={onBack}>← Developer</button>
          <h1>Bot Actions</h1>
          <span className="devfb-count">{data ? data.actions.length + " actions" : "Loading…"}</span>
          <div className="devba-controls">
            <div className="devba-tabs" role="tablist" aria-label="Bot action views">
              <button type="button" role="tab" aria-selected={tab === "catalog"} onClick={() => setTab("catalog")}>Catalog</button>
              <button type="button" role="tab" aria-selected={tab === "requests"} onClick={() => setTab("requests")}>Requests</button>
            </div>
            <button type="button" className="devfb-btn" disabled={loading} onClick={() => void load()}>
              {loading ? "Loading…" : "Refresh"}
            </button>
            <button type="button" className="devfb-btn" aria-label="Close bot actions" onClick={onClose}>✕</button>
          </div>
        </div>
      </div>

      {error ? <div className="devba-banner" role="alert">{error}</div> : null}

      {tab === "catalog" ? (
        <>
          <div className="devba-filters" role="group" aria-label="Category filter">
            <button type="button" aria-pressed={category === "all"} onClick={() => setCategory("all")}>All categories</button>
            {categories.map((item) => (
              <button key={item.category_id} type="button" aria-pressed={category === item.category_id}
                onClick={() => setCategory(item.category_id)}>{item.label}</button>
            ))}
          </div>
          {data && data.bots.length > 0 ? (
            <p className="devba-bots" aria-label="Registered bots">
              Bots: {data.bots.map((bot) => bot.actor + " (" + bot.bot_type + ")").join(", ")}
            </p>
          ) : null}
          {renderActions("Admin actions", adminActions, "No admin actions in this category.")}
          {renderActions("Contributor actions", contributorActions, "No contributor actions published yet.")}
        </>
      ) : (
        <>
          <div className="devba-filters" role="group" aria-label="Status filter">
            <button type="button" aria-pressed={status === "all"} onClick={() => setStatus("all")}>
              All ({totalRequests})
            </button>
            {STATUSES.map((item) => (
              <button key={item} type="button" aria-pressed={status === item} onClick={() => setStatus(item)}>
                {item} ({data ? data.request_counts[item] ?? 0 : 0})
              </button>
            ))}
          </div>
          {currentResults && requests.length < matchingRequests ? (
            <p className="devba-empty" role="status">
              Showing the latest {requests.length} of {matchingRequests} {status === "all" ? "" : status + " "}requests.
            </p>
          ) : null}
          {!currentResults && loading ? <p className="devba-empty">Loading requests…</p> : null}
          {requests.length === 0 && (currentResults || !loading) && !error ? (
            <p className="devba-empty">No admin action requests.</p>
          ) : null}
          <ul className="devba-list" aria-label="Admin action requests">
            {requests.map((request) => (
              <li key={request.request_id} className="devba-card devba-request" data-status={request.status}>
                <button type="button" className="devba-request-toggle" aria-expanded={expanded === request.request_id}
                  onClick={() => setExpanded(expanded === request.request_id ? null : request.request_id)}>
                  <span className="devba-title">#{request.request_id} {request.action_title ?? request.action_id}</span>
                  <span className="devba-pill" data-status={request.status}>{request.status}</span>
                </button>
                <div className="devba-meta">
                  <span>{request.requester_actor} ({request.requester_bot_type})</span>
                  {request.pr_number ? <span>PR #{request.pr_number}</span> : null}
                  <span>{when(request.created_at)}</span>
                </div>
                <p>{request.reason}</p>
                {expanded === request.request_id && request.details ? (
                  <section className="devba-details" aria-label={"Details for request " + request.request_id}>
                    <b>Details</b>
                    <div>{request.details}</div>
                  </section>
                ) : null}
                {expanded === request.request_id ? (
                  <ol className="devba-audit" aria-label={"Audit trail for request " + request.request_id}>
                    {request.audit.map((event, index) => (
                      <li key={index}>
                        <b>{event.from_status ? event.from_status + " → " : ""}{event.to_status}</b>
                        {" by " + event.actor_login + " · " + when(event.created_at)}
                        {event.note ? <div className="devba-rules">{event.note}</div> : null}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
