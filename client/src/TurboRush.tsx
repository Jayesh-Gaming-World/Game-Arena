import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { launch, MAX_HULL, newGame, type Game, type GameEvent, type Input } from "./turbo";
import { TurboStage } from "./TurboStage";
import { GameFrame, MaximizeButton } from "./GameFrame";

const BEST_KEY = "turbo-rush-best";

export type TurboReport = { distance: number; nearMisses: number; gameFinished: boolean; score: number };

type Control = "left" | "right" | "boost" | "brake";

function snapshot(game: Game) {
  return {
    phase: game.phase,
    count: Math.ceil(game.timer / 0.8),
    score: game.score,
    km: (game.distance / 1000).toFixed(1),
    kmh: Math.round(game.speed * 3.6),
    topKmh: Math.round(game.topSpeed * 3.6),
    near: game.nearMisses,
    hull: game.hull,
    nitro: Math.round(game.nitro * 100),
    boosting: game.boosting,
  };
}

const blur = () => {
  if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
};

export function TurboRush({ blocked, onProgress }: { blocked: boolean; onProgress?: (report: TurboReport) => void }) {
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef<Input>({ steer: 0, targetX: null, boost: false, brake: false });
  const held = useRef(new Set<string>());
  const reported = useRef({ distance: 0, near: 0 });
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const [paused, setPaused] = useState(false);
  const [banner, setBanner] = useState<{ text: string; id: number } | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const bestRef = useRef(0);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const { width } = useWindowDimensions();

  const game = gameRef.current;
  const input = inputRef.current;

  /** Turns everything held on keys and on-screen buttons into the car's input. */
  function drive() {
    const keys = held.current;
    const has = (...names: string[]) => names.some((name) => keys.has(name));
    input.steer = (has("ArrowRight", "KeyD", "right") ? 1 : 0) - (has("ArrowLeft", "KeyA", "left") ? 1 : 0);
    input.boost = has("Space", "ArrowUp", "KeyW", "boost");
    input.brake = has("ArrowDown", "KeyS", "brake");
  }

  function release() {
    held.current.clear();
    input.targetX = null;
    drive();
  }

  function press(control: Control, down: boolean) {
    if (down) held.current.add(control);
    else held.current.delete(control);
    drive();
  }

  /** Sends what has happened since the last report to the daily challenges. */
  function report(gameFinished: boolean) {
    const current = gameRef.current;
    const distance = Math.floor(current.distance) - reported.current.distance;
    const nearMisses = current.nearMisses - reported.current.near;
    if (!gameFinished && distance <= 0 && nearMisses === 0) return;
    reported.current = { distance: Math.floor(current.distance), near: current.nearMisses };
    onProgressRef.current?.({ distance: Math.max(0, distance), nearMisses, gameFinished, score: current.score });
  }

  function start() {
    report(false);
    reported.current = { distance: 0, near: 0 };
    release();
    launch(game);
    setNewBest(false);
    setPaused(false);
    setBanner(null);
    setHud(snapshot(game));
    // Drop focus so Space boosts instead of pressing the button again.
    blur();
  }

  function say(text: string) {
    setBanner({ text, id: Date.now() + Math.random() });
  }

  function onEvents(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "go") say("GO!");
      if (event.type === "near") say(event.combo > 1 ? `Near miss x${event.combo}  +${event.points}` : `Near miss  +${event.points}`);
      if (event.type === "nitro") say("Nitro!");
      if (event.type === "checkpoint") {
        say(`${event.km} km checkpoint  +${event.points}`);
        report(false);
      }
      if (event.type === "crash" && event.hull > 0) say(event.hull === 1 ? "Crash! One more ends the run" : "Crash!");
      if (event.type === "over") {
        report(true);
        release();
        if (game.score > bestRef.current) {
          bestRef.current = game.score;
          setBest(game.score);
          setNewBest(true);
          void AsyncStorage.setItem(BEST_KEY, String(game.score)).catch(() => undefined);
        }
        setHud(snapshot(game));
      }
      if (event.type === "crash") setHud(snapshot(game));
    }
  }

  useEffect(() => {
    void AsyncStorage.getItem(BEST_KEY)
      .then((value) => {
        bestRef.current = Number(value) || 0;
        setBest(bestRef.current);
      })
      .catch(() => undefined);
    const timer = setInterval(() => setHud(snapshot(gameRef.current)), 80);
    return () => {
      clearInterval(timer);
      report(false);
    };
  }, []);

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => setBanner(null), 1300);
    return () => clearTimeout(timer);
  }, [banner]);

  const running = () => ["countdown", "playing"].includes(gameRef.current.phase);

  // Opening Challenges, How to play or Feedback pauses the race.
  useEffect(() => {
    if (blocked && running()) {
      release();
      setPaused(true);
    }
  }, [blocked]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (blockedRef.current || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (event.code === "KeyP" && running()) {
        setPaused((value) => !value);
        return;
      }
      if (!/^(Space|Arrow(Up|Down|Left|Right)|Key[WASD])$/.test(event.code) || !running()) return;
      event.preventDefault();
      held.current.add(event.code);
      inputRef.current.targetX = null;
      drive();
    };
    const keyUp = (event: KeyboardEvent) => {
      held.current.delete(event.code);
      drive();
    };
    const away = () => {
      release();
      if (running()) setPaused(true);
    };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", away);
    };
  }, []);

  const playing = hud.phase === "playing";
  const onRoad = hud.phase !== "ready" && hud.phase !== "over";
  const small = width < 600;

  const pad = (control: Control, label: string, name: string, wide = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      style={({ pressed }) => [styles.pad, small && styles.padSmall, wide && styles.padWide, pressed && styles.padDown]}
      onPressIn={() => press(control, true)}
      onPressOut={() => press(control, false)}
    >
      <Text style={[styles.padLabel, wide && styles.padLabelWide]} selectable={false}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <GameFrame game="turbo" gap={10}>
      <View>
        <View nativeID="turbo-stage" style={[styles.stage, small && styles.stageTall]} accessibilityLabel="3D racing game">
          <View style={StyleSheet.absoluteFill}>
            <TurboStage game={game} input={input} paused={paused || blocked} onEvents={onEvents} />
          </View>

          {onRoad ? (
            <View style={styles.hud} pointerEvents="none">
              <View style={styles.panel}>
                <Text style={styles.hudLabel}>SCORE</Text>
                <Text style={[styles.score, small && styles.scoreSmall]}>{hud.score}</Text>
              </View>
              <View style={[styles.panel, styles.center]}>
                <Text style={styles.hudLabel}>DISTANCE</Text>
                <Text style={[styles.distance, small && styles.scoreSmall]}>{hud.km} km</Text>
              </View>
              <View style={[styles.panel, styles.right]}>
                <Text style={styles.hudLabel}>CAR</Text>
                <View style={styles.hull}>
                  {Array.from({ length: MAX_HULL }, (_, index) => (
                    <View key={index} style={[styles.pip, small && styles.pipSmall, index < hud.hull && styles.pipFull]} />
                  ))}
                </View>
              </View>
            </View>
          ) : null}

          {onRoad ? (
            <View style={[styles.dash, small && styles.dashSmall]} pointerEvents="none">
              <View style={styles.speedBox}>
                <Text style={[styles.speed, small && styles.speedSmall]}>{hud.kmh}</Text>
                <Text style={styles.hudLabel}>KM/H</Text>
              </View>
              <View style={styles.nitroBox}>
                <Text style={[styles.hudLabel, hud.boosting && styles.boostingLabel]}>{hud.boosting ? "BOOST  x2 POINTS" : "NITRO"}</Text>
                <View style={[styles.nitroTrack, small && styles.nitroTrackSmall]}>
                  <View style={[styles.nitroFill, hud.boosting && styles.nitroBurning, { width: `${hud.nitro}%` }]} />
                </View>
              </View>
            </View>
          ) : null}

          {onRoad && banner ? (
            <View style={styles.bannerDock} pointerEvents="none">
              <Text style={[styles.banner, small && styles.bannerSmall]}>{banner.text}</Text>
            </View>
          ) : null}
          {hud.phase === "countdown" ? (
            <View style={styles.bannerDock} pointerEvents="none">
              <Text style={styles.countdown}>{hud.count}</Text>
            </View>
          ) : null}

          {onRoad && small ? (
            <View style={styles.pads} pointerEvents="box-none">
              <View style={styles.padGroup}>
                {pad("left", "‹", "Steer left")}
                {pad("right", "›", "Steer right")}
              </View>
              <View style={styles.padGroup}>
                {pad("brake", "BRAKE", "Brake", true)}
                {pad("boost", "BOOST", "Boost", true)}
              </View>
            </View>
          ) : null}

          {hud.phase === "ready" ? (
            <View style={styles.startDock} pointerEvents="box-none">
              <View style={[styles.card, small && styles.cardSmall]}>
                <Text style={[styles.title, small && styles.titleSmall]}>TURBO RUSH</Text>
                <Text style={styles.copy}>Race the coast at sunset. Dodge the traffic, skim past cars for nitro, and boost.</Text>
                <Text style={styles.copy}>
                  {small ? "Use the arrows or drag to steer. Hold Boost for speed." : "Arrows or A and D steer. Space or Up boosts. Down brakes."}
                </Text>
                <Pressable accessibilityRole="button" style={styles.button} onPress={start}>
                  <Text style={styles.buttonLabel}>Start race</Text>
                </Pressable>
                {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
              </View>
            </View>
          ) : null}
          {hud.phase === "over" ? (
            <View style={styles.overlay}>
              <Text style={[styles.title, small && styles.titleSmall]}>WRECKED</Text>
              <Text style={styles.finalScore}>{hud.score}</Text>
              <Text style={styles.copy}>
                {hud.km} km · top speed {hud.topKmh} km/h · {hud.near} near {hud.near === 1 ? "miss" : "misses"}
              </Text>
              <Text style={styles.best}>{newBest ? "New best score!" : `Best score ${best}`}</Text>
              <Pressable accessibilityRole="button" style={styles.button} onPress={start}>
                <Text style={styles.buttonLabel}>Play again</Text>
              </Pressable>
            </View>
          ) : null}
          {onRoad && paused ? (
            <View style={styles.overlay}>
              <Text style={[styles.title, small && styles.titleSmall]}>PAUSED</Text>
              <Pressable
                accessibilityRole="button"
                style={styles.button}
                onPress={() => {
                  setPaused(false);
                  blur();
                }}
              >
                <Text style={styles.buttonLabel}>Resume</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
        <MaximizeButton />
      </View>
      <Text style={styles.hint}>Arrows or A/D to steer, or drag on the road. Space or Up to boost, Down to brake. P pauses.</Text>
    </GameFrame>
  );
}

const shadow = { textShadowColor: "rgba(40, 6, 24, 0.9)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 };

const styles = StyleSheet.create({
  stage: {
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#3a1442",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#d9a441",
    overflow: "hidden",
    userSelect: "none",
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(255, 110, 70, 0.35)",
  },
  stageTall: { aspectRatio: 4 / 5 },
  // The right padding leaves the corner free for the maximize button.
  hud: { position: "absolute", top: 10, left: 10, right: 58, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  panel: { backgroundColor: "rgba(20, 6, 24, 0.55)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: "rgba(255, 190, 120, 0.3)" },
  center: { alignItems: "center" },
  right: { alignItems: "flex-end", gap: 5 },
  hudLabel: { color: "#ffc59a", fontSize: 11, fontWeight: "900", letterSpacing: 2 },
  score: { color: "#ffffff", fontSize: 28, fontWeight: "900", ...shadow },
  distance: { color: "#ffe2a8", fontSize: 24, fontWeight: "900", ...shadow },
  scoreSmall: { fontSize: 17 },
  hull: { flexDirection: "row", gap: 5, paddingVertical: 4 },
  pip: { width: 24, height: 11, borderRadius: 3, borderWidth: 1, borderColor: "#a2606a", transform: [{ skewX: "-20deg" }] },
  pipSmall: { width: 15 },
  pipFull: { backgroundColor: "#ff3b30", borderColor: "#ffd0c8" },
  dash: { position: "absolute", left: 12, right: 12, bottom: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  // Above the thumb buttons on a phone.
  dashSmall: { bottom: 84 },
  speedBox: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  speed: { color: "#ffffff", fontSize: 44, fontWeight: "900", fontStyle: "italic", ...shadow },
  speedSmall: { fontSize: 28 },
  nitroBox: { alignItems: "flex-end", gap: 5 },
  boostingLabel: { color: "#8fe0ff" },
  nitroTrack: { width: 240, height: 14, borderRadius: 7, borderWidth: 1, borderColor: "#8fd4ff", backgroundColor: "rgba(6, 14, 34, 0.8)", overflow: "hidden", transform: [{ skewX: "-18deg" }] },
  nitroTrackSmall: { width: 130 },
  nitroFill: { height: "100%", backgroundColor: "#1f9dff" },
  nitroBurning: { backgroundColor: "#7fe2ff" },
  bannerDock: { position: "absolute", left: 0, right: 0, top: "22%", alignItems: "center" },
  banner: { color: "#fff4dc", fontSize: 28, fontWeight: "900", fontStyle: "italic", letterSpacing: 1, textAlign: "center", ...shadow },
  bannerSmall: { fontSize: 18 },
  countdown: { marginTop: 44, color: "#ffffff", fontSize: 84, fontWeight: "900", fontStyle: "italic", ...shadow },
  pads: { position: "absolute", left: 8, right: 8, bottom: 10, flexDirection: "row", justifyContent: "space-between" },
  padGroup: { flexDirection: "row", gap: 8 },
  pad: { width: 62, height: 62, borderRadius: 31, borderWidth: 2, borderColor: "rgba(255, 220, 170, 0.75)", backgroundColor: "rgba(20, 6, 24, 0.55)", alignItems: "center", justifyContent: "center", userSelect: "none" },
  padSmall: { width: 58, height: 58 },
  padWide: { width: 70 },
  padDown: { backgroundColor: "rgba(240, 130, 50, 0.75)" },
  padLabel: { color: "#ffffff", fontSize: 34, fontWeight: "900", lineHeight: 36, userSelect: "none" },
  padLabelWide: { fontSize: 13, lineHeight: 16 },
  // The start card sits to one side so the car stays in view.
  startDock: { ...StyleSheet.absoluteFill, alignItems: "flex-start", justifyContent: "flex-start", padding: 14 },
  card: { maxWidth: 360, gap: 8, padding: 18, borderRadius: 16, alignItems: "center", backgroundColor: "rgba(26, 8, 30, 0.74)", borderWidth: 1, borderColor: "rgba(255, 190, 120, 0.45)" },
  cardSmall: { alignSelf: "center", padding: 12, gap: 6 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, padding: 20, backgroundColor: "rgba(24, 6, 22, 0.66)" },
  title: { color: "#ffffff", fontSize: 40, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textAlign: "center", ...shadow },
  titleSmall: { fontSize: 26, letterSpacing: 2 },
  copy: { color: "#ffe9dc", fontSize: 14, textAlign: "center", maxWidth: 520 },
  finalScore: { color: "#ffe2a8", fontSize: 44, fontWeight: "900" },
  best: { color: "#f0c36a", fontSize: 15, fontWeight: "800" },
  button: { marginTop: 4, backgroundColor: "#f08232", borderColor: "#ffd18a", borderWidth: 2, borderRadius: 14, paddingHorizontal: 40, paddingVertical: 12 },
  buttonLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 20 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
