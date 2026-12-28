import { createContext, useContext, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SettingsButton } from "./SettingsPanel";

export const OpponentAction = createContext<{label:string; onPress:()=>void} | null>(null);

export const MobileMenuContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
  dock: ReactNode;
  syncNotice: string;
} | null>(null);

type GameTabsProps = {
  title: string;
  story?: boolean;
  onArena: () => void;
  onLeaderboard: () => void;
  onFeedback: () => void;
  onChallenges: () => void;
  onSettings: () => void;
  onHowToPlay: () => void;
  /** A game's own extra button, shown after the six shared tabs. */
  extra?: { label: string; onPress: () => void } | null;
  /** Cricket Smash and Hyper Puck keep their own ids so their full-screen layout rules still apply. */
  id?: "arena-topbar" | "cricket-topbar" | "hyperpuck-topbar";
};

function Tab({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [styles.tab, pressed && styles.pressed]} onPress={onPress}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

// The title and top-bar tabs every game shares. Styled further in arenaTiles.css (#arena-nav).
export function GameTabs({ title, onArena, onLeaderboard, onFeedback, onChallenges, onSettings, onHowToPlay, extra, story = false, id = "arena-topbar" }: GameTabsProps) {
  const menu = useContext(MobileMenuContext);
  const opponent = useContext(OpponentAction);
  if (menu) {
    const close = () => menu.setOpen(false);
    const actions = [
      ...(opponent ? [opponent] : []),
      { label: "How to play", onPress: onHowToPlay },
      ...(extra ? [extra] : []),
      ...(!story ? [{ label: "Leaderboard", onPress: onLeaderboard }, { label: "Challenges", onPress: onChallenges }] : []),
      { label: "Settings", onPress: onSettings },
      { label: "Feedback", onPress: onFeedback },
    ];
    return (
      <View nativeID={id}>
        <View nativeID="arena-nav" style={styles.compact}>
          <Pressable accessibilityRole="button" accessibilityLabel="Game Arena" onPress={onArena} style={styles.edge}>
            <Text style={styles.label}>‹ Arena</Text>
          </Pressable>
          {opponent ? <Pressable accessibilityRole="button" onPress={opponent.onPress} style={styles.opponent}><Text style={styles.online}>{opponent.label}</Text></Pressable>
            : <Text accessibilityRole="header" numberOfLines={1} style={styles.compactTitle}>{title}</Text>}
          <Pressable accessibilityRole="button" accessibilityLabel="Game menu" aria-haspopup="dialog"
            aria-expanded={menu.open} onPress={() => menu.setOpen(true)} style={styles.edge}>
            <Text style={styles.label}>☰ Menu</Text>
            {menu.syncNotice ? <View accessibilityLabel={menu.syncNotice} style={styles.statusDot} /> : null}
          </Pressable>
        </View>
        {menu.open && (
          <Modal visible transparent onRequestClose={close}>
            <View style={styles.shade}>
              {/* Pointer-only: null omits tabindex, so Tab never lands on this layer. */}
              <Pressable accessible={false} tabIndex={null as unknown as undefined} style={StyleSheet.absoluteFill} onPress={close} />
              <View nativeID="arena-game-menu" style={styles.panel}>
                <View style={styles.compact}>
                  <Text accessibilityRole="header" numberOfLines={1} style={styles.compactTitle}>{title}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={close} style={styles.edge}>
                    <Text style={styles.label}>Close ×</Text>
                  </Pressable>
                </View>
                <ScrollView contentContainerStyle={styles.menuBody}>
                  {menu.dock}
                  {menu.syncNotice ? (
                    <Text accessibilityLiveRegion="polite" style={styles.statusText}>{menu.syncNotice}</Text>
                  ) : null}
                  <View style={styles.nav}>
                    {actions.map(action => (
                      <Pressable key={action.label} accessibilityRole="button" accessibilityLabel={action.label}
                        style={({ pressed }) => [styles.tab, styles.action, pressed && styles.pressed]}
                        onPress={() => { close(); action.onPress(); }}>
                        <Text style={styles.label}>{action.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                </ScrollView>
              </View>
            </View>
          </Modal>
        )}
      </View>
    );
  }
  return (
    <View nativeID={id} style={styles.topbar}>
      <Text nativeID="arena-game-title" accessibilityRole="header" style={styles.title}>{title}</Text>
      <View nativeID="arena-nav" style={styles.nav}>
        <Tab label="Game Arena" onPress={onArena} />
        {opponent && <Pressable accessibilityRole="button" onPress={opponent.onPress} style={styles.opponent}><Text style={styles.online}>{opponent.label}</Text></Pressable>}
        {!story && <Tab label="Leaderboard" onPress={onLeaderboard} />}
        <Tab label="Feedback" onPress={onFeedback} />
        {!story && <Tab label="Challenges" onPress={onChallenges} />}
        <SettingsButton variant="game" onPress={onSettings} />
        <Tab label="How to play" onPress={onHowToPlay} />
        {extra ? <Tab label={extra.label} onPress={extra.onPress} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  opponent: { alignItems:"center",justifyContent:"center",paddingHorizontal:11,paddingVertical:8,borderWidth:1,borderRadius:16,borderColor:"#50d2ac",backgroundColor:"#103539",minHeight:36 },
  online: { color:"#9dffdf",fontWeight:"800",fontSize:13 },
  compact: { width: "100%", flexDirection: "row", alignItems: "center", gap: 4 },
  compactTitle: { flex: 1, minWidth: 0, textAlign: "center", color: "#ffdc94", fontWeight: "900", fontSize: 17 },
  edge: { width: 82, minHeight: 44, justifyContent: "center", alignItems: "center", borderRadius: 14,
    borderWidth: 1, borderColor: "#956836", backgroundColor: "#342311" },
  shade: { flex: 1, padding: 14, backgroundColor: "rgba(3,6,16,0.75)", justifyContent: "center", alignItems: "center" },
  panel: { width: "100%", maxWidth: 420, maxHeight: "100%", padding: 12, gap: 12, borderRadius: 20,
    borderWidth: 1, borderColor: "#aa804c", backgroundColor: "#11182b" },
  statusDot: { position: "absolute", top: 4, right: 5, width: 8, height: 8, borderRadius: 4, backgroundColor: "#ffbb50" },
  statusText: { color: "#ffdc94", textAlign: "center", fontSize: 14 },
  menuBody: { gap: 12 },
  action: { flexGrow: 1, flexBasis: "46%", minHeight: 48, paddingHorizontal: 5, borderRadius: 12 },
  topbar: { gap: 12 },
  title: { paddingRight: 110, color: "#ffe2a8", fontSize: 32, fontWeight: "900", letterSpacing: 0.5, textShadowColor: "rgba(232, 119, 46, 0.55)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 14 },
  nav: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: {
    backgroundColor: "#33200f",
    borderColor: "rgba(240, 195, 106, 0.7)",
    borderWidth: 1.5,
    borderRadius: 999,
    paddingVertical: 9,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.6, transform: [{ translateY: 1 }] },
  label: { color: "#fff1d6", fontWeight: "800", letterSpacing: 0.2 },
});
