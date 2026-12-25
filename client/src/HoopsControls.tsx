import { Pressable, StyleSheet, Text, View } from "react-native";
import { nudgeMeter, type MeterInput, type PracticeState } from "./freeThrow";

type Props = {
  practice: PracticeState;
  input: { current: MeterInput };
  children: React.ReactNode;
};

export function HoopsControls({ practice, input, children }: Props) {
  function arrow(side: "left" | "right") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={side === "left" ? "Aim left" : "Aim right"}
        disabled={practice.phase !== "power" && practice.phase !== "accuracy"}
        style={({ pressed }) => [styles.arrow, pressed && styles.pressed]}
        onPressIn={() => {
          input.current[side] = true;
          nudgeMeter(practice, input.current);
        }}
        onPressOut={() => { input.current[side] = false; }}
      >
        <Text selectable={false} style={styles.label}>{side === "left" ? "◀" : "▶"}</Text>
      </Pressable>
    );
  }
  return (
    <View nativeID="hoops-controls" style={styles.row}>
      {arrow("left")}
      <View style={{ flex: 1 }}>{children}</View>
      {arrow("right")}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 8 },
  arrow: { width: 56, minHeight: 56, alignItems: "center", justifyContent: "center",
    backgroundColor: "#33200f", borderRadius: 14, borderWidth: 2, borderColor: "#ffd18a" },
  pressed: { backgroundColor: "#815025" },
  label: { color: "#ffe2a8", fontSize: 22 },
});
