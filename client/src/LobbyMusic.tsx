import { Asset } from "expo-asset";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import lobbyMusic from "../assets/lobby-lounge.mp3";

export function LobbyMusic({ volume = 0.35 }: { volume?: number } = {}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof Audio === "undefined") {
      return;
    }
    const uri = Asset.fromModule(lobbyMusic).uri;
    const audio = new Audio(uri);
    audio.loop = true;
    audio.volume = volume;
    audio.muted = mutedRef.current;
    audioRef.current = audio;
    const play = () => {
      if (!mutedRef.current) {
        void audio.play().catch(() => undefined);
      }
    };
    play();
    window.addEventListener("pointerdown", play);
    window.addEventListener("keydown", play);
    return () => {
      window.removeEventListener("pointerdown", play);
      window.removeEventListener("keydown", play);
      audio.pause();
      audioRef.current = null;
    };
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
          mutedRef.current = next;
          setMuted(next);
          const audio = audioRef.current;
          if (audio) {
            audio.muted = next;
            if (!next) {
              void audio.play().catch(() => undefined);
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
