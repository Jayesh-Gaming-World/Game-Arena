// Pure data rules for the developer Feedbacks page. No React or DOM, so Node tests can load it.

export const DEV_STATUSES = ["open", "in_progress", "fixed", "deployed", "closed"] as const;
export const DEV_PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export const DEV_KINDS = [
  "bug", "feature", "ui", "gameplay", "accessibility", "performance",
  "security", "privacy", "compliance", "operations",
] as const;
export const DEV_PLATFORMS = ["web", "android", "ios"] as const;
export const DEV_SOURCES = ["arena", "game", "mcp"] as const;

export type DevFeedback = {
  id: number;
  kind: string;
  priority: string;
  message: string;
  player_name: string;
  platform: string;
  source: string | null;
  status: string;
  pr_details: string | null;
  implementation: string | null;
  client_build: string | null;
  server_build: string | null;
  created_at: string;
};

export const EDITABLE_FIELDS = [
  "status", "priority", "kind", "platform", "source", "player_name", "message", "pr_details", "implementation",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export type FeedbackDraft = Record<EditableField, string>;
export type FeedbackPatch = Partial<FeedbackDraft>;

export const FIELD_LIMITS = { message: 1000, player_name: 24, pr_details: 500, implementation: 1000 } as const;

export type SortKey = "newest" | "oldest" | "priority" | "status";

export type FeedbackFilters = {
  q: string;
  status: string;
  /** A single priority, or "P0P1" for both urgent levels. */
  priority: string;
  kind: string;
  platform: string;
  source: string;
};

export const NO_FILTERS: FeedbackFilters = { q: "", status: "", priority: "", kind: "", platform: "", source: "" };

export function hasActiveFilters(filters: FeedbackFilters): boolean {
  return Object.values(filters).some((value) => value.trim() !== "");
}

export function labelFor(value: string): string {
  if (value === "ui") return "UI";
  if (value === "ios") return "iOS";
  if (value === "mcp") return "MCP";
  const words = value.replace(/_/g, " ");
  return words ? words[0].toUpperCase() + words.slice(1) : "—";
}

function matchesSearch(row: DevFeedback, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  // "#12" means that report, not every message that happens to contain "12".
  if (/^#\d+$/.test(q)) return String(row.id) === q.slice(1);
  return [String(row.id), row.message, row.player_name, row.pr_details, row.implementation]
    .some((text) => (text ?? "").toLowerCase().includes(q));
}

export function filterFeedback(rows: DevFeedback[], filters: FeedbackFilters): DevFeedback[] {
  return rows.filter((row) =>
    (!filters.status || row.status === filters.status) &&
    (!filters.priority || (filters.priority === "P0P1"
      ? row.priority === "P0" || row.priority === "P1"
      : row.priority === filters.priority)) &&
    (!filters.kind || row.kind === filters.kind) &&
    (!filters.platform || row.platform === filters.platform) &&
    (!filters.source || row.source === filters.source) &&
    matchesSearch(row, filters.q));
}

function rank(list: readonly string[], value: string): number {
  const index = list.indexOf(value);
  return index < 0 ? list.length : index;
}

export function sortFeedback(rows: DevFeedback[], sort: SortKey): DevFeedback[] {
  const newest = (a: DevFeedback, b: DevFeedback) => b.created_at.localeCompare(a.created_at) || b.id - a.id;
  const compare: Record<SortKey, (a: DevFeedback, b: DevFeedback) => number> = {
    newest,
    oldest: (a, b) => -newest(a, b),
    priority: (a, b) => rank(DEV_PRIORITIES, a.priority) - rank(DEV_PRIORITIES, b.priority) || newest(a, b),
    status: (a, b) => rank(DEV_STATUSES, a.status) - rank(DEV_STATUSES, b.status) || newest(a, b),
  };
  return [...rows].sort(compare[sort]);
}

export function summarize(rows: DevFeedback[]) {
  const count = (test: (row: DevFeedback) => boolean) => rows.filter(test).length;
  return {
    total: rows.length,
    open: count((row) => row.status === "open"),
    in_progress: count((row) => row.status === "in_progress"),
    fixed: count((row) => row.status === "fixed"),
    deployed: count((row) => row.status === "deployed"),
    closed: count((row) => row.status === "closed"),
    urgent: count((row) => row.priority === "P0" || row.priority === "P1"),
  };
}

/** Known values plus anything unexpected already stored, so no row becomes unselectable. */
export function optionsWith(known: readonly string[], values: (string | null)[]): string[] {
  return [...new Set([...known, ...values.filter((value): value is string => Boolean(value))])];
}

export function toDraft(row: DevFeedback): FeedbackDraft {
  return Object.fromEntries(EDITABLE_FIELDS.map((field) => [field, row[field] ?? ""])) as FeedbackDraft;
}

/** Only the fields that differ from the stored row. An empty patch means nothing to save. */
export function changedFields(row: DevFeedback, draft: FeedbackDraft): FeedbackPatch {
  const original = toDraft(row);
  return Object.fromEntries(
    EDITABLE_FIELDS.filter((field) => draft[field] !== original[field]).map((field) => [field, draft[field]]),
  );
}

export function draftProblem(patch: FeedbackPatch): string {
  if (patch.message !== undefined && !patch.message.trim()) return "Message cannot be empty.";
  if (patch.player_name !== undefined && !patch.player_name.trim()) return "Player name cannot be empty.";
  return "";
}

/** The API sends UTC without a zone ("2026-12-26 08:09:50"); show it in the viewer's zone. */
export function parseServerTime(value: string): Date | null {
  const iso = value.trim().replace(" ", "T");
  const date = new Date(/(Z|[+-]\d\d(:?\d\d)?)$/.test(iso) ? iso : iso + "Z");
  return Number.isNaN(date.getTime()) ? null : date;
}
