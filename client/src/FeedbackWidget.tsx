import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

type FeedbackKind = "bug" | "feature";

type FeedbackWidgetProps = {
  open: boolean;
  kind: FeedbackKind;
  message: string;
  status: string;
  onOpen: () => void;
  onClose: () => void;
  onKindChange: (kind: FeedbackKind) => void;
  onMessageChange: (message: string) => void;
  onSend: () => void;
};

export function FeedbackToggle({ onOpen }: { onOpen: () => void }) {
  return (
    <Pressable style={styles.toggle} onPress={onOpen} accessibilityRole="button">
      <Text style={styles.toggleLabel}>Feedback</Text>
    </Pressable>
  );
}

export function FeedbackWidget({
  open,
  kind,
  message,
  status,
  onClose,
  onKindChange,
  onMessageChange,
  onSend,
}: FeedbackWidgetProps) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>Send feedback</Text>
          <Text style={styles.copy}>Report a bug or ask for a new feature.</Text>
          <View style={styles.kindRow}>
            <Pressable
              style={[styles.kindButton, kind === "bug" && styles.kindSelected]}
              onPress={() => onKindChange("bug")}
            >
              <Text style={styles.kindLabel}>Bug report</Text>
            </Pressable>
            <Pressable
              style={[styles.kindButton, kind === "feature" && styles.kindSelected]}
              onPress={() => onKindChange("feature")}
            >
              <Text style={styles.kindLabel}>Feature request</Text>
            </Pressable>
          </View>
          <Text style={styles.label}>Message</Text>
          <TextInput
            value={message}
            onChangeText={onMessageChange}
            maxLength={500}
            multiline
            placeholder="What happened, or what should we add?"
            placeholderTextColor="#8d7564"
            style={[styles.input, styles.textarea]}
          />
          <Text style={styles.status}>{status}</Text>
          <View style={styles.actions}>
            <Pressable style={styles.secondaryButton} onPress={onClose}>
              <Text style={styles.secondaryLabel}>Cancel</Text>
            </Pressable>
            <Pressable style={styles.primaryButton} onPress={onSend}>
              <Text style={styles.primaryLabel}>Send</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  toggle: {
    backgroundColor: "#3b261b",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  toggleLabel: { color: "#f6efe6", fontWeight: "700" },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(20, 10, 6, 0.72)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    backgroundColor: "#2a1b13",
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  title: { color: "#f6efe6", fontSize: 22, fontWeight: "700" },
  copy: { color: "#cbb8a4", lineHeight: 20 },
  status: { color: "#cbb8a4" },
  label: { color: "#f6efe6", marginTop: 4 },
  input: {
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f6efe6",
    backgroundColor: "#1a100c",
  },
  textarea: { minHeight: 110, textAlignVertical: "top" },
  primaryButton: {
    backgroundColor: "#e8772e",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    alignItems: "center",
  },
  primaryLabel: { color: "#1b120c", fontWeight: "700" },
  secondaryButton: {
    backgroundColor: "#3b261b",
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  secondaryLabel: { color: "#f6efe6", fontWeight: "700" },
  kindRow: { flexDirection: "row", gap: 8 },
  kindButton: {
    borderColor: "#5a3a28",
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  kindSelected: { backgroundColor: "#3b261b", borderColor: "#e8772e" },
  kindLabel: { color: "#f6efe6", fontWeight: "700" },
  actions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
