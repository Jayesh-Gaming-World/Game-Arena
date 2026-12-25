import { Platform } from "react-native";
import { Asset } from "expo-asset";
import dartThrow from "../assets/sounds/dart-throw.mp3";
import { getGameVolume } from "./audioSettings";

// Bullseye dart-throw whoosh. Web only, like the lobby music and Strike Zone effects;
// native clients stay silent.
// The level follows only the Game volume setting; the lobby music mute does not affect it.
//
// The clip is laid out on the throw timeline: it starts when the throw starts, stays
// quiet through the wind-up, swells as the arm swings forward and peaks just after the
// dart leaves the hand (0.3 s), so it is played at the moment the throw begins.

const VOLUME = 0.7;
let clip: HTMLAudioElement | undefined;

function webAudioAvailable() {
  return Platform.OS === "web" && typeof Audio !== "undefined" && typeof document !== "undefined";
}

function getClip() {
  if (!clip) {
    clip = new Audio(Asset.fromModule(dartThrow).uri);
    clip.preload = "auto";
    clip.volume = VOLUME * getGameVolume();
  }
  return clip;
}

/** Load the clip ahead of the first throw so it starts without delay. */
export function preloadDartThrow() {
  if (!webAudioAvailable()) return;
  try {
    getClip().load();
  } catch {
    // Sound is optional; never let it break the game.
  }
}

/** Play the whoosh for a dart that has just been thrown. */
export function playDartThrow() {
  if (!webAudioAvailable() || getGameVolume() <= 0) return;
  try {
    const audio = getClip();
    audio.pause();
    audio.currentTime = 0;
    audio.volume = VOLUME * getGameVolume();
    audio.muted = false;
    void audio.play().catch(() => undefined);
  } catch {
    // Sound is optional; never let it break the game.
  }
}
