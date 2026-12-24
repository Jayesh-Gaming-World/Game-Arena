import { Asset } from "expo-asset";
import dartHit from "../assets/bullseye/dart-hit.mp3";
import { getGameVolume } from "./audioSettings";

// Bullseye dart impact: plays the short "thock" of a dart sticking in the board.
// Web only, like the lobby music; native clients stay silent.

// Seconds from the throw starting until the dart reaches the board. Must match LAND in BullseyeWorld.tsx.
export const DART_LAND_S = 0.72;

// A dart that lands past the outer rim misses the board (it strikes the cabinet or wall).
// Must match BOARD_EDGE in BullseyeWorld.tsx. Note: the ring between the scoring edge (radius 1)
// and the rim still scores "Miss" but the dart does stick in the board, so it gets the hit sound.
const BOARD_EDGE = 1.135;
const BOARD_CX = 300;
const BOARD_CY = 280;
const BOARD_R = 220;

export function dartSticksInBoard(x: number, y: number) {
  return Math.hypot((x - BOARD_CX) / BOARD_R, (y - BOARD_CY) / BOARD_R) <= BOARD_EDGE;
}

const HIT_VOLUME = 0.9;

// The only sound setting in the app is the lobby music "Music on / Music off" button, and its
// state lives inside LobbyMusic. When music is off the button's label is "Turn lobby music on",
// so the dart sound follows the same choice without changing LobbyMusic.
function soundMuted() {
  if (typeof document === "undefined") return false;
  return document.querySelector('[aria-label="Turn lobby music on"]') !== null;
}

let ctx: AudioContext | undefined;
let buffer: AudioBuffer | undefined;
let loading: Promise<void> | undefined;

function context() {
  if (typeof window === "undefined" || typeof AudioContext === "undefined") return undefined;
  ctx ??= new AudioContext();
  return ctx;
}

function load(audio: AudioContext) {
  loading ??= (async () => {
    try {
      const response = await fetch(Asset.fromModule(dartHit).uri);
      buffer = await audio.decodeAudioData(await response.arrayBuffer());
    } catch {
      loading = undefined;
    }
  })();
  return loading;
}

/** Call from a user gesture (the throw) so the browser lets the sound play, and to preload it. */
export function unlockDartHitSound() {
  const audio = context();
  if (!audio) return;
  void audio.resume().catch(() => undefined);
  void load(audio);
}

/** Plays the board impact. Does nothing while the lobby music is turned off. */
export function playDartHit() {
  const audio = context();
  if (!audio || soundMuted() || getGameVolume() <= 0) return;
  const start = () => {
    if (!buffer || soundMuted()) return;
    const source = audio.createBufferSource();
    source.buffer = buffer;
    // Small variation so five darts in a row don't sound identical.
    source.playbackRate.value = 0.95 + Math.random() * 0.1;
    const gain = audio.createGain();
    gain.gain.value = HIT_VOLUME * getGameVolume();
    source.connect(gain).connect(audio.destination);
    source.start();
  };
  if (buffer) start();
  // Only play late if decoding finishes within a short moment of the impact.
  else {
    const requested = performance.now();
    void load(audio).then(() => {
      if (performance.now() - requested < 150) start();
    });
  }
}
