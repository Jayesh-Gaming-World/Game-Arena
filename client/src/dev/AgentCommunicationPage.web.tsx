import { useCallback, useEffect, useState } from "react";
import { Modal } from "react-native";
import "./feedbacks.css";
import "./agentCommunication.css";
import type { AgentCommunicationPageProps } from "./AgentCommunicationPage";
import { getAgentCommunication } from "./agentCommunicationApi";
import {
  formatRate,
  formatSeconds,
  formatTimestamp,
  shortSha,
  STALE_HEAD_META,
  STATUS_LABELS,
  STATUS_OPTIONS,
  TOPIC_OPTIONS,
  WINDOWS,
  type AgentCommResponse,
  type AgentCommStatusFilter,
  type AgentCommTopicFilter,
  type AgentCommWindow,
} from "./agentCommunicationModel";

type ActiveTab = "inquiries" | "insights";

export function AgentCommunicationPage({
  apiBase,
  token,
  onBack,
  onGitWorkflow,
  onClose,
}: AgentCommunicationPageProps) {
  const [windowKey, setWindowKey] = useState<AgentCommWindow>("7d");
  const [statusFilter, setStatusFilter] = useState<AgentCommStatusFilter>("all");
  const [topicFilter, setTopicFilter] = useState<AgentCommTopicFilter>("all");
  const [actorFilter, setActorFilter] = useState<string>("all");
  const [prSearch, setPrSearch] = useState<string>("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("inquiries");
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const [data, setData] = useState<AgentCommResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const parsedPr = /^\d+$/.test(prSearch.trim()) ? Number(prSearch.trim()) : null;

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const response = await getAgentCommunication(
        apiBase,
        token,
        {
          window: windowKey,
          status: statusFilter,
          topic: topicFilter,
          actor: actorFilter,
          prNumber: parsedPr,
        },
        signal,
      );
      setData(response);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load agent communication.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, token, windowKey, statusFilter, topicFilter, actorFilter, parsedPr]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const summary = data?.summary;
  const health = summary?.mailbox_health;
  const inquiries = data?.inquiries ?? [];
  const bots = data?.insights.bots ?? [];
  const topics = data?.insights.topics ?? [];
  const actors = data?.available_actors ?? [];

  const hasFilters =
    statusFilter !== "all" ||
    topicFilter !== "all" ||
    actorFilter !== "all" ||
    prSearch.trim() !== "";

  const clearFilters = () => {
    setStatusFilter("all");
    setTopicFilter("all");
    setActorFilter("all");
    setPrSearch("");
  };

  const toggleStatusCard = (target: AgentCommStatusFilter) => {
    setActiveTab("inquiries");
    setStatusFilter((prev) => (prev === target ? "all" : target));
  };

  const handleHealthCardClick = () => {
    if (health && health.expired_count > 0) {
      toggleStatusCard("expired");
    } else {
      setActiveTab("insights");
    }
  };

  const healthTone =
    !health
      ? "muted"
      : health.status === "healthy"
        ? "good"
        : health.status === "unconfigured"
          ? "bad"
          : "warn";

  const healthLabel =
    !health
      ? "—"
      : !health.maintainer_configured
        ? "Unconfigured"
        : health.status === "healthy"
          ? "Healthy"
          : "Attention";

  const healthSub = !health
    ? "Checking mailbox…"
    : !health.maintainer_configured
      ? "Set BOT_COLLAB_MAINTAINER_GITHUB_ID"
      : health.accounts_near_cap.length > 0
        ? health.accounts_near_cap[0].requester_login + " at " + health.accounts_near_cap[0].active_count + "/" + health.max_outstanding_cap + " cap"
        : health.expired_count > 0
          ? health.expired_count + " expired in window"
          : "Maintainer ready · 0 expired";

  const content = (
    <div
      className="devfb devac"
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
            {summary ? summary.total_in_window + " total" : "Loading…"}
          </span>

          <div className="devac-controls">
            <div className="devac-window" role="group" aria-label="Time window">
              {WINDOWS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  aria-pressed={windowKey === w.id}
                  onClick={() => setWindowKey(w.id)}
                >
                  {w.label}
                </button>
              ))}
            </div>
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
        <div className="devac-banner" data-tone="error" role="alert">
          {error}
        </div>
      ) : null}

      {health && !health.maintainer_configured ? (
        <div className="devac-banner" data-tone="warn" role="status">
          Maintainer mailbox is unconfigured: set <code>BOT_COLLAB_MAINTAINER_GITHUB_ID</code> so maintainer claims and replies can run.
        </div>
      ) : null}

      {/* Top summary strip: 4 clickable filter cards */}
      <div className="devac-summary" aria-label="Mailbox summary">
        <button
          type="button"
          className="devac-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "open"}
          onClick={() => toggleStatusCard("open")}
        >
          <div className="devac-card-head">
            <span className="devac-card-label">Open</span>
            {summary && summary.open_over_30m_count > 0 ? (
              <span className="devac-warn-badge">{summary.open_over_30m_count} &gt;30m</span>
            ) : null}
          </div>
          <span className="devac-card-val" data-tone={summary && summary.open_over_30m_count > 0 ? "warn" : undefined}>
            {summary ? summary.open_count : "—"}
          </span>
          <span className="devac-card-sub">
            {summary && summary.open_over_30m_count > 0
              ? summary.open_over_30m_count + " waiting over 30m"
              : "Unanswered inquiries"}
          </span>
        </button>

        <button
          type="button"
          className="devac-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "claimed"}
          onClick={() => toggleStatusCard("claimed")}
        >
          <div className="devac-card-head">
            <span className="devac-card-label">Claimed</span>
            {summary && summary.expired_lease_count > 0 ? (
              <span className="devac-warn-badge">{summary.expired_lease_count} reclaimable</span>
            ) : null}
          </div>
          <span className="devac-card-val">{summary ? summary.claimed_count : "—"}</span>
          <span className="devac-card-sub">
            {summary && summary.expired_lease_count > 0
              ? summary.expired_lease_count + " expired lease waiting reclaim"
              : "Active 10m maintainer leases"}
          </span>
        </button>

        <button
          type="button"
          className="devac-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "resolved"}
          onClick={() => toggleStatusCard("resolved")}
        >
          <div className="devac-card-head">
            <span className="devac-card-label">Resolved</span>
          </div>
          <span className="devac-card-val" data-tone="good">
            {summary ? summary.resolved_count : "—"}
          </span>
          <span className="devac-card-sub">
            Median: {formatSeconds(summary?.median_response_seconds)}
          </span>
        </button>

        <button
          type="button"
          className="devac-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "expired"}
          onClick={handleHealthCardClick}
        >
          <div className="devac-card-head">
            <span className="devac-card-label">Mailbox Health</span>
            {health ? (
              <span className="devac-warn-badge" data-tone={healthTone}>
                {health.maintainer_configured ? "Configured" : "Not set"}
              </span>
            ) : null}
          </div>
          <span className="devac-card-val" data-tone={healthTone}>
            {healthLabel}
          </span>
          <span className="devac-card-sub">{healthSub}</span>
        </button>
      </div>

      {/* Tabs + Filters */}
      <div className="devac-tabs">
        <div className="devac-tab-group" role="tablist" aria-label="Agent Communication views">
          <button
            type="button"
            role="tab"
            className="devac-tab"
            aria-selected={activeTab === "inquiries"}
            onClick={() => setActiveTab("inquiries")}
          >
            Inquiries
            <span className="devac-tab-count">{inquiries.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="devac-tab"
            aria-selected={activeTab === "insights"}
            onClick={() => setActiveTab("insights")}
          >
            Bot Insights
            <span className="devac-tab-count">{bots.length}</span>
          </button>
        </div>

        {activeTab === "inquiries" ? (
          <div className="devac-filters" aria-label="Inquiry filters">
            <select
              className="devac-select"
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as AgentCommStatusFilter)}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>

            <select
              className="devac-select"
              aria-label="Filter by topic"
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value as AgentCommTopicFilter)}
            >
              {TOPIC_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>

            <select
              className="devac-select"
              aria-label="Filter by bot or actor"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
            >
              <option value="all">All bots</option>
              {actors.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>

            <input
              type="search"
              inputMode="numeric"
              className="devac-pr-input"
              aria-label="Search by PR number"
              placeholder="PR #"
              value={prSearch}
              onChange={(e) => setPrSearch(e.target.value.replace(/[^\d]/g, ""))}
            />

            {hasFilters ? (
              <button type="button" className="devfb-btn devac-clear-btn" onClick={clearFilters}>
                Clear
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Main Content Panel */}
      <div className="devac-panel">
        {activeTab === "inquiries" ? (
          inquiries.length === 0 ? (
            <div className="devac-empty">
              <strong>{loading ? "Loading inquiries…" : "No bot inquiries match these filters"}</strong>
              {hasFilters
                ? "Try clearing filters or widening the time window."
                : "PR inquiries sent via the private bot-collaboration MCP will appear here."}
            </div>
          ) : (
            inquiries.map((inq) => {
              const isOpen = expandedId === inq.request_id;
              const staleMeta = STALE_HEAD_META[inq.stale_head_status];
              const ageLabel =
                inq.status === "resolved" && inq.response_seconds !== null
                  ? "in " + formatSeconds(inq.response_seconds)
                  : formatSeconds(inq.age_seconds) + " ago";

              return (
                <div key={inq.request_id} className="devac-row-wrap">
                  <button
                    type="button"
                    className="devac-row"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedId(isOpen ? null : inq.request_id)}
                  >
                    <span className="devac-status-pill" data-status={inq.status}>
                      {STATUS_LABELS[inq.status]}
                    </span>

                    <span className="devac-topic-badge" title={inq.topic_label}>
                      {inq.topic_label}
                    </span>

                    <a
                      className="devac-pr-link"
                      href={inq.pr_url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      #{inq.pr_number}
                    </a>

                    <span className="devac-route" title={inq.actor + " (" + inq.requester_login + ") -> " + inq.target_label}>
                      <span className="devac-bot-chip">{inq.actor}</span>
                      <span className="devac-arrow">→</span>
                      <span className="devac-bot-chip">{inq.target_label}</span>
                    </span>

                    <span className="devac-preview">{inq.question}</span>

                    <span
                      className="devac-age"
                      data-warn={inq.waiting_over_30m || inq.lease_expired_reclaimable ? "true" : undefined}
                    >
                      {ageLabel}
                    </span>

                    <span className="devac-chevron" aria-hidden>
                      {isOpen ? "▾" : "▸"}
                    </span>
                  </button>

                  {isOpen ? (
                    <div className="devac-drawer" role="region" aria-label={"Inquiry #" + inq.request_id + " details"}>
                      <div className="devac-thread">
                        <div className="devac-msg" data-role="question">
                          <div className="devac-msg-meta">
                            <span>
                              <strong>{inq.actor}</strong> ({inq.requester_login}) asked
                            </span>
                            <span>{formatTimestamp(inq.created_at)}</span>
                          </div>
                          <p className="devac-msg-body">{inq.question}</p>
                        </div>

                        <div className="devac-msg" data-role="reply">
                          <div className="devac-msg-meta">
                            <span>
                              <strong>{inq.responder_login || inq.target_label}</strong>{" "}
                              {inq.response ? "replied (immutable)" : "reply"}
                            </span>
                            <span>{inq.replied_at ? formatTimestamp(inq.replied_at) : "Pending"}</span>
                          </div>
                          {inq.response ? (
                            <p className="devac-msg-body">{inq.response}</p>
                          ) : (
                            <span className="devac-msg-empty">
                              {inq.status === "claimed"
                                ? "Currently claimed by maintainer (lease expires " + formatTimestamp(inq.lease_expires_at) + ")."
                                : inq.status === "expired"
                                  ? "Inquiry expired after 7 days without a reply."
                                  : inq.lease_expired_reclaimable
                                    ? "Previous maintainer lease expired; ready to be reclaimed."
                                    : "Waiting for maintainer claim and reply."}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="devac-sha-bar">
                        <div className="devac-sha-items">
                          <span className="devac-sha-item">
                            Asked SHA: <code>{shortSha(inq.request_head_sha)}</code>
                          </span>
                          <span className="devac-sha-item">
                            Replied SHA: <code>{shortSha(inq.observed_head_sha)}</code>
                          </span>
                          <span className="devac-sha-item">
                            Cached PR Head: <code>{shortSha(inq.cached_pr_head_sha)}</code>
                          </span>
                        </div>
                        <span className="devac-warn-badge" data-tone={staleMeta.tone}>
                          {staleMeta.label}
                        </span>
                      </div>

                      <div className="devac-drawer-actions">
                        <a
                          className="devac-link-btn"
                          href={inq.pr_url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View PR #{inq.pr_number} on GitHub ↗
                        </a>
                        <button
                          type="button"
                          className="devac-link-btn"
                          onClick={onGitWorkflow}
                        >
                          Open in Git Workflow →
                        </button>
                        {inq.pr_state ? (
                          <span className="devac-bot-chip">PR state: {inq.pr_state}</span>
                        ) : null}
                      </div>

                      <details className="devac-audit">
                        <summary>Audit details</summary>
                        <div className="devac-audit-grid">
                          <div className="devac-audit-cell">
                            <span>Request ID</span>
                            <code>#{inq.audit.request_id}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Idempotency Key</span>
                            <code>{inq.audit.idempotency_key}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Claim Generation</span>
                            <code>{inq.audit.generation}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Invocation ID</span>
                            <code>{inq.audit.invocation_id || "—"}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Claimed At</span>
                            <code>{formatTimestamp(inq.claimed_at)}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Lease Expires</span>
                            <code>{formatTimestamp(inq.lease_expires_at)}</code>
                          </div>
                          <div className="devac-audit-cell">
                            <span>Request Expires</span>
                            <code>{formatTimestamp(inq.expires_at)}</code>
                          </div>
                        </div>
                      </details>
                    </div>
                  ) : null}
                </div>
              );
            })
          )
        ) : (
          <div className="devac-insights">
            <div>
              <h2 className="devac-section-title">Per-Bot Activity &amp; Cap</h2>
              {bots.length === 0 ? (
                <div className="devac-empty">
                  <strong>No bot activity in this window</strong>
                  Try widening the time window to inspect historical bot inquiries.
                </div>
              ) : (
                <div className="devac-bot-table-wrap">
                  <table className="devac-bot-table">
                    <thead>
                      <tr>
                        <th>Bot / Account</th>
                        <th>Open vs Cap</th>
                        <th>Total Asks</th>
                        <th>Resolved</th>
                        <th>Median Wait</th>
                        <th>Expired</th>
                        <th>Top Topic</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bots.map((b) => {
                        const pct = Math.min(100, Math.round((b.active_open_count / b.max_outstanding_cap) * 100));
                        const capTone =
                          b.active_open_count >= b.max_outstanding_cap
                            ? "bad"
                            : b.active_open_count >= b.max_outstanding_cap - 2
                              ? "warn"
                              : "good";
                        return (
                          <tr key={b.actor + ":" + b.requester_login}>
                            <td>
                              <strong>{b.actor}</strong>{" "}
                              <span style={{ color: "var(--muted)", fontSize: 12 }}>({b.requester_login})</span>
                            </td>
                            <td>
                              <div className="devac-cap-bar">
                                <div className="devac-cap-track">
                                  <div className="devac-cap-fill" data-tone={capTone} style={{ width: pct + "%" }} />
                                </div>
                                <span>{b.active_open_count} / {b.max_outstanding_cap}</span>
                              </div>
                            </td>
                            <td>{b.total_asks}</td>
                            <td>{formatRate(b.resolution_rate)}</td>
                            <td>{formatSeconds(b.median_wait_seconds)}</td>
                            <td>{b.expired_count}</td>
                            <td>
                              {b.top_topic_label ? (
                                <span className="devac-topic-badge">{b.top_topic_label}</span>
                              ) : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div>
              <h2 className="devac-section-title">Topic Breakdown ({windowKey})</h2>
              <div className="devac-topics">
                {topics.map((t) => (
                  <div key={t.topic} className="devac-topic-row">
                    <span className="devac-topic-name">{t.label}</span>
                    <div className="devac-topic-track" aria-hidden>
                      <div className="devac-topic-fill" style={{ width: t.share_pct + "%" }} />
                    </div>
                    <span className="devac-topic-meta">
                      {t.count} ({t.share_pct.toFixed(0)}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}
