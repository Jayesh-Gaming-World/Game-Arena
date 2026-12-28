import test from "node:test";
import assert from "node:assert/strict";
import {
  accountBadge, classifyActivity, detectBrowser, detectDeviceType, detectOs, displaySpecs,
  filterPlayers, formatDuration, formatFreshness, readDeviceSpecs, statusBadge,
} from "../client/src/presence/presenceModel.ts";

test("durations format as compact live timers", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(42), "42s");
  assert.equal(formatDuration(250), "4m 10s");
  assert.equal(formatDuration(862), "14m 22s");
  assert.equal(formatDuration(3720), "1h 02m");
  assert.equal(formatDuration(183600), "2d 3h");
  assert.equal(formatDuration(-5), "0s");
  assert.equal(formatFreshness(2), "just now");
  assert.equal(formatFreshness(12), "12s ago");
  assert.equal(formatFreshness(130), "2m ago");
});

test("activity classification separates hanging out from solo, dual and 1v1 play", () => {
  assert.deepEqual(classifyActivity({ screen: "arena" }, null),
    { activity_state: "hanging_out", activity_label: "Lobby", game_slug: null, game_mode: "none" });
  assert.equal(classifyActivity({ screen: "arena", developerOpen: true }, null).activity_label, "Developer");
  assert.equal(classifyActivity({ screen: "arena", settingsOpen: true }, null).activity_label, "Settings");
  assert.equal(classifyActivity({ screen: "leaderboard" }, null).activity_label, "Leaderboard");

  assert.deepEqual(classifyActivity({ screen: "game" }, null),
    { activity_state: "playing", activity_label: "Fast Hoops", game_slug: "basketball", game_mode: "solo" });
  assert.equal(classifyActivity({ screen: "game", hoopsOnline: true }, null).game_mode, "1v1");
  assert.equal(classifyActivity({ screen: "game", hoopsFinished: true }, null).activity_state, "hanging_out");

  const dual = classifyActivity({ screen: "bowling" }, { slug: "strike_zone", label: "Strike Zone", playing: true, mode: "dual" });
  assert.deepEqual(dual, { activity_state: "playing", activity_label: "Strike Zone", game_slug: "strike_zone", game_mode: "dual" });
  const duel = classifyActivity({ screen: "hyperpuck" }, { slug: "hyper_puck", label: "Hyper Puck", playing: true, mode: "1v1" });
  assert.equal(duel.game_mode, "1v1");
  const setup = classifyActivity({ screen: "club" }, { slug: "pool_masters", label: "Pool Masters", playing: false, mode: "solo" });
  assert.deepEqual(setup, { activity_state: "hanging_out", activity_label: "Pool Masters", game_slug: "pool_masters", game_mode: "none" });
  // A stale report from another game is ignored.
  assert.equal(classifyActivity({ screen: "bullseye" }, { slug: "turbo_rush", label: "Turbo Rush", playing: true, mode: "solo" }).game_slug, "bullseye");
});

