import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { apiRequest, isApiError } from "../api";
import { ArenaCurrencyAmount } from "../ArenaCoin";
import { carAction, readGarage, type Car, type CarId, type GarageState } from "../garage/catalog";
import { PanelHeader } from "../PanelHeader";

const GARAGE = "/api/wallet/turbo/garage";

type Props = {
  apiBase: string;
  headers: Record<string, string>;
  /** Non-secret identity; cookie-authenticated users may have no auth header. */
  ownerKey: string;
  balance: number | null;
  onBalance: (balance: number) => void;
  onClose: () => void;
  purchasesEnabled?: boolean;
};

type Tab = "shop" | "inventory";
type Confirmation = { id: CarId; cost: number };

/**
 * One arena entry point for permanent items. Reuse the Turbo Rush garage's
 * authoritative catalog, prices, ownership and transactions rather than
 * creating a second wallet or inventory. Run-specific boosts are not items.
 */
export function ArenaShop(props: Props) {
  // Changing wallet (including changing from an account to a guest) or API
  // base synchronously replaces the entire shop, including pending confirms.
  const ownerKey = JSON.stringify([props.apiBase, props.ownerKey, Object.entries(props.headers).sort(([a], [b]) => a.localeCompare(b))]);
  return <ShopModal key={ownerKey} {...props} />;
}

