import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Svg, { Line } from "react-native-svg";

export function CloseIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Line x1={6} y1={6} x2={18} y2={18} stroke="#f6efe6" strokeWidth={2.2} strokeLinecap="round" />
      <Line x1={18} y1={6} x2={6} y2={18} stroke="#f6efe6" strokeWidth={2.2} strokeLinecap="round" />
    </Svg>
  );
}

// Keep this behind the card, never around it. Inside taps and scrolling must not dismiss.
export function PanelBackdrop({ onClose }: { onClose: () => void }) {
  return (
    // null omits tabindex, so Tab never lands on this pointer-only layer. focusable={false} would still let the dialog focus it on open.
    <Pressable accessible={false} tabIndex={null as unknown as undefined} style={StyleSheet.absoluteFill} onPress={onClose} />
  );
}

type CloseProps = { label: string; onClose: () => void; nativeID?: string };

export function PanelClose({ label, onClose, nativeID }: CloseProps) {
  return (
    <Pressable
      nativeID={nativeID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onClose}
      style={({ pressed }) => [styles.close, pressed && styles.pressed]}
    >
      <CloseIcon size={24} />
    </Pressable>
  );
}

export function PanelHeader({ children, ...close }: CloseProps & { children: ReactNode }) {
  return (
    <View style={styles.header}>
      <View style={styles.title}>{children}</View>
      <PanelClose {...close} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", gap: 8 },
  title: { flex: 1, minWidth: 0 },
  close: {
    width: 44, height: 44, alignItems: "center", justifyContent: "center",
    borderRadius: 12, borderWidth: 1, borderColor: "rgba(240, 195, 106, 0.55)",
    backgroundColor: "#33200f",
  },
  pressed: { opacity: 0.7 },
});
