// Turbo Rush sound effects, synthesized with Web Audio (no audio files).
//
// - Nitro boost: a turbo spool + jet afterburner ignition. A low kick thump, a filtered
//   noise whoosh that sweeps upward, and a resonant whine that rises in pitch.
// - Near miss: a high-speed Doppler car-pass whoosh (bandpass noise sweeping down fast)
//   layered with a short arcade zip/chime that climbs a little with the near-miss streak.
//
// Web only, like the other Game Arena effects; native clients stay silent. Every sound is
// scaled by the Game volume setting and stays silent while the lobby music is muted.

import { Platform } from "react-native";
import { getGameVolume, isMusicMuted } from "./audioSettings";

const MASTER_LEVEL = 0.9;
const NITRO_COOLDOWN = 0.22;
const NEAR_COOLDOWN = 0.07;

type TurboSounds = {
  /** Call from a user gesture (or rely on the first pointer/key press) so audio can start. */
  unlock(): void;
  nitro(): void;
  nearMiss(combo?: number): void;
  /** Stops listening for the unlock gesture and closes the audio context. */
  dispose(): void;
};

function silent(): TurboSounds {
  return { unlock() {}, nitro() {}, nearMiss() {}, dispose() {} };
}

export function createTurboSounds(): TurboSounds {
  if (Platform.OS !== "web" || typeof window === "undefined") return silent();
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return silent();

  let ctx: AudioContext | undefined;
  let master: GainNode | undefined;
  let noiseBuffer: AudioBuffer | undefined;
  let lastNitro = -Infinity;
  let lastNear = -Infinity;
  let disposed = false;

  function ready() {
    if (disposed) return undefined;
    try {
      if (!ctx) {
        ctx = new Ctor!();
        // Gentle limiter so layered sounds stay punchy without clipping.
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -8;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.12;
        master = ctx.createGain();
        master.gain.value = MASTER_LEVEL;
        master.connect(limiter).connect(ctx.destination);
        const length = Math.ceil(ctx.sampleRate * 2);
        noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      return ctx;
    } catch {
      return undefined;
    }
  }

  const gesture = () => {
    ready();
  };
  const gestureOptions = { capture: true, passive: true } as AddEventListenerOptions;
  window.addEventListener("pointerdown", gesture, gestureOptions);
  window.addEventListener("touchstart", gesture, gestureOptions);
  window.addEventListener("keydown", gesture, gestureOptions);

  function audible() {
    return !disposed && !isMusicMuted() && getGameVolume() > 0;
  }

  /** Punchy attack, exponential decay to silence. */
  function envelope(audio: AudioContext, start: number, peak: number, attack: number, duration: number) {
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    gain.connect(master!);
    return gain;
  }

  function noise(audio: AudioContext, start: number, duration: number) {
    const source = audio.createBufferSource();
    source.buffer = noiseBuffer!;
    source.loop = true;
    source.start(start, Math.random() * 1.5);
    source.stop(start + duration + 0.02);
    return source;
  }

  function nitro() {
    if (!audible()) return;
    const audio = ready();
    if (!audio || audio.state !== "running") return;
    const now = audio.currentTime;
    if (now - lastNitro < NITRO_COOLDOWN) return;
    lastNitro = now;
    const level = getGameVolume();
    try {
      // Low-end kick: a quick pitch drop gives the ignition its punch.
      const kick = audio.createOscillator();
      kick.type = "sine";
      kick.frequency.setValueAtTime(150, now);
      kick.frequency.exponentialRampToValueAtTime(42, now + 0.22);
      kick.connect(envelope(audio, now, 0.85 * level, 0.004, 0.32));
      kick.start(now);
      kick.stop(now + 0.34);

      // Afterburner whoosh: noise through a bandpass that sweeps up, then falls away.
      const whoosh = noise(audio, now, 0.85);
      const band = audio.createBiquadFilter();
      band.type = "bandpass";
      band.Q.value = 0.9;
      band.frequency.setValueAtTime(320, now);
      band.frequency.exponentialRampToValueAtTime(3800, now + 0.28);
      band.frequency.exponentialRampToValueAtTime(1400, now + 0.85);
      whoosh.connect(band).connect(envelope(audio, now, 0.55 * level, 0.05, 0.85));

      // Turbo spool whine: sawtooth rising in pitch through a resonant lowpass.
      const whine = audio.createOscillator();
      whine.type = "sawtooth";
      whine.frequency.setValueAtTime(180, now);
      whine.frequency.exponentialRampToValueAtTime(1250, now + 0.55);
      whine.frequency.exponentialRampToValueAtTime(980, now + 0.8);
      const res = audio.createBiquadFilter();
      res.type = "lowpass";
      res.Q.value = 9;
      res.frequency.setValueAtTime(500, now);
      res.frequency.exponentialRampToValueAtTime(4200, now + 0.55);
      const shimmer = audio.createOscillator();
      shimmer.type = "sine";
      shimmer.frequency.setValueAtTime(360, now);
      shimmer.frequency.exponentialRampToValueAtTime(2500, now + 0.55);
      const whineGain = envelope(audio, now + 0.02, 0.16 * level, 0.12, 0.8);
      whine.connect(res).connect(whineGain);
      shimmer.connect(whineGain);
      whine.start(now);
      shimmer.start(now);
      whine.stop(now + 0.84);
      shimmer.stop(now + 0.84);
    } catch {
      // Sound is optional; never let it break the game.
    }
  }

  function nearMiss(combo = 1) {
    if (!audible()) return;
    const audio = ready();
    if (!audio || audio.state !== "running") return;
    const now = audio.currentTime;
    if (now - lastNear < NEAR_COOLDOWN) return;
    lastNear = now;
    const level = getGameVolume();
    // Streaks climb in pitch, capped so long combos stay pleasant.
    const lift = Math.pow(2, Math.min(6, Math.max(0, combo - 1)) / 12);
    try {
      // Doppler pass: bandpass noise rushing from high to low.
      const pass = noise(audio, now, 0.34);
      const band = audio.createBiquadFilter();
      band.type = "bandpass";
      band.Q.value = 1.6;
      band.frequency.setValueAtTime(4200, now);
      band.frequency.exponentialRampToValueAtTime(520, now + 0.26);
      const low = audio.createBiquadFilter();
      low.type = "highpass";
      low.frequency.value = 300;
      pass.connect(band).connect(low).connect(envelope(audio, now, 0.7 * level, 0.012, 0.34));

      // Body of the passing car: a short low sweep.
      const body = audio.createOscillator();
      body.type = "triangle";
      body.frequency.setValueAtTime(260, now);
      body.frequency.exponentialRampToValueAtTime(90, now + 0.22);
      body.connect(envelope(audio, now, 0.22 * level, 0.01, 0.24));
      body.start(now);
      body.stop(now + 0.26);

      // Rewarding arcade zip: quick upward chirp, then a bright chime.
      const zip = audio.createOscillator();
      zip.type = "square";
      zip.frequency.setValueAtTime(900 * lift, now + 0.02);
      zip.frequency.exponentialRampToValueAtTime(1900 * lift, now + 0.1);
      const zipTone = audio.createBiquadFilter();
      zipTone.type = "lowpass";
      zipTone.frequency.value = 5200;
      zip.connect(zipTone).connect(envelope(audio, now + 0.02, 0.07 * level, 0.006, 0.12));
      zip.start(now + 0.02);
      zip.stop(now + 0.15);

      [1, 1.5].forEach((ratio, index) => {
        const at = now + 0.08 + index * 0.055;
        const chime = audio.createOscillator();
        chime.type = "triangle";
        chime.frequency.value = 1320 * lift * ratio;
        chime.connect(envelope(audio, at, (index ? 0.09 : 0.14) * level, 0.005, 0.26));
        chime.start(at);
        chime.stop(at + 0.28);
      });
    } catch {
      // Sound is optional; never let it break the game.
    }
  }

  return {
    unlock() {
      ready();
    },
    nitro,
    nearMiss,
    dispose() {
      disposed = true;
      window.removeEventListener("pointerdown", gesture, gestureOptions);
      window.removeEventListener("touchstart", gesture, gestureOptions);
      window.removeEventListener("keydown", gesture, gestureOptions);
      const audio = ctx;
      ctx = undefined;
      master = undefined;
      noiseBuffer = undefined;
      if (audio && audio.state !== "closed") void audio.close().catch(() => undefined);
    },
  };
}
