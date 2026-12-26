import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { apiRequest } from "./api";
import { compareBuilds, environmentLabel, pendingUpdates, shortBuild, updateStatusLabel, type Build } from "./buildStatus";

const raw = process.env.EXPO_PUBLIC_ARENA_BUILD;
const client: Build = raw ? JSON.parse(raw) : {
  id: null, version: null, revision: null, builtAt: null, dirty: false, environment: "development", protocol: 1, commitCount: null,
};
export const clientBuild = (client.revision || "unknown") + (client.dirty ? "-dirty" : "") + "@" + (client.id || "unknown");

export function useBuildInfo(base: string) {
  const [server, setServer] = useState<Build>();
  const [runtimeEnvironment, setRuntimeEnvironment] = useState<string>();
  const [status, setStatus] = useState("Checking…");
  const [pending, setPending] = useState<number | null>(null);
  // Distinct newer server builds this tab has seen, used when commit counts are unavailable.
  const observed = useRef(new Set<string>());
  const active = useRef<AbortController | null>(null);
  const check = useCallback(async () => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    setStatus("Checking…");
    try {
      const next = await apiRequest<Build>(base, "/api/version", { cache: "no-store", signal: request.signal });
      if (active.current !== request) return;
      const result = compareBuilds(client, next);
      // A custom API endpoint must not relabel the site hosting this tab.
      if (Platform.OS === "web" && !base && typeof next.environment === "string" && result !== "Cannot verify") {
        setRuntimeEnvironment(next.environment);
      }
      setServer(result === "Cannot verify" ? undefined : next);
      if (result === "Update available") {
        const key = next.id || next.revision;
        if (key) observed.current.add(key);
      } else if (result === "Up to date") {
        observed.current.clear();
      }
      setPending(result === "Update available" ? pendingUpdates(client, next, observed.current.size) : null);
      setStatus(result);
    } catch {
      if (active.current !== request) return;
      setServer(undefined);
      setPending(null);
      setStatus(typeof navigator !== "undefined" && navigator.onLine === false ? "Offline" : "Cannot verify");
    } finally {
      clearTimeout(timeout);
    }
  }, [base]);
  useEffect(() => {
    void check();
    const refresh = () => { if (!document.hidden) void check(); };
    if (Platform.OS === "web") document.addEventListener("visibilitychange", refresh);
    const timer = Platform.OS === "web" ? setInterval(refresh, 300000) : undefined;
    return () => {
      if (Platform.OS === "web") document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
      active.current?.abort();
      active.current = null;
    };
  }, [check]);
  const color = status === "Up to date" ? "#9be7b0" : status === "Update available" ? "#ffc765"
    : status === "Version mismatch" ? "#ff9286" : "#dfd5ca";
  // Only fill in the client revision when the server serves this exact bundle.
  const matching = server && client.id && server.id === client.id && server.protocol === client.protocol
    ? server : undefined;
  const hostname = Platform.OS === "web" && typeof window !== "undefined" ? window.location.hostname : "";
  const environment = environmentLabel(client.environment, hostname, runtimeEnvironment);
  const short = shortBuild({ ...client, revision: client.revision ?? matching?.revision ?? null });
  const summary = [client.version && "v" + client.version, short, environment].filter(Boolean).join(" · ");
  const label = updateStatusLabel(status, pending);
  return { status, label, color, server, check, summary, short };
}

type Info = ReturnType<typeof useBuildInfo>;

export function BuildBadge({ info, open, compact }: { info: Info; open: () => void; compact: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={info.summary + ", " + info.label + ", open build details"} onPress={open} style={styles.badge}>
      <Text numberOfLines={1} style={styles.small}>{compact ? info.short : info.summary}</Text>
      <Text style={[styles.status, { color: info.color }]}>● {info.label}</Text>
    </Pressable>
  );
}

export function BuildDetails({ info, guest }: { info: Info; guest: boolean }) {
  const reload = Platform.OS === "web" && ["Update available", "Version mismatch"].includes(info.status);
  return (
    <View style={styles.panel}>
      <Text style={[styles.status, { color: info.color }]}>● {info.label}</Text>
      <Text selectable style={styles.details}>Current version · {info.summary}{"\n"}Latest version · {info.server ? shortBuild(info.server) : "—"}
        {client.builtAt ? "\nBuilt · " + new Date(client.builtAt).toLocaleString() : ""}
        {client.dirty ? "\n* Includes local changes" : ""}
      </Text>
      {reload && <Text style={styles.details}>Finish your game before refreshing.{guest ? " Refreshing ends access to guest reports." : ""}</Text>}
      <View style={styles.actions}>
        {reload && <Pressable accessibilityRole="button" onPress={() => window.location.reload()} style={styles.button}>
          <Text style={styles.action}>Update now</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" disabled={info.status === "Checking…"} onPress={() => void info.check()} style={styles.button}>
          <Text style={styles.action}>Check for updates</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 8 },
  badge: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, flexShrink: 1 },
  small: { color: "#ffe1b6", fontSize: 12, flexShrink: 1 },
  status: { fontSize: 12, fontWeight: "700" },
  details: { fontSize: 14, color: "#ffe1b6", lineHeight: 21 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: { backgroundColor: "#ffca74", paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  action: { color: "#39220d", fontWeight: "700", fontSize: 14 },
});
