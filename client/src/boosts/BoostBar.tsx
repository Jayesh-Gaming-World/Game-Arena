import { useEffect } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { GAME_BOOSTS, boostIds, boostStatus, isShortOfAc, type BoostId } from "./catalog";
import type { Boosts } from "./useBoosts";
import { useGameSessionVisible } from "../gameSessionContext";

/** `locked` says why this run can never use the boost; it cannot be bought then. */
export type BoostControl = { ready: boolean; active?: number; locked?: string; apply: () => void };

const ICONS: Record<BoostId, string> = {
  retry_shot: "M5 12a7 7 0 1 0 2.2-5.1M5 4v4h4",
  extra_life: "M12 20S4 15 4 9.5C4 6.9 6 5 8.3 5c1.7 0 3 .9 3.7 2.2C12.7 5.9 14 5 15.7 5 18 5 20 6.9 20 9.5 20 15 12 20 12 20Z",
  aim_zoom: "M12 3v4M12 17v4M3 12h4M17 12h4",
  power_boost: "M13 3 5 13.5h6L10 21l8-10.5h-6Z",
};

function Icon({ boost, color }: { boost: BoostId; color: string }) {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24">
      <Path d={ICONS[boost]} stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      {boost === "aim_zoom" ? <Circle cx={12} cy={12} r={5} stroke={color} strokeWidth={2.2} fill="none" /> : null}
    </Svg>
  );
}

/** The compact Solo boost row. Games render it only while a Solo run is in progress. */
export function BoostBar({ boosts, controls, blocked = false }: {
  boosts: Boosts; controls: Partial<Record<BoostId, BoostControl>>; blocked?: boolean;
}) {
  const visible = useGameSessionVisible();
  const { game, runId, balance, prices, loadPrices } = boosts;
  const shown = visible && balance !== null;
  // One fetch on reveal, including a restart that keeps the same bar mounted.
  useEffect(() => { if (shown) void loadPrices(); }, [shown, runId, loadPrices]);
  if (!visible || balance === null) return null;
  return (
    <View nativeID="arena-boosts" role="group" aria-label="Arena Boosts" style={styles.bar}>
      <View style={styles.header}>
        <Text style={styles.title}>BOOSTS</Text>
        <Text nativeID="arena-boosts-balance" style={styles.balance}>{balance} AC</Text>
      </View>
      {boostIds(game).map(id => {
        const control = controls[id];
        if (!control) return null;
        const { name, hint } = GAME_BOOSTS[game][id]!;
        const status = control.locked ? { disabled: true, note: control.locked } : boostStatus({
          boost: id, balance, used: boosts.used[id] ?? 0, ready: control.ready,
          active: control.active, pending: boosts.pending === id, blocked: blocked || !!boosts.pending, price: prices[id],
        });
        const active = !!control.active;
        // A boost the wallet cannot pay for still looks off, but takes the tap so the demand is counted.
        const short = isShortOfAc({
          boost: id, balance, used: boosts.used[id] ?? 0, active: control.active, pending: boosts.pending === id,
          locked: !!control.locked, price: prices[id],
        });
        const color = active ? "#1f1202" : "#ffd778";
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={`${name}, ${prices[id]} AC, ${status.note}`}
            accessibilityHint={hint}
            disabled={status.disabled && !short}
            onPress={() => {
              // Drop focus so Space and Enter keep playing instead of buying again.
              if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
              if (short) boosts.lowAcTap(id);
              else void boosts.buy(id, control.apply);
            }}
            {...({ title: hint, dataSet: { boost: id } } as object)}
            style={({ pressed }) => [styles.chip, pressed && styles.pressed, status.disabled && !active && styles.off, active && styles.active]}
          >
            <Icon boost={id} color={color} />
            <View style={styles.text}>
              <Text style={[styles.name, active && styles.dark]}>{name}</Text>
              <Text style={[styles.note, active && styles.dark]}>{status.note}</Text>
            </View>
            <Text style={[styles.cost, active && styles.dark]}>{prices[id]} AC</Text>
          </Pressable>
        );
      })}
      {boosts.message ? <Text accessibilityLiveRegion="polite" style={styles.message}>{boosts.message}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "stretch",
    justifyContent: "center",
    gap: 6,
    padding: 6,
    borderRadius: 16,
    backgroundColor: "rgba(14, 16, 34, 0.88)",
    borderWidth: 1,
    borderColor: "rgba(255, 207, 107, 0.45)",
  },
  header: { justifyContent: "center", alignItems: "center", paddingHorizontal: 2, minWidth: 52 },
  title: { color: "#ffd778", fontSize: 10, fontWeight: "900", letterSpacing: 2 },
  balance: { color: "#fff6df", fontSize: 13, fontWeight: "900" },
  chip: {
    flexGrow: 1,
    flexBasis: 130,
    maxWidth: 240,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: "#242848",
    borderWidth: 1,
    borderColor: "rgba(255, 215, 130, 0.6)",
    boxShadow: "inset 0 1px 0 rgba(255, 230, 180, 0.2), 0 3px 8px rgba(0, 0, 0, 0.35)",
  },
  pressed: { transform: [{ translateY: 1 }] },
  off: { opacity: 0.55 },
  active: { backgroundColor: "#ffd166", borderColor: "#fff0bd", boxShadow: "0 0 14px rgba(255, 209, 102, 0.75)" },
  text: { flex: 1, minWidth: 0 },
  name: { color: "#fff6df", fontSize: 11, fontWeight: "900" },
  note: { color: "#c9cdec", fontSize: 10, fontWeight: "700" },
  cost: { color: "#ffd778", fontSize: 11, fontWeight: "900" },
  dark: { color: "#1f1202" },
  message: { width: "100%", color: "#ffd2c4", fontSize: 12, textAlign: "center" },
});