function ShopModal({ apiBase, headers, balance, onBalance, onClose, purchasesEnabled = true }: Props) {
  const [tab, setTab] = useState<Tab>("shop");
  const [state, setState] = useState<GarageState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<CarId | null>(null);
  const [asked, setAsked] = useState<Confirmation | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const working = useRef(false);
  const latest = useRef(0);
  const mounted = useRef(false);
  const headersRef = useRef(headers);
  headersRef.current = headers;
  const balanceRef = useRef(onBalance);
  balanceRef.current = onBalance;
  const { width, height } = useWindowDimensions();
  const columns = width >= 730;

  // Invalidate any outstanding requests on removal; an old wallet must never
  // publish its balance, errors or owned items into a newly opened shop.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++latest.current;
    };
  }, []);

  const load = useCallback(async (keepMessage = false) => {
    setAsked(null);
    setLoading(true);
    if (!keepMessage) {
      setError("");
      setNotice("");
    }
    const request = ++latest.current;
    const current = () => mounted.current && request === latest.current;
    try {
      const response = readGarage(await apiRequest<unknown>(apiBase, GARAGE, {
        headers: headersRef.current, cache: "no-store",
      }));
      if (!response) throw new Error("Invalid inventory response");
      if (!current()) return;
      setState(response);
      balanceRef.current(response.balance);
    } catch {
      if (!current()) return;
      // Never let a failed load expose actionable cached prices or ownership.
      setState(null);
      setError("Couldn't load your inventory. Check your connection and retry.");
    } finally {
      if (current()) setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!purchasesEnabled) setAsked(null);
  }, [purchasesEnabled]);

  const change = async (car: Car, buying: boolean) => {
    if (working.current || loading || !state || (buying && !purchasesEnabled)) return;
    // Guard a stale button callback, including a price changed during confirmation.
    const liveCar = state.cars.find(item => item.id === car.id);
    if (!liveCar || liveCar.cost !== car.cost ||
      (buying && (state.owned.includes(car.id) || state.balance < car.cost)) ||
      (!buying && (!state.owned.includes(car.id) || state.equipped === car.id))) return;
    working.current = true;
    setBusy(car.id);
    setAsked(null);
    setError("");
    setNotice("");
    const request = ++latest.current;
    const current = () => mounted.current && request === latest.current;
    try {
      const response = readGarage(await apiRequest<unknown>(apiBase, GARAGE + (buying ? "/buy" : "/drive"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headersRef.current },
        body: JSON.stringify(buying ? { car: car.id, shown_cost: car.cost } : { car: car.id }),
      }));
      if (!response) throw new Error("Invalid inventory response");
      if (!current()) return;
      setState(response);
      balanceRef.current(response.balance);
      setNotice(buying ? `${car.name} added to your inventory and selected to drive.` : `${car.name} selected to drive.`);
    } catch (problem) {
      if (!current()) return;
      const refused = isApiError(problem) && problem.status >= 400 && problem.status < 500;
      setError(refused && problem.detail ? problem.detail : "Couldn't confirm that change. Refreshing your inventory; you won't be charged twice for the same car.");
      // A 409, 402 or lost POST response invalidates the local quote. Always read
      // back before enabling another mutation. The existing API is idempotent.
      await load(true);
    } finally {
      if (mounted.current) {
        working.current = false;
        setBusy(null);
      }
    }
  };

  const close = () => {
    // Do not start a race with a still-unresolved equipment change.
    if (!working.current) onClose();
  };

  const selectTab = (next: Tab) => {
    setAsked(null);
    setTab(next);
  };
  const cars = state?.cars.filter(car => tab === "shop" || state.owned.includes(car.id)) ?? [];
  const shownBalance = state?.balance ?? balance;

  // Web registers the Escape handler only after the modal animation finishes.
  // A cached inventory can already be interactive before a fade completes.
  return (
    <Modal visible transparent animationType={Platform.OS === "web" ? "none" : "fade"} onRequestClose={close}
      onShow={() => {
        if (Platform.OS === "web") document.getElementById("arena-shop-close")?.focus({ preventScroll: true });
      }}>
      <View style={[styles.backdrop, (width < 440 || height < 500) && styles.backdropCompact]}>
        <Pressable nativeID="arena-shop-backdrop" accessible={false} aria-hidden
          // null omits tabindex: Pressable ignores the focusable prop and would add a tab stop.
          tabIndex={null as unknown as undefined}
          style={StyleSheet.absoluteFill} onPress={close} />
        <View nativeID="arena-shop-dialog" role="dialog" aria-modal aria-label="Arena Shop"
          style={[styles.panel, (width < 440 || height < 500) && styles.panelCompact]}>
          <PanelHeader label="Close Arena Shop" nativeID="arena-shop-close" onClose={close}>
            <Text style={styles.title}>Arena Shop</Text>
            <View nativeID="arena-shop-balance" style={styles.balance}>
              <Text style={styles.meta}>Your balance</Text>
              <ArenaCurrencyAmount amount={shownBalance ?? "—"} size={20} />
            </View>
          </PanelHeader>

          <View style={styles.tabs}>
            {(["shop", "inventory"] as const).map(next => (
              <Pressable key={next} nativeID={`arena-shop-tab-${next}`} accessibilityRole="tab"
                accessibilityLabel={next === "shop" ? "Shop" : "Inventory"}
                accessibilityState={{ selected: tab === next }}
                onPress={() => selectTab(next)}
                style={({ pressed }) => [styles.tab, tab === next && styles.tabSelected, pressed && styles.pressed]}>
                <Text style={[styles.tabLabel, tab === next && styles.tabLabelSelected]}>
                  {next === "shop" ? "Shop" : "Inventory"}
                </Text>
              </Pressable>
            ))}
          </View>

          <ScrollView nativeID="arena-shop-scroll" keyboardShouldPersistTaps="handled"
            style={styles.scroll} contentContainerStyle={styles.content}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Turbo Rush · Cars</Text>
              {state && <Text style={styles.meta}>{state.owned.length} owned of {state.cars.length}</Text>}
            </View>
            <Text style={styles.copy}>
              {tab === "shop" ? "Unlock permanent cars with AC. Buying also selects the car for your next race." : "Your owned cars are kept in the same Garage you use in Turbo Rush. Choose one to drive."}
            </Text>
            {!purchasesEnabled && tab === "shop" && <Text style={styles.copy}>New Turbo Rush purchases are currently unavailable. You can still view your owned cars.</Text>}

            {loading && <Text nativeID="arena-shop-loading" aria-live="polite" style={styles.copy}>Loading your inventory…</Text>}
            {!!error && (
              <View nativeID="arena-shop-error" style={styles.errorBox}>
                <Text aria-live="polite" style={styles.error}>{error}</Text>
                <Pressable nativeID="arena-shop-retry" accessibilityRole="button" disabled={loading || busy !== null}
                  accessibilityState={{ disabled: loading || busy !== null }}
                  onPress={() => void load()} style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
                  <Text style={styles.cancelLabel}>Retry</Text>
                </Pressable>
              </View>
            )}
            {!!notice && <Text nativeID="arena-shop-notice" aria-live="polite" style={styles.notice}>{notice}</Text>}

            <View style={[styles.items, columns && styles.itemsWide]}>
              {state && cars.map(car => {
                const owned = state.owned.includes(car.id);
                const confirmed = asked?.id === car.id && asked.cost === car.cost && purchasesEnabled;
                const action = carAction(state, state.balance, car, confirmed, busy);
                const unavailable = !owned && !purchasesEnabled;
                const disabled = loading || action.disabled || unavailable;
                const label = unavailable ? "Unavailable" : action.label;
                return (
                  <View key={car.id} nativeID={`arena-shop-item-${car.id}`}
                    style={[styles.item, columns && styles.itemWide, state.equipped === car.id && styles.itemSelected]}>
                    <View style={styles.itemTop}>
                      <View style={[styles.swatch, { backgroundColor: car.swatch }]} />
                      <View style={styles.itemText}>
                        <Text style={styles.itemName}>{car.name}</Text>
                        <Text style={styles.itemBonus}>×{car.multiplier} Solo score</Text>
                      </View>
                      <View style={styles.itemStatus}>
                        {owned ? <Text style={styles.owned}>Owned</Text> : <ArenaCurrencyAmount amount={car.cost} size={16} textStyle={styles.price} />}
                      </View>
                    </View>
                    <Pressable nativeID={`arena-shop-action-${car.id}`} accessibilityRole="button"
                      accessibilityLabel={`${car.name}: ${label}`} accessibilityState={{ disabled }}
                      disabled={disabled} style={({ pressed }) => [
                        styles.action, owned && styles.actionOwned, confirmed && styles.confirm,
                        disabled && styles.actionDisabled, pressed && styles.pressed,
                      ]}
                      onPress={() => {
                        if (working.current || loading) return;
                        if (owned) void change(car, false);
                        else if (confirmed) void change(car, true);
                        else if (purchasesEnabled) setAsked({ id: car.id, cost: car.cost });
                      }}>
                      <Text style={[styles.actionLabel, owned && styles.actionOwnedLabel, disabled && styles.actionDisabledLabel]}>{label}</Text>
                    </Pressable>
                    {confirmed && !disabled && (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Cancel purchase of ${car.name}`}
                        onPress={() => setAsked(null)} style={styles.cancel}>
                        <Text style={styles.cancelLabel}>Cancel</Text>
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
            {!loading && state && cars.length === 0 && <Text style={styles.copy}>{tab === "inventory" ? "No owned items yet." : "No items are available."}</Text>}
            <Text style={styles.footnote}>Score bonuses count in Solo. In online races every car scores the same. Run-specific boosts are purchased during play, not stored in inventory.</Text>
          </ScrollView>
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
  balance: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  meta: { color: "#cbb8a4", fontSize: 13, fontWeight: "600" },
  tabs: { flexDirection: "row", gap: 6, padding: 4, borderRadius: 14, borderWidth: 1, borderColor: "rgba(240, 195, 106, 0.35)", backgroundColor: "#140d08" },
  tab: { flex: 1, minHeight: 44, borderRadius: 10, justifyContent: "center", alignItems: "center", borderWidth: 1, borderColor: "transparent" },
  tabSelected: { borderColor: "#ffd98a", backgroundColor: "#5a3416" },
  tabLabel: { color: "#cbb8a4", fontWeight: "800", fontSize: 15 },
  tabLabelSelected: { color: "#fff1d6" },
  scroll: { flexShrink: 1, minHeight: 0 },
  content: { gap: 10, paddingBottom: 4 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 4 },
  sectionTitle: { color: "#f0c36a", fontSize: 16, fontWeight: "800" },
  copy: { color: "#cbb8a4", lineHeight: 20, fontSize: 14 },
  items: { gap: 8 },
  itemsWide: { flexDirection: "row", flexWrap: "wrap" },
  item: { minWidth: 0, gap: 10, padding: 12, borderRadius: 14, backgroundColor: "#2b1a10", borderWidth: 1, borderColor: "rgba(240, 195, 106, 0.35)" },
  itemWide: { flexBasis: "48%", flexGrow: 1 },
  itemSelected: { borderColor: "#f0c36a", backgroundColor: "#392411" },
  itemTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  swatch: { width: 32, height: 32, borderRadius: 9, borderWidth: 1.5, borderColor: "rgba(255,255,255,0.65)" },
  itemText: { flex: 1, minWidth: 0 },
  itemName: { color: "#fff1d6", fontSize: 16, fontWeight: "800" },
  itemBonus: { color: "#cbb8a4", fontSize: 12, fontWeight: "700" },
  itemStatus: { flexShrink: 1, alignItems: "flex-end" },
  owned: { color: "#ffd98a", fontSize: 12, fontWeight: "800" },
  price: { fontSize: 13 },
  action: { minHeight: 44, borderRadius: 12, backgroundColor: "#e8772e", borderColor: "#ffd18a", borderWidth: 1.5, paddingHorizontal: 8, paddingVertical: 6, alignItems: "center", justifyContent: "center" },
  actionOwned: { backgroundColor: "#33200f", borderColor: "rgba(240, 195, 106, 0.7)" },
  confirm: { backgroundColor: "#f0c36a", borderColor: "#fff1d6" },
  actionDisabled: { backgroundColor: "#39281c", borderColor: "rgba(240,195,106,0.25)" },
  actionLabel: { fontSize: 14, color: "#1b0f06", fontWeight: "900", textAlign: "center" },
  actionOwnedLabel: { color: "#fff1d6" },
  actionDisabledLabel: { color: "#cbb8a4" },
  cancel: { minHeight: 44, paddingHorizontal: 10, alignItems: "center", justifyContent: "center", borderRadius: 10, borderColor: "rgba(240,195,106,0.4)", borderWidth: 1 },
  cancelLabel: { fontSize: 14, color: "#fff1d6", fontWeight: "800" },
  pressed: { opacity: 0.75 },
  errorBox: { padding: 10, borderRadius: 12, borderColor: "#f0a8a0", borderWidth: 1, gap: 8 },
  error: { color: "#f0a8a0", lineHeight: 19, fontWeight: "700" },
  notice: { color: "#ffd98a", lineHeight: 19, fontWeight: "700" },
  footnote: { color: "#cbb8a4", fontSize: 12, lineHeight: 18 },
});
