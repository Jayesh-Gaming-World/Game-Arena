import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Easing,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { starting, useQueues } from "./duel";

/**
 * Shown to both players from the moment the second player accepts a Join
 * invitation until the match goes live. It floats over the screen, so the
 * layout never shifts, and it sits below the game header like the invitation.
 */
export function JoinNotice({ title, includesGame = () => true }: { title: (game: string) => string; includesGame?: (game: string) => boolean }) {
  const { width } = useWindowDimensions();
  const queue = useQueues().find(q => includesGame(q.game) && starting(q));
  // The Club countdown card already announces the opponent in place, so the
  // floating notice only appears while that card is not on screen (for
  // example while a player who browsed the Arena is brought back in).
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!queue || typeof document === "undefined") {
      setCovered(false);
      return;
    }
    let frame = 0;
    const check = () => {
      const stage = document.querySelector("#game-scroll #club-join-stage");
      const box = stage?.getBoundingClientRect();
      setCovered(!!box && box.width > 0 && box.height > 0);
      frame = requestAnimationFrame(check);
    };
    check();
    return () => cancelAnimationFrame(frame);
  }, [queue]);
  const visible = !!queue && !covered;
  const enter = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visible) {
      enter.setValue(0);
      return;
    }
    const native = Platform.OS !== "web";
    Animated.timing(enter, {
      toValue: 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: native,
    }).start();
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 650,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: native,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 650,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: native,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [visible, enter, pulse]);
  // The loading gate is a modal portalled to the end of <body>. While the
  // notice is up, keep its own portal last so the gate never hides it.
  useEffect(() => {
    if (!visible || typeof document === "undefined") return;
    let frame = 0;
    const lift = () => {
      const node = document.getElementById("club-join-notice-layer");
      let host: HTMLElement | null = node;
      while (host && host.parentElement && host.parentElement !== document.body)
        host = host.parentElement;
      if (
        host &&
        host.parentElement === document.body &&
        document.body.lastElementChild !== host
      )
        document.body.appendChild(host);
      frame = requestAnimationFrame(lift);
    };
    lift();
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  if (!queue || covered) return null;
  const narrow = width < 420;
  return (
    <Modal transparent visible animationType="none" onRequestClose={() => {}}>
    <View
      pointerEvents="none"
      nativeID="club-join-notice-layer"
      style={s.layer}
    >
      <View style={s.anchor}>
        <Animated.View
          nativeID="club-join-notice"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[
            s.card,
            narrow && s.narrow,
            {
              opacity: enter,
              transform: [
                {
                  translateY: enter.interpolate({
                    inputRange: [0, 1],
                    outputRange: [14, 0],
                  }),
                },
                {
                  scale: enter.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.96, 1],
                  }),
                },
              ],
            },
          ]}
        >
          <View style={s.icon}>
            <Animated.View
              style={[
                s.ring,
                {
                  opacity: pulse.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.55, 0],
                  }),
                  transform: [
                    {
                      scale: pulse.interpolate({
                        inputRange: [0, 1],
                        outputRange: [1, 1.55],
                      }),
                    },
                  ],
                },
              ]}
            />
            <Text style={s.check}>✓</Text>
          </View>
          <View style={s.text}>
            <Text style={s.kicker} numberOfLines={1}>
              {title(queue.game).toUpperCase()} · ONLINE DUEL
            </Text>
            <Text style={s.headline} numberOfLines={1}>
              Opponent found
            </Text>
            <Text style={s.detail} numberOfLines={1}>
              Joining match…
            </Text>
          </View>
        </Animated.View>
      </View>
    </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  // Docked at the bottom edge: the top of the screen holds the header, the
  // queue badge and the "Match found" countdown card.
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 22,
    zIndex: 1400,
  },
  anchor: { alignItems: "center", maxWidth: "94%" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 11,
    paddingLeft: 14,
    paddingRight: 22,
    borderRadius: 18,
    backgroundColor: "#0a2230",
    borderWidth: 1.5,
    borderColor: "#6cf5ae",
    shadowColor: "#3dffb0",
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  narrow: { gap: 11, paddingRight: 16 },
  icon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#96ffcc",
  },
  ring: {
    position: "absolute",
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    borderColor: "#96ffcc",
  },
  check: { color: "#06251a", fontSize: 20, fontWeight: "900", lineHeight: 24 },
  text: { flexShrink: 1 },
  kicker: {
    color: "#7fe7bf",
    fontSize: 10.5,
    fontWeight: "900",
    letterSpacing: 1.3,
  },
  headline: {
    color: "#ffffff",
    fontSize: 19,
    lineHeight: 24,
    fontWeight: "900",
    letterSpacing: -0.2,
  },
  detail: { color: "#c9f7e3", fontSize: 13.5, lineHeight: 18, fontWeight: "700" },
});
