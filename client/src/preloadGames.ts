import { Platform } from "react-native";
import { warmGameCode } from "./gameScreens";
import { isLowQualityMode } from "./graphicsQuality";
import type { GateGame } from "./gameAssets";

export type PreloadGame = GateGame;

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
  "arena-tile-hyper-puck-v2": "hyperpuckv2",
  "arena-tile-pool-masters": "pool",
  "arena-tile-spin-clash": "spin",
  "arena-tile-arrow-legends": "arrow",
  "arena-tile-mini-golf-paradise": "golf",
  "arena-tile-sunken-signal": "sunken",
  "arena-tile-ember-circuit": "ember",
  "arena-tile-skybound-courier": "skybound",
  "arena-tile-echoes-archive": "archive",
};

// GameGate owns model and texture loading after selection. Only speculate on code here.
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
  // Browsing tiles should never fetch or parse full scenes.
  const preview = (event: Event) => {
    const game = gameForEvent(event);
    if (game === candidate) return;
    cancel();
    if (!game) return;
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }).connection;
    if (connection?.saveData || connection?.effectiveType?.includes("2g")) return;
    // Low Quality (Data Saver): skip speculative code downloads.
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
  document.addEventListener("pointerdown", cancel, { capture: true, passive: true });
  document.addEventListener("click", cancel, true);
}
