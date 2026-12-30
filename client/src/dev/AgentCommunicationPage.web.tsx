import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-native";
import { getAgentCommunication } from "./agentCommunicationApi";
import {
  formatTimestamp,
  shortSha,
  THREAD_STATUS_LABELS,
  type AgentCommResponse,
  type PrInboxEntry,
  type PrInboxMessage,
  type PrInboxScope,
  type PrInboxThreadStatus,
} from "./agentCommunicationModel";
import "./feedbacks.css";
import "./agentCommunication.css";

const NUDGE_STATUS_LABELS = {
  pending: "Awaiting response",
  answered: "Answered",
  superseded: "Superseded",
  resolved: "Resolved without reply",
} as const;

function MessageNudge({ message }: { message: PrInboxMessage }) {
  const status = message.nudge_status;
  const count = message.nudge_count ?? 0;
  if (!status || !Number.isSafeInteger(count) || count < 1 || !message.last_nudged_at) return null;
  return (
    <span className="devcomm-nudge" data-nudge-status={status}>
      <span className="devcomm-nudge-badge">
        <span aria-hidden="true">🔔</span> Nudged · {count}
      </span>
      <span className="devcomm-nudge-detail">
        Last nudged {formatTimestamp(message.last_nudged_at)} · {NUDGE_STATUS_LABELS[status]}
      </span>
    </span>
  );
}

export interface AgentCommunicationPageProps {
  apiBase: string;
  token: string;
  onBack: () => void;
  onClose: () => void;
  onOpenWorkflow?: (feedbackId: number) => void;
}

