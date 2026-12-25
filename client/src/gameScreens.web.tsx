import { lazy, Suspense, useContext, useEffect, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { GameGateContext } from "./gameGateContext";
import type { PreloadGame } from "./preloadGames";

function LoadingGame() {
  return <Text accessibilityLiveRegion="polite" style={{ color: "#ffe1b6", padding: 20 }}>Loading game…</Text>;
}

function Unavailable() {
  const gate = useContext(GameGateContext);
  useEffect(() => gate?.dismiss(), [gate]);
  return (
    <View style={{ padding: 20, gap: 12 }}>
      <Text accessibilityRole="alert" style={{ color: "white" }}>Game download failed. Check your connection. Reloading ends access to guest reports.</Text>
      <Pressable accessibilityRole="button" onPress={() => window.location.reload()} style={{ padding: 12 }}>
        <Text style={{ color: "#ffe1b6" }}>Reload Game Arena</Text>
      </Pressable>
    </View>
  );
}

// Keep the lobby and its controls mounted while Metro downloads the selected game.
function game<P extends object>(load: () => Promise<ComponentType<P>>) {
  const Screen = lazy(async () => ({ default: await load().catch(() => Unavailable) }));
  return function GameScreen(props: P) {
    return <Suspense fallback={<LoadingGame />}><Screen {...props} /></Suspense>;
  };
}

const loaders = {
  basketball: () => import("./Court").then(module => module.Court),
  bullseye: () => import("./Bullseye").then(module => module.Bullseye),
  galaxy: () => import("./GalaxyBlitz").then(module => module.GalaxyBlitz),
  turbo: () => import("./TurboRush").then(module => module.TurboRush),
  cricket: () => import("./cricket/CricketSmash").then(module => module.CricketSmash),
  penalty: () => import("./penalty/PenaltyKings").then(module => module.PenaltyKings),
  hyperpuck: () => import("./hyperpuck/HyperPuck").then(module => module.HyperPuck),
  bowling: () => import("./bowling/StrikeZone").then(module => module.StrikeZone),
};

export function warmGameCode(key: PreloadGame) {
  // Speculation must never prevent a fresh attempt when a player opens the game.
  void loaders[key]().catch(() => undefined);
}

export const Court = game(loaders.basketball);
export const Bullseye = game(loaders.bullseye);
export const GalaxyBlitz = game(loaders.galaxy);
export const TurboRush = game(loaders.turbo);
export const CricketSmash = game(loaders.cricket);
export const PenaltyKings = game(loaders.penalty);
export const HyperPuck = game(loaders.hyperpuck);
export const StrikeZone = game(loaders.bowling);
