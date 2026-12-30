import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-native";
import "./feedbacks.css";
import "./agentSkillset.css";
import type { AgentSkillsetPageProps } from "./AgentSkillsetPage";
import {
  createSkill,
  deleteSkill,
  getAgentSkillset,
  setAssignment,
  setCapability,
  updateSkill,
} from "./agentSkillsetApi";
import {
  capabilityLabel,
  filterBots,
  filterSkills,
  nextAttestedStatus,
  PROVENANCE_LABELS,
  READINESS_LABELS,
  slugify,
  STATUS_LABELS,
  type AgentSkillsetResponse,
  type BotEntry,
  type CapabilityCheck,
  type ReadinessFilter,
  type SkillCategory,
  type SkillEntry,
  type SkillInput,
} from "./agentSkillsetModel";

type ActiveTab = "bots" | "catalog";

type SkillDraft = SkillInput & { editing: boolean };

const EMPTY_DRAFT: SkillDraft = {
  id: "",
  name: "",
  description: "",
  category: "operations",
  required_capabilities: [],
  portable: true,
  editing: false,
};

function ReadinessBadge({ readiness }: { readiness: BotEntry["readiness"] }) {
  return (
    <span className="devsk-ready" data-readiness={readiness}>
      <span className="devsk-dot" aria-hidden="true" />
      {READINESS_LABELS[readiness]}
    </span>
  );
}

function CapabilityRow({
  cap,
  busy,
  onToggle,
}: {
  cap: CapabilityCheck;
  busy: boolean;
  onToggle?: (cap: CapabilityCheck) => void;
}) {
  const attested = cap.provenance === "admin_attested";
  return (
    <li className="devsk-cap" data-status={cap.status}>
      <span className="devsk-cap-icon" aria-hidden="true">
        {cap.status === "granted" ? "✓" : cap.status === "missing" ? "✕" : "?"}
      </span>
      <div className="devsk-cap-main">
        <div className="devsk-cap-title">
          <span className="devsk-cap-name">{cap.label}</span>
          <span className="devsk-prov" data-prov={cap.provenance}>{PROVENANCE_LABELS[cap.provenance]}</span>
          <span className="devsk-cap-status" data-status={cap.status}>{STATUS_LABELS[cap.status]}</span>
        </div>
        <span className="devsk-cap-detail">
          {cap.detail}
          {cap.attested_by ? " · by " + cap.attested_by : ""}
        </span>
        {cap.status !== "granted" && cap.remediation ? (
          <span className="devsk-cap-fix">Fix: {cap.remediation}</span>
        ) : null}
      </div>
      {attested && onToggle ? (
        <button
          type="button"
          className="devsk-toggle"
          data-status={cap.status}
          disabled={busy}
          aria-label={"Attested access for " + cap.label + ": " + STATUS_LABELS[cap.status] + ". Change to " + STATUS_LABELS[nextAttestedStatus(cap.status)]}
          onClick={() => onToggle(cap)}
        >
          Mark {STATUS_LABELS[nextAttestedStatus(cap.status)].toLowerCase()}
        </button>
      ) : null}
    </li>
  );
}

