// Developer > CI Pipeline: queue types and grouping helpers.
import type { RunView } from "./ciRunMapModel";

export type QueueState = "admitted" | "ready_waiting" | "draft" | "needs_main" | "conflicting" | "ci_stopped" | "review_changes";

export type QueuePull = {
  number: number;
  title: string;
  url: string;
  lifecycle_owner: string | null;
  head_sha: string;
  head_branch: string;
  draft: boolean;
  admitted: boolean;
  mergeable_state: string | null;
  notes: string[];
  labels: string[];
  state: QueueState;
  state_label: string;
  updated_at?: string | null;
};

export type QueueGroup = { key: QueueState; label: string; count: number; pulls: QueuePull[] };

export type CiPipelineQueue = {
  repository: string;
  generated_at: string;
  cache_seconds: number;
  poll_seconds: number;
  open_count: number;
  admitted_count: number;
  main: { run_id: number; head_sha: string; status: string | null; conclusion: string | null; run_url: string } | null;
  groups: QueueGroup[];
  cached?: boolean;
  stale?: boolean;
  error?: string;
};

export type PullRunsResponse = {
  generated_at: string;
  poll_seconds: number;
  pull: {
    kind: "pr"; label: string; pr_number: number; pr_title: string; pr_url: string; head_sha: string;
    draft: boolean; state: string; labels: string[]; admitted: boolean; lifecycle_owner: string | null; mergeable_state: string | null;
  };
  run: RunView | null;
  other_runs: (RunView & { workflow_path?: string })[];
  stale?: boolean;
  error?: string;
};

export type MainRunResponse = { generated_at: string; poll_seconds: number; run: RunView | null; other_runs?: (RunView & { workflow_path?: string })[]; other_runs_error?: string; stale?: boolean; error?: string };

export const QUEUE_GROUP_ORDER: QueueState[] = ["admitted", "ready_waiting", "draft", "needs_main", "conflicting", "ci_stopped", "review_changes"];

/** Groups in display order, admitted first; empty groups are dropped except Admitted. */
export function orderedGroups(groups: QueueGroup[]): QueueGroup[] {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  return QUEUE_GROUP_ORDER.map((key) => byKey.get(key)).filter((g): g is QueueGroup => Boolean(g) && (g!.key === "admitted" || g!.pulls.length > 0));
}

/** Only admitted pull requests (and main) open the live run view. */
export function canOpenRun(pull: QueuePull): boolean {
  return pull.admitted;
}

export function ownerLabel(owner: string | null): string {
  return owner ?? "Unknown owner";
}

export function mergeableLabel(state: string | null): string {
  switch (state) {
    case "dirty": return "Conflicts with main";
    case "behind": return "Behind main";
    case "clean": return "Mergeable";
    case "unstable": return "Mergeable, checks failing";
    case "blocked": return "Blocked";
    case null: return "";
    default: return state;
  }
}
