import { lazy, Suspense, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { TerminalIcon } from "./DeveloperButton";

// Loaded on demand, so players never download the developer workspace.
const FeedbacksPage = lazy(() => import("./FeedbacksPage").then((module) => ({ default: module.FeedbacksPage })));

function FeedbackIcon() {
  return <Text aria-hidden style={styles.glyph}>✎</Text>;
}

// Add the next developer tool here; the list and navigation pick it up.
const TOOLS = [
  { id: "feedbacks", label: "Feedbacks", description: "Inspect, filter, and edit production feedback", Icon: FeedbackIcon },
] as const;

type ToolId = (typeof TOOLS)[number]["id"];

export function DeveloperTools({ apiBase, token, onClose }: { apiBase: string; token: string; onClose: () => void }) {
  const [tool, setTool] = useState<ToolId | null>(null);

  if (tool === "feedbacks") {
    return (
      <Suspense fallback={null}>
        <FeedbacksPage apiBase={apiBase} token={token} onBack={() => setTool(null)} onClose={onClose} />
      </Suspense>
    );
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <PanelBackdrop onClose={onClose} />
        <View nativeID="arena-modal" style={styles.card}>
          <PanelHeader label="Close developer tools" onClose={onClose}>
            <View style={styles.titleRow}>
              <TerminalIcon size={22} />
              <Text style={styles.title}>Developer</Text>
            </View>
          </PanelHeader>
          <Text style={styles.copy}>Tools for authorized developers. Changes here affect live data.</Text>
          {TOOLS.map(({ id, label, description, Icon }) => (
            <Pressable
              key={id}
              nativeID={"developer-tool-" + id}
              accessibilityRole="button"
              accessibilityLabel={label}
              style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
              onPress={() => setTool(id)}
            >
              <View style={styles.badge}><Icon /></View>
              <View style={styles.toolText}>
                <Text style={styles.toolLabel}>{label}</Text>
                <Text style={styles.toolHint}>{description}</Text>
              </View>
              <Text aria-hidden style={styles.chevron}>›</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </Modal>
  );
}

// Matches the card, title and modal backdrop used by the Arena panels in App.tsx.
const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(10, 5, 3, 0.76)", justifyContent: "center", alignItems: "center", padding: 20 },
  card: {
    width: "100%", maxWidth: 440, maxHeight: "90%", gap: 10, padding: 20, borderRadius: 20, borderWidth: 1.5,
    borderColor: "rgba(240, 195, 106, 0.75)", backgroundColor: "#1f130c",
  },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { color: "#ffe2a8", fontSize: 23, fontWeight: "900", letterSpacing: 0.3 },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  tool: {
    flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 12, borderWidth: 1.5,
    borderColor: "rgba(240, 195, 106, 0.45)", backgroundColor: "#33200f",
  },
  pressed: { opacity: 0.75 },
  badge: {
    width: 42, height: 42, alignItems: "center", justifyContent: "center", borderRadius: 10,
    borderWidth: 1, borderColor: "#ffd9a0", backgroundColor: "#e8772e",
  },
  glyph: { color: "#1b0f06", fontSize: 22, fontWeight: "900" },
  toolText: { flex: 1, minWidth: 0, gap: 2 },
  toolLabel: { color: "#fff1d6", fontSize: 16, fontWeight: "900", letterSpacing: 0.2 },
  toolHint: { color: "#cbb8a4", fontSize: 13, lineHeight: 18 },
  chevron: { color: "#ffd98a", fontSize: 28, lineHeight: 30 },
});