export function AgentCommunicationPage({
  apiBase,
  token,
  onBack,
  onClose,
  onOpenWorkflow,
}: AgentCommunicationPageProps) {
  const [scope, setScope] = useState<PrInboxScope>("active");
  const [statusFilter, setStatusFilter] = useState<"all" | PrInboxThreadStatus>("all");
  const [prSearch, setPrSearch] = useState("");
  const [submittedPr, setSubmittedPr] = useState<number | null>(null);
  const [data, setData] = useState<AgentCommResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPrs, setExpandedPrs] = useState<Record<number, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await getAgentCommunication(
        apiBase,
        token,
        {
          scope,
          prNumber: submittedPr,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setData(result);
      if (submittedPr !== null) {
        setExpandedPrs((prev) => ({ ...prev, [submittedPr]: true }));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Could not load Agent Communication.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [apiBase, token, scope, submittedPr]);

  useEffect(() => {
    void load();
    return () => abortRef.current?.abort();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const togglePr = (prNumber: number) => {
    setExpandedPrs((prev) => ({ ...prev, [prNumber]: !prev[prNumber] }));
  };

  const handlePrLookupSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = prSearch.replace(/[^0-9]/g, "");
    if (!cleaned) {
      setSubmittedPr(null);
      return;
    }
    const parsed = Number.parseInt(cleaned, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      setSubmittedPr(parsed);
    }
  };

  const clearLookup = () => {
    setPrSearch("");
    setSubmittedPr(null);
  };

  const totals = data?.inbox_totals;
  const visibleInboxes = useMemo(() => {
    const list = data?.pr_inboxes ?? [];
    if (statusFilter === "all") return list;
    return list.filter((entry) => {
      if (statusFilter === "open") return entry.open_count > 0;
      if (statusFilter === "claimed") return entry.claimed_count > 0;
      return entry.resolved_count > 0;
    });
  }, [data, statusFilter]);

  const toggleStatusCard = (target: PrInboxThreadStatus) => {
    setStatusFilter((prev) => (prev === target ? "all" : target));
  };

  const renderPrDrawer = (entry: PrInboxEntry) => {
    const hasConversations = entry.threads.length > 0 || entry.legacy_inquiries.length > 0;
    return (
      <div className="devcomm-pr-drawer" data-pr-drawer={entry.pr_number}>
        <div className="devcomm-pr-drawer-meta">
          <a
            href={entry.pr_url}
            target="_blank"
            rel="noopener noreferrer"
            className="devcomm-link-btn"
          >
            Open PR #{entry.pr_number} on GitHub ↗
          </a>
          {entry.feedback_id && onOpenWorkflow ? (
            <button
              type="button"
              className="devcomm-link-btn"
              onClick={() => onOpenWorkflow(entry.feedback_id!)}
            >
              Feedback #{entry.feedback_id} in Git Workflow
            </button>
          ) : null}
          {entry.cached_head_sha ? (
            <span className="devcomm-meta-chip">Head {shortSha(entry.cached_head_sha)}</span>
          ) : null}
          {entry.owner_label ? (
            <span className="devcomm-meta-chip">Owner: {entry.owner_label}</span>
          ) : null}
        </div>

        {!hasConversations ? (
          <div className="devcomm-empty-inbox">
            No conversations yet in PR #{entry.pr_number}&apos;s inbox.
          </div>
        ) : null}

        {entry.threads.map((thread) => (
          <div key={thread.thread_id} className="devcomm-thread-card">
            <div className="devcomm-thread-head">
              <span className="devcomm-status-pill" data-status={thread.status}>
                {THREAD_STATUS_LABELS[thread.status]}
              </span>
              <span className="devcomm-type-pill">{thread.query_type_title}</span>
              <span className="devcomm-role-chip">→ {thread.handler_role_label}</span>
              <span className="devcomm-agent-chip">{thread.agent_label}</span>
              {thread.status === "claimed" && thread.claimed_by_label ? (
                <span className="devcomm-meta-chip">
                  Locked by {thread.claimed_by_label}
                </span>
              ) : null}
              {thread.status === "resolved" && thread.resolved_by_label ? (
                <span className="devcomm-meta-chip">
                  Resolved by {thread.resolved_by_label}
                </span>
              ) : null}
            </div>
            <div className="devcomm-thread-subject">{thread.subject}</div>
            <div className="devcomm-msg-list">
              {thread.messages.map((msg) => (
                <div key={msg.message_id} className="devcomm-msg" data-side={msg.sender_side} data-message-id={msg.message_id}>
                  <div className="devcomm-msg-meta">
                    <strong>{msg.sender_label}</strong>
                    <span>{msg.sender_side === "handler" ? "Handler" : "Requester"}</span>
                    <span>{formatTimestamp(msg.created_at)}</span>
                    {msg.observed_head_sha ? (
                      <span>Head {shortSha(msg.observed_head_sha)}</span>
                    ) : null}
                    <MessageNudge message={msg} />
                  </div>
                  <div className="devcomm-msg-body">{msg.body}</div>
                </div>
              ))}
            </div>
          </div>
        ))}

        {entry.legacy_inquiries.map((leg) => (
          <div key={"legacy-" + leg.request_id} className="devcomm-thread-card devcomm-legacy-card">
            <div className="devcomm-thread-head">
              <span className="devcomm-status-pill" data-status={leg.status}>
                {THREAD_STATUS_LABELS[leg.status]}
              </span>
              <span className="devcomm-type-pill">Legacy · {leg.topic}</span>
              <span className="devcomm-agent-chip">{leg.agent_label}</span>
            </div>
            <div className="devcomm-msg-list">
              <div className="devcomm-msg" data-side="requester">
                <div className="devcomm-msg-meta">
                  <strong>{leg.agent_label}</strong>
                  <span>Requester</span>
                  <span>{formatTimestamp(leg.created_at)}</span>
                </div>
                <div className="devcomm-msg-body">{leg.question}</div>
              </div>
              {leg.response ? (
                <div className="devcomm-msg" data-side="handler">
                  <div className="devcomm-msg-meta">
                    <strong>{leg.responder_login || "Maintainer"}</strong>
                    <span>Handler</span>
                    <span>{formatTimestamp(leg.replied_at)}</span>
                  </div>
                  <div className="devcomm-msg-body">{leg.response}</div>
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    );
  };

  const content = (
    <div
      className="devfb devcomm"
      id="dev-agent-communication"
      role="dialog"
      aria-modal="true"
      aria-label="Developer Agent Communication"
    >
      <div className="devfb-bar">
        <div className="devfb-heading">
          <button type="button" className="devfb-btn" onClick={onBack}>
            ← Developer
          </button>
          <h1>Agent Communication</h1>
          <span className="devfb-count">
            {totals ? totals.active_pr_count + " active PRs" : "Loading…"}
          </span>

          <div className="devcomm-controls">
            <button
              type="button"
              className="devfb-btn"
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? "Loading…" : "Refresh"}
            </button>
            <button
              type="button"
              className="devfb-btn"
              aria-label="Close agent communication"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>
      </div>

      {error ? (
        <div className="devcomm-banner" data-tone="error" role="alert">
          {error}
        </div>
      ) : null}

      {data && !data.maintainer_configured ? (
        <div className="devcomm-banner" data-tone="warn" role="status">
          No active maintainer is configured in Private Contributors. Add an active maintainer to answer PR inbox queries.
        </div>
      ) : null}

      {/* Open, Claimed, Resolved totals side by side in one row on desktop and mobile */}
      <div className="devcomm-summary" role="group" aria-label="Query status totals">
        <button
          type="button"
          className="devcomm-card"
          data-summary-card="open"
          aria-pressed={statusFilter === "open"}
          onClick={() => toggleStatusCard("open")}
        >
          <span className="devcomm-card-label">Open</span>
          <span className="devcomm-card-val" data-tone={(totals?.open_count ?? 0) > 0 ? "warn" : undefined}>
            {totals ? totals.open_count : "—"}
          </span>
        </button>

        <button
          type="button"
          className="devcomm-card"
          data-summary-card="claimed"
          aria-pressed={statusFilter === "claimed"}
          onClick={() => toggleStatusCard("claimed")}
        >
          <span className="devcomm-card-label">Claimed</span>
          <span className="devcomm-card-val">
            {totals ? totals.claimed_count : "—"}
          </span>
        </button>

        <button
          type="button"
          className="devcomm-card"
          data-summary-card="resolved"
          aria-pressed={statusFilter === "resolved"}
          onClick={() => toggleStatusCard("resolved")}
        >
          <span className="devcomm-card-label">Resolved</span>
          <span className="devcomm-card-val" data-tone="good">
            {totals ? totals.resolved_count : "—"}
          </span>
        </button>
      </div>

      {/* Scope toggle (Active PRs default / Closed PRs lookup) + direct PR # lookup */}
      <div className="devcomm-scope-bar">
        <div className="devcomm-tab-group" role="tablist" aria-label="PR inbox scope">
          <button
            type="button"
            role="tab"
            className="devcomm-tab"
            aria-selected={scope === "active" && submittedPr === null}
            onClick={() => {
              setSubmittedPr(null);
              setPrSearch("");
              setScope("active");
            }}
          >
            Active PRs{totals ? " (" + totals.active_pr_count + ")" : ""}
          </button>
          <button
            type="button"
            role="tab"
            className="devcomm-tab"
            aria-selected={scope === "closed" && submittedPr === null}
            onClick={() => {
              setSubmittedPr(null);
              setPrSearch("");
              setScope("closed");
            }}
          >
            Closed PRs{totals ? " (" + totals.closed_pr_count + ")" : ""}
          </button>
        </div>

        <form className="devcomm-pr-lookup" onSubmit={handlePrLookupSubmit}>
          <input
            type="text"
            inputMode="numeric"
            aria-label="Look up PR number"
            placeholder="Look up PR # (open or closed)"
            value={prSearch}
            onChange={(e) => setPrSearch(e.target.value)}
          />
          <button type="submit" className="devfb-btn">
            Lookup
          </button>
          {submittedPr !== null ? (
            <button type="button" className="devfb-btn" onClick={clearLookup}>
              Clear
            </button>
          ) : null}
        </form>
      </div>

      <div className="devcomm-pr-list" role="list" aria-label="Per-PR inboxes">
        {loading && !data ? (
          <div className="devcomm-empty-state">Loading PR inboxes…</div>
        ) : visibleInboxes.length === 0 ? (
          <div className="devcomm-empty-state">
            {submittedPr !== null
              ? "No inbox found for PR #" + submittedPr + "."
              : scope === "closed"
                ? "No closed PR inboxes match this filter."
                : "No active PRs match this filter."}
          </div>
        ) : (
          visibleInboxes.map((entry) => {
            const expanded = Boolean(expandedPrs[entry.pr_number]);
            return (
              <div key={entry.pr_number} className="devcomm-pr-item" role="listitem">
                <button
                  type="button"
                  className="devcomm-pr-row"
                  data-pr-row={entry.pr_number}
                  aria-expanded={expanded}
                  onClick={() => togglePr(entry.pr_number)}
                >
                  <span className="devcomm-pr-chevron" aria-hidden="true">
                    {expanded ? "▾" : "▸"}
                  </span>
                  <span className="devcomm-pr-num">PR #{entry.pr_number}</span>
                  <span className="devcomm-pr-title">
                    {entry.pr_title || "Pull Request #" + entry.pr_number}
                  </span>
                  <span className="devcomm-pr-badges">
                    {entry.owner_label ? (
                      <span className="devcomm-agent-chip">{entry.owner_label}</span>
                    ) : null}
                    {entry.feedback_status ? (
                      <span className="devcomm-meta-chip">{entry.feedback_status}</span>
                    ) : null}
                    {entry.thread_count === 0 ? (
                      <span className="devcomm-meta-chip">Empty inbox</span>
                    ) : (
                      <>
                        {entry.open_count > 0 ? (
                          <span className="devcomm-status-pill" data-status="open">
                            {entry.open_count} open
                          </span>
                        ) : null}
                        {entry.claimed_count > 0 ? (
                          <span className="devcomm-status-pill" data-status="claimed">
                            {entry.claimed_count} claimed
                          </span>
                        ) : null}
                        {entry.resolved_count > 0 ? (
                          <span className="devcomm-status-pill" data-status="resolved">
                            {entry.resolved_count} resolved
                          </span>
                        ) : null}
                      </>
                    )}
                  </span>
                </button>
                {expanded ? renderPrDrawer(entry) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <Modal visible animationType="none" transparent onRequestClose={onClose}>
      {content}
    </Modal>
  );
}
