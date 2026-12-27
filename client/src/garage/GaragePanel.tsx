import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { carAction, type CarId } from "./catalog";
import type { Garage } from "./useGarage";

/** Buy and choose cars before a race. Covers the stage, so it only opens while nothing is running. */
export function GaragePanel({ garage, wide, blocked, onClose }: { garage: Garage; wide: boolean; blocked: boolean; onClose: () => void }) {
  const [asked, setAsked] = useState<CarId | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const closeButton = useRef<ComponentRef<typeof Pressable>>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    (closeButton.current as unknown as HTMLElement | null)?.focus({ preventScroll: true });
    // On keyup, like the app's other dialogs, so the same press does not also leave the maximized view.
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !blockedRef.current) close.current();
    };
    window.addEventListener("keyup", escape);
    return () => window.removeEventListener("keyup", escape);
  }, []);

  return (
    <View style={styles.cover}>
      <Pressable accessible={false} tabIndex={-1} aria-hidden style={StyleSheet.absoluteFill} onPress={onClose} />
      <View nativeID="turbo-garage" role="dialog" aria-modal aria-label="Garage" style={styles.panel}>
        <View style={styles.header}>
          <Text style={styles.title}>GARAGE</Text>
          <Text nativeID="turbo-garage-balance" style={styles.balance}>{garage.balance} AC</Text>
          <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel="Close garage" style={({ pressed }) => [styles.close, pressed && styles.pressed]} onPress={onClose}>
            <Text style={styles.closeLabel}>✕</Text>
          </Pressable>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={[styles.list, wide && styles.listWide]}>
          {garage.state.cars.map((car) => {
            const owned = garage.state.owned.includes(car.id);
            const driving = garage.state.equipped === car.id;
            const { label, disabled } = carAction(garage.state, garage.balance, car, asked === car.id, garage.busy);
            return (
              <View key={car.id} nativeID={"turbo-car-" + car.id} style={[styles.car, wide && styles.carWide, driving && styles.carDriving]}>
                <View style={[styles.swatch, { backgroundColor: car.swatch }]} />
                <View style={styles.words}>
                  <Text style={styles.name} numberOfLines={2}>{car.name}</Text>
                  <Text style={styles.bonus}>x{car.multiplier} score</Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${car.name}: ${label}`}
                  accessibilityState={{ disabled }}
                  disabled={disabled || blocked}
                  style={({ pressed }) => [styles.action, owned && styles.actionOwned, disabled && styles.actionOff, pressed && styles.pressed]}
                  onPress={() => {
                    if (owned) void garage.drive(car);
                    else if (asked === car.id) {
                      setAsked(null);
                      void garage.buy(car);
                    } else setAsked(car.id);
                  }}
                >
                  <Text style={[styles.actionLabel, disabled && styles.actionLabelOff]} numberOfLines={2}>{label}</Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
        <Text aria-live="polite" style={[styles.note, !!garage.message && styles.problem]}>
          {garage.message || "Score bonuses count in Solo. In online races every car scores the same."}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 8, backgroundColor: "rgba(24, 6, 22, 0.7)", zIndex: 6 },
  panel: { width: "100%", maxWidth: 640, maxHeight: "100%", gap: 8, padding: 12, borderRadius: 16, backgroundColor: "rgba(28, 8, 32, 0.96)", borderWidth: 1, borderColor: "rgba(255, 180, 120, 0.7)" },
  header: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { flex: 1, color: "#ffffff", fontSize: 20, fontWeight: "900", fontStyle: "italic", letterSpacing: 3 },
  balance: { color: "#ffe2a8", fontSize: 16, fontWeight: "900" },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "rgba(255, 200, 140, 0.7)" },
  closeLabel: { color: "#ffffff", fontSize: 18, fontWeight: "900" },
  scroll: { flexShrink: 1, flexGrow: 0 },
  list: { gap: 8 },
  listWide: { flexDirection: "row", flexWrap: "wrap" },
  car: { flexDirection: "row", alignItems: "center", gap: 10, padding: 8, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255, 190, 120, 0.35)", backgroundColor: "rgba(60, 20, 56, 0.6)" },
  carWide: { flexGrow: 1, flexBasis: "46%" },
  carDriving: { borderColor: "#ffb347", backgroundColor: "rgba(120, 50, 40, 0.6)" },
  swatch: { width: 30, height: 30, borderRadius: 8, borderWidth: 2, borderColor: "rgba(255, 255, 255, 0.75)" },
  words: { flex: 1, minWidth: 0 },
  name: { color: "#ffffff", fontSize: 15, fontWeight: "900" },
  bonus: { color: "#ffe45c", fontSize: 13, fontWeight: "800" },
  action: { minHeight: 44, width: 96, paddingHorizontal: 6, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "#c93f1c", borderWidth: 1, borderColor: "#ffd0a0" },
  actionOwned: { backgroundColor: "#3b2a78", borderColor: "#c9b8ff" },
  actionOff: { backgroundColor: "rgba(255, 255, 255, 0.08)", borderColor: "rgba(255, 255, 255, 0.25)" },
  actionLabel: { color: "#ffffff", fontSize: 13, fontWeight: "900", textAlign: "center" },
  actionLabelOff: { color: "#e7d7c4" },
  pressed: { opacity: 0.75 },
  note: { color: "#ffe9dc", fontSize: 12, textAlign: "center" },
  problem: { color: "#ffb39c", fontWeight: "800" },
});
