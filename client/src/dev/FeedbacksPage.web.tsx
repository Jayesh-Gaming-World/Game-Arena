import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Modal } from "react-native";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { DEV_FEEDBACK_LIMIT, devFeedbackErrorMessage, listDevFeedback, updateDevFeedback } from "./devFeedbackApi";
import {
  changedFields, DEV_GAMES, DEV_KINDS, DEV_REPORTED_GAMES, DEV_PLATFORMS, DEV_PRIORITIES, DEV_SCOPES, DEV_SOURCES, DEV_STATUSES, draftProblem,
  DEFAULT_FILTERS, FIELD_LIMITS, filterFeedback, gameLabel, hasActiveFilters, hasLearning, inProgressFor, knownFeedbackGames, knownFixers, reportedFromOptions, labelFor, NO_FILTERS, optionsWith, parseServerTime,
  knownFixerActors, knownReporterActors, parsePrDetails, prDetailLinks, reporterOf, rowFixer, rowFixerActor, rowReporterActor, rowTags, scopeLabel, sortFeedback, summarize, toApiPatch, toDraft,
  type DevFeedback, type EditableField, type FeedbackPatch, type PrDetailSegment, type FeedbackDraft, type FeedbackFilters, type SortKey,
} from "./feedbackModel";
import type { FeedbacksPageProps } from "./FeedbacksPage";
import "./feedbacks.css";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function created(value: string) {
  const date = parseServerTime(value);
  return date ? { day: dateFormat.format(date), time: timeFormat.format(date) } : { day: value, time: "" };
}

type PrLink = Extract<PrDetailSegment, { kind: "link" }>;

const ExternalIcon = () => (
  <svg className="devfb-ext" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M6.5 3.5H4.2A1.7 1.7 0 0 0 2.5 5.2v6.6a1.7 1.7 0 0 0 1.7 1.7h6.6a1.7 1.7 0 0 0 1.7-1.7V9.5" />
    <path d="M9.5 2.5h4v4" />
    <path d="m13.2 2.8-6 6" />
  </svg>
);

function linkName(link: PrLink): string {
  if (link.target === "pr") return "PR #" + link.href.split("/").pop();
  if (link.target === "commit") return "commit " + link.text.replace(/^commit\s+/i, "");
  return link.text;
}

/** A gold chip that opens the fix on GitHub without opening the row's edit drawer. */
function PrDetailChip({ link, label = link.text }: { link: PrLink; label?: string }) {
  return (
    <a
      className="devfb-prlink"
      data-target={link.target}
      href={link.href}
      target="_blank"
      rel="noopener noreferrer"
      title={link.href}
      aria-label={"Open " + linkName(link) + " on GitHub (opens in a new tab)"}
      onClick={(event) => event.stopPropagation()}
      onAuxClick={(event) => event.stopPropagation()}
    >
      {link.target === "commit" ? <span className="devfb-prlink-mark" aria-hidden="true">⎇</span> : null}
      <span>{label}</span>
      <ExternalIcon />
    </a>
  );
}

/** PR details as written, with every PR number, commit and URL turned into a chip. */
function PrDetailsCell({ value }: { value: string | null }) {
  if (!value?.trim()) return <span className="devfb-none" aria-label="No PR details">—</span>;
  const segments = parsePrDetails(value);
  return (
    <span className="devfb-prdetails">
      {segments.map((segment, index) => segment.kind === "link"
        ? <PrDetailChip key={index} link={segment} />
        : <span key={index} className="devfb-prtext">{segment.text}</span>)}
    </span>
  );
}

/** Scope, game and tag chips for a report's reusable-learning metadata.
 *  In list rows the learning text stays collapsed behind a compact toggle so rows keep their height;
 *  the edit drawer (collapsible = false) keeps showing the full learning text. */
