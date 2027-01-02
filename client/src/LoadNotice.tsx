import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

/** Says that something is still loading, or that it could not load and can be retried. */
export function LoadNotice({ what, failed, onRetry }: { what: string; failed: boolean; onRetry: () => Promise<unknown> }) {
  const [retrying, setRetrying] = useState(false);
  if (!failed) return <Text style={styles.copy}>Loading {what}…</Text>;
  return (
    <View style={styles.box}>
      <Text accessibilityRole="alert" style={styles.copy}>
        Could not load {what}. Check your connection and try again.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: retrying, busy: retrying }}
        disabled={retrying}
        style={[styles.button, retrying && { opacity: 0.55 }]}
        onPress={() => {
          setRetrying(true);
          void onRetry().finally(() => setRetrying(false));
        }}
      >
        <Text style={styles.label}>{retrying ? "Trying again…" : "Retry"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8 },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  // Arena dialogs paint every button dark (arenaTiles.css), so the label must be light.
  button: {
    minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 20,
    backgroundColor: "#33200f", borderColor: "rgba(240, 195, 106, 0.7)", borderWidth: 1.5, borderRadius: 999,
  },
  label: { color: "#fff1d6", fontWeight: "800", letterSpacing: 0.2 },
});