test("device specs are parsed from the browser and never invented", () => {
  const mac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 16 };
  assert.equal(detectOs(mac), "macOS");
  assert.equal(detectBrowser(mac), "Chrome");
  const specs = readDeviceSpecs(mac, { innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2 }, { width: 1440, height: 900 }, null);
  assert.equal(specs.device_type, "desktop");
  assert.equal(specs.cpu_cores, 8);
  assert.equal(specs.memory_gb, 16);
  assert.equal(specs.network_type, null);
  assert.equal(specs.gpu_renderer, null);

  const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", maxTouchPoints: 5 };
  const phone = readDeviceSpecs(iphone, { innerWidth: 390, innerHeight: 844, devicePixelRatio: 3 }, { width: 390, height: 844 });
  assert.equal(phone.os_name, "iOS");
  assert.equal(phone.browser_name, "Safari");
  assert.equal(phone.device_type, "mobile");
  assert.equal(phone.cpu_cores, null);
  assert.equal(phone.memory_gb, null);

  const ipad = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 };
  assert.equal(detectOs(ipad), "iPadOS");
  assert.equal(detectDeviceType(ipad, "iPadOS", 820), "tablet");
  assert.equal(detectBrowser({ userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0" }), "Edge");
  assert.equal(detectOs({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0 Mobile Safari/537.36" }), "Android");
});

const base = {
  session_id: "s", user_id: null, display_name: "Guest Ace", account_type: "guest", provider_label: null,
  activity_state: "playing", activity_label: "Fast Hoops", game_slug: "basketball", game_mode: "1v1",
  device_type: "desktop", os_name: "macOS", browser_name: "Chrome",
  viewport_width: 1280, viewport_height: 800, screen_width: 1440, screen_height: 900, pixel_ratio: 2,
  cpu_cores: 8, memory_gb: 16, touch_points: 0, network_type: "4g", gpu_renderer: null,
  session_duration_seconds: 862, activity_duration_seconds: 250, last_seen_seconds_ago: 3,
};

test("player badges, specs and filters read clearly", () => {
  assert.equal(statusBadge(base), "Playing · Fast Hoops · 1v1");
  assert.equal(statusBadge({ ...base, game_slug: "strike_zone", game_mode: "dual" }), "Playing · Strike Zone · Dual");
  assert.equal(statusBadge({ ...base, activity_state: "hanging_out", activity_label: "Lobby", game_mode: "none" }), "Hanging out · Lobby");
  assert.equal(accountBadge(base), "Guest");
  assert.equal(accountBadge({ ...base, user_id: 4, account_type: "google", provider_label: "Google" }), "Google");
  assert.deepEqual(displaySpecs(base), { screen: "1280×800 · screen 1440×900 · 2x", hardware: ["8 cores", "16 GB", "4g"] });
  assert.deepEqual(displaySpecs({ ...base, cpu_cores: null, memory_gb: null, network_type: null, screen_width: 1280, screen_height: 800 }),
    { screen: "1280×800 · 2x", hardware: [] });

  const players = [
    base,
    { ...base, session_id: "b", display_name: "Maya", activity_state: "hanging_out", activity_label: "Lobby", game_slug: null, game_mode: "none", device_type: "mobile", os_name: "iOS", browser_name: "Safari" },
    { ...base, session_id: "c", display_name: "Lee", game_slug: "strike_zone", activity_label: "Strike Zone", game_mode: "dual" },
  ];
  assert.equal(filterPlayers(players, "all", "").length, 3);
  assert.deepEqual(filterPlayers(players, "hanging_out", "").map((p) => p.session_id), ["b"]);
  assert.deepEqual(filterPlayers(players, "dual", "").map((p) => p.session_id), ["c"]);
  assert.deepEqual(filterPlayers(players, "1v1", "").map((p) => p.session_id), ["s"]);
  assert.deepEqual(filterPlayers(players, "all", "safari").map((p) => p.session_id), ["b"]);
  assert.deepEqual(filterPlayers(players, "all", "strike").map((p) => p.session_id), ["c"]);
});

test("#193 player identity shows the OAuth name, falls back to email, and leaves guests alone", async () => {
  const { playerIdentity } = await import("../client/src/presence/presenceModel.ts");
  const signedIn = { ...base, user_id: 7, account_type: "google", provider_label: "Google", display_name: "NeonLynx" };
  assert.deepEqual(playerIdentity({ ...signedIn, oauth_name: "Jordan Realname", email: "jordan@example.com" }),
    { gameName: "NeonLynx", actualName: "Jordan Realname", email: "jordan@example.com" });
  assert.deepEqual(playerIdentity({ ...signedIn, oauth_name: null, email: "legacy@example.com" }),
    { gameName: "NeonLynx", actualName: "legacy@example.com", email: "legacy@example.com" });
  assert.deepEqual(playerIdentity({ ...signedIn, oauth_name: "  ", email: "legacy@example.com" }).actualName, "legacy@example.com");
  assert.deepEqual(playerIdentity({ ...signedIn, oauth_name: "Only Name", email: null }),
    { gameName: "NeonLynx", actualName: "Only Name", email: null });
  assert.deepEqual(playerIdentity({ ...signedIn, oauth_name: null, email: null }),
    { gameName: "NeonLynx", actualName: null, email: null });
  // Older servers omit the fields entirely.
  assert.equal(playerIdentity(signedIn).actualName, null);
  assert.deepEqual(playerIdentity({ ...base, oauth_name: "Nope", email: "nope@example.com" }),
    { gameName: "Guest Ace", actualName: null, email: null });
  assert.equal(playerIdentity({ ...signedIn, account_type: "guest", oauth_name: "Nope" }).actualName, null);
});

test("#193 Active Players search matches OAuth name and email", () => {
  const players = [
    { ...base, session_id: "a", user_id: 7, account_type: "google", provider_label: "Google", display_name: "NeonLynx", oauth_name: "Jordan Realname", email: "jordan@example.com" },
    { ...base, session_id: "b", user_id: 8, account_type: "facebook", provider_label: "Facebook", display_name: "PixelFox", oauth_name: null, email: "legacy@example.org" },
    { ...base, session_id: "c", display_name: "Guest Ace" },
  ];
  assert.deepEqual(filterPlayers(players, "all", "realname").map((p) => p.session_id), ["a"]);
  assert.deepEqual(filterPlayers(players, "all", "JORDAN@example").map((p) => p.session_id), ["a"]);
  assert.deepEqual(filterPlayers(players, "all", "legacy@").map((p) => p.session_id), ["b"]);
  assert.deepEqual(filterPlayers(players, "all", "pixelfox").map((p) => p.session_id), ["b"]);
});

test("story campaigns report solo play with distinct names", () => {
  for (const [screen, slug, title] of [["sunken","sunken_signal","Sunken Signal"], ["ember","ember_circuit","Ember Circuit"], ["skybound","skybound_courier","Skybound Courier"], ["archive","echoes_archive","Echoes of the Archive"]]) {
    assert.deepEqual(classifyActivity({screen}, {slug,label:title,playing:true,mode:"solo"}), {activity_state:"playing",activity_label:title,game_slug:slug,game_mode:"solo"});
    assert.deepEqual(classifyActivity({screen}, {slug,label:title,playing:false,mode:"solo"}), {activity_state:"hanging_out",activity_label:title,game_slug:slug,game_mode:"none"});
  }
});