function LearningMeta({ row, learning = true, collapsible = false, expanded = false, onToggle,
  tagsExpanded = false, onToggleTags }: {
  row: DevFeedback;
  learning?: boolean;
  collapsible?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  tagsExpanded?: boolean;
  onToggleTags?: () => void;
}) {
  const tags = rowTags(row);
  const learned = learning && hasLearning(row);
  const show = row.scope || row.game || tags.length || learned;
  if (!show) return null;
  const hasChips = Boolean(row.scope || row.game || tags.length);
  const learningId = "devfb-learning-" + row.id;
  const open = !collapsible || expanded;
  // #150: in list rows the triage chips (scope, game, tags) stay collapsed behind a "Tags (N)" toggle.
  const chipCount = (row.scope ? 1 : 0) + (row.game ? 1 : 0) + tags.length;
  const tagsOpen = !collapsible || tagsExpanded;
  const tagsId = "devfb-tags-" + row.id;
  return (
    <div className="devfb-learn">
      {hasChips || (collapsible && learned) ? (
        <div className="devfb-chips">
          {collapsible && hasChips ? (
            <button
              type="button"
              className="devfb-chip devfb-learntoggle devfb-tagstoggle"
              data-chip="tags-toggle"
              aria-expanded={tagsExpanded}
              aria-controls={tagsId}
              aria-label={(tagsExpanded ? "Hide tags for report " : "Show tags for report ") + row.id}
              onClick={(event) => { event.stopPropagation(); onToggleTags?.(); }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <span>{"Tags (" + chipCount + ")"}</span>
              <span className="devfb-learntoggle-caret" aria-hidden="true">{tagsExpanded ? "▾" : "▸"}</span>
            </button>
          ) : null}
          {hasChips && tagsOpen ? (
          <span className="devfb-tagchips" id={collapsible ? tagsId : undefined}>
          {row.scope ? <span className="devfb-chip" data-chip="scope" title="Scope">{scopeLabel(row.scope)}</span> : null}
          {row.game ? <span className="devfb-chip" data-chip="game" title="Game">{gameLabel(row.game)}</span> : null}
          {tags.map((tag) => <span key={tag} className="devfb-chip" data-chip="tag">#{tag}</span>)}
          </span>
          ) : null}
          {collapsible && learned ? (
            <button
              type="button"
              className="devfb-chip devfb-learntoggle"
              data-chip="learning"
              aria-expanded={expanded}
              aria-controls={learningId}
              aria-label={(expanded ? "Hide learning for report " : "Show learning for report ") + row.id}
              onClick={(event) => { event.stopPropagation(); onToggle?.(); }}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <span>{expanded ? "Hide learning" : "Learning"}</span>
              <span className="devfb-learntoggle-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {learned && open ? (
        <div className="devfb-learning" id={learningId}><span className="devfb-learning-label">Learning</span>{row.learning}</div>
      ) : null}
    </div>
  );
}

function ActorChip({ actor, role }: { actor: string; role: "reporter" | "fixer" }) {
  if (!actor) return null;
  const label = role === "reporter" ? "Reporter actor" : "Fixer actor";
  return <span className="devfb-actor" data-actor={role} title={label + ": " + actor} aria-label={label + ": " + actor}>{actor}</span>;
}

function ReporterCell({ row }: { row: DevFeedback }) {
  const actor = rowReporterActor(row);
  return (
    <span className="devfb-person">
      <span className="devfb-person-name">{reporterOf(row)}</span>
      <ActorChip actor={actor} role="reporter" />
    </span>
  );
}

/** Fixer on one line: the name, plus a small "in progress for" age while the report is in progress. */
function FixerCell({ row }: { row: DevFeedback }) {
  const fixer = rowFixer(row);
  const actor = rowFixerActor(row);
  const age = inProgressFor(row);
  if (!fixer && !age && !actor) return <span className="devfb-none" aria-label="No fixer">—</span>;
  return (
    <span className="devfb-fixer" data-unassigned={!fixer}>
      <span className="devfb-fixer-name" title={fixer ? "Fixer: " + fixer : "No fixer recorded"}>{fixer || "Unassigned"}</span>
      <ActorChip actor={actor} role="fixer" />
      {age ? <span className="devfb-age" title={"In progress for " + age} aria-label={"In progress for " + age}>{age}</span> : null}
    </span>
  );
}

const StatusPill = ({ value }: { value: string }) => <span className="devfb-status" data-status={value}>{labelFor(value)}</span>;
const PriorityPill = ({ value }: { value: string }) => <span className="devfb-priority" data-priority={value}>{value}</span>;

function Select({ label, value, options, onChange, all, format = labelFor, className = "" }: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  all?: string;
  format?: (value: string) => string;
  className?: string;
}) {
  return (
    <label className={"devfb-field " + className}>
      <span>{label}</span>
      <select value={value} data-active={Boolean(all !== undefined && value)} onChange={(event) => onChange(event.target.value)}>
        {all !== undefined ? <option value="">{all}</option> : null}
        {options.map((option) => <option key={option} value={option}>{format(option)}</option>)}
      </select>
    </label>
  );
}

const SORT_LABELS: Record<SortKey, string> = {
  newest: "Newest first", oldest: "Oldest first", priority: "Priority P0 → P3", status: "Status",
};

export function FeedbacksPage({ apiBase, token, onBack, onGitWorkflow, onClose }: FeedbacksPageProps) {
  const [rows, setRows] = useState<DevFeedback[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<FeedbackFilters>(DEFAULT_FILTERS);
  const [sort, setSort] = useState<SortKey>("newest");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  // Rows whose learning text is expanded in place; collapsed by default to keep rows compact.
  const [expandedLearnings, setExpandedLearnings] = useState<ReadonlySet<number>>(() => new Set());
  // Rows whose triage tags are expanded in place; collapsed by default (#150).
  const [expandedTags, setExpandedTags] = useState<ReadonlySet<number>>(() => new Set());
  const toggleTags = (id: number) => setExpandedTags((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleLearning = (id: number) => setExpandedLearnings((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  // The drawer registers its own close so Escape respects unsaved changes.
  const closeDrawer = useRef<() => void>(() => {});
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const data = await listDevFeedback(apiBase, token);
      if (id !== request.current) return;
      setRows(data.feedback);
      setTotal(data.total);
      setLoaded(true);
    } catch (failure) {
      if (id === request.current) setError(devFeedbackErrorMessage(failure, "load"));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [apiBase, token]);

  useEffect(() => {
    void load();
    return () => { request.current += 1; };
  }, [load]);

  const set = (key: keyof FeedbackFilters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const visible = sortFeedback(filterFeedback(rows, filters), sort);
  const onlyDefaultFilters = Object.entries(DEFAULT_FILTERS).every(([key, value]) => filters[key as keyof FeedbackFilters] === value);
  const counts = summarize(rows);
  const editing = rows.find((row) => row.id === editingId) ?? null;
  const dropdowns = [filters.status, filters.priority, filters.kind, filters.platform, filters.source,
    filters.scope, filters.game, filters.tag, filters.learning, filters.fixer, filters.reportedFrom, filters.followUp,
    filters.reporterActor, filters.fixerActor].filter(Boolean).length;
  const games = knownFeedbackGames(rows);
  const tags = [...new Set(rows.flatMap(rowTags))].sort();
  const learningCount = rows.filter(hasLearning).length;
  const fixers = knownFixers(rows);
  const reporterActors = knownReporterActors(rows);
  const fixerActors = knownFixerActors(rows);
  const reportedFromGames = reportedFromOptions(rows);

  const stats: { label: string; count: number; tone: string; key?: "status" | "priority" | "followUp"; value?: string }[] = [
    { label: "Total", count: counts.total, tone: "total" },
    ...DEV_STATUSES.map((status) => status === "deployed"
      ? { label: "Follow-up", count: counts.follow_up, tone: "follow_up", key: "followUp" as const, value: "yes" }
      : { label: labelFor(status), count: counts[status], tone: status, key: "status" as const, value: status }),
    { label: "P0 / P1", count: counts.urgent, tone: "urgent", key: "priority", value: "P0P1" },
  ];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => (editing ? closeDrawer.current() : onBack())}>
      <div className="devfb" id="dev-feedbacks">
        <header className="devfb-bar">
          <PanelHeader label="Close production feedbacks" onClose={onClose}>
            <div className="devfb-heading">
              <button type="button" className="devfb-btn devfb-back" onClick={onBack} aria-label="Back to Developer tools">
                <span aria-hidden="true">←</span><em>Back</em>
              </button>
              <h1>Production Feedbacks</h1>
              <span className="devfb-count" aria-live="polite">
                {loaded ? visible.length : "…"}
                {loaded && visible.length !== rows.length ? <span className="devfb-count-total"> of {rows.length}</span> : null}
              </span>
              <button type="button" className="devfb-btn devfb-switch" onClick={onGitWorkflow} aria-label="Git Workflow" title="Git Workflow">
                <span aria-hidden="true">⇄</span><em>Git Workflow</em>
              </button>
              <button type="button" className="devfb-btn devfb-refresh" onClick={() => void load()} disabled={loading} aria-label="Refresh">
                <span aria-hidden="true" className={loading ? "devfb-spin" : undefined}>↻</span><em>Refresh</em>
              </button>
            </div>
          </PanelHeader>
        </header>

        <div className="devfb-stats" role="group" aria-label="Summary filters">
          {stats.map(({ label, count, tone, key, value }) => {
            const active = key ? filters[key] === value : !filters.status && !filters.priority && !filters.followUp;
            return (
              <button
                type="button"
                key={label}
                className="devfb-stat"
                data-tone={tone}
                aria-pressed={active}
                onClick={() => setFilters((current) => ({ ...current, status: "", priority: "", followUp: "", ...(key && !active ? { [key]: value! } : {}) }))}
              >
                <strong>{loaded ? count : "–"}</strong>
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="devfb-toolbar" data-open={filtersOpen}>
          <label className="devfb-field devfb-search">
            <span>Search</span>
            <input
              type="search"
              aria-label="Search"
              value={filters.q}
              placeholder="#id, message, game, reporter, fixer, actor, PR, learning, tag"
              onChange={(event) => set("q", event.target.value)}
            />
          </label>
          <button type="button" className="devfb-btn devfb-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>
            Filters{dropdowns ? " · " + dropdowns : ""}
          </button>
          <div className="devfb-selects">
            <Select label="Status" all="All statuses" value={filters.status} onChange={(v) => set("status", v)}
              options={optionsWith(DEV_STATUSES, rows.map((row) => row.status))} />
            <Select label="Follow-up" all="All reports" value={filters.followUp} onChange={(v) => set("followUp", v)}
              options={["yes", "no"]} format={(v) => v === "yes" ? "Needs follow-up" : "No follow-up"} />
            <Select label="Priority" all="All priorities" value={filters.priority} onChange={(v) => set("priority", v)}
              options={["P0P1", ...DEV_PRIORITIES]} format={(v) => (v === "P0P1" ? "P0 / P1" : v)} />
            <Select label="Kind" all="All kinds" value={filters.kind} onChange={(v) => set("kind", v)}
              options={optionsWith(DEV_KINDS, rows.map((row) => row.kind))} />
            <Select label="Platform" all="All platforms" value={filters.platform} onChange={(v) => set("platform", v)}
              options={optionsWith(DEV_PLATFORMS, rows.map((row) => row.platform))} />
            <Select label="Source" all="All sources" value={filters.source} onChange={(v) => set("source", v)}
              options={optionsWith(DEV_SOURCES, rows.map((row) => row.source))} />
            <Select label="Scope" all="All scopes" value={filters.scope} onChange={(v) => set("scope", v)}
              options={[...DEV_SCOPES, "unset"]} format={(v) => (v === "unset" ? "No scope yet" : scopeLabel(v))} />
            <Select label="Learnings" all="All reports" value={filters.learning} onChange={(v) => set("learning", v)}
              options={["yes", "no"]} format={(v) => (v === "yes" ? "With learning" + (loaded ? " (" + learningCount + ")" : "") : "Without learning")} />
            <Select label="Game" all="All games" value={filters.game} onChange={(v) => set("game", v)}
              options={games} format={gameLabel} />
            <Select label="Reported from" all="All games" value={filters.reportedFrom} onChange={(v) => set("reportedFrom", v)}
              options={[...reportedFromGames, "none"]} format={(v) => (v === "none" ? "Not set" : gameLabel(v))} />
            <Select label="Tag" all="All tags" value={filters.tag} onChange={(v) => set("tag", v)}
              options={tags} format={(v) => "#" + v} />
            <Select label="Fixer" all="All fixers" value={filters.fixer} onChange={(v) => set("fixer", v)}
              options={[...fixers, "none"]} format={(v) => (v === "none" ? "No fixer yet" : v)} />
            <Select label="Reporter actor" all="All reporter actors" value={filters.reporterActor} onChange={(v) => set("reporterActor", v)}
              options={[...reporterActors, "none"]} format={(v) => (v === "none" ? "No reporter actor" : v)} />
            <Select label="Fixer actor" all="All fixer actors" value={filters.fixerActor} onChange={(v) => set("fixerActor", v)}
              options={[...fixerActors, "none"]} format={(v) => (v === "none" ? "No fixer actor" : v)} />
            <Select label="Sort" value={sort} onChange={(v) => setSort(v as SortKey)}
              options={Object.keys(SORT_LABELS)} format={(v) => SORT_LABELS[v as SortKey]} />
          </div>
          {hasActiveFilters(filters) ? (
            <button type="button" className="devfb-btn devfb-clear" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>
          ) : null}
        </div>

        {error ? (
          <div className="devfb-banner" data-tone="error" role="alert">
            <span>{error}</span>
            <button type="button" className="devfb-btn" onClick={() => void load()}>Try again</button>
          </div>
        ) : null}
        {total > rows.length && rows.length >= DEV_FEEDBACK_LIMIT ? (
          <div className="devfb-banner">Showing the newest {rows.length} of {total} reports.</div>
        ) : null}

        <div className="devfb-table" aria-busy={loading}>
          <table>
            <thead>
              <tr>
                <th scope="col">#ID</th>
                <th scope="col">Status</th>
                <th scope="col">Priority</th>
                <th scope="col">Kind</th>
                <th scope="col">Message</th>
                <th scope="col">Reported from</th>
                <th scope="col">PR details</th>
                <th scope="col">Reporter</th>
                <th scope="col">Fixer</th>
                <th scope="col">Platform / Source</th>
                <th scope="col">Created</th>
                <th scope="col"><span className="devfb-sr">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const when = created(row.created_at);
                return (
                  <tr key={row.id} data-selected={row.id === editingId} onClick={() => setEditingId(row.id)}>
                    <td className="devfb-id">#{row.id}</td>
                    <td><StatusPill value={row.status} />{row.follow_up_required && <span className="devfb-status" data-status="follow_up">Follow-up</span>}</td>
                    <td><PriorityPill value={row.priority} /></td>
                    <td><span className="devfb-kind">{labelFor(row.kind)}</span></td>
                    <td className="devfb-message">
                      <p>{row.message}</p>
                      <LearningMeta row={row} collapsible expanded={expandedLearnings.has(row.id)} onToggle={() => toggleLearning(row.id)}
                        tagsExpanded={expandedTags.has(row.id)} onToggleTags={() => toggleTags(row.id)} />
                    </td>
                    <td className="devfb-reported-from">
                      {row.reported_game
                        ? <span className="devfb-reported-game">{gameLabel(row.reported_game)}</span>
                        : <span className="devfb-none" aria-label="Not reported from a game">—</span>}
                    </td>
                    <td className="devfb-pr"><PrDetailsCell value={row.pr_details} /></td>
                    <td className="devfb-reporter"><ReporterCell row={row} /></td>
                    <td className="devfb-fixer-cell"><FixerCell row={row} /></td>
                    <td><b>{labelFor(row.platform)}</b><small>{labelFor(row.source ?? "")}</small></td>
                    <td className="devfb-date"><b>{when.day}</b><small>{when.time}</small></td>
                    <td>
                      <button type="button" className="devfb-btn devfb-edit" aria-label={"Edit report " + row.id}
                        onClick={(event) => { event.stopPropagation(); setEditingId(row.id); }}>
                        Edit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visible.length && !error ? (
            <div className="devfb-empty" role="status">
              {loading && !loaded ? "Loading feedback…" : !rows.length ? "No feedback yet."
                : onlyDefaultFilters ? "No reports are in progress." : "No reports match these filters."}
              {loaded && rows.length ? (
                <button type="button" className="devfb-btn" onClick={() => setFilters(NO_FILTERS)}>{onlyDefaultFilters ? "Show all reports" : "Clear filters"}</button>
              ) : null}
            </div>
          ) : null}
        </div>

        {editing ? (
          <EditDrawer
            key={editing.id}
            row={editing}
            registerClose={(close) => { closeDrawer.current = close; }}
            onClose={() => setEditingId(null)}
            save={async (patch) => {
              const { feedback } = await updateDevFeedback(apiBase, token, editing.id, toApiPatch(patch));
              // Swap the one row in place: filters, sort and scroll position stay put.
              setRows((current) => current.map((row) => (row.id === feedback.id ? { ...row, ...feedback } : row)));
              return feedback;
            }}
          />
        ) : null}
      </div>
    </Modal>
  );
}

/** Clickable GitHub links for whatever the PR details field currently holds. */
function PrDetailsPreview({ value }: { value: string }) {
  const links = prDetailLinks(value);
  if (!links.length) return null;
  return (
    <div className="devfb-prpreview devfb-wide" aria-live="polite">
      <span className="devfb-prpreview-label">On GitHub</span>
      {links.map((link) => (
        <PrDetailChip key={link.href} link={link}
          label={(links.length === 1 ? "Open " : "Open ") + linkName(link) + " in GitHub"} />
      ))}
    </div>
  );
}

function EditDrawer({ row, save, onClose, registerClose }: {
  row: DevFeedback;
  save: (patch: FeedbackPatch) => Promise<DevFeedback>;
  onClose: () => void;
  registerClose: (close: () => void) => void;
}) {
  const [draft, setDraft] = useState(() => toDraft(row));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const patch = changedFields(row, draft);
  const dirty = Object.keys(patch).length > 0;
  const problem = draftProblem(patch);

  const requestClose = () => {
    if (saving) return;
    if (dirty && !confirmDiscard) setConfirmDiscard(true);
    else if (dirty) setConfirmDiscard(false); // A second Escape keeps editing; only "Discard" loses work.
    else onClose();
  };
  registerClose(requestClose);

  const change = (field: EditableField, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setNotice(null);
    setConfirmDiscard(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || problem || saving) return;
    setSaving(true);
    setNotice(null);
    setConfirmDiscard(false);
    try {
      const saved = await save(patch);
      setDraft(toDraft(saved));
      setNotice({ tone: "ok", text: "Saved. The table is up to date." });
    } catch (failure) {
      setNotice({ tone: "error", text: devFeedbackErrorMessage(failure, "save") });
    } finally {
      setSaving(false);
    }
  };

  const choice = (field: EditableField, label: string, known: readonly string[]) => (
    <Select label={label} value={draft[field]} options={optionsWith(known, [row[field] as string | null, draft[field]])}
      format={field === "priority" ? (v) => v : labelFor} onChange={(v) => change(field, v)} />
  );
  const text = (field: keyof typeof FIELD_LIMITS, label: string, control: (limit: number) => ReactNode) => (
    <label className="devfb-field devfb-wide">
      <span>{label}<i>{draft[field].length} / {FIELD_LIMITS[field].toLocaleString("en-US")}</i></span>
      {control(FIELD_LIMITS[field])}
    </label>
  );
  const when = created(row.created_at);

  return (
    <div className="devfb-overlay">
      <PanelBackdrop onClose={requestClose} />
      <form className="devfb-drawer" role="dialog" aria-label={"Edit report " + row.id} onSubmit={submit}>
        <div className="devfb-drawer-head">
          <PanelHeader label="Close report editor" onClose={requestClose}>
            <h2>Report #{row.id}</h2>
            <div className="devfb-drawer-pills"><StatusPill value={row.status} />{row.follow_up_required && <span className="devfb-status" data-status="follow_up">Follow-up</span>}<PriorityPill value={row.priority} /></div>
          </PanelHeader>
        </div>
        <fieldset className="devfb-drawer-body" disabled={saving}>
          <dl className="devfb-meta">
            <div><dt>#ID</dt><dd>{row.id}</dd></div>
            <div><dt>Created</dt><dd>{when.day} {when.time}</dd></div>
            <div><dt>Client build</dt><dd>{row.client_build || "—"}</dd></div>
            <div><dt>Server build</dt><dd>{row.server_build || "—"}</dd></div>
            <div><dt>Reporter</dt><dd><ReporterCell row={row} /></dd></div>
            <div><dt>Fixer</dt><dd><FixerCell row={row} /></dd></div>
            <div><dt>In progress since</dt><dd>{row.in_progress_at ? created(row.in_progress_at).day + " " + created(row.in_progress_at).time : "—"}</dd></div>
          </dl>
          {row.scope || row.game || rowTags(row).length || hasLearning(row) ? (
            <section className="devfb-learnbox" aria-label="Reusable learning">
              <LearningMeta row={row} />
            </section>
          ) : null}
          <div className="devfb-grid">
            {choice("status", "Status", DEV_STATUSES)}
            {choice("priority", "Priority", DEV_PRIORITIES)}
            {choice("kind", "Kind", DEV_KINDS)}
            {choice("platform", "Platform", DEV_PLATFORMS)}
            {choice("source", "Source", DEV_SOURCES)}
            <Select label="Reported from" all="Not set" value={draft.reported_game}
              onChange={(v) => change("reported_game", v)} format={gameLabel}
              options={optionsWith(DEV_REPORTED_GAMES, [row.reported_game ?? null, draft.reported_game || null])} />
            <label className="devfb-field">
              <span>Reporter</span>
              <input value={draft.reporter} maxLength={FIELD_LIMITS.reporter} onChange={(e) => change("reporter", e.target.value)} />
            </label>
            <label className="devfb-field">
              <span>Fixer</span>
              <input value={draft.fixer} maxLength={FIELD_LIMITS.fixer} placeholder="Set automatically on In progress"
                onChange={(e) => change("fixer", e.target.value)} />
            </label>
            {text("message", "Message", (limit) => (
              <textarea rows={6} maxLength={limit} value={draft.message} onChange={(e) => change("message", e.target.value)} />
            ))}
            {text("pr_details", "PR details", (limit) => (
              <textarea rows={2} maxLength={limit} value={draft.pr_details} placeholder="Pull request link or summary"
                onChange={(e) => change("pr_details", e.target.value)} />
            ))}
            <PrDetailsPreview value={draft.pr_details} />
            {text("implementation", "Implementation", (limit) => (
              <textarea rows={4} maxLength={limit} value={draft.implementation} placeholder="What changed and how it was verified"
                onChange={(e) => change("implementation", e.target.value)} />
            ))}
            <div className="devfb-learntitle devfb-wide">Reusable learning <small>for designing future games</small></div>
            <Select label="Scope" all="No scope" value={draft.scope} onChange={(v) => change("scope", v)}
              options={optionsWith(DEV_SCOPES, [row.scope ?? null, draft.scope || null])} format={scopeLabel} />
            <label className="devfb-field">
              <span>Game</span>
              <input value={draft.game} maxLength={60} list="devfb-games" placeholder="e.g. fast_hoops"
                onChange={(e) => change("game", e.target.value)} />
              <datalist id="devfb-games">{optionsWith(DEV_GAMES, [row.game ?? null]).map((game) => <option key={game} value={game} />)}</datalist>
            </label>
            <label className="devfb-field devfb-wide">
              <span>Tags<i>comma separated</i></span>
              <input value={draft.tags} placeholder="e.g. mobile, hud, layout" onChange={(e) => change("tags", e.target.value)} />
            </label>
            {text("learning", "Learning", (limit) => (
              <textarea rows={3} maxLength={limit} value={draft.learning} placeholder="One reusable design or engineering rule for future games"
                onChange={(e) => change("learning", e.target.value)} />
            ))}
          </div>
        </fieldset>
        <div className="devfb-drawer-foot">
          {confirmDiscard ? (
            <div className="devfb-banner" role="alert">
              <span>Discard unsaved changes?</span>
              <button type="button" className="devfb-btn" onClick={() => setConfirmDiscard(false)}>Keep editing</button>
              <button type="button" className="devfb-btn devfb-danger" onClick={onClose}>Discard</button>
            </div>
          ) : problem || notice ? (
            <div className="devfb-banner" data-tone={problem ? "error" : notice!.tone} role={problem || notice!.tone === "error" ? "alert" : "status"}>
              <span>{problem || notice!.text}</span>
            </div>
          ) : null}
          <div className="devfb-actions">
            <span>{dirty ? Object.keys(patch).length + " unsaved " + (Object.keys(patch).length === 1 ? "change" : "changes") : "No changes"}</span>
            <button type="button" className="devfb-btn" onClick={requestClose} disabled={saving}>Cancel</button>
            <button type="submit" className="devfb-btn devfb-primary" disabled={!dirty || Boolean(problem) || saving}>
              {saving ? <><span className="devfb-spinner" aria-hidden="true" />Saving…</> : "Save Changes"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
