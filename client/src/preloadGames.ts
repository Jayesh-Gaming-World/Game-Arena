import { Asset } from "expo-asset";
import { Platform } from "react-native";
import { loadCourtModel } from "./loadCourtModel";
import { loadSpaceBackground } from "./GalaxyWorld";

import backboardModel from "../assets/models/backboard.glb";
import ballModel from "../assets/models/ball.glb";
import courtModel from "../assets/models/court.glb";
import hoopModel from "../assets/models/hoop.glb";
import scoreboardModel from "../assets/models/scoreboard.glb";
import spectatorModel from "../assets/models/spectator.glb";
import spotlightModel from "../assets/models/spotlight.glb";
import trussModel from "../assets/models/truss.glb";
import bullseyeSceneModel from "../assets/models/bullseye-scene.glb";
import bullseyeDartModel from "../assets/models/bullseye-dart.glb";
import bullseyeArmModel from "../assets/models/bullseye-arm.glb";
import galaxyAsteroidsModel from "../assets/models/galaxy-asteroids.glb";
import galaxyBossModel from "../assets/models/galaxy-boss.glb";
import galaxyDroneModel from "../assets/models/galaxy-drone.glb";
import galaxyPlayerModel from "../assets/models/galaxy-player.glb";
import turboCarModel from "../assets/models/turbo-car.glb";
import turboSceneryModel from "../assets/models/turbo-scenery.glb";
import turboTrafficModel from "../assets/models/turbo-traffic.glb";
import hyperPuckTable from "../assets/models/hyper-puck-table.glb";
import hyperPuckMallet from "../assets/models/hyper-puck-mallet.glb";
import hyperPuckPuck from "../assets/models/hyper-puck-puck.glb";
import hyperPuckArt from "../assets/arena/hyper-puck.jpg";
import spaceArt from "../assets/galaxy/space.jpg";
import dartHitSound from "../assets/bullseye/dart-hit.mp3";
import dartThrowSound from "../assets/sounds/dart-throw.mp3";

export type PreloadGame =
  | "basketball"
  | "bullseye"
  | "galaxy"
  | "turbo"
  | "bowling"
  | "cricket"
  | "penalty"
  | "hyperpuck";

// Home-screen tile ids (nativeID becomes the DOM id on web) mapped to the game they open.
const TILE_GAMES: Record<string, PreloadGame> = {
  "arena-tile-basketball": "basketball",
  "arena-tile-bullseye": "bullseye",
  "arena-tile-galaxy-blitz": "galaxy",
  "arena-tile-turbo-rush": "turbo",
  "arena-tile-penalty-kings": "penalty",
  "arena-tile-strike-zone": "bowling",
  "arena-tile-cricket-smash": "cricket",
  "arena-tile-hyper-puck": "hyperpuck",
};

const GAME_MODELS: Record<PreloadGame, number[]> = {
  basketball: [
    ballModel,
    courtModel,
    hoopModel,
    backboardModel,
    scoreboardModel,
    spectatorModel,
    spotlightModel,
    trussModel,
  ],
  bullseye: [bullseyeSceneModel, bullseyeDartModel, bullseyeArmModel, spotlightModel, trussModel],
  galaxy: [galaxyPlayerModel, galaxyDroneModel, galaxyBossModel, galaxyAsteroidsModel],
  turbo: [turboCarModel, turboTrafficModel, turboSceneryModel],
  // Strike Zone, Cricket Smash and Penalty Kings build their scenes procedurally.
  bowling: [],
  cricket: [],
  penalty: [],
  hyperpuck: [hyperPuckTable, hyperPuckMallet, hyperPuckPuck],
};

const GAME_FILES: Partial<Record<PreloadGame, number[]>> = {
  galaxy: [spaceArt],
  bullseye: [dartHitSound, dartThrowSound],
  hyperpuck: [hyperPuckArt],
};

const started = new Set<PreloadGame>();

/** Download, parse and cache everything a game needs so opening it does not wait on the network. */
export function preloadGame(game: PreloadGame): void {
  if (started.has(game)) {
    return;
  }
  started.add(game);
  for (const moduleId of GAME_MODELS[game]) {
    void loadCourtModel(moduleId).catch(() => started.delete(game));
  }
  const files = GAME_FILES[game];
  if (files?.length) {
    void Asset.loadAsync(files).catch(() => undefined);
  }
  if (game === "galaxy") {
    void loadSpaceBackground().catch(() => undefined);
  }
}

type IdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
};

function whenIdle(callback: () => void, timeout: number): void {
  const idle = (window as IdleWindow).requestIdleCallback;
  if (typeof idle === "function") {
    idle(callback, { timeout });
  } else {
    window.setTimeout(callback, Math.min(timeout, 400));
  }
}

// Warm the games one at a time, in the order they appear on the home screen, yielding to the
// browser between games so the home screen itself stays responsive.
const IDLE_ORDER: PreloadGame[] = ["bullseye", "basketball", "turbo", "galaxy", "penalty", "bowling", "cricket", "hyperpuck"];

function warmNext(index: number): void {
  if (index >= IDLE_ORDER.length) {
    return;
  }
  whenIdle(() => {
    preloadGame(IDLE_ORDER[index]);
    warmNext(index + 1);
  }, 2500);
}

function gameForEvent(event: Event): PreloadGame | null {
  const target = event.target as Element | null;
  const tile = target && typeof target.closest === "function" ? target.closest("[id^='arena-tile-']") : null;
  return tile ? TILE_GAMES[tile.id] ?? null : null;
}

let installed = false;

/**
 * Web only: after the home screen has loaded, warm every game's models while the browser is idle,
 * and start warming a game as soon as the pointer reaches (or presses) its tile.
 */
export function installGamePreloading(): void {
  if (installed || Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  installed = true;
  const warmTile = (event: Event) => {
    const game = gameForEvent(event);
    if (game) {
      preloadGame(game);
    }
  };
  document.addEventListener("pointerover", warmTile, { capture: true, passive: true });
  document.addEventListener("pointerdown", warmTile, { capture: true, passive: true });
  document.addEventListener("touchstart", warmTile, { capture: true, passive: true });
  document.addEventListener("focusin", warmTile, { capture: true });

  const start = () => window.setTimeout(() => warmNext(0), 1500);
  if (document.readyState === "complete") {
    start();
  } else {
    window.addEventListener("load", start, { once: true });
  }
}
