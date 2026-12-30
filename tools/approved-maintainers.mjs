// Shared Approved Maintainers list for CI identity checks (feedback #369).
//
// Live MCP authorization uses the active Owner role in the private contributor
// database (see backend/app/approved_maintainers.py and merged PR #379).
// GitHub Actions checks cannot query that database, so this module is the
// CI-side list. The initial member keeps current behavior unchanged.
//
// Owner-only powers (protected-file authorship, priority labels, CODEOWNERS
// approval) stay on REPOSITORY_OWNER_LOGIN and are not granted by this list.

export const REPOSITORY_OWNER_LOGIN = "jayeshvenkat";
/** Canonical GitHub login spelling used in Lifecycle-Owner notes. */
export const REPOSITORY_OWNER_DISPLAY = "jayeshVenkat";

/** Initial Approved Maintainers. Add a login here to grant the maintainer role in CI. */
export const APPROVED_MAINTAINER_LOGINS = Object.freeze(["jayeshvenkat"]);

export function normalizeLogin(login) {
  return String(login ?? "").trim().toLowerCase();
}

export function isRepositoryOwner(login) {
  return normalizeLogin(login) === REPOSITORY_OWNER_LOGIN;
}

export function isApprovedMaintainer(login) {
  const who = normalizeLogin(login);
  return who.length > 0 && APPROVED_MAINTAINER_LOGINS.includes(who);
}
