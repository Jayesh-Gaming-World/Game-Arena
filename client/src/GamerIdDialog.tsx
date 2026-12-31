import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { isApiError } from "./api";
import { checkGamerId, loadGamerIdSuggestions, saveGamerId, type PlayerProfile } from "./auth";
import { changesLabel, gamerIdFormatProblem, limitFromError, GAMER_ID_MAX } from "./gamerId";
import { PanelClose } from "./PanelHeader";

// "retry" is a temporary save failure: the ID already passed its check, so it can be sent again.
type Status = { tone: "idle" | "checking" | "ok" | "bad" | "error" | "retry"; message: string };

const IDLE: Status = { tone: "idle", message: "3–20 letters or numbers. _ and - can go between them." };
const AVAILABLE: Status = { tone: "ok", message: "✓ Available" };
const TAKEN = "Already taken — try another or generate a random one";

/** Picks the first Gamer ID after sign-in, or changes it later from the lobby. */
export function GamerIdDialog({ mode, profile, apiBase, token, onSaved, onClose, onSignOut }: {
  mode: "onboard" | "edit";
  profile: PlayerProfile;
  apiBase: string;
  token: string;
  onSaved: (player: PlayerProfile) => void;
  onClose: () => void;
  onSignOut: () => void;
}) {
  const editing = mode === "edit";
  const current = editing ? profile.display_name : "";
  const { width, height } = useWindowDimensions();
  // Short landscape screens put suggestions beside the input so nothing needs scrolling.
  const wide = height <= 500 && width >= 640;
  const [value, setValue] = useState(current);
  const [status, setStatus] = useState<Status>(IDLE);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [remaining, setRemaining] = useState(profile.gamer_id_changes_remaining ?? 5);
  const [nextAt, setNextAt] = useState(profile.gamer_id_next_change_at ?? null);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  // A newer edit makes any check still in flight stale.
  const revision = useRef(0);
  const card = useRef<ComponentRef<typeof View>>(null);
  const exhausted = editing && remaining <= 0;
  const unchanged = editing && value === current;

  async function refreshSuggestions() {
    try {
      setSuggestions(await loadGamerIdSuggestions(apiBase, token, 4));
    } catch {
      setSuggestions([]);
    }
  }

  useEffect(() => {
    // Start on the dialog itself, so no suggestion looks picked before the player picks one.
    (card.current as { focus?: () => void } | null)?.focus?.();
    if (!exhausted) void refreshSuggestions();
  }, []);

  useEffect(() => {
    const mine = ++revision.current;
    if (!value || unchanged || exhausted) {
      setStatus(unchanged && !exhausted ? { tone: "idle", message: "This is your current Gamer ID." } : IDLE);
      return;
    }
    const problem = gamerIdFormatProblem(value);
    if (problem) {
      setStatus({ tone: "bad", message: problem });
      return;
    }
    // Suggestions come back already checked.
    if (suggestions.includes(value)) {
      setStatus(AVAILABLE);
      return;
    }
    setStatus({ tone: "checking", message: "Checking…" });
    const timer = setTimeout(() => {
      void checkGamerId(apiBase, token, value)
        .then(result => {
          if (mine !== revision.current) return;
          setStatus(result.available ? AVAILABLE
            : { tone: "bad", message: result.valid ? TAKEN : result.reason });
        })
        .catch(() => {
          if (mine === revision.current) setStatus({ tone: "error", message: "Could not check that ID. Edit it to try again." });
        });
    }, 350);
    return () => clearTimeout(timer);
  }, [value]);

  async function generate() {
    setGenerating(true);
    const mine = ++revision.current;
    try {
      const [fresh] = await loadGamerIdSuggestions(apiBase, token, 1);
      if (fresh && mine === revision.current) {
        setValue(fresh);
        setStatus(AVAILABLE);
      }
    } catch {
      setStatus({ tone: "error", message: "Could not generate an ID. Try again." });
    } finally {
      setGenerating(false);
    }
  }

  const canSave = (status.tone === "ok" || status.tone === "retry") && !saving && !exhausted && !unchanged;

  async function save() {
    if (!canSave) return;
    setSaving(true);
    try {
      onSaved(await saveGamerId(apiBase, token, value));
    } catch (error) {
      const limit = isApiError(error) && error.status === 429 ? limitFromError(error.message) : null;
      if (limit) {
        setRemaining(limit.remaining);
        setNextAt(limit.nextAt);
        setStatus(IDLE);
      } else if (isApiError(error) && error.status === 409) {
        setStatus({ tone: "bad", message: TAKEN });
        await refreshSuggestions();
      } else if (isApiError(error) && error.status === 422) {
        setStatus({ tone: "bad", message: error.detail });
      } else {
        setStatus({ tone: "retry", message: "Could not save. Try again." });
      }
    } finally {
      setSaving(false);
    }
  }

  const locked = exhausted || saving;
  const title = editing ? "Edit Gamer ID" : "Choose your Gamer ID";

  const picks = (
    <View style={[styles.group, wide && styles.column]}>
      <Text style={styles.label} accessibilityRole="header">Recommended for you</Text>
      <View style={styles.pills}>
        {suggestions.map(name => {
          const selected = name === value;
          return (
            <Pressable
              key={name}
              nativeID="arena-gamer-id-suggestion"
              accessibilityRole="button"
              aria-pressed={selected}
              disabled={locked}
              onPress={() => setValue(name)}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.pill, selected && styles.pillSelected, hovered && !locked && styles.hover,
                pressed && styles.pressed, locked && styles.disabled,
              ]}
            >
              <Text numberOfLines={1} style={[styles.pillText, selected && styles.pillTextSelected]}>{name}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const custom = (
    <View style={[styles.group, wide && styles.column]}>
      <Text style={styles.label}>{editing ? "New Gamer ID" : "Or make your own"}</Text>
      <TextInput
        nativeID="arena-gamer-id-input"
        accessibilityLabel="Gamer ID"
        value={value}
        editable={!locked}
        onChangeText={next => setValue(next.trim())}
        onSubmitEditing={() => void save()}
        returnKeyType="done"
        maxLength={GAMER_ID_MAX}
        placeholder="Type a Gamer ID"
        placeholderTextColor="#8d7564"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        style={[styles.input, status.tone === "ok" && styles.inputOk, status.tone === "bad" && styles.inputBad, locked && styles.disabled]}
      />
      <Text nativeID="arena-gamer-id-status" accessibilityLiveRegion="polite"
        style={[styles.status, status.tone === "ok" && styles.statusOk, (status.tone === "bad" || status.tone === "error" || status.tone === "retry") && styles.statusBad]}>
        {exhausted ? "Saving is paused until your next change unlocks." : status.message}
      </Text>
      <Pressable
        nativeID="arena-gamer-id-random"
        accessibilityRole="button"
        disabled={locked || generating}
        onPress={() => void generate()}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          styles.random, hovered && !locked && styles.hover, pressed && styles.pressed, locked && styles.disabled,
        ]}
      >
        <Text style={styles.randomText}>{generating ? "Generating…" : "🎲  Generate random"}</Text>
      </Pressable>
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" accessibilityLabel={title}
      onRequestClose={editing ? onClose : () => {}}>
      <View nativeID="arena-gamer-id-backdrop" style={styles.backdrop}>
        <View ref={card} tabIndex={-1} nativeID="arena-gamer-id-dialog" style={[styles.card, wide && styles.cardWide]} accessibilityViewIsModal>
          <View style={styles.header}>
            <View style={styles.heading}>
              <Text style={styles.title} accessibilityRole="header">{title}</Text>
              <Text nativeID="arena-gamer-id-note" style={[styles.note, exhausted && styles.statusBad]}>
                {editing ? changesLabel(remaining, nextAt) : "This is the name shown in games and on leaderboards."}
              </Text>
            </View>
            {editing ? <PanelClose label="Close Gamer ID editor" nativeID="arena-gamer-id-close" onClose={onClose} /> : null}
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={[styles.body, wide && styles.bodyWide]}
            keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {exhausted ? custom : wide ? <>{custom}{picks}</> : <>{picks}{custom}</>}
          </ScrollView>
          <View style={styles.footer}>
            <Pressable
              nativeID="arena-gamer-id-save"
              accessibilityRole="button"
              disabled={!canSave}
              onPress={() => void save()}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.save, hovered && canSave && styles.hover, pressed && styles.pressed, !canSave && styles.disabled,
              ]}
            >
              <Text style={styles.saveText}>{saving ? "Saving…" : editing ? "Save Gamer ID" : "Save & Play"}</Text>
            </Pressable>
            {editing ? null : (
              <Pressable nativeID="arena-gamer-id-signout" accessibilityRole="button" onPress={onSignOut} style={styles.signOut}>
                <Text style={styles.signOutText}>Sign out</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(6, 8, 22, 0.78)", justifyContent: "center", alignItems: "center", padding: 12 },
  card: {
    width: "100%", maxWidth: 440, maxHeight: "100%", backgroundColor: "#1f130c",
    borderColor: "rgba(255, 214, 140, 0.7)", borderWidth: 1.5, borderRadius: 20, padding: 16, gap: 12,
    shadowColor: "#000", shadowOpacity: 0.55, shadowRadius: 28, shadowOffset: { width: 0, height: 14 },
  },
  cardWide: { maxWidth: 700, gap: 8, paddingVertical: 12 },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  heading: { flex: 1, minWidth: 0, gap: 4 },
  title: { color: "#ffe2a8", fontSize: 22, fontWeight: "900", letterSpacing: 0.3 },
  note: { color: "#cbb8a4", fontSize: 13, lineHeight: 18 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: 14, paddingBottom: 2 },
  bodyWide: { flexDirection: "row", alignItems: "flex-start", gap: 16 },
  group: { gap: 8 },
  column: { flex: 1, minWidth: 0 },
  label: { color: "#f0c36a", fontSize: 12, fontWeight: "800", letterSpacing: 0.8, textTransform: "uppercase" },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 8, minHeight: 96, alignContent: "flex-start" },
  pill: {
    flexGrow: 1, flexBasis: "45%", minHeight: 44, justifyContent: "center", alignItems: "center",
    paddingHorizontal: 10, borderRadius: 999, borderWidth: 1.5, borderColor: "rgba(240, 195, 106, 0.55)",
    backgroundColor: "#33200f",
  },
  pillSelected: { borderColor: "#ffd18a", backgroundColor: "#5a3a1c" },
  pillText: { color: "#fff1d6", fontWeight: "800", fontSize: 13 },
  pillTextSelected: { color: "#ffe9b8" },
  input: {
    minHeight: 46, borderColor: "rgba(240, 195, 106, 0.45)", borderWidth: 1.5, borderRadius: 12, paddingHorizontal: 12,
    color: "#f6efe6", fontSize: 16, backgroundColor: "rgba(8, 5, 3, 0.6)",
  },
  inputOk: { borderColor: "#8fe3b0" },
  inputBad: { borderColor: "#ffab91" },
  status: { color: "#cbb8a4", fontSize: 13, lineHeight: 18, minHeight: 36 },
  statusOk: { color: "#9be8b4", fontWeight: "800" },
  statusBad: { color: "#ffab91" },
  random: {
    minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: 12, borderWidth: 1.5,
    borderStyle: "dashed", borderColor: "rgba(240, 195, 106, 0.65)",
  },
  randomText: { color: "#fff1d6", fontWeight: "800" },
  footer: { gap: 4 },
  save: {
    minHeight: 46, justifyContent: "center", alignItems: "center", borderRadius: 12, borderWidth: 1.5,
    borderColor: "#ffd18a", backgroundColor: "#e8772e",
  },
  saveText: { color: "#1b0f06", fontWeight: "900", letterSpacing: 0.3, fontSize: 15 },
  signOut: { alignSelf: "center", minHeight: 32, justifyContent: "center", paddingHorizontal: 16 },
  signOutText: { color: "#cbb8a4", textDecorationLine: "underline", fontSize: 13 },
  hover: { borderColor: "#ffe9b8" },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.45 },
});
