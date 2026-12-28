// Pure helpers for live presence heartbeats and the Developer > Active Players Online view.
// No React or DOM imports, so tools/presence.test.mjs can load this file directly.

export type ActivityState = "hanging_out" | "playing";
export type GameMode = "none" | "solo" | "dual" | "1v1";
export type DeviceType = "desktop" | "mobile" | "tablet";

export type GamePresence = {
  slug: string;
  label: string;
  playing: boolean;
  mode: GameMode;
};

export type PresenceActivity = {
  activity_state: ActivityState;
  activity_label: string;
  game_slug: string | null;
  game_mode: GameMode;
};

export const GAME_LABELS: Record<string, string> = {
  basketball: "Fast Hoops",
  bullseye: "Bullseye",
  galaxy_blitz: "Galaxy Blitz",
  turbo_rush: "Turbo Rush",
  penalty_kings: "Penalty Kings",
  strike_zone: "Strike Zone",
  cricket_smash: "Cricket Smash",
  hyper_puck: "Hyper Puck", hyper_puck_v2: "Hyper Puck V2",
  pool_masters: "Pool Masters",
  spin_clash: "Spin Clash",
  arrow_legends: "Arrow Legends",
  mini_golf_paradise: "Mini Golf Paradise",
  sunken_signal: "Sunken Signal",
  ember_circuit: "Ember Circuit",
  skybound_courier: "Skybound Courier",
  echoes_archive: "Echoes of the Archive",
};

export const MODE_LABELS: Record<GameMode, string> = { none: "", solo: "Solo", dual: "Dual", "1v1": "1v1" };

export type ShellState = {
  screen: string;
  developerOpen?: boolean;
  settingsOpen?: boolean;
  leaderboard?: boolean;
  feedbackOpen?: boolean;
  loginOpen?: boolean;
  /** Fast Hoops lives in App itself: true once the result card is showing. */
  hoopsFinished?: boolean;
  hoopsOnline?: boolean;
};

const SCREEN_GAMES: Record<string, [string, string]> = {
  game: ["basketball", "Fast Hoops"],
  bullseye: ["bullseye", "Bullseye"],
  galaxy: ["galaxy_blitz", "Galaxy Blitz"],
  turbo: ["turbo_rush", "Turbo Rush"],
  bowling: ["strike_zone", "Strike Zone"],
  sunken: ["sunken_signal", "Sunken Signal"],
  ember: ["ember_circuit", "Ember Circuit"],
  skybound: ["skybound_courier", "Skybound Courier"],
  archive: ["echoes_archive", "Echoes of the Archive"],
  cricket: ["cricket_smash", "Cricket Smash"],
  penalty: ["penalty_kings", "Penalty Kings"],
  hyperpuck: ["hyper_puck", "Hyper Puck"],
};

/**
 * Combine the app shell (screen and dialogs) with what the open game reports.
 * Dialogs opened over the lobby count as hanging out there; a game keeps its own state.
 */
export function classifyActivity(shell: ShellState, game: GamePresence | null): PresenceActivity {
  const overlay = shell.developerOpen ? "Developer"
    : shell.settingsOpen ? "Settings"
    : shell.feedbackOpen ? "Feedback"
    : shell.loginOpen ? "Sign in"
    : null;

  if (shell.screen === "arena" || shell.screen === "name" || shell.screen === "leaderboard") {
    const label = shell.screen === "leaderboard" ? "Leaderboard"
      : shell.screen === "name" ? "Name screen"
      : overlay ?? "Lobby";
    return { activity_state: "hanging_out", activity_label: label, game_slug: null, game_mode: "none" };
  }

  let slug: string;
  let label: string;
  let playing: boolean;
  let mode: GameMode;
  if (shell.screen === "game") {
    [slug, label] = SCREEN_GAMES.game;
    playing = !shell.hoopsFinished;
    mode = shell.hoopsOnline ? "1v1" : "solo";
  } else if (game && (shell.screen === "club" || SCREEN_GAMES[shell.screen]?.[0] === game.slug)) {
    slug = game.slug;
    label = game.label || GAME_LABELS[game.slug] || game.slug;
    playing = game.playing;
    mode = game.mode;
  } else if (SCREEN_GAMES[shell.screen]) {
    [slug, label] = SCREEN_GAMES[shell.screen];
    playing = true;
    mode = "solo";
  } else {
    return { activity_state: "hanging_out", activity_label: overlay ?? "Lobby", game_slug: null, game_mode: "none" };
  }
  if (!playing) {
    return { activity_state: "hanging_out", activity_label: label, game_slug: slug, game_mode: "none" };
  }
  return { activity_state: "playing", activity_label: label, game_slug: slug, game_mode: mode === "none" ? "solo" : mode };
}

