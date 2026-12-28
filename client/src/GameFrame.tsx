import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useGameSessionVisible } from "./gameSessionContext";

// Frame only the play surface. The outer GameFrame also contains controls and navigation.
export const gameStageFrame = {
  borderWidth: 3,
  borderColor: "#d9a441",
  borderRadius: 16,
  overflow: "hidden",
} as const;

const MaximizeContext = createContext<{ maximized: boolean; toggle: () => void } | null>(null);

// Wraps a game and its controls so the whole block can fill the screen. It only restyles the
// same views (see arenaTiles.css), so the 3D scene and the game in progress are never remounted.
export function GameFrame({ game, gap, children, onMaximize }: { onMaximize?: (value: boolean) => void; game: "basketball" | "bullseye" | "galaxy" | "turbo" | "cricket" | "bowling" | "penalty" | "hyperpuck" | "hyperpuckv2" | "club" | "story"; gap: number; children: ReactNode }) {
  const visible = useGameSessionVisible();
  const [maximizeRequested, setMaximized] = useState(false);
  const maximized = visible && maximizeRequested;
  useEffect(() => onMaximize?.(maximized), [maximized, onMaximize]);

  useEffect(() => {
    if (!maximized || Platform.OS !== "web") return;
    const onFullscreenChange = () => {
      // Escape leaves browser full screen without sending a key press.
      if (!document.fullscreenElement) setMaximized(false);
    };
    const onKey = (event: KeyboardEvent) => {
      // The active React Native modal handles Escape on keyup.
      if (event.key === "Escape" && !document.querySelector('[role="dialog"][aria-modal="true"]')) setMaximized(false);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("keydown", onKey);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [maximized]);

  function toggle() {
    // Drop focus so Space and Enter keep playing instead of pressing this button again.
    if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
    // True full screen where the browser allows it (it must be asked for during the click).
    // Otherwise the game still fills the window.
    if (Platform.OS === "web" && !maximized) void document.documentElement.requestFullscreen?.().catch(() => {});
    setMaximized(!maximized);
  }

  return (
    <MaximizeContext.Provider value={{ maximized, toggle }}>
      <View nativeID={visible ? (maximized ? `game-max-${game}` : `game-frame-${game}`) : undefined}>
        <View nativeID={visible ? "game-body" : undefined} style={{ gap }}>
          {children}
        </View>
      </View>
    </MaximizeContext.Provider>
  );
}

export function MaximizeButton({ inline = false }: { inline?: boolean } = {}) {
  const frame = useContext(MaximizeContext);
  const visible = useGameSessionVisible();
  if (!frame || !visible || Platform.OS !== "web") return null;
  const label = frame.maximized ? "Minimize" : "Maximize";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      nativeID="maximize-button"
      style={[styles.button, inline && styles.inline]}
      onPress={frame.toggle}
      {...({ title: frame.maximized ? "Minimize (Esc)" : "Maximize" } as object)}
    >
      <Svg width={20} height={20} viewBox="0 0 24 24">
        <Path
          d={frame.maximized ? "M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6" : "M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6"}
          stroke="#ffe2a8"
          strokeWidth={2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </Svg>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  inline: { position: "relative", top: 0, right: 0, width: 44, height: 44 },
  button: {
    position: "absolute",
    top: 10,
    right: 10,
    zIndex: 5,
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(8, 12, 24, 0.82)",
    borderWidth: 1,
    borderColor: "rgba(255, 207, 107, 0.7)",
  },
});
