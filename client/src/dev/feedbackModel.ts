// Pure data rules for the developer Feedbacks page. No React or DOM, so Node tests can load it.

export const DEV_STATUSES = ["open", "in_progress", "fixed", "deployed", "closed"] as const;
export const DEV_PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
export const DEV_KINDS = [
  "bug", "feature", "ui", "gameplay", "accessibility", "performance",
  "security", "privacy", "compliance", "operations",
] as const;
export const DEV_PLATFORMS = ["web", "android", "ios"] as const;
export const DEV_SOURCES = ["arena", "game", "mcp"] as const;
export const DEV_SCOPES = ["all_games", "multiplayer", "arena_shell", "single_game"] as const;
/** Games with a structured slug, for the editor's suggestions. */
export const DEV_GAMES = [
  "fast_hoops", "hyper_puck", "bullseye", "galaxy_blitz", "turbo_rush", "cricket_smash",
  "penalty_kings", "strike_zone", "pool_masters", "spin_clash", "mini_golf_paradise", "arrow_legends",
  "sunken_signal", "ember_circuit", "skybound_courier", "echoes_archive",
] as const;

/** Public Arena catalog slugs, as stored in reported_game (hyphenated, Fast Hoops is "basketball"). */
export const DEV_REPORTED_GAMES = [
  "basketball", "bullseye", "galaxy-blitz", "turbo-rush", "penalty-kings", "strike-zone",
  "cricket-smash", "hyper-puck", "pool-masters", "spin-clash", "arrow-legends", "mini-golf-paradise",
  "sunken-signal", "ember-circuit", "skybound-courier", "echoes-archive",
] as const;

export type DevFeedback = {
  id: number;
  kind: string;
  priority: string;
  message: string;
  reporter: string;
  /** Legacy name for reporter, only sent by servers from before the rename. */
  player_name?: string;
  platform: string;
  source: string | null;
  /** The game open when the feedback draft began. */
  reported_game?: string | null;
  status: string;
  follow_up_required?: boolean;
  pr_details: string | null;
  implementation: string | null;
  client_build: string | null;
  server_build: string | null;
  created_at: string;
  /** Reusable-learning metadata. Older servers omit these. */
  scope?: string | null;
  game?: string | null;
  tags?: string[] | null;
  learning?: string | null;
  /** Who is fixing the report. Older servers omit these. */
  fixer?: string | null;
  /** UTC time the report was last moved to in_progress, like created_at. */
  in_progress_at?: string | null;
  /** Kebab-case actor that filed the report, e.g. grok-bot or human. Older rows are null. */
  reporter_actor?: string | null;
  /** Kebab-case actor fixing the report. Older rows are null. */
  fixer_actor?: string | null;
};

