// Developer > CI Run Map: types and pure helpers for the GitHub-style run graph.

export type JobState = "passed" | "running" | "queued" | "pending" | "skipped" | "failed" | "cancelled";

export type FailedStep = { name: string; number: number | null; log_url: string };

export type MatrixEntry = {
  id: number | null;
  name: string;
  state: JobState;
  duration_seconds: number | null;
  url: string;
  started_at?: string | null;
  failed_step: FailedStep | null;
};

export type GraphNode = {
  id: string;
  label: string;
  kind: "job" | "matrix" | "other";
  caller: string | null;
  state: JobState;
  duration_seconds: number | null;
  url: string;
  failed_step: FailedStep | null;
  started_at?: string | null;
  entries?: MatrixEntry[];
  completed?: number;
  total?: number;
  counts?: Partial<Record<JobState, number>>;
};

export type GraphCard = { id: string; column: number; nodes: string[] };
export type GraphEdge = { from: string; to: string };

export type RunSummary = {
  passed: number; running: number; waiting: number; failed: number; skipped: number;
  total: number; counted: number; passed_percent: number; running_percent: number;
};

export type RunView = {
  kind: "main" | "pr";
  label: string;
  pr_number: number | null;
  pr_title: string;
  pr_url: string;
  run_id: number | null;
  workflow?: string;
  status: string;
  conclusion?: string | null;
  head_sha: string;
  head_branch?: string;
  run_url: string;
  commit_url: string;
  started_at?: string | null;
  summary: RunSummary;
  slot_holders: { name: string; url: string; started_at?: string | null }[];
  graph: { nodes: GraphNode[]; cards: GraphCard[]; edges: GraphEdge[]; columns: number };
};

export type CiRunMapSnapshot = {
  repository: string;
  generated_at: string;
  cache_seconds: number;
  poll_seconds: number;
  admitted_count: number;
  runs: RunView[];
  cached?: boolean;
  stale?: boolean;
  error?: string;
};

export const CI_RUN_MAP_POLL_MS = 20_000;

export const STATE_FILTERS: { value: "all" | JobState; label: string }[] = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "queued", label: "Waiting" },
  { value: "passed", label: "Passed" },
  { value: "failed", label: "Failed" },
  { value: "skipped", label: "Skipped" },
];

/** GitHub-style durations: "3s", "57s", "4m 38s", "1h 2m 3s". */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h) return `${h}h ${m}m ${s}s`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

export function stateLabel(state: JobState): string {
  switch (state) {
    case "passed": return "passed";
    case "running": return "running";
    case "queued": return "queued";
    case "pending": return "pending";
    case "skipped": return "skipped";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
  }
}

/** Waiting covers jobs queued for a runner and jobs not created yet. */
export function matchesFilter(state: JobState, filter: "all" | JobState): boolean {
  if (filter === "all") return true;
  if (filter === "queued") return state === "queued" || state === "pending";
  if (filter === "failed") return state === "failed" || state === "cancelled";
  return state === filter;
}

export function nodeMatchesFilter(node: GraphNode, filter: "all" | JobState): boolean {
  if (filter === "all") return true;
  if (node.kind === "matrix" && node.entries?.length) return node.entries.some((e) => matchesFilter(e.state, filter));
  return matchesFilter(node.state, filter);
}

export function matrixProgressLabel(node: GraphNode): string {
  return `${node.completed ?? 0}/${node.total ?? 0} jobs completed`;
}

export function shortSha(sha: string): string {
  return /^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : "";
}

/** Only https GitHub links are rendered as links. */
export function safeGithubUrl(url: string | null | undefined): string {
  return url && url.startsWith("https://github.com/") ? url : "";
}

export type PlacedCard = { id: string; column: number; x: number; y: number; width: number; height: number; nodes: string[] };

export const LAYOUT = { cardWidth: 250, jobHeight: 40, matrixHeight: 78, cardPad: 6, groupPad: 10, rowGap: 18, columnGap: 64, margin: 16 };

/** Card height from its jobs; an expanded matrix adds one row per entry. */
export function cardHeight(card: GraphCard, nodes: Map<string, GraphNode>, expanded: ReadonlySet<string>): number {
  const grouped = card.nodes.length > 1;
  let h = (grouped ? LAYOUT.groupPad : LAYOUT.cardPad) * 2;
  for (const id of card.nodes) {
    const node = nodes.get(id);
    if (node?.kind === "matrix") {
      h += LAYOUT.matrixHeight;
      if (expanded.has(id)) h += (node.entries?.length ?? 0) * 30 + 6;
    } else {
      h += LAYOUT.jobHeight;
    }
  }
  return h;
}

/** Left-to-right columns; cards in a column stack vertically and columns are centred on the tallest. */
export function layoutCards(cards: GraphCard[], nodes: Map<string, GraphNode>, expanded: ReadonlySet<string>): { placed: PlacedCard[]; width: number; height: number } {
  const columns = new Map<number, GraphCard[]>();
  for (const card of cards) {
    const list = columns.get(card.column) ?? [];
    list.push(card);
    columns.set(card.column, list);
  }
  const heights = new Map<number, number>();
  for (const [col, list] of columns) {
    heights.set(col, list.reduce((sum, c) => sum + cardHeight(c, nodes, expanded), 0) + Math.max(0, list.length - 1) * LAYOUT.rowGap);
  }
  const tallest = Math.max(0, ...heights.values());
  const placed: PlacedCard[] = [];
  for (const [col, list] of [...columns].sort((a, b) => a[0] - b[0])) {
    let y = LAYOUT.margin + (tallest - (heights.get(col) ?? 0)) / 2;
    for (const card of list) {
      const height = cardHeight(card, nodes, expanded);
      placed.push({ id: card.id, column: col, x: LAYOUT.margin + col * (LAYOUT.cardWidth + LAYOUT.columnGap), y, width: LAYOUT.cardWidth, height, nodes: card.nodes });
      y += height + LAYOUT.rowGap;
    }
  }
  const maxCol = Math.max(0, ...cards.map((c) => c.column));
  return {
    placed,
    width: LAYOUT.margin * 2 + (cards.length ? (maxCol + 1) * LAYOUT.cardWidth + maxCol * LAYOUT.columnGap : 0),
    height: LAYOUT.margin * 2 + tallest,
  };
}

/** Curved connector from the right edge of one card to the left edge of another. */
export function edgePath(from: PlacedCard, to: PlacedCard): string {
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  const mx = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
}
