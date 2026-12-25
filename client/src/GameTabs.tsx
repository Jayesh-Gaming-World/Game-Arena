import { Pressable, StyleSheet, Text, View } from "react-native";
import { SettingsButton } from "./SettingsPanel";

type GameTabsProps = {
  title: string;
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
export function GameTabs({ title, onArena, onLeaderboard, onFeedback, onChallenges, onSettings, onHowToPlay, extra, id = "arena-topbar" }: GameTabsProps) {
  return (
    <View nativeID={id} style={styles.topbar}>
      <Text nativeID="arena-game-title" accessibilityRole="header" style={styles.title}>{title}</Text>
      <View nativeID="arena-nav" style={styles.nav}>
        <Tab label="Game Arena" onPress={onArena} />
        <Tab label="Leaderboard" onPress={onLeaderboard} />
        <Tab label="Feedback" onPress={onFeedback} />
        <Tab label="Challenges" onPress={onChallenges} />
        <SettingsButton variant="game" onPress={onSettings} />
        <Tab label="How to play" onPress={onHowToPlay} />
        {extra ? <Tab label={extra.label} onPress={extra.onPress} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
