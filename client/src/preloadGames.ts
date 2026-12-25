import { Asset } from "expo-asset";
import { Platform } from "react-native";
import { warmGameCode } from "./gameScreens";
import { isLowQualityMode } from "./graphicsQuality";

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
  warmGameCode(game);
  const models = GAME_MODELS[game];
  if (models.length) {
    void import("./loadCourtModel")
      .then(({ preloadCourtModel }) => Promise.all(models.map(preloadCourtModel)))
      .catch(() => started.delete(game));
  }
  const files = GAME_FILES[game];
  if (files?.length) {
    void Asset.loadAsync(files).catch(() => undefined);
  }
  if (game === "galaxy") {
    void import("./GalaxyWorld").then(world => world.loadSpaceBackground()).catch(() => undefined);
  }
}

function gameForEvent(event: Event): PreloadGame | null {
  const target = event.target as Element | null;
  const tile = target && typeof target.closest === "function" ? target.closest("[id^='arena-tile-']") : null;
  return tile ? TILE_GAMES[tile.id] ?? null : null;
}

let installed = false;

// Never download all games just because the lobby is idle.
export function installGamePreloading(): void {
  if (installed || Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  installed = true;
  let hover: ReturnType<typeof setTimeout> | undefined;
  let candidate: PreloadGame | null = null;
  const cancel = () => {
    clearTimeout(hover);
    candidate = null;
  };
  const warmTile = (event: Event) => {
    cancel();
    const game = gameForEvent(event);
    if (game) preloadGame(game);
  };

  // Browsing tiles should never fetch or parse full scenes.
  const preview = (event: Event) => {
    const game = gameForEvent(event);
    if (game === candidate) return;
    cancel();
    if (!game || started.has(game)) return;
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (connection?.saveData || connection?.effectiveType?.includes("2g")) return;
    // Low Quality (Data Saver): do not spend bandwidth pre-downloading models on hover.
    if (isLowQualityMode()) return;
    candidate = game;
    hover = setTimeout(() => {
      if (!document.hidden) warmGameCode(game);
    }, 200);
  };
  document.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") preview(event);
  }, { capture: true, passive: true });
  document.addEventListener("focusin", preview, true);
  document.addEventListener("focusout", cancel, true);
  document.addEventListener("pointerleave", cancel);
  document.addEventListener("visibilitychange", cancel);
  // Start early for mouse presses. Wait for click on touch so scrolling past a tile is free.
  document.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" && event.button === 0) warmTile(event);
  }, { capture: true, passive: true });
  document.addEventListener("click", warmTile, true);
}
