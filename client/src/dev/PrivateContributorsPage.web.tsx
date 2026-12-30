import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ContributorActivity } from "./ContributorActivity";
import { collectContributionActivity, type ContributionActivity } from "./contributorActivityModel";
import { listGitWorkflow } from "./gitWorkflowApi";
import { reconcileWorkflowSnapshot } from "./gitWorkflowModel";
import { Modal } from "react-native";
import { PanelHeader } from "../PanelHeader";
import { addContributor, contributorsErrorMessage, listContributors, updateContributor } from "./privateContributorsApi";
import type { PrivateContributorsPageProps } from "./PrivateContributorsPage";
import {
  canPromoteContributor,
  contributorRoleLabel,
  isMaintainerRole,
  MAX_DISPLAY_NAME,
  MAX_NOTE,
  summarizeContributors,
  upsertContributor,
  validateGithubLogin,
  type ContributorFilter,
  type ContributorRecord,
} from "./privateContributorsModel";
import "./feedbacks.css";
import "./privateContributors.css";

const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : stamp.format(parsed);
}

export function PrivateContributorsPage({ apiBase, token, onBack, onClose }: PrivateContributorsPageProps) {
  const [contributors, setContributors] = useState<ContributorRecord[] | null>(null);
  const [filter, setFilter] = useState<ContributorFilter>("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activity, setActivity] = useState<ContributionActivity | null>(null);
  const [activityError, setActivityError] = useState("");
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityRefresh, setActivityRefresh] = useState(0);

  const [githubLogin, setGithubLogin] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [note, setNote] = useState("");
  const [autoMerge, setAutoMerge] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyLogin, setBusyLogin] = useState<string | null>(null);
  const [roleEditLogin, setRoleEditLogin] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await listContributors(apiBase, token);
      setContributors(data.contributors);
    } catch (error) {
      setLoadError(contributorsErrorMessage(error, "load"));
    } finally {
      setLoading(false);
    }
  }, [apiBase, token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    setActivityLoading(true);
    setActivityError("");
    setActivity(null);
    void collectContributionActivity(async offset => reconcileWorkflowSnapshot(
      await listGitWorkflow(apiBase, token, null, offset, controller.signal, ""),
    )).then(result => {
      if (!controller.signal.aborted) setActivity(result);
    }).catch(() => {
      if (!controller.signal.aborted) setActivityError("Contribution activity could not be loaded. Refresh to try again.");
    }).finally(() => {
      if (!controller.signal.aborted) setActivityLoading(false);
    });
    return () => controller.abort();
  }, [apiBase, token, activityRefresh]);

  const summary = contributors ? summarizeContributors(contributors) : { total: 0, active: 0, revoked: 0 };
  const visible = (contributors ?? []).filter((item) => filter === "all" || item.status === filter);
  const validation = validateGithubLogin(githubLogin);

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    if (validation.error) {
      setBanner({ tone: "error", text: validation.error });
      return;
    }
    setSubmitting(true);
    setBanner(null);
    try {
      const result = await addContributor(apiBase, token, {
        github_login: validation.normalized,
        display_name: displayName.trim() || undefined,
        note: note.trim() || undefined,
        auto_merge_enabled: autoMerge,
      });
      setContributors((current) => upsertContributor(current ?? [], result.contributor));
      setGithubLogin("");
      setDisplayName("");
      setNote("");
      setAutoMerge(true);
      setBanner({
        tone: "ok",
        text: result.reactivated
          ? "Restored @" + result.contributor.github_login + " to active Private Contributors."
          : "Added @" + result.contributor.github_login + " to Private Contributors.",
      });
    } catch (error) {
      setBanner({ tone: "error", text: contributorsErrorMessage(error, "add") });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusToggle(item: ContributorRecord) {
    if (busyLogin || item.is_protected) return;
    const nextStatus = item.status === "active" ? "revoked" : "active";
    setBusyLogin(item.github_login);
    setBanner(null);
    try {
      const result = await updateContributor(apiBase, token, item.github_login, { status: nextStatus });
      setContributors((current) => upsertContributor(current ?? [], result.contributor));
      setBanner({
        tone: "ok",
        text:
          nextStatus === "revoked"
            ? "Revoked @" + item.github_login + ". Feedback MCP access is disabled immediately."
            : "Restored @" + item.github_login + " to active status.",
      });
    } catch (error) {
      setBanner({ tone: "error", text: contributorsErrorMessage(error, "update") });
    } finally {
      setBusyLogin(null);
    }
  }

  async function handlePromote(item: ContributorRecord) {
    if (busyLogin || roleEditLogin !== item.github_login || !canPromoteContributor(item)) return;
    setBusyLogin(item.github_login);
    setBanner(null);
    try {
      const result = await updateContributor(apiBase, token, item.github_login, { role: "maintainer" });
      setContributors((current) => upsertContributor(current ?? [], result.contributor));
      setRoleEditLogin(null);
      setBanner({ tone: "ok", text: "@" + result.contributor.github_login + " is now a protected Maintainer." });
    } catch (error) {
      setBanner({ tone: "error", text: contributorsErrorMessage(error, "update") });
    } finally {
      setBusyLogin(null);
    }
  }

  async function handleAutoMergeToggle(item: ContributorRecord) {
    if (busyLogin) return;
    setBusyLogin(item.github_login);
    setBanner(null);
    try {
      const result = await updateContributor(apiBase, token, item.github_login, {
        auto_merge_enabled: !item.auto_merge_enabled,
      });
      setContributors((current) => upsertContributor(current ?? [], result.contributor));
      setBanner({
        tone: "ok",
        text:
          "@" +
          item.github_login +
          " auto-merge " +
          (result.contributor.auto_merge_enabled ? "enabled." : "disabled."),
      });
    } catch (error) {
      setBanner({ tone: "error", text: contributorsErrorMessage(error, "update") });
    } finally {
      setBusyLogin(null);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onBack}>
      <div className="devfb devpc" id="dev-private-contributors">
        <header className="devfb-bar">
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <div className="devfb-heading">
              <button
                type="button"
                className="devfb-btn devfb-back"
                onClick={onBack}
                aria-label="Back to Developer tools"
              >
                <span aria-hidden="true">←</span>
                <em>Developer</em>
              </button>
              <h1>Private Contributors</h1>
              <span className="devfb-count" aria-label={summary.active + " active contributors"}>
                {summary.active} active
              </span>
            </div>
          </PanelHeader>
        </header>

        <p className="devpc-caption">
          Approved GitHub usernames can open pull requests and use Feedback MCP. Developer UI access remains restricted to trusted team members.
        </p>

        <div className="devpc-stats" role="group" aria-label="Filter contributors by status">
          <button
            type="button"
            className="devfb-stat"
            data-tone="deployed"
            aria-pressed={filter === "active"}
            onClick={() => setFilter("active")}
          >
            <strong>{summary.active}</strong>
            <span>Active</span>
          </button>
          <button
            type="button"
            className="devfb-stat"
            data-tone="urgent"
            aria-pressed={filter === "revoked"}
            onClick={() => setFilter("revoked")}
          >
            <strong>{summary.revoked}</strong>
            <span>Revoked</span>
          </button>
          <button
            type="button"
            className="devfb-stat"
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            <strong>{summary.total}</strong>
            <span>All</span>
          </button>
        </div>

        {banner ? (
          <div className="devpc-banner" data-tone={banner.tone} role={banner.tone === "error" ? "alert" : "status"}>
            <span>{banner.text}</span>
          </div>
        ) : null}

        {loadError ? (
          <div className="devpc-banner" data-tone="error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="devfb-btn" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : null}

        <div className="devpc-columns">
          <section className="devpc-panel" aria-label="Add contributor">
            <h2>Add contributor</h2>
            <form className="devpc-form" onSubmit={handleAdd} noValidate>
              <div className="devpc-field">
                <label htmlFor="pc-github-login">GitHub username</label>
                <input
                  id="pc-github-login"
                  type="text"
                  value={githubLogin}
                  maxLength={40}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="e.g. octocat"
                  aria-invalid={Boolean(githubLogin.trim() && validation.error)}
                  onChange={(event) => setGithubLogin(event.target.value)}
                />
              </div>

              <div className="devpc-field">
                <label htmlFor="pc-display-name">Display name (optional)</label>
                <input
                  id="pc-display-name"
                  type="text"
                  value={displayName}
                  maxLength={MAX_DISPLAY_NAME}
                  autoComplete="off"
                  placeholder="e.g. Alex Chen"
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </div>

              <div className="devpc-field">
                <label htmlFor="pc-note">Note (optional)</label>
                <input
                  id="pc-note"
                  type="text"
                  value={note}
                  maxLength={MAX_NOTE}
                  autoComplete="off"
                  placeholder="e.g. Guest PRs, AI bot"
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>

              <label className="devpc-check" htmlFor="pc-auto-merge">
                <input
                  id="pc-auto-merge"
                  type="checkbox"
                  checked={autoMerge}
                  onChange={(event) => setAutoMerge(event.target.checked)}
                />
                <span>Allow auto-merge once CI checks pass</span>
              </label>

              <button type="submit" className="devfb-btn devfb-primary" disabled={submitting || !githubLogin.trim()}>
                {submitting ? "Saving…" : "Add contributor"}
              </button>

              <p className="devpc-hint">
                Re-adding a previously revoked GitHub username restores them to active status immediately.
              </p>
            </form>
          </section>

          <section className="devpc-panel" aria-label="Contributors list" aria-busy={loading}>
            <div className="devpc-list-head">
              <h2>Contributors ({visible.length})</h2>
              <button type="button" className="devfb-btn" onClick={() => { void load(); setActivityRefresh(n => n + 1); }} disabled={loading || activityLoading}>
                {loading ? "Loading…" : "Refresh"}
              </button>
            </div>

            <p className="devpc-hint">Contribution totals count unique feedback owned by each GitHub account. Linked PRs reflect the associated PRs in Git Workflow; actor is the current recorded owner, not historical authorship.</p>
            {activityLoading ? <p role="status" className="devpc-hint">Loading contribution activity…</p> : null}
            {activityError ? <p role="alert" className="devpc-banner" data-tone="error">{activityError}</p> : null}
            {activity && (!activity.complete || !activity.githubCurrent) ? <p role="status" className="devpc-banner" data-tone="error">Contribution data is incomplete or GitHub observations are stale. Counts and stages are provisional; refresh to verify.</p> : null}
            {loading && !contributors ? (
              <p role="status" className="devpc-empty">Loading Private Contributors…</p>
            ) : visible.length === 0 ? (
              <p className="devpc-empty">No contributors match this filter.</p>
            ) : (
              <ul className="devpc-list">
                {visible.map((item) => {
                  const isBusy = busyLogin === item.github_login;
                  return (
                    <li key={item.github_login} className="devpc-item" data-status={item.status}>
                      <div className="devpc-item-top">
                        <div className="devpc-identity">
                          <strong className="devpc-login">@{item.github_login}</strong>
                          {item.display_name ? <span className="devpc-display">{item.display_name}</span> : null}
                        </div>
                        <div className="devpc-pills">
                          <span className={"devpc-pill " + (isMaintainerRole(item.role) ? "devpc-pill-owner" : "devpc-pill-contributor")}>
                            {contributorRoleLabel(item.role)}
                          </span>
                          <span className={"devpc-pill " + (item.status === "active" ? "devpc-pill-active" : "devpc-pill-revoked")}>
                            {item.status === "active" ? "Active" : "Revoked"}
                          </span>
                        </div>
                      </div>

                      {item.note ? <p className="devpc-note">{item.note}</p> : null}

                      <div className="devpc-meta">
                        <span>Added by {item.added_by}</span>
                        <span>Added {formatTimestamp(item.created_at)}</span>
                        {item.revoked_at ? <span>Revoked {formatTimestamp(item.revoked_at)}</span> : null}
                      </div>

                      {activity ? <ContributorActivity login={item.github_login} activity={activity} /> : null}

                      <div className="devpc-actions">
                        <button
                          type="button"
                          className="devfb-btn devpc-toggle"
                          aria-pressed={item.auto_merge_enabled}
                          disabled={isBusy}
                          onClick={() => void handleAutoMergeToggle(item)}
                        >
                          Auto-merge: {item.auto_merge_enabled ? "On" : "Off"}
                        </button>

                        {canPromoteContributor(item) && roleEditLogin !== item.github_login ? (
                          <button
                            type="button"
                            className="devfb-btn devpc-action-btn"
                            disabled={Boolean(busyLogin)}
                            onClick={() => { setBanner(null); setRoleEditLogin(item.github_login); }}
                          >
                            Edit role
                          </button>
                        ) : null}

                        {item.is_protected ? (
                          <button
                            type="button"
                            className="devfb-btn devpc-action-btn"
                            disabled
                            title="Maintainer cannot be revoked"
                          >
                            Protected
                          </button>
                        ) : item.status === "active" ? (
                          <button
                            type="button"
                            className="devfb-btn devfb-danger devpc-action-btn"
                            disabled={isBusy}
                            onClick={() => void handleStatusToggle(item)}
                          >
                            {isBusy ? "Revoking…" : "Revoke"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="devfb-btn devfb-primary devpc-action-btn"
                            disabled={isBusy}
                            onClick={() => void handleStatusToggle(item)}
                          >
                            {isBusy ? "Restoring…" : "Restore"}
                          </button>
                        )}
                      </div>
                      {canPromoteContributor(item) && roleEditLogin === item.github_login ? (
                        <section className="devpc-role-confirm" aria-label={"Confirm maintainer promotion for @" + item.github_login}>
                          <p><strong>Promote @{item.github_login} to Maintainer?</strong></p>
                          <p>Maintainers cannot be revoked or demoted in Private Contributors. Only confirm an authorized promotion.</p>
                          <div className="devpc-actions">
                            <button type="button" className="devfb-btn" disabled={Boolean(busyLogin)}
                              onClick={() => setRoleEditLogin(null)}>Cancel</button>
                            <button type="button" className="devfb-btn devfb-danger" disabled={Boolean(busyLogin)}
                              onClick={() => void handlePromote(item)}>{isBusy ? "Saving…" : "Confirm maintainer promotion"}</button>
                          </div>
                        </section>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </Modal>
  );
}
