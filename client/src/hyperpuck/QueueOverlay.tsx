import React, { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import { cancelQueue, onMatchFound, queueClock, useOnlineSession } from "./onlineStore";

/**
 * Shown anywhere in Game Arena while the Hyper Puck queue runs in the background,
 * and the "Match Found!" banner that brings the player back to Hyper Puck.
 */
export function HyperPuckQueueOverlay({ inHyperPuck, onReturn }: { inHyperPuck: boolean; onReturn: () => void }) {
  const session = useOnlineSession();
  const [, tick] = useState(0);
  const [found, setFound] = useState<string | null>(null);
  const pulse = useRef(new Animated.Value(0)).current;
  const returnRef = useRef(onReturn);
  returnRef.current = onReturn;

  useEffect(() => onMatchFound((opponent) => {
    setFound(opponent);
    returnRef.current();
    setTimeout(() => setFound(null), 3200);
  }), []);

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

  const showPill = !inHyperPuck && (session.phase === "searching" || session.phase === "found" || session.phase === "playing");
  if (!showPill && !found) return null;
  const dotOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] });

  return (
    <View pointerEvents="box-none" style={styles.layer}>
      {found ? (
        <View pointerEvents="none" style={styles.found} accessibilityLiveRegion="assertive">
          <Text style={styles.foundTitle}>MATCH FOUND!</Text>
          <Text style={styles.foundVs}>vs {found}</Text>
          <Text style={styles.foundHint}>Heading to Hyper Puck…</Text>
        </View>
      ) : null}
      {showPill && !found ? (
        <View style={styles.pill} accessibilityLabel="Hyper Puck queue">
          <Animated.View style={[styles.dot, { opacity: dotOpacity }]} />
          <Pressable accessibilityRole="button" accessibilityLabel="Return to Hyper Puck queue" onPress={() => returnRef.current()}>
            <Text style={styles.pillText}>
              {session.phase === "searching"
                ? "Hyper Puck Queue · " + queueClock(session.since)
                : "Hyper Puck match vs " + session.opponent}
            </Text>
          </Pressable>
          {session.phase === "searching" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Cancel Hyper Puck queue" style={styles.cancel} onPress={cancelQueue}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel="Return to Hyper Puck match" style={styles.cancel} onPress={() => returnRef.current()}>
              <Text style={styles.cancelText}>Return</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9999, alignItems: "center" },
  pill: {
    position: "absolute", bottom: 18, flexDirection: "row", alignItems: "center", gap: 10,
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999,
    backgroundColor: "rgba(6, 12, 32, 0.94)", borderWidth: 1.5, borderColor: "rgba(80, 210, 255, 0.8)",
    shadowColor: "#00b4ff", shadowOpacity: 0.45, shadowRadius: 14, shadowOffset: { width: 0, height: 0 },
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#35e4ff" },
  pillText: { color: "#eaf6ff", fontWeight: "800", fontSize: 13 },
  cancel: { borderRadius: 999, borderWidth: 1, borderColor: "rgba(255, 120, 150, 0.8)", paddingVertical: 3, paddingHorizontal: 10 },
  cancelText: { color: "#ffd0da", fontWeight: "800", fontSize: 12 },
  found: {
    position: "absolute", top: "18%", alignItems: "center", gap: 4, paddingVertical: 18, paddingHorizontal: 36, borderRadius: 22,
    backgroundColor: "rgba(4, 10, 28, 0.94)", borderWidth: 2, borderColor: "#7dffb0",
    shadowColor: "#7dffb0", shadowOpacity: 0.6, shadowRadius: 26, shadowOffset: { width: 0, height: 0 },
  },
  foundTitle: { color: "#7dffb0", fontSize: 40, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textShadowColor: "#7dffb0", textShadowRadius: 20, textShadowOffset: { width: 0, height: 0 } },
  foundVs: { color: "#ffffff", fontSize: 22, fontWeight: "900" },
  foundHint: { color: "#9fd8ff", fontSize: 13, fontWeight: "700" },
});

