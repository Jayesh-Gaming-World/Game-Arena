import { Asset } from "expo-asset";
import { useEffect, useRef } from "react";
import { isLowQualityMode, subscribeGraphicsQuality } from "./graphicsQuality";
import { Platform } from "react-native";
import { getMusicVolume, subscribeAudioSettings } from "./audioSettings";
import lobbyLounge from "../assets/lobby-lounge.mp3";
import firesideWaltz from "../assets/lobby/fireside-waltz.mp3";
import midnightConcierge from "../assets/lobby/midnight-concierge.mp3";
import rooftopBossa from "../assets/lobby/rooftop-bossa.mp3";
import snowfallNocturne from "../assets/lobby/snowfall-nocturne.mp3";
import velvetLounge from "../assets/lobby/velvet-lounge.mp3";

type LobbyTrack = {
  title: string;
  source: number;
  /** Seconds before the end at which the next track starts fading in. */
  lead: number;
  /** Seconds the outgoing track takes to fade away once the next one starts. */
  fadeOut: number;
  /** Seconds the incoming track takes to reach full volume. */
  fadeIn: number;
};

// Played in this order, then round again. Each track hands over to the next with a soft crossfade.
// The synthesised tracks end on a ~2.5 s fade, so the next track rises while this one fades;
// the original lobby loop ends at full level, so it gets a shorter, quicker fade instead.
const PLAYLIST: LobbyTrack[] = [
  { title: "Lobby Lounge", source: lobbyLounge, lead: 1.2, fadeOut: 1.1, fadeIn: 1.2 },
  { title: "Velvet Lounge", source: velvetLounge, lead: 2.9, fadeOut: 2.1, fadeIn: 2.6 },
  { title: "Rooftop Bossa", source: rooftopBossa, lead: 2.8, fadeOut: 1.9, fadeIn: 2.5 },
  { title: "Fireside Waltz", source: firesideWaltz, lead: 2.8, fadeOut: 2.1, fadeIn: 2.5 },
  { title: "Snowfall Nocturne", source: snowfallNocturne, lead: 2.9, fadeOut: 2.3, fadeIn: 2.6 },
  { title: "Midnight Concierge", source: midnightConcierge, lead: 3.1, fadeOut: 2.0, fadeIn: 2.7 },
];

export const LOBBY_TRACK_TITLES = PLAYLIST.map((track) => track.title);

type Deck = { audio: HTMLAudioElement; track: number; gain: number; startedAt: number };

type Handover = {
  from: Deck;
  to: Deck;
  start: number;
  fadeOut: number;
  fadeIn: number;
};

// Kept outside the component: changing screens remounts it, and the music should carry on
// with the same soundtrack at the same spot.
let interacted = false;
const position = { track: 0, time: 0 };

const FADE_IN_ON_MOUNT = 0.8;

const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

