// Synthesized arcade air-hockey sounds. They follow the Game volume and stay quiet while music is muted.
import { getGameVolume, isMusicMuted } from "../audioSettings";

type Ctx = AudioContext;

export function hyperPuckSounds() {
  let ctx: Ctx | undefined;
  let hiss: AudioBuffer | undefined;
  let lastClack = 0;

  function ready(): { audio: Ctx; level: number } | null {
    const Audio = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Audio) return null;
    ctx ??= new Audio();
    if (ctx.state === "suspended") void ctx.resume();
    const level = isMusicMuted() ? 0 : getGameVolume();
    return level > 0 ? { audio: ctx, level } : null;
  }

  function tone(from: number, to: number, duration: number, volume: number, delay = 0, type: OscillatorType = "sine") {
    const out = ready();
    if (!out) return;
    const { audio, level } = out;
    const at = audio.currentTime + delay;
    const osc = audio.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + duration);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(Math.max(0.001, volume * level), at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + duration);
    osc.connect(gain).connect(audio.destination);
    osc.start(at);
    osc.stop(at + duration);
  }

  function noise(frequency: number, duration: number, volume: number, delay = 0, q = 1.2) {
    const out = ready();
    if (!out) return;
    const { audio, level } = out;
    if (!hiss) {
      hiss = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
      const data = hiss.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    const at = audio.currentTime + delay;
    const source = audio.createBufferSource();
    source.buffer = hiss;
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = audio.createGain();
    gain.gain.setValueAtTime(Math.max(0.001, volume * level), at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + duration);
    source.connect(filter).connect(gain).connect(audio.destination);
    source.start(at);
    source.stop(at + duration);
  }

  return {
    unlock() {
      ready();
    },
    /** Acrylic clack: brighter and louder the faster the hit. */
    hit(speed: number) {
      const now = Date.now();
      if (now - lastClack < 45) return;
      lastClack = now;
      const power = Math.min(1, speed / 11);
      noise(2400 + power * 1800, 0.05, 0.25 + power * 0.6, 0, 2.5);
      tone(700 + power * 500, 300, 0.07, 0.12 + power * 0.22, 0, "triangle");
    },
    smash() {
      tone(150, 36, 0.45, 0.7);
      noise(600, 0.3, 0.55, 0, 0.6);
      tone(1400, 240, 0.22, 0.1, 0, "sawtooth");
    },
    wall(speed: number) {
      const power = Math.min(1, speed / 11);
      noise(1500, 0.045, 0.12 + power * 0.4, 0, 3);
      tone(360, 190, 0.06, 0.08 + power * 0.2, 0, "square");
    },
    count() {
      tone(660, 660, 0.12, 0.16, 0, "triangle");
    },
    drop() {
      tone(990, 990, 0.2, 0.18, 0, "triangle");
      noise(1900, 0.07, 0.3, 0.05, 3);
    },
    goal(mine: boolean) {
      // Neon goal horn, then a synth chime for your goals.
      for (const hz of mine ? [233, 294, 349] : [175, 208, 262]) {
        tone(hz, hz * 0.99, 0.75, 0.09, 0, "sawtooth");
      }
      noise(900, 0.9, 0.18, 0.05, 0.5);
      (mine ? [784, 988, 1175, 1568] : [392, 330, 262]).forEach((hz, i) => tone(hz, hz, 0.24, 0.11, 0.2 + i * 0.09, "triangle"));
    },
    victory() {
      [523, 659, 784, 1047, 784, 1047, 1319].forEach((hz, i) => tone(hz, hz, i === 6 ? 0.8 : 0.2, 0.14, i * 0.13, "triangle"));
      noise(3000, 1.4, 0.15, 0.8, 0.5);
    },
    defeat() {
      [392, 370, 349, 262].forEach((hz, i) => tone(hz, hz * 0.97, i === 3 ? 0.9 : 0.28, 0.13, i * 0.26, "sawtooth"));
    },
    close() {
      void ctx?.close();
      ctx = undefined;
    },
  };
}
