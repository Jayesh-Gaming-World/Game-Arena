import type { WorkflowRow, WorkflowSnapshot, WorkflowStage } from "./gitWorkflowModel";

export const UNKNOWN_ACTOR = "Unattributed";
export type ContributionActivity = {
  rows: WorkflowRow[];
  complete: boolean;
  githubCurrent: boolean;
};
export type ContributorActivitySummary = {
  rows: WorkflowRow[];
  linkedPrs: number;
  stages: Partial<Record<WorkflowStage, number>>;
  actors: { actor: string; total: number }[];
};

export async function collectContributionActivity(
  fetchPage: (offset: number) => Promise<WorkflowSnapshot>,
): Promise<ContributionActivity> {
  const rows = new Map<number, WorkflowRow>();
  let expected: number | null = null;
  let offset = 0;
  let githubCurrent = true;
  let consistent = true;
  // 20,000 tracked reports is a bounded safety limit, not a silently exact count.
  for (let page = 0; page < 100; page++) {
    const snapshot = await fetchPage(offset);
    if (expected === null) expected = snapshot.total;
    if (expected !== snapshot.total) consistent = false;
    githubCurrent &&= snapshot.github_status === "ok" && snapshot.github_complete !== false;
    for (const row of snapshot.rows) {
      if (rows.has(row.feedback_id)) consistent = false;
      rows.set(row.feedback_id, row);
    }
    offset += snapshot.rows.length;
    if (offset >= snapshot.total) {
      return { rows: [...rows.values()], complete: consistent && rows.size === expected, githubCurrent };
    }
    if (!snapshot.rows.length) break;
  }
  return { rows: [...rows.values()], complete: false, githubCurrent };
}

export function contributionActor(row: WorkflowRow): string {
  return row.actor?.trim().toLowerCase() || UNKNOWN_ACTOR;
}

export function summarizeContributorActivity(rows: WorkflowRow[], login: string): ContributorActivitySummary {
  const normalized = login.trim().toLowerCase();
  const unique = new Map<number, WorkflowRow>();
  for (const row of rows) {
    if (row.owner_login?.trim().toLowerCase() === normalized) unique.set(row.feedback_id, row);
  }
  const owned = [...unique.values()].sort((a, b) => b.feedback_id - a.feedback_id);
  const stages: Partial<Record<WorkflowStage, number>> = {};
  const actors = new Map<string, number>();
  const prNumbers = new Set<number>();
  for (const row of owned) {
    stages[row.stage] = (stages[row.stage] ?? 0) + 1;
    const actor = contributionActor(row);
    actors.set(actor, (actors.get(actor) ?? 0) + 1);
    if (row.pr_number != null) prNumbers.add(row.pr_number);
  }
  return { rows: owned, linkedPrs: prNumbers.size, stages,
    actors: [...actors.entries()].map(([actor, total]) => ({ actor, total })).sort((a,b) => b.total-a.total || a.actor.localeCompare(b.actor)) };
}
