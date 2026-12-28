export type Build = {
  id: string | null;
  revision: string | null;
  dirty: boolean;
  environment: string;
  version: string | null;
  builtAt: string | null;
  protocol: number;
  /** Commits reachable from this revision, or null when the build could not count them reliably. */
  commitCount?: number | null;
};

export function compareBuilds(client: Build, server: Build) {
  if (!Number.isInteger(server.protocol)) return "Cannot verify";
  if (client.protocol !== server.protocol) return "Version mismatch";
  if (client.id && server.id) return client.id === server.id ? "Up to date" : "Update available";
  if (!client.revision || !server.revision || client.dirty || server.dirty) return "Cannot verify";
  return client.revision === server.revision ? "Up to date" : "Update available";
}

export function shortBuild(build: Build) {
  return (build.revision?.slice(0, 7) || build.builtAt?.slice(11, 19) || "unknown") + (build.dirty ? "*" : "");
}

// Docker exports can carry "local" until Vercel supplies runtime metadata.
// The hosting environment is independent of which revision the tab loaded.
export function environmentLabel(embedded: string, hostname: string, runtime?: string) {
  if (hostname === "game-arena-live.vercel.app" || hostname === "game-arena-venkat.vercel.app") return "PROD";
  const target = runtime || embedded;
  if (target === "production") return "PROD";
  if (target === "preview") return "PREVIEW";
  if (hostname.endsWith(".vercel.app") && target === "local") {
    return hostname.includes("-git-") ? "PREVIEW" : "VERCEL";
  }
  return target.toUpperCase();
}

function commitCount(build: Build) {
  const value = build.commitCount;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * How many updates separate the loaded client build from the newer server build.
 * Prefers the difference in commit counts (exact, even when several deploys landed
 * between two checks). When either count is missing, or the server is not ahead
 * (a redeploy of the same commit or a rollback), falls back to the number of
 * distinct newer server builds this tab has observed, and to null (plain
 * "Update available") when nothing reliable is known. Never returns 0.
 */
export function pendingUpdates(client: Build, server: Build | undefined, observed = 0) {
  const seen = Number.isSafeInteger(observed) && observed > 0 ? observed : 0;
  const mine = commitCount(client);
  const theirs = server ? commitCount(server) : null;
  if (mine !== null && theirs !== null && theirs > mine) return theirs - mine;
  return seen > 0 ? seen : null;
}

export function updateStatusLabel(status: string, pending: number | null) {
  return status === "Update available" && pending !== null && pending >= 1
    ? `Update available (${pending})`
    : status;
}

// Document metadata names the build that supplied the active browser bundle.
// The same-origin public version endpoint identifies the current deployment.
// Unknown versions or a failed check must leave ordinary Retry available.
export async function checkGameDownloadUpdate(documentBuild: string | null, signal: AbortSignal, request = fetch) {
  if (!documentBuild || signal.aborted) return false;
  try {
    const loaded = decodeURIComponent(documentBuild);
    const response = await request("/api/version", { cache: "no-store", mode: "same-origin", credentials: "omit", redirect: "error", signal });
    if (!response.ok || signal.aborted) return false;
    const server = await response.json();
    return !signal.aborted && typeof server?.id === "string" && server.id.trim() !== "" && server.id !== loaded;
  } catch {
    return false;
  }
}
