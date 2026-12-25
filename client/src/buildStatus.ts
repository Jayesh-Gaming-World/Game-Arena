export type Build = {
  id: string | null;
  revision: string | null;
  dirty: boolean;
  environment: string;
  version: string | null;
  builtAt: string | null;
  protocol: number;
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
