// Neon stores the existing role value; the UI presents it as "Maintainer".
export type ContributorRole = "maintainer" | "owner" | "contributor";

export function isMaintainerRole(role: ContributorRole): boolean {
  return role === "owner" || role === "maintainer";
}

export function contributorRoleLabel(role: ContributorRole): string {
  return isMaintainerRole(role) ? "Maintainer" : "Contributor";
}
export type ContributorStatus = "active" | "revoked";

export type ContributorRecord = {
  id: number;
  github_login: string;
  display_name: string | null;
  role: ContributorRole;
  auto_merge_enabled: boolean;
  status: ContributorStatus;
  note: string | null;
  added_by: string;
  created_at: string | null;
  updated_at: string | null;
  revoked_at: string | null;
  is_protected: boolean;
};

export type ContributorsSummary = {
  total: number;
  active: number;
  revoked: number;
};

export type ContributorsListResponse = {
  contributors: ContributorRecord[];
  summary: ContributorsSummary;
};

export type ContributorFilter = "all" | "active" | "revoked";

export function canPromoteContributor(item: ContributorRecord): boolean {
  return item.status === "active" && item.role === "contributor" && !item.is_protected;
}

export const MAX_DISPLAY_NAME = 80;
export const MAX_NOTE = 240;

const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export function normalizeGithubLogin(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
}

export function validateGithubLogin(raw: string): { normalized: string; error: string | null } {
  const normalized = normalizeGithubLogin(raw);
  if (!normalized) {
    return { normalized: "", error: "Enter a GitHub username." };
  }
  if (!GITHUB_LOGIN_RE.test(normalized)) {
    return {
      normalized,
      error: "Use 1–39 letters, numbers, or single hyphens (no leading, trailing, or double hyphens).",
    };
  }
  return { normalized, error: null };
}

export function summarizeContributors(items: ContributorRecord[]): ContributorsSummary {
  const active = items.filter((item) => item.status === "active").length;
  return { total: items.length, active, revoked: items.length - active };
}

export function sortContributors(items: ContributorRecord[]): ContributorRecord[] {
  return [...items].sort((a, b) => {
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    const aMaintainer = isMaintainerRole(a.role);
    const bMaintainer = isMaintainerRole(b.role);
    if (aMaintainer !== bMaintainer) return aMaintainer ? -1 : 1;
    return a.github_login.toLowerCase().localeCompare(b.github_login.toLowerCase());
  });
}

export function upsertContributor(
  items: ContributorRecord[],
  next: ContributorRecord,
): ContributorRecord[] {
  const lowered = next.github_login.toLowerCase();
  const filtered = items.filter((item) => item.github_login.toLowerCase() !== lowered);
  return sortContributors([...filtered, next]);
}
