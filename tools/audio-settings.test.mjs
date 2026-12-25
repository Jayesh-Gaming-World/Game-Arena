import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

// Game sound effects must be controlled only by the Game volume setting.
// Music follows only the Settings Music volume slider (0% = off).
const SRC = new URL("../client/src/", import.meta.url).pathname;
const require = createRequire(new URL("../client/package.json", import.meta.url));
const ts = require("typescript");

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

const files = walk(SRC);

test("no game or sound-effect module reads the old lobby music mute", () => {
  const offenders = [];
  for (const file of files) {
    const name = file.split("/").pop();
    if (name === "audioSettings.ts") continue;
    const text = readFileSync(file, "utf8");
    if (/isMusicMuted|musicMuted|soundMuted|Turn lobby music on|MUSIC_MUTED_KEY/.test(text)) {
      offenders.push(file.slice(SRC.length));
    }
  }
  assert.deepEqual(offenders, []);
});

test("the Music on / Music off button is gone from the UI", () => {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /Turn lobby music (on|off)|"Music off" : "Music on"/, file.slice(SRC.length));
  }
});

test("every sound-effect module scales by the Game volume", () => {
  const sfx = files.filter((f) => /[sS]ound\.ts$/.test(f));
  assert.ok(sfx.length >= 5, `expected the sound modules, found ${sfx.length}`);
  for (const file of sfx) {
    assert.match(readFileSync(file, "utf8"), /getGameVolume\(\)/, file.slice(SRC.length));
  }
});

// ---- Behaviour of the shared audio settings in a simulated browser ----

function makeBrowser(initialLocal = {}, initialCookies = {}) {
  const local = new Map(Object.entries(initialLocal));
  const cookies = new Map(Object.entries(initialCookies));
  const localStorage = {
    getItem: (k) => (local.has(k) ? local.get(k) : null),
    setItem: (k, v) => void local.set(k, String(v)),
    removeItem: (k) => void local.delete(k),
  };
  const document = {
    get cookie() {
      return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(str) {
      const [pair, ...attrs] = str.split(";");
      const [name, ...rest] = pair.trim().split("=");
      const expired = attrs.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (expired) cookies.delete(name);
      else cookies.set(name, rest.join("="));
    },
  };
  const window = { addEventListener() {}, AudioContext: undefined };
  return { local, cookies, localStorage, document, window };
}

const source = readFileSync(join(SRC, "audioSettings.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
}).outputText;

function load(browser) {
  const module = { exports: {} };
  const fakeRequire = (name) => {
    if (name === "react-native") return { Platform: { OS: "web" } };
    if (name === "react") return { useEffect() {}, useState: (v) => [v, () => {}] };
    if (name === "@react-native-async-storage/async-storage") return { default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } };
    throw new Error("unexpected import " + name);
  };
  const fn = new Function("require", "module", "exports", "localStorage", "document", "window", "location", compiled);
  fn(fakeRequire, module, module.exports, browser.localStorage, browser.document, browser.window, { protocol: "https:" });
  return module.exports;
}

test("saved Music and Game volumes, including 0, are restored from storage", () => {
  const b = makeBrowser({ arena_music_volume: "0", arena_game_volume: "35" });
  const a = load(b);
  assert.equal(a.getMusicVolume(), 0);
  assert.equal(a.getGameVolume(), 0.35);
  assert.equal(b.cookies.get("arena_music_volume"), "0");
  assert.equal(b.cookies.get("arena_game_volume"), "35");
});

test("volumes are restored from cookies when site storage is empty", () => {
  const a = load(makeBrowser({}, { arena_music_volume: "20", arena_game_volume: "0" }));
  assert.equal(a.getMusicVolume(), 0.2);
  assert.equal(a.getGameVolume(), 0);
});

test("changing volumes saves them to localStorage and cookies", () => {
  const b = makeBrowser();
  const a = load(b);
  a.setMusicVolume(0);
  a.setGameVolume(0.4);
  assert.equal(b.local.get("arena_music_volume"), "0");
  assert.equal(b.cookies.get("arena_music_volume"), "0");
  assert.equal(b.local.get("arena_game_volume"), "40");
  assert.equal(b.cookies.get("arena_game_volume"), "40");
  const again = load(makeBrowser(Object.fromEntries(b.local), Object.fromEntries(b.cookies)));
  assert.equal(again.getMusicVolume(), 0);
  assert.equal(again.getGameVolume(), 0.4);
});

test("an old Music off choice migrates to Music volume 0 and stays off until the slider is raised", () => {
  const b = makeBrowser({ arena_music_muted: "1", arena_music_volume: "80", arena_game_volume: "60" });
  const a = load(b);
  assert.equal(a.getMusicVolume(), 0);
  assert.equal(a.getGameVolume(), 0.6, "game sound effects are not affected by the old music mute");
  assert.equal(b.local.get("arena_music_volume"), "0");
  assert.equal(b.cookies.get("arena_music_volume"), "0");
  // Reload before touching the slider: still off.
  assert.equal(load(makeBrowser(Object.fromEntries(b.local))).getMusicVolume(), 0);
  a.setMusicVolume(0.5);
  assert.equal(a.getMusicVolume(), 0.5);
  assert.equal(b.local.has("arena_music_muted"), false);
  assert.equal(b.cookies.has("arena_music_muted"), false);
  assert.equal(load(makeBrowser(Object.fromEntries(b.local))).getMusicVolume(), 0.5);
});

test("an old Music off choice stored only in a cookie is migrated too", () => {
  const a = load(makeBrowser({}, { arena_music_muted: "1", arena_music_volume: "90" }));
  assert.equal(a.getMusicVolume(), 0);
});

test("music volume does not change game volume", () => {
  const a = load(makeBrowser({ arena_game_volume: "70" }));
  a.setMusicVolume(0);
  assert.equal(a.getGameVolume(), 0.7);
});
