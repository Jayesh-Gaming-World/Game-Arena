import type { ReactNode } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { PanelHeader } from "../PanelHeader";

export function ShopDialog({ onClose, balance, children }: {
  onClose: () => void;
  balance?: ReactNode;
  children: ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const compact = width < 440 || height < 500;
  // Web registers the Escape handler only after the modal animation finishes.
  // A cached inventory can already be interactive before a fade completes.
  return (
    <Modal visible transparent animationType={Platform.OS === "web" ? "none" : "fade"} onRequestClose={onClose}
      onShow={() => {
        if (Platform.OS === "web") document.getElementById("arena-shop-close")?.focus({ preventScroll: true });
      }}>
      <View style={[styles.backdrop, compact && styles.backdropCompact]}>
        <Pressable nativeID="arena-shop-backdrop" accessible={false} aria-hidden
          // null omits tabindex: Pressable ignores the focusable prop and would add a tab stop.
          tabIndex={null as unknown as undefined}
          style={StyleSheet.absoluteFill} onPress={onClose} />
        <View nativeID="arena-shop-dialog" role="dialog" aria-modal aria-label="Arena Shop"
          style={[styles.panel, compact && styles.panelCompact]}>
          <PanelHeader label="Close Arena Shop" nativeID="arena-shop-close" onClose={onClose}>
            <Text style={styles.title}>Arena Shop</Text>
            {balance}
          </PanelHeader>
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, backgroundColor: "rgba(10, 5, 3, 0.76)" },
  backdropCompact: { padding: 10 },
  panel: {
    width: "100%", maxWidth: 840, maxHeight: "96%", minHeight: 0,
    backgroundColor: "#1f130c", borderColor: "rgba(240, 195, 106, 0.75)", borderWidth: 1.5, borderRadius: 20,
    padding: 20, gap: 12, shadowColor: "#000", shadowOpacity: 0.55, shadowRadius: 28, shadowOffset: { width: 0, height: 14 },
  },
  panelCompact: { padding: 12, gap: 8 },
  title: { color: "#ffe2a8", fontSize: 23, fontWeight: "900", letterSpacing: 0.3 },
});
