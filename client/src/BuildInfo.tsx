import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { apiRequest } from "./api";
import { compareBuilds, shortBuild, type Build } from "./buildStatus";

const raw = process.env.EXPO_PUBLIC_ARENA_BUILD;
const client: Build = raw ? JSON.parse(raw) : {
  id: null, version: null, revision: null, builtAt: null, dirty: false, environment: "development", protocol: 1,
};
export const clientBuild = (client.revision || "unknown") + (client.dirty ? "-dirty" : "") + "@" + (client.id || "unknown");
const environment = client.environment === "production" ? "PROD" : client.environment.toUpperCase();
const summary = [client.version && "v" + client.version, shortBuild(client), environment].filter(Boolean).join(" · ");

export function useBuildInfo(base: string) {
  const [server, setServer] = useState<Build>();
  const [status, setStatus] = useState("Checking…");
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
      setServer(result === "Cannot verify" ? undefined : next);
      setStatus(result);
    } catch {
      if (active.current !== request) return;
      setServer(undefined);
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
  return { status, color, server, check };
}

type Info = ReturnType<typeof useBuildInfo>;

export function BuildBadge({ info, open, compact }: { info: Info; open: () => void; compact: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={summary + ", " + info.status + ", open build details"} onPress={open} style={styles.badge}>
      <Text numberOfLines={1} style={styles.small}>{compact ? shortBuild(client) : summary}</Text>
      <Text style={[styles.status, { color: info.color }]}>● {info.status}</Text>
    </Pressable>
  );
}

export function BuildDetails({ info, guest }: { info: Info; guest: boolean }) {
  const reload = Platform.OS === "web" && ["Update available", "Version mismatch"].includes(info.status);
  return (
    <View style={styles.panel}>
      <Text style={[styles.status, { color: info.color }]}>● {info.status}</Text>
      <Text selectable style={styles.details}>Client · {summary}{"\n"}Server · {info.server ? shortBuild(info.server) : "—"}
        {client.builtAt ? "\nBuilt · " + new Date(client.builtAt).toLocaleString() : ""}
        {client.dirty ? "\n* Includes local changes" : ""}
      </Text>
      {reload && <Text style={styles.details}>Finish your game before refreshing.{guest ? " Refreshing ends access to guest reports." : ""}</Text>}
      <View style={styles.actions}>
        {reload && <Pressable accessibilityRole="button" onPress={() => window.location.reload()} style={styles.button}>
          <Text style={styles.action}>Refresh now</Text>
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
