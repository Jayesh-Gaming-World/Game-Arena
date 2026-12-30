export type Readiness = "ready" | "partial" | "blocked";
export type BotReadiness = Readiness | "none";
export type CapabilityStatus = "granted" | "missing" | "unknown";
export type Provenance = "runtime_checked" | "admin_attested";
export type SkillCategory = "ci_cd" | "pr_review" | "verification" | "collaboration" | "operations";

export interface CapabilityCheck {
  key: string;
  label: string;
  provenance: Provenance;
  status: CapabilityStatus;
  detail: string;
  remediation: string | null;
  attested_by: string | null;
  attested_at: string | null;
}

export interface CapabilityInfo {
  key: string;
  label: string;
  provenance: Provenance;
  description: string;
  toggleable: boolean;
}

export interface SkillAssignment {
  skill_id: string;
  name: string;
  category: SkillCategory;
  category_label: string;
  assigned_by: string;
  assigned_at: string | null;
  readiness: Readiness;
  capabilities: CapabilityCheck[];
  missing_capabilities: string[];
  unknown_capabilities: string[];
}

export interface BotEntry {
  bot_key: string;
  login: string;
  actor: string;
  label: string;
  account_role: string | null;
  account_status: string | null;
  sources: string[];
  readiness: BotReadiness;
  assignments: SkillAssignment[];
  unassigned_skill_ids: string[];
  capabilities: CapabilityCheck[];
}

export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  category_label: string;
  required_capabilities: string[];
  portable: boolean;
  created_at: string | null;
  updated_at: string | null;
  assigned_count: number;
  ready_count: number;
  partial_count: number;
  blocked_count: number;
}

export interface AgentSkillsetResponse {
  generated_at: string | null;
  summary: {
    total_skills: number;
    tracked_bots: number;
    total_assignments: number;
    ready_assignments: number;
    partial_assignments: number;
    blocked_assignments: number;
    access_gaps: number;
  };
  categories: { id: SkillCategory; label: string }[];
  capabilities: CapabilityInfo[];
  maintainer_mailbox_configured: boolean;
  skills: SkillEntry[];
  bots: BotEntry[];
}

export interface SkillInput {
  id: string;
  name: string;
  description: string;
  category: SkillCategory;
  required_capabilities: string[];
  portable: boolean;
}

export type ReadinessFilter = "all" | Readiness | "gaps" | "none";

export const READINESS_LABELS: Record<BotReadiness, string> = {
  ready: "Ready",
  partial: "Partial",
  blocked: "Blocked",
  none: "No skills",
};

export const STATUS_LABELS: Record<CapabilityStatus, string> = {
  granted: "Granted",
  missing: "Missing",
  unknown: "Unknown",
};

export const PROVENANCE_LABELS: Record<Provenance, string> = {
  runtime_checked: "Runtime",
  admin_attested: "Attested",
};

export interface BotFilters {
  bot: string;
  readiness: ReadinessFilter;
  category: string;
  search: string;
}

/** Filter agents, narrowing each agent's visible skill pills to the category/search/readiness filters. */
export function filterBots(bots: BotEntry[], filters: BotFilters): { bot: BotEntry; assignments: SkillAssignment[] }[] {
  const q = filters.search.trim().toLowerCase();
  const out: { bot: BotEntry; assignments: SkillAssignment[] }[] = [];
  for (const bot of bots) {
    if (filters.bot !== "all" && bot.bot_key !== filters.bot) continue;
    let assignments = bot.assignments;
    if (filters.category !== "all") assignments = assignments.filter((a) => a.category === filters.category);
    if (filters.readiness === "ready" || filters.readiness === "partial" || filters.readiness === "blocked") {
      assignments = assignments.filter((a) => a.readiness === filters.readiness);
    } else if (filters.readiness === "gaps") {
      assignments = assignments.filter((a) => a.readiness !== "ready");
    }
    if (q) {
      const botMatches = (bot.label + " " + bot.bot_key).toLowerCase().includes(q);
      if (!botMatches) {
        assignments = assignments.filter((a) => (a.name + " " + a.skill_id).toLowerCase().includes(q));
        if (assignments.length === 0) continue;
      }
    }
    const narrowed = filters.category !== "all" || filters.readiness !== "all";
    if (narrowed && assignments.length === 0) {
      if (!(filters.readiness === "none" && bot.assignments.length === 0 && filters.category === "all")) continue;
    }
    if (filters.readiness === "none" && bot.assignments.length > 0) continue;
    out.push({ bot, assignments });
  }
  return out;
}

export function filterSkills(skills: SkillEntry[], category: string, search: string): SkillEntry[] {
  const q = search.trim().toLowerCase();
  return skills.filter((s) => {
    if (category !== "all" && s.category !== category) return false;
    if (!q) return true;
    return (s.name + " " + s.id + " " + s.description + " " + s.required_capabilities.join(" ")).toLowerCase().includes(q);
  });
}

export function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

export function capabilityLabel(capabilities: CapabilityInfo[], key: string): string {
  return capabilities.find((c) => c.key === key)?.label ?? key.replace(/_/g, " ");
}

export function nextAttestedStatus(status: CapabilityStatus): CapabilityStatus {
  // Cycle granted -> missing -> unknown -> granted for the inline attested toggle.
  if (status === "unknown") return "granted";
  if (status === "granted") return "missing";
  return "unknown";
}
