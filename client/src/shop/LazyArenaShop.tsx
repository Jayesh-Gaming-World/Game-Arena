import { lazy, Suspense, useState, type ComponentProps, type ComponentType } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { ShopDialog } from "./ShopDialog";
import type { ArenaShop } from "./ArenaShop";

type Props = ComponentProps<typeof ArenaShop>;
type DeferredProps = Props & { retry: () => void };

function ShopStatus({ onClose, retry }: { onClose: () => void; retry?: () => void }) {
  return (
    <ShopDialog onClose={onClose}>
      <Text accessibilityLiveRegion="polite" accessibilityRole={retry ? "alert" : undefined} style={styles.message}>
        {retry ? "Shop could not load. Check your connection and try again." : "Loading shop…"}
      </Text>
      {retry && <Pressable accessibilityRole="button" onPress={retry} style={styles.button}>
        <Text style={styles.buttonText}>Retry</Text>
      </Pressable>}
    </ShopDialog>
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
  message: { color: "#f6efe6", fontSize: 15 },
  button: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", backgroundColor: "#ffca74", borderRadius: 10, paddingVertical: 10, paddingHorizontal: 16 },
  buttonText: { color: "#39220d", fontWeight: "700" },
});