export function AgentSkillsetPage({ apiBase, token, onBack, onClose }: AgentSkillsetPageProps) {
  const [data, setData] = useState<AgentSkillsetResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<ActiveTab>("bots");

  const [botFilter, setBotFilter] = useState("all");
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [expandedBot, setExpandedBot] = useState<string | null>(null);
  const [openSkill, setOpenSkill] = useState<string | null>(null);

  const [catalogCategory, setCatalogCategory] = useState("all");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  // Every read and write advances this tag; only the latest response may update the page.
  const requestVersion = useRef(0);
  const mutating = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (mutating.current) return;
    const version = ++requestVersion.current;
    setLoading(true);
    setError(null);
    try {
      const result = await getAgentSkillset(apiBase, token, signal);
      if (version === requestVersion.current && !signal?.aborted) setData(result);
    } catch (err) {
      if (version !== requestVersion.current || signal?.aborted) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load Agent Skillset.");
    } finally {
      if (version === requestVersion.current) setLoading(false);
    }
  }, [apiBase, token]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (draft) setDraft(null);
      else if (expandedBot) setExpandedBot(null);
      else onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [draft, expandedBot, onClose]);

  const mutate = async (action: () => Promise<AgentSkillsetResponse>, done: string) => {
    requestVersion.current += 1;
    mutating.current = true;
    setLoading(false);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await action();
      requestVersion.current += 1;
      setData(result);
      setNotice(done);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed.");
      return false;
    } finally {
      requestVersion.current += 1;
      mutating.current = false;
      setBusy(false);
    }
  };

  const bots = data?.bots ?? [];
  const skills = data?.skills ?? [];
  const capabilities = data?.capabilities ?? [];
  const categories = data?.categories ?? [];
  const summary = data?.summary;

  const visibleBots = useMemo(
    () => filterBots(bots, { bot: botFilter, readiness: readinessFilter, category: categoryFilter, search }),
    [bots, botFilter, readinessFilter, categoryFilter, search],
  );
  const visibleSkills = useMemo(() => filterSkills(skills, catalogCategory, catalogSearch), [skills, catalogCategory, catalogSearch]);
  const skillById = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);

  const hasFilters = botFilter !== "all" || readinessFilter !== "all" || categoryFilter !== "all" || search.trim() !== "";
  const clearFilters = () => {
    setBotFilter("all");
    setReadinessFilter("all");
    setCategoryFilter("all");
    setSearch("");
  };

  const showBots = (readiness: ReadinessFilter) => {
    setTab("bots");
    setReadinessFilter((prev) => (prev === readiness ? "all" : readiness));
  };

  const toggleAssignment = (bot: BotEntry, skillId: string, enabled: boolean) =>
    mutate(
      () => setAssignment(apiBase, token, bot.bot_key, skillId, enabled),
      (enabled ? "Assigned " : "Unassigned ") + (skillById.get(skillId)?.name ?? skillId) + (enabled ? " to " : " from ") + bot.label + ".",
    );

  const toggleCapability = (bot: BotEntry, cap: CapabilityCheck) => {
    const next = nextAttestedStatus(cap.status);
    return mutate(
      () => setCapability(apiBase, token, bot.bot_key, cap.key, next),
      cap.label + " for " + bot.label + " marked " + STATUS_LABELS[next].toLowerCase() + ".",
    );
  };

  const startEdit = (skill: SkillEntry) => {
    setConfirmDelete(null);
    setDraft({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      category: skill.category,
      required_capabilities: [...skill.required_capabilities],
      portable: skill.portable,
      editing: true,
    });
  };

  const saveDraft = async () => {
    if (!draft) return;
    const id = draft.editing ? draft.id : slugify(draft.id || draft.name);
    const payload = {
      name: draft.name,
      description: draft.description,
      category: draft.category,
      required_capabilities: draft.required_capabilities,
      portable: draft.portable,
    };
    const ok = draft.editing
      ? await mutate(() => updateSkill(apiBase, token, id, payload), "Saved " + draft.name + ".")
      : await mutate(() => createSkill(apiBase, token, { id, ...payload }), "Created " + draft.name + ".");
    if (ok) setDraft(null);
  };

  const removeSkill = async (skill: SkillEntry) => {
    const ok = await mutate(() => deleteSkill(apiBase, token, skill.id), "Deleted " + skill.name + ".");
    if (ok) {
      setConfirmDelete(null);
      if (draft?.id === skill.id) setDraft(null);
    }
  };

  const content = (
    <div className="devfb devsk" id="dev-agent-skillset" role="dialog" aria-modal="true" aria-label="Developer Agent Skillset">
      <div className="devfb-bar">
        <div className="devfb-heading">
          <button type="button" className="devfb-btn" onClick={onBack}>← Developer</button>
          <h1>Agent Skillset</h1>
          <span className="devfb-count">{summary ? summary.tracked_bots + " agents" : "Loading…"}</span>
          <div className="devsk-controls">
            <div className="devsk-tabs" role="tablist" aria-label="Agent Skillset views">
              <button type="button" role="tab" aria-selected={tab === "bots"} onClick={() => setTab("bots")}>Agent Assignments</button>
              <button type="button" role="tab" aria-selected={tab === "catalog"} onClick={() => setTab("catalog")}>Skills Catalog</button>
            </div>
            <button type="button" className="devfb-btn" disabled={loading || busy} onClick={() => void load()}>
              {loading ? "Loading…" : "Refresh"}
            </button>
            <button type="button" className="devfb-btn" aria-label="Close agent skillset" onClick={onClose}>✕</button>
          </div>
        </div>
      </div>

      {error ? <div className="devsk-banner" data-tone="error" role="alert">{error}</div> : null}
      {notice && !error ? <div className="devsk-banner" data-tone="ok" role="status">{notice}</div> : null}

      <div className="devsk-summary" aria-label="Agent Skillset summary">
        <button type="button" className="devsk-card" aria-pressed={tab === "catalog"} onClick={() => setTab("catalog")}>
          <span className="devsk-card-label">Total Skills</span>
          <span className="devsk-card-val">{summary ? summary.total_skills : "—"}</span>
          <span className="devsk-card-sub">In the skills catalog</span>
        </button>
        <button
          type="button"
          className="devsk-card"
          aria-pressed={tab === "bots" && !hasFilters}
          onClick={() => { setTab("bots"); clearFilters(); }}
        >
          <span className="devsk-card-label">Tracked Agents</span>
          <span className="devsk-card-val">{summary ? summary.tracked_bots : "—"}</span>
          <span className="devsk-card-sub">Accounts and actors</span>
        </button>
        <button
          type="button"
          className="devsk-card"
          aria-pressed={tab === "bots" && readinessFilter === "ready"}
          onClick={() => showBots("ready")}
        >
          <span className="devsk-card-label">Ready Assignments</span>
          <span className="devsk-card-val" data-tone="good">{summary ? summary.ready_assignments : "—"}</span>
          <span className="devsk-card-sub">{summary ? "of " + summary.total_assignments + " assignments" : "All access granted"}</span>
        </button>
        <button
          type="button"
          className="devsk-card"
          aria-pressed={tab === "bots" && readinessFilter === "gaps"}
          onClick={() => showBots("gaps")}
        >
          <span className="devsk-card-label">Access Gaps</span>
          <span className="devsk-card-val" data-tone={summary && summary.access_gaps > 0 ? "warn" : "good"}>
            {summary ? summary.access_gaps : "—"}
          </span>
          <span className="devsk-card-sub">
            {summary ? summary.blocked_assignments + " blocked · " + summary.partial_assignments + " partial" : "Partial or blocked"}
          </span>
        </button>
      </div>

      {tab === "bots" ? (
        <>
          <div className="devsk-filters" role="group" aria-label="Filter agent assignments">
            <label className="devsk-field">
              <span>Agent</span>
              <select className="devsk-select" value={botFilter} onChange={(e) => setBotFilter(e.target.value)} aria-label="Filter by agent">
                <option value="all">All agents</option>
                {bots.map((b) => <option key={b.bot_key} value={b.bot_key}>{b.label}</option>)}
              </select>
            </label>
            <label className="devsk-field">
              <span>Readiness</span>
              <select className="devsk-select" value={readinessFilter} onChange={(e) => setReadinessFilter(e.target.value as ReadinessFilter)} aria-label="Filter by readiness">
                <option value="all">All readiness</option>
                <option value="ready">Ready</option>
                <option value="partial">Partial</option>
                <option value="blocked">Blocked</option>
                <option value="gaps">Access gaps</option>
                <option value="none">No skills</option>
              </select>
            </label>
            <label className="devsk-field">
              <span>Category</span>
              <select className="devsk-select" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} aria-label="Filter by category">
                <option value="all">All categories</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <label className="devsk-field devsk-field-search">
              <span>Search</span>
              <input className="devsk-input" type="search" placeholder="Agent or skill" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search agents or skills" />
            </label>
            {hasFilters ? (
              <button type="button" className="devsk-link-btn" onClick={clearFilters}>Clear filters</button>
            ) : null}
          </div>

          <div className="devsk-scroll" aria-label="Agent assignments">
            {loading && !data ? (
              <div className="devsk-empty">Loading agent assignments…</div>
            ) : visibleBots.length === 0 ? (
              <div className="devsk-empty">No agents match these filters.</div>
            ) : (
              visibleBots.map(({ bot, assignments }) => {
                const expanded = expandedBot === bot.bot_key;
                return (
                  <section key={bot.bot_key} className="devsk-bot" data-bot-key={bot.bot_key} data-expanded={expanded}>
                    <button
                      type="button"
                      className="devsk-bot-row"
                      aria-expanded={expanded}
                      onClick={() => { setExpandedBot(expanded ? null : bot.bot_key); setOpenSkill(null); }}
                    >
                      <span className="devsk-avatar" aria-hidden="true">{bot.actor.slice(0, 2).toUpperCase()}</span>
                      <span className="devsk-bot-id">
                        <span className="devsk-bot-login">{bot.login}</span>
                        <span className="devsk-bot-actor">{bot.actor}</span>
                      </span>
                      <span className="devsk-bot-meta">
                        {bot.account_role === "owner" ? <span className="devsk-role">Maintainer</span> : null}
                        {bot.account_status === "revoked" ? <span className="devsk-role" data-tone="bad">Revoked</span> : null}
                        <span className="devsk-count-pill">{bot.assignments.length} skill{bot.assignments.length === 1 ? "" : "s"}</span>
                      </span>
                      <ReadinessBadge readiness={bot.readiness} />
                      <span className="devsk-chevron" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                    </button>
                    <div className="devsk-pills" aria-label={"Skills assigned to " + bot.label}>
                      {assignments.length === 0 ? (
                        <span className="devsk-muted">{bot.assignments.length === 0 ? "No skills assigned" : "No assigned skills match these filters"}</span>
                      ) : (
                        assignments.map((a) => (
                          <button
                            key={a.skill_id}
                            type="button"
                            className="devsk-pill"
                            data-readiness={a.readiness}
                            data-skill-id={a.skill_id}
                            title={a.name + ": " + READINESS_LABELS[a.readiness]}
                            onClick={() => { setExpandedBot(bot.bot_key); setOpenSkill(a.skill_id); }}
                          >
                            <span className="devsk-dot" aria-hidden="true" />
                            {a.name}
                            <span className="devsk-pill-state">{READINESS_LABELS[a.readiness]}</span>
                          </button>
                        ))
                      )}
                    </div>

                    {expanded ? (
                      <div className="devsk-drawer" aria-label={bot.label + " skill details"}>
                        <div className="devsk-drawer-col">
                          <h2 className="devsk-h2">Assigned skills</h2>
                          {bot.assignments.length === 0 ? <p className="devsk-muted">No skills assigned yet.</p> : null}
                          {bot.assignments.map((a) => {
                            const open = openSkill === null || openSkill === a.skill_id;
                            return (
                              <div key={a.skill_id} className="devsk-skill" data-skill-id={a.skill_id} data-open={openSkill === a.skill_id}>
                                <div className="devsk-skill-head">
                                  <button
                                    type="button"
                                    className="devsk-skill-toggle"
                                    aria-expanded={openSkill === a.skill_id}
                                    onClick={() => setOpenSkill(openSkill === a.skill_id ? null : a.skill_id)}
                                  >
                                    <span className="devsk-skill-name">{a.name}</span>
                                    <span className="devsk-cat">{a.category_label}</span>
                                  </button>
                                  <ReadinessBadge readiness={a.readiness} />
                                  <button
                                    type="button"
                                    className="devsk-assign"
                                    data-enabled="true"
                                    disabled={busy}
                                    aria-label={"Unassign " + a.name + " from " + bot.label}
                                    onClick={() => void toggleAssignment(bot, a.skill_id, false)}
                                  >
                                    Unassign
                                  </button>
                                </div>
                                {open ? (
                                  <ul className="devsk-caps" aria-label={a.name + " capability checklist"}>
                                    {a.capabilities.map((cap) => (
                                      <CapabilityRow key={cap.key} cap={cap} busy={busy} onToggle={(c) => void toggleCapability(bot, c)} />
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            );
                          })}

                          {bot.unassigned_skill_ids.length > 0 ? (
                            <div className="devsk-unassigned">
                              <h2 className="devsk-h2">Available to assign</h2>
                              <div className="devsk-pills">
                                {bot.unassigned_skill_ids.map((id) => (
                                  <button
                                    key={id}
                                    type="button"
                                    className="devsk-pill devsk-pill-add"
                                    data-skill-id={id}
                                    disabled={busy}
                                    aria-label={"Assign " + (skillById.get(id)?.name ?? id) + " to " + bot.label}
                                    onClick={() => void toggleAssignment(bot, id, true)}
                                  >
                                    + {skillById.get(id)?.name ?? id}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </div>

                        <div className="devsk-drawer-col">
                          <h2 className="devsk-h2">Access for this agent</h2>
                          <p className="devsk-muted devsk-help">Runtime checks come from live config. Attested access is confirmed by a developer.</p>
                          <ul className="devsk-caps" aria-label={bot.label + " capability access"}>
                            {bot.capabilities.map((cap) => (
                              <CapabilityRow key={cap.key} cap={cap} busy={busy} onToggle={(c) => void toggleCapability(bot, c)} />
                            ))}
                          </ul>
                        </div>
                      </div>
                    ) : null}
                  </section>
                );
              })
            )}
          </div>
        </>
      ) : (
        <>
          <div className="devsk-filters" role="group" aria-label="Filter skills catalog">
            <label className="devsk-field">
              <span>Category</span>
              <select className="devsk-select" value={catalogCategory} onChange={(e) => setCatalogCategory(e.target.value)} aria-label="Filter catalog by category">
                <option value="all">All categories</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
            <label className="devsk-field devsk-field-search">
              <span>Search</span>
              <input className="devsk-input" type="search" placeholder="Skill or capability" value={catalogSearch} onChange={(e) => setCatalogSearch(e.target.value)} aria-label="Search skills" />
            </label>
            <button type="button" className="devfb-btn devfb-primary devsk-new" onClick={() => { setDraft({ ...EMPTY_DRAFT }); setConfirmDelete(null); }}>
              + New skill
            </button>
          </div>

          <div className={"devsk-catalog" + (draft ? " devsk-catalog-split" : "")}>
            <div className="devsk-scroll" aria-label="Skills catalog">
              {visibleSkills.length === 0 ? (
                <div className="devsk-empty">{loading && !data ? "Loading skills…" : "No skills match these filters."}</div>
              ) : (
                visibleSkills.map((skill) => (
                  <article key={skill.id} className="devsk-catalog-row" data-skill-id={skill.id}>
                    <div className="devsk-catalog-main">
                      <div className="devsk-catalog-title">
                        <span className="devsk-skill-name">{skill.name}</span>
                        <span className="devsk-cat">{skill.category_label}</span>
                        {skill.portable ? <span className="devsk-cat" data-portable="true">Portable</span> : null}
                      </div>
                      <code className="devsk-slug">{skill.id}</code>
                      {skill.description ? <p className="devsk-desc">{skill.description}</p> : null}
                      <div className="devsk-pills">
                        {skill.required_capabilities.length === 0 ? <span className="devsk-muted">No required access</span> : null}
                        {skill.required_capabilities.map((key) => {
                          const info = capabilities.find((c) => c.key === key);
                          return (
                            <span key={key} className="devsk-cap-badge" data-prov={info?.provenance ?? "admin_attested"}>
                              {capabilityLabel(capabilities, key)}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    <div className="devsk-catalog-stats" aria-label={skill.name + " assignment counts"}>
                      <span><b>{skill.assigned_count}</b> assigned</span>
                      <span data-tone="good"><b>{skill.ready_count}</b> ready</span>
                      <span data-tone="warn"><b>{skill.partial_count}</b> partial</span>
                      <span data-tone="bad"><b>{skill.blocked_count}</b> blocked</span>
                    </div>
                    <div className="devsk-catalog-actions">
                      <button type="button" className="devsk-assign" onClick={() => startEdit(skill)} aria-label={"Edit " + skill.name}>Edit</button>
                      {confirmDelete === skill.id ? (
                        <>
                          <button type="button" className="devsk-assign" data-danger="true" disabled={busy} onClick={() => void removeSkill(skill)}>Confirm delete</button>
                          <button type="button" className="devsk-link-btn" onClick={() => setConfirmDelete(null)}>Cancel</button>
                        </>
                      ) : (
                        <button type="button" className="devsk-assign" data-danger="true" onClick={() => setConfirmDelete(skill.id)} aria-label={"Delete " + skill.name}>Delete</button>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>

            {draft ? (
              <form
                className="devsk-editor"
                aria-label={draft.editing ? "Edit skill" : "New skill"}
                onSubmit={(e) => { e.preventDefault(); void saveDraft(); }}
              >
                <div className="devsk-editor-head">
                  <h2 className="devsk-h2">{draft.editing ? "Edit skill" : "New skill"}</h2>
                  <button type="button" className="devsk-link-btn" onClick={() => setDraft(null)} aria-label="Close skill editor">✕</button>
                </div>
                <label className="devsk-field">
                  <span>Name</span>
                  <input className="devsk-input" value={draft.name} maxLength={80} required onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </label>
                <label className="devsk-field">
                  <span>Skill id</span>
                  <input
                    className="devsk-input"
                    value={draft.editing ? draft.id : draft.id}
                    placeholder={slugify(draft.name) || "lowercase-slug"}
                    disabled={draft.editing}
                    onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                  />
                </label>
                <label className="devsk-field">
                  <span>Description</span>
                  <textarea className="devsk-input devsk-textarea" value={draft.description} maxLength={400} rows={3} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                </label>
                <label className="devsk-field">
                  <span>Category</span>
                  <select className="devsk-select" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value as SkillCategory })}>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </select>
                </label>
                <fieldset className="devsk-fieldset">
                  <legend>Required access</legend>
                  {capabilities.map((cap) => {
                    const checked = draft.required_capabilities.includes(cap.key);
                    return (
                      <label key={cap.key} className="devsk-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setDraft({
                            ...draft,
                            required_capabilities: checked
                              ? draft.required_capabilities.filter((k) => k !== cap.key)
                              : [...draft.required_capabilities, cap.key],
                          })}
                        />
                        <span>{cap.label}</span>
                        <span className="devsk-prov" data-prov={cap.provenance}>{PROVENANCE_LABELS[cap.provenance]}</span>
                      </label>
                    );
                  })}
                </fieldset>
                <label className="devsk-check">
                  <input type="checkbox" checked={draft.portable} onChange={(e) => setDraft({ ...draft, portable: e.target.checked })} />
                  <span>Portable to other projects</span>
                </label>
                <div className="devsk-editor-actions">
                  <button type="submit" className="devfb-btn devfb-primary" disabled={busy || !draft.name.trim()}>
                    {draft.editing ? "Save changes" : "Create skill"}
                  </button>
                  <button type="button" className="devfb-btn" onClick={() => setDraft(null)}>Cancel</button>
                </div>
              </form>
            ) : null}
          </div>
        </>
      )}
    </div>
  );

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      {content}
    </Modal>
  );
}
