import type { ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

export function AccountInfoRow({ label, value, id, action }: { label: string; value: string; id: string; action?: ReactNode }) {
  return (
    <View style={[styles.accountInfoRow, !!action && styles.center]}>
      <Text style={styles.accountInfoLabel}>{label}</Text>
      <View style={[styles.accountInfoValueGroup, !!action && styles.actions]}>
        <Text nativeID={id} style={[styles.accountInfoValue, Platform.OS === "web" && styles.accountInfoWrap]}>{value}</Text>
        {action}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8 },
  accountInfoRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  accountInfoLabel: { color: "#cbb8a4", fontSize: 12, flexShrink: 1, maxWidth: "45%" },
  accountInfoValueGroup: { flex: 1, minWidth: 0, alignItems: "flex-end", gap: 4 },
  accountInfoValue: { color: "#f6efe6", fontSize: 13, fontWeight: "700", textAlign: "right", maxWidth: "100%" },
  accountInfoWrap: { overflowWrap: "anywhere" } as object,
});
