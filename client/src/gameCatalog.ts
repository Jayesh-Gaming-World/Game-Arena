// Shared lobby registration: card order, route identity and mode names are intentionally global CI inputs.
import { SCREENS, type OriginalGame } from "./club/arenaDuel";

export type StoryScreen = "sunken" | "ember" | "skybound" | "archive";
export function isStoryScreen(screen: string): screen is StoryScreen { return screen === "sunken" || screen === "ember" || screen === "skybound" || screen === "archive"; }
export type Screen = StoryScreen | "arena" | "name" | "game" | "bullseye" | "galaxy" | "turbo" | "bowling" | "cricket" | "penalty" | "hyperpuck" | "hyperpuckv2" | "club";
export type GameScreen = Exclude<Screen, "arena" | "name">;

export function gameId(slug: string) {
  if (slug === "penalty-kings") return "penalty";
  if (slug === "cricket-smash") return "cricket";
  return slug.replace(/-/g,"_");
}

/** Lobby games in their fixed slot order. */
export const ARENA_CARDS = [
  { title: "Fast Hoops", slug: "basketball", tag: "BASKETBALL", image: require("../assets/arena/fast-hoops.webp"), thumb: require("../assets/arena/medium/fast-hoops.webp") },
  { title: "Bullseye", slug: "bullseye", tag: "DARTS", image: require("../assets/arena/bullseye.webp"), thumb: require("../assets/arena/medium/bullseye.webp") },
  { title: "Galaxy Blitz", slug: "galaxy-blitz", tag: "SPACE SHOOTER", image: require("../assets/arena/galaxy-blitz.webp"), thumb: require("../assets/arena/medium/galaxy-blitz.webp") },
  { title: "Turbo Rush", slug: "turbo-rush", tag: "RACING", image: require("../assets/arena/turbo-rush.webp"), thumb: require("../assets/arena/medium/turbo-rush.webp") },
  { title: "Penalty Kings", slug: "penalty-kings", tag: "FOOTBALL", image: require("../assets/arena/penalty-kings.webp"), thumb: require("../assets/arena/medium/penalty-kings.webp") },
  { title: "Strike Zone", slug: "strike-zone", tag: "BOWLING", image: require("../assets/arena/strike-zone.webp"), thumb: require("../assets/arena/medium/strike-zone.webp") },
  { title: "Cricket Smash", slug: "cricket-smash", tag: "CRICKET", image: require("../assets/arena/cricket-smash.webp"), thumb: require("../assets/arena/medium/cricket-smash.webp") },
  { title: "Hyper Puck", slug: "hyper-puck", tag: "AIR HOCKEY", image: require("../assets/arena/hyper-puck.webp"), thumb: require("../assets/arena/medium/hyper-puck.webp") },
  { title: "Hyper Puck V2", slug: "hyper-puck-v2", tag: "AIR HOCKEY", image: require("../assets/arena/hyper-puck-v2.webp"), thumb: require("../assets/arena/medium/hyper-puck-v2.webp") },
  { club: "pool" as const, title: "Pool Masters", slug: "pool-masters", tag: "8-BALL", image: require("../assets/arena/pool-masters.webp"), thumb: require("../assets/arena/medium/pool-masters.webp") },
  { club: "spin" as const, title: "Spin Clash", slug: "spin-clash", tag: "TABLE TENNIS", image: require("../assets/arena/spin-clash.webp"), thumb: require("../assets/arena/medium/spin-clash.webp") },
  { club: "arrow" as const, title: "Arrow Legends", slug: "arrow-legends", tag: "ARCHERY", image: require("../assets/arena/arrow-legends.webp"), thumb: require("../assets/arena/medium/arrow-legends.webp") },
  { club: "golf" as const, title: "Mini Golf Paradise", slug: "mini-golf-paradise", tag: "MINI GOLF", image: require("../assets/arena/mini-golf-paradise.webp"), thumb: require("../assets/arena/medium/mini-golf-paradise.webp") },
  { story: "sunken" as const, title: "Sunken Signal", slug: "sunken-signal", tag: "DEEP SEA STORY", image: require("../assets/arena/sunken-signal.webp"), thumb: require("../assets/arena/medium/sunken-signal.webp") },
  { story: "ember" as const, title: "Ember Circuit", slug: "ember-circuit", tag: "CITY RESCUE", image: require("../assets/arena/ember-circuit.webp"), thumb: require("../assets/arena/medium/ember-circuit.webp") },
  { story: "skybound" as const, title: "Skybound Courier", slug: "skybound-courier", tag: "FLIGHT STORY", image: require("../assets/arena/skybound-courier.webp"), thumb: require("../assets/arena/medium/skybound-courier.webp") },
  { story: "archive" as const, title: "Echoes of the Archive", slug: "echoes-archive", tag: "MYSTERY STORY", image: require("../assets/arena/echoes-archive.webp"), thumb: require("../assets/arena/medium/echoes-archive.webp") },
];

export const ARENA_GAME_SLUGS = ARENA_CARDS.map(card => card.slug);

// Use the same mode names in the lobby and on small touch screens.
export const MULTIPLAYER: Record<string, "Live 1v1" | "2P Turns" | "2P Duel"> = {
  hyper_puck: "Live 1v1", spin_clash: "Live 1v1", pool_masters: "2P Turns",
  strike_zone: "2P Turns", bullseye: "2P Turns", cricket: "2P Turns", penalty: "2P Turns",
  basketball: "2P Duel", galaxy_blitz: "2P Duel", turbo_rush: "Live 1v1",
  arrow_legends: "2P Duel", mini_golf_paradise: "2P Duel",
};

export const GAME_ROUTES = ARENA_CARDS.map((card, index) => ({
  card,
  index,
  screen: (card.story ?? (card.club ? "club" : card.slug === "hyper-puck" ? "hyperpuck" : card.slug === "hyper-puck-v2" ? "hyperpuckv2" : SCREENS[gameId(card.slug) as OriginalGame])) as GameScreen,
}));
export type GameRoute = typeof GAME_ROUTES[number];

// Shared screen-to-title and leaderboard identities.
export const GAME_TITLES = { game: "Fast Hoops", name: "Fast Hoops", bullseye: "Bullseye", galaxy: "Galaxy Blitz", turbo: "Turbo Rush", bowling: "Strike Zone", penalty: "Penalty Kings" } as const;
export const LEADERBOARDS = {
  game: { key: "basketball", note: "A session is 10 free throws." },
  name: { key: "basketball", note: "A session is 10 free throws." },
  bullseye: { key: "bullseye", note: "A game is 5 darts." },
  galaxy: { key: "galaxy_blitz", note: "Each score is one flight." },
  turbo: { key: "turbo_rush", note: "Each score is one race." },
  bowling: { key: "strike_zone", note: "A game is 10 frames." },
} as const;