export type DeviceSpecs = {
  device_type: DeviceType;
  os_name: string;
  browser_name: string;
  viewport_width: number | null;
  viewport_height: number | null;
  screen_width: number | null;
  screen_height: number | null;
  pixel_ratio: number | null;
  cpu_cores: number | null;
  memory_gb: number | null;
  touch_points: number | null;
  network_type: string | null;
  gpu_renderer: string | null;
};

type NavigatorLike = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  userAgentData?: { mobile?: boolean; platform?: string };
  connection?: { effectiveType?: string; type?: string };
};

export function detectOs(nav: NavigatorLike): string {
  const ua = nav.userAgent ?? "";
  const hint = nav.userAgentData?.platform ?? "";
  if (/iPhone|iPod/.test(ua)) return "iOS";
  if (/iPad/.test(ua) || (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1)) return "iPadOS";
  if (/Android/.test(ua)) return "Android";
  if (/CrOS/.test(ua) || hint === "Chrome OS") return "ChromeOS";
  if (/Windows/.test(ua) || hint === "Windows") return "Windows";
  if (/Mac OS X|Macintosh/.test(ua) || hint === "macOS") return "macOS";
  if (/Linux/.test(ua) || hint === "Linux") return "Linux";
  return hint || "Unknown";
}

export function detectBrowser(nav: NavigatorLike): string {
  const ua = nav.userAgent ?? "";
  if (/Edg(e|A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/SamsungBrowser\//.test(ua)) return "Samsung Internet";
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox";
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "Unknown";
}

export function detectDeviceType(nav: NavigatorLike, os: string, viewportWidth: number | null): DeviceType {
  const ua = nav.userAgent ?? "";
  const touch = (nav.maxTouchPoints ?? 0) > 0;
  if (os === "iPadOS" || /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) return "tablet";
  if (nav.userAgentData?.mobile || /Mobi|iPhone|iPod|Android/.test(ua)) return "mobile";
  if (touch && viewportWidth !== null && viewportWidth < 820 && (os === "Android" || os === "iOS")) return "mobile";
  return "desktop";
}

function positive(value: unknown, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max ? Math.round(value * 100) / 100 : null;
}

export function readDeviceSpecs(
  nav: NavigatorLike,
  view: { innerWidth?: number; innerHeight?: number; devicePixelRatio?: number },
  screen: { width?: number; height?: number } | null,
  gpuRenderer?: string | null,
): DeviceSpecs {
  const viewportWidth = positive(view.innerWidth, 20000);
  const os = detectOs(nav);
  const cores = nav.hardwareConcurrency;
  const touch = nav.maxTouchPoints;
  const network = nav.connection?.effectiveType || nav.connection?.type || null;
  return {
    device_type: detectDeviceType(nav, os, viewportWidth),
    os_name: os,
    browser_name: detectBrowser(nav),
    viewport_width: viewportWidth,
    viewport_height: positive(view.innerHeight, 20000),
    screen_width: positive(screen?.width, 20000),
    screen_height: positive(screen?.height, 20000),
    pixel_ratio: positive(view.devicePixelRatio, 16),
    cpu_cores: typeof cores === "number" && cores > 0 ? Math.min(1024, Math.round(cores)) : null,
    memory_gb: positive(nav.deviceMemory, 4096),
    touch_points: typeof touch === "number" && touch >= 0 ? Math.min(100, Math.round(touch)) : null,
    network_type: typeof network === "string" && network ? network.slice(0, 16) : null,
    gpu_renderer: typeof gpuRenderer === "string" && gpuRenderer.trim() ? gpuRenderer.trim().slice(0, 80) : null,
  };
}

/** "42s", "4m 10s", "1h 02m", "2d 3h". */
export function formatDuration(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return total + "s";
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return minutes + "m " + String(total % 60).padStart(2, "0") + "s";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + String(minutes % 60).padStart(2, "0") + "m";
  const days = Math.floor(hours / 24);
  return days + "d " + (hours % 24) + "h";
}

export function formatFreshness(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 5) return "just now";
  if (total < 60) return total + "s ago";
  return Math.floor(total / 60) + "m ago";
}

export type ActivePlayer = {
  session_id: string;
  user_id: number | null;
  display_name: string;
  account_type: string;
  provider_label: string | null;
  activity_state: ActivityState;
  activity_label: string;
  game_slug: string | null;
  game_mode: GameMode;
  device_type: DeviceType;
  os_name: string;
  browser_name: string;
  viewport_width: number | null;
  viewport_height: number | null;
  screen_width: number | null;
  screen_height: number | null;
  pixel_ratio: number | null;
  cpu_cores: number | null;
  memory_gb: number | null;
  touch_points: number | null;
  network_type: string | null;
  gpu_renderer: string | null;
  session_duration_seconds: number;
  activity_duration_seconds: number;
  last_seen_seconds_ago: number;
  /** Developer-only: the private OAuth provider profile name. Null for guests or when none is stored. */
  oauth_name?: string | null;
  /** Developer-only: the private OAuth email. Null for guests or when none is stored. */
  email?: string | null;
};

function cleanIdentity(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export type PlayerIdentity = {
  /** The in-game name (display_name). */
  gameName: string;
  /** Signed-in players: stored OAuth name, else email. Null for guests or when neither is stored. */
  actualName: string | null;
  /** Email revealed when hovering or focusing the actual name. Null when none is stored. */
  email: string | null;
};

/** Developer > Active Players: "game name (actual name)"; guests stay just "game name". */
export function playerIdentity(
  player: Pick<ActivePlayer, "display_name" | "user_id" | "account_type" | "oauth_name" | "email">,
): PlayerIdentity {
  const guest = player.user_id === null || player.account_type === "guest";
  if (guest) return { gameName: player.display_name, actualName: null, email: null };
  const oauthName = cleanIdentity(player.oauth_name);
  const email = cleanIdentity(player.email);
  return { gameName: player.display_name, actualName: oauthName ?? email, email };
}

export function gameName(player: Pick<ActivePlayer, "game_slug" | "activity_label">): string {
  return (player.game_slug && GAME_LABELS[player.game_slug]) || player.activity_label;
}

/** e.g. "Playing · Fast Hoops · 1v1" or "Hanging out · Lobby". */
export function statusBadge(player: Pick<ActivePlayer, "activity_state" | "activity_label" | "game_slug" | "game_mode">): string {
  if (player.activity_state === "playing") {
    const mode = MODE_LABELS[player.game_mode] || "Solo";
    return "Playing · " + gameName(player) + " · " + mode;
  }
  return "Hanging out · " + (player.activity_label || "Lobby");
}

export function accountBadge(player: Pick<ActivePlayer, "account_type" | "provider_label" | "user_id">): string {
  if (player.user_id === null || player.account_type === "guest") return "Guest";
  return player.provider_label || "Signed in";
}

function ratio(value: number | null): string {
  if (value === null) return "";
  return (Math.round(value * 100) / 100).toString().replace(/\.0+$/, "") + "x";
}

/** Only specs the browser actually reported; nothing is invented. */
export function displaySpecs(player: ActivePlayer): { screen: string; hardware: string[] } {
  const parts: string[] = [];
  if (player.viewport_width && player.viewport_height) parts.push(player.viewport_width + "×" + player.viewport_height);
  if (player.screen_width && player.screen_height && (player.screen_width !== player.viewport_width || player.screen_height !== player.viewport_height)) {
    parts.push("screen " + player.screen_width + "×" + player.screen_height);
  }
  if (player.pixel_ratio) parts.push(ratio(player.pixel_ratio));
  const hardware: string[] = [];
  if (player.cpu_cores) hardware.push(player.cpu_cores + (player.cpu_cores === 1 ? " core" : " cores"));
  if (player.memory_gb) hardware.push((Math.round(player.memory_gb * 10) / 10) + " GB");
  if (player.network_type) hardware.push(player.network_type);
  if (player.touch_points && player.touch_points > 0) hardware.push("Touch");
  if (player.gpu_renderer) hardware.push(player.gpu_renderer);
  return { screen: parts.join(" · "), hardware };
}

export type PlayerFilter = "all" | "playing" | "hanging_out" | "1v1" | "dual" | "solo";

export function filterPlayers(players: ActivePlayer[], filter: PlayerFilter, search: string): ActivePlayer[] {
  const needle = search.trim().toLowerCase();
  return players.filter((player) => {
    if (filter === "playing" && player.activity_state !== "playing") return false;
    if (filter === "hanging_out" && player.activity_state !== "hanging_out") return false;
    if ((filter === "1v1" || filter === "dual" || filter === "solo")
      && !(player.activity_state === "playing" && player.game_mode === filter)) return false;
    if (!needle) return true;
    const haystack = [
      player.display_name, player.oauth_name ?? "", player.email ?? "",
      accountBadge(player), player.activity_label, gameName(player), player.game_mode,
      player.device_type, player.os_name, player.browser_name, player.gpu_renderer ?? "",
    ].join(" ").toLowerCase();
    return haystack.includes(needle);
  });
}