export const EDITABLE_FIELDS = [
  "status", "priority", "kind", "platform", "source", "reporter", "message", "pr_details", "implementation",
  "scope", "game", "tags", "learning", "fixer", "reported_game",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export type FeedbackDraft = Record<EditableField, string>;
/** Sent to PATCH /api/dev/feedback/{id}. Cleared learning metadata is sent as null. */
export type FeedbackPatch = Partial<Omit<FeedbackDraft, "scope" | "game" | "learning" | "fixer" | "reported_game">> & {
  scope?: string | null;
  game?: string | null;
  /** The game the report was filed from. Null clears it. */
  reported_game?: string | null;
  learning?: string | null;
  fixer?: string | null;
};

/** Turn an editor diff into the API patch: normalize slugs and clear emptied metadata with null. */
export function toApiPatch(patch: FeedbackPatch): FeedbackPatch {
  const out: FeedbackPatch = { ...patch };
  if (typeof patch.scope === "string") out.scope = patch.scope || null;
  if (typeof patch.game === "string") out.game = gameSlug(patch.game) || null;
  // Reported from keeps the catalog slug as stored (e.g. "turbo-rush"); "Not set" clears it with null.
  if (typeof patch.reported_game === "string") out.reported_game = patch.reported_game.trim() || null;
  if (typeof patch.learning === "string") out.learning = patch.learning.trim() ? patch.learning : null;
  if (typeof patch.tags === "string") out.tags = parseTags(patch.tags).join(", ");
  // An emptied fixer is cleared with null; otherwise the server records the developer automatically.
  if (typeof patch.fixer === "string") out.fixer = patch.fixer.trim() ? patch.fixer.trim() : null;
  return out;
}

export const FIELD_LIMITS = { message: 1000, reporter: 35, fixer: 35, pr_details: 500, implementation: 1000, learning: 500 } as const;
export const GAME_LIMIT = 40;
export const TAGS_LIMIT = 12;

/** The reporter's name, falling back to the legacy player_name from older servers. */
export function reporterOf(row: DevFeedback): string {
  return row.reporter ?? row.player_name ?? "";
}

/** Tags as stored on a row, tolerating older servers that omit them. */
export function rowTags(row: DevFeedback): string[] {
  return Array.isArray(row.tags) ? row.tags.filter((tag) => typeof tag === "string" && tag.trim() !== "") : [];
}

export function hasLearning(row: DevFeedback): boolean {
  return Boolean(row.learning && row.learning.trim());
}

/** "fast hoops" / "fast-hoops" -> "fast_hoops", matching the server. */
export function gameSlug(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Comma-separated editor text -> normalized, de-duplicated tags. */
export function parseTags(value: string): string[] {
  const tags: string[] = [];
  for (const part of value.split(",")) {
    const tag = part.trim().toLowerCase().replace(/\s+/g, "-");
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

export function scopeLabel(value: string): string {
  if (value === "all_games") return "All games";
  if (value === "arena_shell") return "Arena shell";
  if (value === "single_game") return "Single game";
  return labelFor(value);
}

export function gameLabel(value: string): string {
  if (feedbackGameKey(value) === "echoes_archive") return "Echoes of the Archive";
  return feedbackGameKey(value).split("_").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

function feedbackGameKey(value: string): string {
  const slug = gameSlug(value);
  return slug === "basketball" ? "fast_hoops" : slug;
}

/** The stored game of origin, or "" when the report has none. */
export function rowReportedGame(row: DevFeedback): string {
  return typeof row.reported_game === "string" ? row.reported_game.trim() : "";
}

/** Every Arena catalog game, by display name, plus any unexpected stored reported_game, for the Reported from filter. */
export function reportedFromOptions(rows: DevFeedback[]): string[] {
  return optionsWith(DEV_REPORTED_GAMES, rows.map(rowReportedGame))
    .sort((a, b) => gameLabel(a).localeCompare(gameLabel(b)));
}

function feedbackGames(row: DevFeedback): string[] {
  return [row.reported_game, row.game].flatMap(value => value ? [feedbackGameKey(value)] : []);
}

export function knownFeedbackGames(rows: DevFeedback[]): string[] {
  return [...new Set(rows.flatMap(feedbackGames))].sort((a, b) => gameLabel(a).localeCompare(gameLabel(b)));
}

export type SortKey = "newest" | "oldest" | "priority" | "status";

export type FeedbackFilters = {
  q: string;
  status: string;
  followUp: string;
  /** A single priority, or "P0P1" for both urgent levels. */
  priority: string;
  kind: string;
  platform: string;
  source: string;
  scope: string;
  game: string;
  tag: string;
  /** "" any, "yes" only reports with a learning, "no" only reports without one. */
  learning: string;
  /** "" any fixer, "none" reports without a fixer, otherwise one stored fixer. */
  fixer: string;
  /** "" any report, "none" reports with no game of origin, otherwise one reported_game catalog slug. */
  reportedFrom: string;
  /** "" any reporter actor, "none" reports with no reporter actor, otherwise one stored slug. */
  reporterActor: string;
  /** "" any fixer actor, "none" reports with no fixer actor, otherwise one stored slug. */
  fixerActor: string;
};

export const NO_FILTERS: FeedbackFilters = {
  q: "", status: "", followUp: "", priority: "", kind: "", platform: "", source: "", scope: "", game: "", tag: "", learning: "",
  fixer: "", reportedFrom: "", reporterActor: "", fixerActor: "",
};

/** Filters when the page opens: the reports being worked on now. Clearing filters still shows every report. */
export const DEFAULT_FILTERS: FeedbackFilters = { ...NO_FILTERS, status: "in_progress" };

/** The stored fixer, or "" when the report has none. */
export function rowFixer(row: DevFeedback): string {
  return typeof row.fixer === "string" ? row.fixer.trim() : "";
}

/** The stored reporter actor slug, or "" when the report has none. */
export function rowReporterActor(row: DevFeedback): string {
  return typeof row.reporter_actor === "string" ? row.reporter_actor.trim() : "";
}

/** The stored fixer actor slug, or "" when the report has none. */
export function rowFixerActor(row: DevFeedback): string {
  return typeof row.fixer_actor === "string" ? row.fixer_actor.trim() : "";
}

function knownActors(rows: DevFeedback[], pick: (row: DevFeedback) => string): string[] {
  return [...new Set(rows.map(pick).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function knownReporterActors(rows: DevFeedback[]): string[] {
  return knownActors(rows, rowReporterActor);
}

export function knownFixerActors(rows: DevFeedback[]): string[] {
  return knownActors(rows, rowFixerActor);
}

/** Distinct stored fixers, sorted, for the Fixer filter. */
export function knownFixers(rows: DevFeedback[]): string[] {
  return [...new Set(rows.map(rowFixer).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/** How long ago a UTC server time was, compactly: "just now", "12m", "5h", "3d". */
export function elapsedSince(value: string | null | undefined, now: number = Date.now()): string {
  const date = value ? parseServerTime(value) : null;
  if (!date) return "";
  const minutes = Math.floor(Math.max(0, now - date.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return hours + "h";
  return Math.floor(hours / 24) + "d";
}

/** Compact "in progress for" label, only while the report is in progress. */
export function inProgressFor(row: DevFeedback, now: number = Date.now()): string {
  return row.status === "in_progress" ? elapsedSince(row.in_progress_at, now) : "";
}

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
  return [String(row.id), row.message, reporterOf(row), row.fixer, row.pr_details, row.implementation, row.learning,
    row.reported_game, row.reporter_actor, row.fixer_actor, row.game, ...feedbackGames(row).map(gameLabel), row.scope, ...rowTags(row)]
    .some((text) => (text ?? "").toLowerCase().includes(q));
}

export function filterFeedback(rows: DevFeedback[], filters: FeedbackFilters): DevFeedback[] {
  return rows.filter((row) =>
    (!filters.status || row.status === filters.status) &&
    (!filters.followUp || Boolean(row.follow_up_required) === (filters.followUp === "yes")) &&
    (!filters.priority || (filters.priority === "P0P1"
      ? row.priority === "P0" || row.priority === "P1"
      : row.priority === filters.priority)) &&
    (!filters.kind || row.kind === filters.kind) &&
    (!filters.platform || row.platform === filters.platform) &&
    (!filters.source || row.source === filters.source) &&
    (!filters.scope || (filters.scope === "unset" ? !row.scope : row.scope === filters.scope)) &&
    (!filters.game || feedbackGames(row).includes(feedbackGameKey(filters.game))) &&
    (!filters.tag || rowTags(row).includes(filters.tag)) &&
    (!filters.learning || hasLearning(row) === (filters.learning === "yes")) &&
    (!filters.fixer || (filters.fixer === "none" ? !rowFixer(row) : rowFixer(row) === filters.fixer)) &&
    (!filters.reportedFrom || (filters.reportedFrom === "none"
      ? !rowReportedGame(row)
      : rowReportedGame(row) === filters.reportedFrom)) &&
    (!filters.reporterActor || (filters.reporterActor === "none"
      ? !rowReporterActor(row)
      : rowReporterActor(row) === filters.reporterActor)) &&
    (!filters.fixerActor || (filters.fixerActor === "none"
      ? !rowFixerActor(row)
      : rowFixerActor(row) === filters.fixerActor)) &&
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
    follow_up: count((row) => Boolean(row.follow_up_required)),
    closed: count((row) => row.status === "closed"),
    urgent: count((row) => row.priority === "P0" || row.priority === "P1"),
  };
}

/** Known values plus anything unexpected already stored, so no row becomes unselectable. */
export function optionsWith(known: readonly string[], values: (string | null)[]): string[] {
  return [...new Set([...known, ...values.filter((value): value is string => Boolean(value))])];
}

export function toDraft(row: DevFeedback): FeedbackDraft {
  return Object.fromEntries(EDITABLE_FIELDS.map((field) => [
    field,
    field === "tags" ? rowTags(row).join(", ")
      : field === "reporter" ? reporterOf(row)
      : ((row as Record<string, unknown>)[field] ?? ""),
  ])) as FeedbackDraft;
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
  if (patch.reporter !== undefined && !patch.reporter.trim()) return "Reporter cannot be empty.";
  if (patch.scope && !(DEV_SCOPES as readonly string[]).includes(patch.scope)) return "Choose a listed scope.";
  if (patch.game && !/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(gameSlug(patch.game))) {
    return "Game must be a slug such as fast_hoops.";
  }
  if (patch.game && gameSlug(patch.game).length > GAME_LIMIT) return "Game slug is too long.";
  if (patch.reported_game && !(DEV_REPORTED_GAMES as readonly string[]).includes(patch.reported_game)) {
    return "Choose a listed game for Reported from.";
  }
  const tags = patch.tags !== undefined ? parseTags(patch.tags) : [];
  if (tags.length > TAGS_LIMIT) return "Use at most " + TAGS_LIMIT + " tags.";
  if (tags.some((tag) => tag.length > 32 || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(tag))) {
    return "Tags may only use letters, numbers, - and _.";
  }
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
