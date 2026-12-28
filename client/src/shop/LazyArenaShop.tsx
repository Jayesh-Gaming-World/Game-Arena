import { lazy, Suspense, useState, type ComponentProps, type ComponentType } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import type { ArenaShop } from "./ArenaShop";

type Props = ComponentProps<typeof ArenaShop>;
type DeferredProps = Props & { retry: () => void };

function ShopStatus({ onClose, retry }: { onClose: () => void; retry?: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}
      accessibilityLabel="Shop & Inventory">
      <View style={styles.backdrop}>
        <PanelBackdrop onClose={onClose} />
        <View style={styles.panel}>
          <PanelHeader label="Close Arena Shop" onClose={onClose}>
            <Text style={styles.title}>Shop &amp; Inventory</Text>
          </PanelHeader>
          <Text accessibilityLiveRegion="polite" accessibilityRole={retry ? "alert" : undefined} style={styles.message}>
            {retry ? "Shop could not load. Check your connection and try again." : "Loading shop…"}
          </Text>
          {retry && <Pressable accessibilityRole="button" onPress={retry} style={styles.button}>
            <Text style={styles.buttonText}>Retry</Text>
          </Pressable>}
        </View>
      </View>
    </Modal>
  );
}

// Each open or explicit retry gets a fresh lazy wrapper. Metro shares successful
// imports; a rejected import must not permanently cache an unavailable shop.
function createScreen() {
  return lazy<ComponentType<DeferredProps>>(() => import("./ArenaShop")
    .then(module => ({ default: module.ArenaShop }))
    .catch(() => ({
      default: ({ onClose, retry }: DeferredProps) => <ShopStatus onClose={onClose} retry={retry} />,
    })));
}

export function LazyArenaShop(props: Props) {
  const [Screen, setScreen] = useState(createScreen);
  return (
    <Suspense fallback={<ShopStatus onClose={props.onClose} />}>
      <Screen {...props} retry={() => setScreen(createScreen())} />
    </Suspense>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 16, backgroundColor: "rgba(5,8,15,0.78)" },
  panel: { width: "100%", maxWidth: 480, backgroundColor: "#151c34", borderRadius: 16, borderWidth: 1, borderColor: "#59442d", padding: 18, gap: 16 },
  title: { color: "#ffe1b6", fontSize: 20, fontWeight: "700" },
  message: { color: "#f6efe6", fontSize: 15 },
  button: { alignSelf: "flex-start", backgroundColor: "#ffca74", borderRadius: 10, paddingVertical: 10, paddingHorizontal: 16 },
  buttonText: { color: "#39220d", fontWeight: "700" },
});
