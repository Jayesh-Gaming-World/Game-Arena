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
            {summary ? summary.total_in_window + " total" : "Loading…"}
          </span>

          <div className="devcomm-controls">
            <div className="devcomm-window" role="group" aria-label="Time window">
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
        <div className="devcomm-banner" data-tone="error" role="alert">
          {error}
        </div>
      ) : null}

      {health && !health.maintainer_configured ? (
        <div className="devcomm-banner" data-tone="warn" role="status">
          Maintainer mailbox is unconfigured: set <code>BOT_COLLAB_MAINTAINER_GITHUB_ID</code> so maintainer claims and replies can run.
        </div>
      ) : null}

      {/* Top summary strip: 4 clickable filter cards */}
      <div className="devcomm-summary" aria-label="Mailbox summary">
        <button
          type="button"
          className="devcomm-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "open"}
          onClick={() => toggleStatusCard("open")}
        >
          <div className="devcomm-card-head">
            <span className="devcomm-card-label">Open</span>
            {summary && summary.open_over_30m_count > 0 ? (
              <span className="devcomm-warn-badge">{summary.open_over_30m_count} &gt;30m</span>
            ) : null}
          </div>
          <span className="devcomm-card-val" data-tone={summary && summary.open_over_30m_count > 0 ? "warn" : undefined}>
            {summary ? summary.open_count : "—"}
          </span>
          <span className="devcomm-card-sub">
            {summary && summary.open_over_30m_count > 0
              ? summary.open_over_30m_count + " waiting over 30m"
              : "Unanswered inquiries"}
          </span>
        </button>

        <button
          type="button"
          className="devcomm-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "claimed"}
          onClick={() => toggleStatusCard("claimed")}
        >
          <div className="devcomm-card-head">
            <span className="devcomm-card-label">Claimed</span>
            {summary && summary.expired_lease_count > 0 ? (
              <span className="devcomm-warn-badge">{summary.expired_lease_count} reclaimable</span>
            ) : null}
          </div>
          <span className="devcomm-card-val">{summary ? summary.claimed_count : "—"}</span>
          <span className="devcomm-card-sub">
            {summary && summary.expired_lease_count > 0
              ? summary.expired_lease_count + " expired lease waiting reclaim"
              : "Active 10m maintainer leases"}
          </span>
        </button>

        <button
          type="button"
          className="devcomm-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "resolved"}
          onClick={() => toggleStatusCard("resolved")}
        >
          <div className="devcomm-card-head">
            <span className="devcomm-card-label">Resolved</span>
          </div>
          <span className="devcomm-card-val" data-tone="good">
            {summary ? summary.resolved_count : "—"}
          </span>
          <span className="devcomm-card-sub">
            Median: {formatSeconds(summary?.median_response_seconds)}
          </span>
        </button>

        <button
          type="button"
          className="devcomm-card"
          aria-pressed={activeTab === "inquiries" && statusFilter === "expired"}
          onClick={handleHealthCardClick}
        >
          <div className="devcomm-card-head">
            <span className="devcomm-card-label">Mailbox Health</span>
            {health ? (
              <span className="devcomm-warn-badge" data-tone={healthTone}>
                {health.maintainer_configured ? "Configured" : "Not set"}
              </span>
            ) : null}
          </div>
          <span className="devcomm-card-val" data-tone={healthTone}>
            {healthLabel}
          </span>
          <span className="devcomm-card-sub">{healthSub}</span>
        </button>
      </div>

      {/* Tabs + Filters */}
      <div className="devcomm-tabs">
        <div className="devcomm-tab-group" role="tablist" aria-label="Agent Communication views">
          <button
            type="button"
            role="tab"
            className="devcomm-tab"
            aria-selected={activeTab === "inquiries"}
            onClick={() => setActiveTab("inquiries")}
          >
            Inquiries
            <span className="devcomm-tab-count">{inquiries.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="devcomm-tab"
            aria-selected={activeTab === "insights"}
            onClick={() => setActiveTab("insights")}
          >
            Agent Insights
            <span className="devcomm-tab-count">{bots.length}</span>
          </button>
        </div>

        {activeTab === "inquiries" ? (
          <div className="devcomm-filters" aria-label="Inquiry filters">
            <select
              className="devcomm-select"
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as AgentCommStatusFilter)}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>

            <select
              className="devcomm-select"
              aria-label="Filter by topic"
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value as AgentCommTopicFilter)}
            >
              {TOPIC_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>{opt.label}</option>
              ))}
            </select>

            <select
              className="devcomm-select"
              aria-label="Filter by agent or actor"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
            >
              <option value="all">All agents</option>
              {actors.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>

            <input
              type="search"
              inputMode="numeric"
              className="devcomm-pr-input"
              aria-label="Search by PR number"
              placeholder="PR #"
              value={prSearch}
              onChange={(e) => setPrSearch(e.target.value.replace(/[^\d]/g, ""))}
            />

            {hasFilters ? (
              <button type="button" className="devfb-btn devcomm-clear-btn" onClick={clearFilters}>
                Clear
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Main Content Panel */}
      <div className="devcomm-panel">
        {activeTab === "inquiries" ? (
          inquiries.length === 0 ? (
            <div className="devcomm-empty">
              <strong>{loading ? "Loading inquiries…" : "No agent inquiries match these filters"}</strong>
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
                <div key={inq.request_id} className="devcomm-row-wrap">
                  <button
                    type="button"
                    className="devcomm-row"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedId(isOpen ? null : inq.request_id)}
                  >
                    <span className="devcomm-status-pill" data-status={inq.status}>
                      {STATUS_LABELS[inq.status]}
                    </span>

                    <span className="devcomm-topic-badge" title={inq.topic_label}>
                      {inq.topic_label}
                    </span>

                    <a
                      className="devcomm-pr-link"
                      href={inq.pr_url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      #{inq.pr_number}
                    </a>

                    <span className="devcomm-route" title={inq.actor + " (" + inq.requester_login + ") -> " + inq.target_label}>
                      <span className="devcomm-bot-chip">{inq.actor}</span>
                      <span className="devcomm-arrow">→</span>
                      <span className="devcomm-bot-chip">{inq.target_label}</span>
                    </span>

                    <span className="devcomm-preview">{inq.question}</span>

                    <span
                      className="devcomm-age"
                      data-warn={inq.waiting_over_30m || inq.lease_expired_reclaimable ? "true" : undefined}
                    >
                      {ageLabel}
                    </span>

                    <span className="devcomm-chevron" aria-hidden>
                      {isOpen ? "▾" : "▸"}
                    </span>
                  </button>

                  {isOpen ? (
                    <div className="devcomm-drawer" role="region" aria-label={"Inquiry #" + inq.request_id + " details"}>
                      <div className="devcomm-thread">
                        <div className="devcomm-msg" data-role="question">
                          <div className="devcomm-msg-meta">
                            <span>
                              <strong>{inq.actor}</strong> ({inq.requester_login}) asked
                            </span>
                            <span>{formatTimestamp(inq.created_at)}</span>
                          </div>
                          <p className="devcomm-msg-body">{inq.question}</p>
                        </div>

                        <div className="devcomm-msg" data-role="reply">
                          <div className="devcomm-msg-meta">
                            <span>
                              <strong>{inq.responder_login || inq.target_label}</strong>{" "}
                              {inq.response ? "replied (immutable)" : "reply"}
                            </span>
                            <span>{inq.replied_at ? formatTimestamp(inq.replied_at) : "Pending"}</span>
                          </div>
                          {inq.response ? (
                            <p className="devcomm-msg-body">{inq.response}</p>
                          ) : (
                            <span className="devcomm-msg-empty">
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

                      <div className="devcomm-sha-bar">
                        <div className="devcomm-sha-items">
                          <span className="devcomm-sha-item">
                            Asked SHA: <code>{shortSha(inq.request_head_sha)}</code>
                          </span>
                          <span className="devcomm-sha-item">
                            Replied SHA: <code>{shortSha(inq.observed_head_sha)}</code>
                          </span>
                          <span className="devcomm-sha-item">
                            Cached PR Head: <code>{shortSha(inq.cached_pr_head_sha)}</code>
                          </span>
                        </div>
                        <span className="devcomm-warn-badge" data-tone={staleMeta.tone}>
                          {staleMeta.label}
                        </span>
                      </div>

                      <div className="devcomm-drawer-actions">
                        <a
                          className="devcomm-link-btn"
                          href={inq.pr_url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View PR #{inq.pr_number} on GitHub ↗
                        </a>
                        <button
                          type="button"
                          className="devcomm-link-btn"
                          onClick={onGitWorkflow}
                        >
                          Open in Git Workflow →
                        </button>
                        {inq.pr_state ? (
                          <span className="devcomm-bot-chip">PR state: {inq.pr_state}</span>
                        ) : null}
                      </div>

                      <details className="devcomm-audit">
                        <summary>Audit details</summary>
                        <div className="devcomm-audit-grid">
                          <div className="devcomm-audit-cell">
                            <span>Request ID</span>
                            <code>#{inq.audit.request_id}</code>
                          </div>
                          <div className="devcomm-audit-cell">
                            <span>Idempotency Key</span>
                            <code>{inq.audit.idempotency_key}</code>
                          </div>
                          <div className="devcomm-audit-cell">
                            <span>Claim Generation</span>
                            <code>{inq.audit.generation}</code>
                          </div>
                          <div className="devcomm-audit-cell">
                            <span>Invocation ID</span>
                            <code>{inq.audit.invocation_id || "—"}</code>
                          </div>
                          <div className="devcomm-audit-cell">
                            <span>Claimed At</span>
                            <code>{formatTimestamp(inq.claimed_at)}</code>
                          </div>
                          <div className="devcomm-audit-cell">
                            <span>Lease Expires</span>
                            <code>{formatTimestamp(inq.lease_expires_at)}</code>
                          </div>
                          <div className="devcomm-audit-cell">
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
          <div className="devcomm-insights">
            <div>
              <h2 className="devcomm-section-title">Per-Agent Activity &amp; Cap</h2>
              {bots.length === 0 ? (
                <div className="devcomm-empty">
                  <strong>No agent activity in this window</strong>
                  Try widening the time window to inspect historical agent inquiries.
                </div>
              ) : (
                <div className="devcomm-bot-table-wrap">
                  <table className="devcomm-bot-table">
                    <thead>
                      <tr>
                        <th>Agent / Account</th>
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
                              <div className="devcomm-cap-bar">
                                <div className="devcomm-cap-track">
                                  <div className="devcomm-cap-fill" data-tone={capTone} style={{ width: pct + "%" }} />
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
                                <span className="devcomm-topic-badge">{b.top_topic_label}</span>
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
              <h2 className="devcomm-section-title">Topic Breakdown ({windowKey})</h2>
              <div className="devcomm-topics">
                {topics.map((t) => (
                  <div key={t.topic} className="devcomm-topic-row">
                    <span className="devcomm-topic-name">{t.label}</span>
                    <div className="devcomm-topic-track" aria-hidden>
                      <div className="devcomm-topic-fill" style={{ width: t.share_pct + "%" }} />
                    </div>
                    <span className="devcomm-topic-meta">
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