export function LobbyMusic({ volume = 0.35 }: { volume?: number } = {}) {
  const decksRef = useRef<Deck[]>([]);
  // Music follows only the Settings Music volume slider (0% = silent).
  const musicVolumeRef = useRef(getMusicVolume());
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof Audio === "undefined") {
      return;
    }
    const uri = (track: number) => Asset.fromModule(PLAYLIST[track].source).uri;
    let mountedAt = 0;
    let pausedAt = 0;
    let handover: Handover | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const makeDeck = (track: number, time: number): Deck => {
      const audio = new Audio(uri(track));
      audio.preload = "auto";
      if (time > 0) {
        audio.currentTime = time;
      }
      audio.volume = 0;
      return { audio, track, gain: 0, startedAt: performance.now() };
    };

    const play = (deck: Deck) => {
      // An ended deck must stay ended: play() would restart it from the beginning.
      if (deck.audio.paused && !deck.audio.ended) {
        void deck.audio.play().catch(() => undefined);
      }
    };
    const playAll = () => {
      for (const deck of decksRef.current) {
        play(deck);
      }
    };

    const beginHandover = (from: Deck) => {
      const nextTrack = (from.track + 1) % PLAYLIST.length;
      const to = makeDeck(nextTrack, 0);
      const spec = PLAYLIST[from.track];
      handover = { from, to, start: performance.now(), fadeOut: spec.fadeOut, fadeIn: spec.fadeIn };
      decksRef.current = [from, to];
      play(to);
    };

    const tick = () => {
      if (disposed) {
        return;
      }
      const now = performance.now();
      // Base level (lobby 0.35, in games 0.16) scaled by the Music volume setting.
      const level = volumeRef.current * musicVolumeRef.current;
      const mountFade = ease((now - mountedAt) / 1000 / FADE_IN_ON_MOUNT);

      if (!handover) {
        const deck = decksRef.current[0];
        const audio = deck.audio;
        const spec = PLAYLIST[deck.track];
        const duration = audio.duration;
        const remaining = Number.isFinite(duration) ? duration - audio.currentTime : Infinity;
        if (audio.ended || remaining <= spec.lead) {
          beginHandover(deck);
        } else {
          deck.gain = mountFade;
        }
      }

      if (handover) {
        const { from, to } = handover;
        const elapsed = (now - handover.start) / 1000;
        const out = 1 - ease(elapsed / handover.fadeOut);
        const inn = ease(elapsed / handover.fadeIn);
        from.gain = from.audio.ended ? 0 : out * mountFade;
        to.gain = inn * mountFade;
        if ((elapsed >= handover.fadeOut || from.audio.ended) && elapsed >= handover.fadeIn) {
          from.audio.pause();
          from.audio.removeAttribute("src");
          decksRef.current = [to];
          handover = null;
        }
      }

      for (const deck of decksRef.current) {
        const target = Math.min(1, Math.max(0, level * deck.gain));
        if (deck.audio.volume !== target) deck.audio.volume = target;
      }
      // Only fades need frequent volume updates. Steady playback needs an occasional end check.
      timer = setTimeout(tick, handover || mountFade < 1 ? 32 : 250);
    };

    // Only create an audio element after a gesture, and never while starting muted.
    const sync = () => {
      // Low Quality (Data Saver) does not stream the lobby tracks (about 1 MB each).
      musicVolumeRef.current = isLowQualityMode() ? 0 : getMusicVolume();
      if (!interacted || disposed) return;
      if (!musicVolumeRef.current) {
        if (timer === undefined) return;
        pausedAt = performance.now();
        clearTimeout(timer);
        timer = undefined;
        for (const deck of decksRef.current) deck.audio.pause();
        return;
      }
      if (!decksRef.current.length) {
        decksRef.current = [makeDeck(position.track, position.time)];
      }
      if (timer === undefined) {
        mountedAt = performance.now();
        if (handover) handover.start += mountedAt - pausedAt;
        timer = setTimeout(tick, 0);
      }
      playAll();
    };
    const activate = () => {
      interacted = true;
      sync();
    };
    const unsubscribe = subscribeAudioSettings(sync);
    const unsubscribeQuality = subscribeGraphicsQuality(sync);
    sync();
    window.addEventListener("pointerdown", activate);
    window.addEventListener("keydown", activate);
    window.addEventListener("click", activate);

    return () => {
      disposed = true;
      unsubscribe();
      unsubscribeQuality();
      clearTimeout(timer);
      window.removeEventListener("pointerdown", activate);
      window.removeEventListener("keydown", activate);
      window.removeEventListener("click", activate);
      // Remember the track that is taking over, so the next screen continues from there.
      const keep = handover ? handover.to : decksRef.current[0];
      if (keep) {
        position.track = keep.track;
        position.time = keep.audio.ended ? 0 : keep.audio.currentTime;
      }
      for (const deck of decksRef.current) {
        deck.audio.pause();
        deck.audio.removeAttribute("src");
      }
      decksRef.current = [];
    };
  }, []);

  // No on-screen music button: Music volume lives in Settings.
  return null;
}
