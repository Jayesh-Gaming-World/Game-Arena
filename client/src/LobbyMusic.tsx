import { Asset } from "expo-asset";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { getMusicVolume, isMusicMuted, setMusicMuted, subscribeAudioSettings } from "./audioSettings";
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
const position = { track: 0, time: 0 };

const FADE_IN_ON_MOUNT = 0.8;

const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

export function LobbyMusic({ volume = 0.35 }: { volume?: number } = {}) {
  const decksRef = useRef<Deck[]>([]);
  // Mute lives in the shared audio settings so the Settings panel stays in sync.
  const [muted, setMuted] = useState(isMusicMuted);
  const mutedRef = useRef(isMusicMuted());
  const musicVolumeRef = useRef(getMusicVolume());
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  useEffect(() => {
    if (Platform.OS !== "web" || typeof Audio === "undefined") {
      return;
    }
    const uri = (track: number) => Asset.fromModule(PLAYLIST[track].source).uri;
    const mountedAt = performance.now();
    let handover: Handover | null = null;
    let frame = 0;
    let disposed = false;

    const makeDeck = (track: number, time: number): Deck => {
      const audio = new Audio(uri(track));
      audio.preload = "auto";
      if (time > 0) {
        audio.currentTime = time;
      }
      audio.volume = 0;
      audio.muted = mutedRef.current;
      return { audio, track, gain: 0, startedAt: performance.now() };
    };

    const current = makeDeck(position.track, position.time);
    decksRef.current = [current];

    const play = (deck: Deck) => {
      // An ended deck must stay ended: play() would restart it from the beginning.
      if (!mutedRef.current && deck.audio.paused && !deck.audio.ended) {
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
        deck.audio.volume = Math.min(1, Math.max(0, level * deck.gain));
        deck.audio.muted = mutedRef.current;
      }
      // Keep trying while the browser still waits for a first click or key press.
      if (!mutedRef.current && decksRef.current.some((deck) => deck.audio.paused && !deck.audio.ended)) {
        if (now - mountedAt > 250) {
          playAll();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    playAll();
    window.addEventListener("pointerdown", playAll);
    window.addEventListener("keydown", playAll);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", playAll);
      window.removeEventListener("keydown", playAll);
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

  useEffect(() => {
    const sync = () => {
      musicVolumeRef.current = getMusicVolume();
      const next = isMusicMuted();
      if (next === mutedRef.current) {
        return;
      }
      mutedRef.current = next;
      setMuted(next);
      for (const deck of decksRef.current) {
        deck.audio.muted = next;
        if (!next && !deck.audio.ended) {
          void deck.audio.play().catch(() => undefined);
        }
      }
    };
    sync();
    return subscribeAudioSettings(sync);
  }, []);

  if (Platform.OS !== "web") {
    return null;
  }

  return (
    <View style={styles.dock} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={muted ? "Turn lobby music on" : "Turn lobby music off"}
        style={styles.button}
        onPress={() => {
          const next = !mutedRef.current;
          setMusicMuted(next);
          mutedRef.current = next;
          setMuted(next);
          for (const deck of decksRef.current) {
            deck.audio.muted = next;
            if (!next && !deck.audio.ended) {
              void deck.audio.play().catch(() => undefined);
            }
          }
        }}
      >
        <Text style={styles.label}>{muted ? "Music off" : "Music on"}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    position: "absolute",
    top: 10,
    left: 12,
    zIndex: 5,
  },
  button: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: "rgba(27, 18, 12, 0.72)",
    borderWidth: 1,
    borderColor: "#f0c36a",
  },
  label: {
    color: "#f6efe6",
    fontSize: 13,
    fontWeight: "700",
  },
});
