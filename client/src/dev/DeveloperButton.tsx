import { Pressable, StyleSheet, Text } from "react-native";
import Svg, { Path } from "react-native-svg";

export function TerminalIcon({ size = 16, color = "#ffd98a" }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M4.5 6.5 10 12l-5.5 5.5M12.5 18h7" stroke={color} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

// Sits beside "Send arena feedback" in the lobby footer. Styled further in arenaTiles.css (#arena-developer).
export function DeveloperButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable nativeID="arena-developer" accessibilityRole="button" style={styles.button} onPress={onPress}>
      <TerminalIcon />
      <Text style={styles.label}>Developer</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 36, flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 6,
    paddingHorizontal: 12, backgroundColor: "#33200f", borderColor: "rgba(240, 195, 106, 0.7)",
    borderWidth: 1.5, borderRadius: 10,
  },
  label: { color: "#fff1d6", fontSize: 13, fontWeight: "800" },
});
