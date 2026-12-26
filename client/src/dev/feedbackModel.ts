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

// Clickable PR details. Stored text is free-form, so pull out GitHub PR numbers,
// commit SHAs and http(s) links and leave everything around them as plain text.
export const GAME_ARENA_REPO_URL = "https://github.com/Jayesh-Gaming-World/Game-Arena";
const GAME_ARENA_REPO_PATH = "jayesh-gaming-world/game-arena";

export type PrDetailSegment =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string; target: "pr" | "commit" | "url" };

// Order matters: URLs first so nothing inside them is matched again, then "PR #n" /
// "PR n" / "pull/n", then a bare "#n", then a 7-40 char hex commit SHA.
const PR_DETAIL_TOKEN = new RegExp(
  "(?<url>https?:\\/\\/[^\\s<>\"']+)" +
  "|(?<![\\w/#])(?:PR\\s*#?\\s*|pull\\/)(?<pr>\\d{1,6})(?![\\w])" +
  "|(?<![\\w/#])#(?<bare>\\d{1,6})(?![\\w])" +
  "|(?<![\\w/#-])(?<sha>[0-9a-f]{7,40})(?![\\w-])",
  "gi",
);

function shortSha(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 7) : sha;
}

/** Describe an http(s) URL as a link, or null when it is not safe to open. */
function linkForUrl(raw: string): Extract<PrDetailSegment, { kind: "link" }> | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const inRepo = url.hostname.toLowerCase() === "github.com" &&
    (parts[0] + "/" + parts[1]).toLowerCase() === GAME_ARENA_REPO_PATH;
  if (inRepo && parts[2] === "pull" && /^\d+$/.test(parts[3] ?? "")) {
    return { kind: "link", text: "PR #" + parts[3], href: GAME_ARENA_REPO_URL + "/pull/" + parts[3], target: "pr" };
  }
  if (inRepo && parts[2] === "commits" && /^[0-9a-f]{7,40}$/i.test(parts[3] ?? "")) {
    return { kind: "link", text: "commit " + shortSha(parts[3].toLowerCase()), href: GAME_ARENA_REPO_URL + "/commit/" + parts[3], target: "commit" };
  }
  if (inRepo && parts[2] === "commit" && /^[0-9a-f]{7,40}$/i.test(parts[3] ?? "")) {
    return { kind: "link", text: "commit " + shortSha(parts[3].toLowerCase()), href: GAME_ARENA_REPO_URL + "/commit/" + parts[3], target: "commit" };
  }
  const path = url.pathname.replace(/\/$/, "");
  const label = inRepo && !path.replace(/^\/[^/]+\/[^/]+/, "") ? "Game-Arena on GitHub" : url.hostname.replace(/^www\./, "") + path;
  return { kind: "link", text: label, href: url.href, target: "url" };
}

/** Split PR details into plain text and safe GitHub links, in reading order. */
export function parsePrDetails(value: string | null | undefined): PrDetailSegment[] {
  const source = value ?? "";
  const segments: PrDetailSegment[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last?.kind === "text") last.text += text;
    else segments.push({ kind: "text", text });
  };
  let cursor = 0;
  for (const match of source.matchAll(PR_DETAIL_TOKEN)) {
    const groups = match.groups ?? {};
    const start = match.index ?? 0;
    let token = match[0];
    let link: Extract<PrDetailSegment, { kind: "link" }> | null = null;
    if (groups.url) {
      // Leave sentence punctuation and a closing bracket that belongs to the text.
      let trimmed = token.replace(/[.,;:!?]+$/, "");
      while (trimmed.endsWith(")") && (trimmed.match(/\(/g)?.length ?? 0) < (trimmed.match(/\)/g)?.length ?? 0)) trimmed = trimmed.slice(0, -1);
      token = trimmed;
      link = linkForUrl(trimmed);
    } else if (groups.pr ?? groups.bare) {
      const number = groups.pr ?? groups.bare;
      link = { kind: "link", text: token, href: GAME_ARENA_REPO_URL + "/pull/" + number, target: "pr" };
    } else if (groups.sha && /\d/.test(groups.sha)) {
      // Commit SHAs contain digits; requiring one skips plain words made of a-f, such as "defaced".
      link = { kind: "link", text: token, href: GAME_ARENA_REPO_URL + "/commit/" + groups.sha.toLowerCase(), target: "commit" };
    }
    pushText(source.slice(cursor, start));
    if (link) {
      const previous = segments[segments.length - 1];
      const before = segments[segments.length - 2];
      const beforeHref = before?.kind === "link" ? before.href : null;
      // "PR #30 https://.../pull/30" names the same PR twice: keep the first mention as the link.
      const duplicate = previous?.kind === "text" && /^\s*$/.test(previous.text) &&
        beforeHref === link.href;
      if (duplicate) segments.pop();
      else segments.push(link);
    } else {
      pushText(token);
    }
    cursor = start + token.length;
  }
  pushText(source.slice(cursor));
  return segments;
}

/** Just the distinct links in PR details, for previews such as the edit drawer. */
export function prDetailLinks(value: string | null | undefined): Extract<PrDetailSegment, { kind: "link" }>[] {
  const seen = new Set<string>();
  return parsePrDetails(value).filter((segment): segment is Extract<PrDetailSegment, { kind: "link" }> => {
    if (segment.kind !== "link" || seen.has(segment.href)) return false;
    seen.add(segment.href);
    return true;
  });
}
