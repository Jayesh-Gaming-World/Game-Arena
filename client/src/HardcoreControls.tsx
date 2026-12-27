import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { HARDCORE_BADGE, HARDCORE_LABEL } from "./hardcore";

// Web only: the handle slides instead of jumping.
const slide = (Platform.OS === "web" ? { transitionProperty: "transform", transitionDuration: "180ms", transitionTimingFunction: "cubic-bezier(.34,1.5,.64,1)" } : {}) as ViewStyle;

/** The Classic / Hardcore lever under the Start button of life-based games (Solo only). */
export function HardcoreToggle({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  // react-native-web only presses buttons with Space, so a switch has to handle it itself.
  const keys = (Platform.OS === "web" ? {
    onKeyDown: (event: { key: string; repeat: boolean; preventDefault: () => void }) => {
      if (event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat) onChange(!value);
    },
  } : {}) as object;
  return (
    <View {...keys} style={styles.holder}>
      <Pressable
        nativeID="hardcore-toggle"
        accessibilityRole="switch"
        accessibilityLabel={HARDCORE_LABEL}
        accessibilityState={{ checked: value }}
        aria-checked={value}
        onPress={(event) => {
          onChange(!value);
          // After a click or tap, drop focus so Space still starts the run. Keyboard users keep it.
          const clicks = (event?.nativeEvent as { detail?: number } | undefined)?.detail ?? 0;
          if (Platform.OS === "web" && clicks > 0) (document.activeElement as HTMLElement | null)?.blur();
        }}
        style={({ pressed }) => [styles.plate, value && styles.plateArmed, pressed && styles.pressed]}
      >
        <View style={styles.row}>
          <Text style={[styles.side, styles.left, !value && styles.classicOn]} selectable={false}>CLASSIC</Text>
          <View style={[styles.slot, value && styles.slotArmed]}>
            <View style={[styles.handle, slide, value && styles.handleArmed]}>
              <View style={[styles.ridge, value && styles.ridgeArmed]} />
              <View style={[styles.ridge, value && styles.ridgeArmed]} />
              <View style={[styles.ridge, value && styles.ridgeArmed]} />
            </View>
          </View>
          <Text style={[styles.side, value && styles.hardcoreOn]} selectable={false}>HARDCORE</Text>
        </View>
        <Text style={[styles.note, value && styles.noteArmed]} selectable={false}>1 Life · 2× Score</Text>
      </Pressable>
    </View>
  );
}

/** Marks a Hardcore run on its HUD and result. It never takes input. */
export function HardcoreBadge({ id, detail }: { id: string; detail?: string }) {
  return (
    <View nativeID={id} pointerEvents="none" style={styles.badge}>
      <Text style={styles.badgeText} numberOfLines={1}>{detail ? `${HARDCORE_BADGE} · ${detail}` : HARDCORE_BADGE}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  holder: { alignSelf: "center", maxWidth: "100%" },
  plate: {
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    minHeight: 52,
    maxWidth: "100%",
    paddingVertical: 5,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: "rgba(190, 200, 225, 0.35)",
    backgroundColor: "rgba(16, 14, 24, 0.86)",
    boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -3px 0 rgba(0, 0, 0, 0.45), 0 6px 16px rgba(0, 0, 0, 0.4)",
  },
  plateArmed: {
    borderColor: "#ff7a2f",
    backgroundColor: "rgba(52, 8, 8, 0.92)",
    boxShadow: "inset 0 1px 0 rgba(255, 210, 160, 0.3), inset 0 -3px 0 rgba(0, 0, 0, 0.45), 0 0 20px rgba(255, 60, 30, 0.6)",
  },
  pressed: { transform: [{ translateY: 1 }] },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  side: { minWidth: 74, color: "#8d8798", fontSize: 12, fontWeight: "900", letterSpacing: 1.2 },
  left: { textAlign: "right" },
  classicOn: { color: "#eef2ff" },
  hardcoreOn: { color: "#ffb347", textShadowColor: "rgba(255, 80, 30, 0.9)", textShadowRadius: 10, textShadowOffset: { width: 0, height: 0 } },
  slot: {
    width: 68,
    height: 28,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#05040a",
    backgroundColor: "#2a2735",
    justifyContent: "center",
    boxShadow: "inset 0 3px 6px rgba(0, 0, 0, 0.75), 0 1px 0 rgba(255, 255, 255, 0.12)",
  },
  slotArmed: { backgroundColor: "#a3180f", boxShadow: "inset 0 3px 6px rgba(0, 0, 0, 0.6), 0 0 14px rgba(255, 80, 30, 0.9)" },
  handle: {
    width: 32,
    height: 34,
    marginLeft: 1,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#6d7088",
    backgroundColor: "#c9ccda",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    boxShadow: "inset 0 2px 0 rgba(255, 255, 255, 0.9), inset 0 -4px 0 rgba(60, 62, 90, 0.55), 0 4px 8px rgba(0, 0, 0, 0.6)",
  },
  handleArmed: {
    transform: [{ translateX: 32 }],
    borderColor: "#8a3200",
    backgroundColor: "#ffae2b",
    boxShadow: "inset 0 2px 0 rgba(255, 244, 200, 0.95), inset 0 -4px 0 rgba(170, 50, 0, 0.7), 0 4px 8px rgba(0, 0, 0, 0.6)",
  },
  ridge: { width: 2, height: 16, borderRadius: 1, backgroundColor: "rgba(60, 62, 90, 0.6)" },
  ridgeArmed: { backgroundColor: "rgba(120, 40, 0, 0.7)" },
  note: { color: "#b9b2c4", fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  noteArmed: { color: "#ffd9a0" },
  badge: {
    alignSelf: "flex-start",
    paddingVertical: 3,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#ffd27a",
    backgroundColor: "#a82c0a",
    boxShadow: "0 0 12px rgba(255, 90, 30, 0.7)",
  },
  badgeText: { color: "#fff6dc", fontSize: 11, fontWeight: "900", letterSpacing: 1, fontVariant: ["tabular-nums"] },
});
