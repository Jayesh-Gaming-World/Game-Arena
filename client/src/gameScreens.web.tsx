import { lazy, Suspense, useContext, useEffect, useState, type ComponentType } from "react";
import { Pressable, Text, View } from "react-native";
import { GameGateContext } from "./gameGateContext";
import type { PreloadGame } from "./preloadGames";

function LoadingGame() {
  return <Text accessibilityLiveRegion="polite" style={{ color: "#ffe1b6", padding: 20 }}>Loading game…</Text>;
}

function Unavailable() {
  const gate = useContext(GameGateContext);
  useEffect(() => gate?.reportCodeFailure(), [gate]);
  if (gate) return null;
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
  return function GameScreen(props: P) {
    // React.lazy also caches the error screen. Keep it stable through rerenders
    // but give each gate attempt a fresh wrapper. Successful imports stay shared.
    const [Screen] = useState(() => lazy(async () => ({ default: await load().catch(() => Unavailable) })));
    return <Suspense fallback={<LoadingGame />}><Screen {...props} /></Suspense>;
  };
}

// A tile preview and a click can race. Share their import and retry on
// failure. Keep the same component identity for every subsequent visit.
function once<P>(load: () => Promise<P>) {
  let pending: Promise<P> | undefined;
  return () => pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  });
}

const club = once(() => import("./club/Club").then(module => module.Club));
const loaders = {
  pool: club, spin: club, arrow: club, golf: club,
  basketball: once(() => import("./Court").then(module => module.Court)),
  bullseye: once(() => import("./Bullseye").then(module => module.Bullseye)),
  galaxy: once(() => import("./GalaxyBlitz").then(module => module.GalaxyBlitz)),
  turbo: once(() => import("./TurboRush").then(module => module.TurboRush)),
  cricket: once(() => import("./cricket/CricketSmash").then(module => module.CricketSmash)),
  penalty: once(() => import("./penalty/PenaltyKings").then(module => module.PenaltyKings)),
  hyperpuck: once(() => import("./hyperpuck/HyperPuck").then(module => module.HyperPuck)),
  hyperpuckv2: once(() => import("./hyperpuck2/HyperPuckV2").then(module => module.HyperPuckV2)),
  bowling: once(() => import("./bowling/StrikeZone").then(module => module.StrikeZone)),
  sunken: once(() => import("./story/SunkenSignal").then(module => module.SunkenSignal)),
  ember: once(() => import("./story/EmberCircuit").then(module => module.EmberCircuit)),
  skybound: once(() => import("./story/SkyboundCourier").then(module => module.SkyboundCourier)),
  archive: once(() => import("./story/EchoesArchive").then(module => module.EchoesArchive)),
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
export const HyperPuckV2 = game(loaders.hyperpuckv2);
export const StrikeZone = game(loaders.bowling);
export const Club = game(club);

export const SunkenSignal = game(loaders.sunken);
export const EmberCircuit = game(loaders.ember);
export const SkyboundCourier = game(loaders.skybound);
export const EchoesArchive = game(loaders.archive);
