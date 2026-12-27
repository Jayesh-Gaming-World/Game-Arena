import { Modal, Pressable, StyleSheet, Text, View } from "react-native";

export type OnlinePauseState = { by: 0 | 1; ready: [boolean, boolean] };
export type OnlinePauseAction = "pause" | "ready";

export function OnlinePauseDialog({ mine, ready, busy, error, onWait, onPark, onExit }: {
  mine: boolean;
  ready: boolean;
  busy: boolean;
  error: string;
  onWait: () => void;
  onPark?: () => void;
  onExit: () => void;
}) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy && !ready) onWait(); }}>
      <View style={styles.backdrop}>
        <View nativeID="online-pause-dialog" accessibilityViewIsModal style={styles.card}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.title}>
            {mine ? "Match paused" : "Opponent paused the match"}
          </Text>
          <Text style={styles.copy}>
            {ready ? "Waiting for your opponent to resume." : "Play continues when both players are ready."}
          </Text>
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy || ready}
              style={[styles.button, ready ? styles.ready : styles.primary, busy && !ready && styles.disabled]}
              onPress={onWait}
            >
              <Text style={ready ? styles.readyText : styles.dark}>
                {ready ? "Ready" : mine ? "Resume match" : "Wait"}
              </Text>
            </Pressable>
            {onPark ? <Pressable
              accessibilityRole="button"
              disabled={busy}
              style={[styles.button, ready ? styles.primary : styles.pause, busy && styles.disabled]}
              onPress={onPark}
            >
              <Text style={ready ? styles.dark : styles.pauseText}>{ready || mine ? "Pause game" : "Pause too"}</Text>
            </Pressable> : null}
          </View>
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, styles.exit, busy && styles.disabled]} onPress={onExit}>
            <Text style={styles.exitText}>Exit match</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

export function ParkedMatchNotice({ title, message, onClose }: { title: string; message: string; onClose: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View nativeID="parked-match-result" accessibilityViewIsModal style={styles.card}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.title}>{title}</Text>
          <Text style={styles.copy}>{message}</Text>
          <Pressable accessibilityRole="button" style={[styles.button, styles.primary]} onPress={onClose}>
            <Text style={styles.dark}>Close</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "rgba(7, 11, 18, 0.72)", padding: 12 },
  card: { width: "100%", maxWidth: 392, gap: 10, padding: 16, borderRadius: 15, borderColor: "#c79854", borderWidth: 1, backgroundColor: "#24211c" },
  title: { color: "#fff1d7", fontSize: 22, fontWeight: "800" },
  copy: { color: "#f0dfc4", fontSize: 14, lineHeight: 20 },
  error: { color: "#ffb7aa", fontSize: 14 },
  actions: { flexDirection: "row", gap: 8 },
  button: { flexGrow: 1, minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: "#786545", backgroundColor: "#302b21" },
  primary: { backgroundColor: "#f6cf82", borderColor: "#f4d495" },
  dark: { color: "#292014", fontSize: 14, fontWeight: "800" },
  ready: { backgroundColor: "#36322d", borderColor: "#777069" },
  readyText: { color: "#c8c0b5", fontSize: 14, fontWeight: "700" },
  pause: { backgroundColor: "#473820", borderColor: "#d7ac61" },
  pauseText: { color: "#fff1d7", fontSize: 14, fontWeight: "800" },
  exit: { backgroundColor: "#6a332f", borderColor: "#ed9a89" },
  exitText: { color: "#ffe1da", fontSize: 14, fontWeight: "800" },
  disabled: { opacity: 0.6 },
});
