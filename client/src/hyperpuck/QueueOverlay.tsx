import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { getOnlineSession, resumeOnlineIfActive, subscribeOnline, cancelQueue, queueClock, useOnlineSession } from "./onlineStore";
import { announceFromOverlay, shouldAutoEnter } from "./autoEnter";

/** Height the pill takes when it sits in its own row above a game. */
export const QUEUE_PILL_ROW = 44;

const pillPhase = () => ["searching", "found", "playing"].includes(getOnlineSession().phase);

/** Whether the queue pill has something to show. Re-renders only when that changes. */
export function useQueuePillActive(): boolean {
  return useSyncExternalStore(subscribeOnline, pillPhase, () => false);
}

// Last match this tab was automatically taken into. Module-level so it survives re-renders
// and remounts of the overlay.
let lastEnteredMatchId = "";

/** Queue status pill, rendered inside the top AC dock so it sits right beside the AC balance. */
export function HyperPuckQueuePill({ inHyperPuck, onReturn, style }: { inHyperPuck: boolean; onReturn: () => void; style?: StyleProp<ViewStyle> }) {
  const session = useOnlineSession();
  const [, tick] = useState(0);
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (session.phase !== "searching") return;
    const timer = setInterval(() => tick((n) => n + 1), 500);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 800, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 0, duration: 800, useNativeDriver: false }),
    ]));
    loop.start();
    return () => {
      clearInterval(timer);
      loop.stop();
    };
  }, [session.phase, pulse]);
  const show = !inHyperPuck && (session.phase === "searching" || session.phase === "found" || session.phase === "playing");
  if (!show) return null;
  const dotOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });
  return (
    <View style={[styles.pill, style]} accessibilityLabel="Hyper Puck queue">
      <Animated.View style={[styles.dot, { opacity: dotOpacity }]} />
      <Pressable accessibilityRole="button" accessibilityLabel="Return to Hyper Puck queue" style={styles.label} onPress={onReturn}>
        <Text numberOfLines={1} style={styles.pillText}>
          {session.phase === "searching" ? "In Hyper Puck Queue · " + queueClock(session.since) : "Hyper Puck match vs " + session.opponent}
        </Text>
      </Pressable>
      {session.phase === "searching" ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Cancel Hyper Puck queue" style={styles.cancel} onPress={cancelQueue}>
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      ) : (
        <Pressable accessibilityRole="button" accessibilityLabel="Return to Hyper Puck match" style={styles.cancel} onPress={onReturn}>
          <Text style={styles.cancelText}>Return</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * The "Match Found!" banner. Whenever a new online match becomes live it forces the player
 * straight into the live Hyper Puck match screen, from anywhere in Game Arena, exactly once
 * per match id. Driven by the session itself (not only the match-found event), so the second
 * player, whose join reply is already "matched" (idle -> matched), and a match restored after
 * a reload are handled the same way as queued -> matched.
 */
export function HyperPuckQueueOverlay({ inHyperPuck, onReturn }: { inHyperPuck?: boolean; onReturn: () => void }) {
  const [found, setFound] = useState<string | null>(null);
  const inGameRef = useRef(Boolean(inHyperPuck));
  inGameRef.current = Boolean(inHyperPuck);
  const { width } = useWindowDimensions();
  const returnRef = useRef(onReturn);
  returnRef.current = onReturn;

  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const session = getOnlineSession();
      if (!shouldAutoEnter(session, lastEnteredMatchId)) return;
      lastEnteredMatchId = session.matchId;
      const banner = announceFromOverlay(session.matchId, inGameRef.current);
      returnRef.current();
      if (!banner) return;
      setFound(session.opponent);
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setFound(null), 3200);
    };
    const unsubscribe = subscribeOnline(check);
    // After a reload on Game Arena or another game, rejoin the saved queue/match right away
    // instead of waiting for the player to open Hyper Puck.
    resumeOnlineIfActive();
    check();
    return () => {
      unsubscribe();
      clearTimeout(hideTimer);
    };
  }, []);

  if (!found) return null;
  return (
    <View pointerEvents="box-none" style={styles.layer}>
      <View pointerEvents="none" style={styles.found} accessibilityLiveRegion="assertive">
        <Text style={[styles.foundTitle, width < 500 && styles.foundTitleSmall]}>MATCH FOUND!</Text>
        <Text style={styles.foundVs}>vs {found}</Text>
        <Text style={styles.foundHint}>Heading to Hyper Puck…</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999, alignItems: "center" },
  pill: {
    flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1,
    paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999,
    backgroundColor: "rgba(6, 12, 32, 0.94)", borderWidth: 1.5, borderColor: "rgba(80, 210, 255, 0.8)",
    shadowColor: "#00b4ff", shadowOpacity: 0.45, shadowRadius: 14, shadowOffset: { width: 0, height: 0 },
  },
  label: { flexShrink: 1, minWidth: 0 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#35e4ff" },
  pillText: { color: "#eaf6ff", fontWeight: "800", fontSize: 13 },
  cancel: { borderRadius: 999, borderWidth: 1, borderColor: "rgba(255, 120, 150, 0.8)", paddingVertical: 3, paddingHorizontal: 10 },
  cancelText: { color: "#ffd0da", fontWeight: "800", fontSize: 12 },
  found: {
    position: "absolute", top: 64, alignItems: "center", gap: 4, paddingVertical: 18, paddingHorizontal: 36, borderRadius: 22,
    backgroundColor: "rgba(4, 10, 28, 0.94)", borderWidth: 2, borderColor: "#7dffb0",
    shadowColor: "#7dffb0", shadowOpacity: 0.6, shadowRadius: 26, shadowOffset: { width: 0, height: 0 },
  },
  foundTitle: { color: "#7dffb0", fontSize: 40, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textShadowColor: "#7dffb0", textShadowRadius: 20, textShadowOffset: { width: 0, height: 0 } },
  foundTitleSmall: { fontSize: 28, letterSpacing: 2 },
  foundVs: { color: "#ffffff", fontSize: 22, fontWeight: "900" },
  foundHint: { color: "#9fd8ff", fontSize: 13, fontWeight: "700" },
});

