import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { launch, MAX_HULL, newGame, type Game, type GameEvent, type Input, type PowerKind } from "./galaxy";
import { GalaxyStage } from "./GalaxyStage";
import { POWER_COLORS } from "./GalaxyWorld";
import { GameFrame, MaximizeButton } from "./GameFrame";

const BEST_KEY = "galaxy-blitz-best";
const POWER_NAMES: Record<Exclude<PowerKind, "repair">, string> = { spread: "Wide shot", rapid: "Rapid fire", shield: "Shield" };

export type GalaxyReport = { kills: number; bosses: number; gameFinished: boolean; score: number };

function snapshot(game: Game) {
  return {
    phase: game.phase,
    score: game.score,
    wave: game.wave,
    hull: game.hull,
    bossShare: game.boss ? Math.max(0, game.boss.hp / game.boss.maxHp) : null,
    spread: Math.ceil(game.power.spread),
    rapid: Math.ceil(game.power.rapid),
    shield: Math.ceil(game.power.shield),
  };
}

export function GalaxyBlitz({ blocked, onProgress }: { blocked: boolean; onProgress?: (report: GalaxyReport) => void }) {
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef<Input>({ target: null, moveX: 0, moveZ: 0, firing: false });
  const reported = useRef({ kills: 0, bosses: 0 });
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const [paused, setPaused] = useState(false);
  const [banner, setBanner] = useState("");
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const bestRef = useRef(0);
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const { width } = useWindowDimensions();

  const game = gameRef.current;
  const input = inputRef.current;

  /** Sends what has happened since the last report to the daily challenges. */
  function report(gameFinished: boolean) {
    const current = gameRef.current;
    const kills = current.kills - reported.current.kills;
    const bosses = current.bosses - reported.current.bosses;
    if (!gameFinished && kills === 0 && bosses === 0) return;
    reported.current = { kills: current.kills, bosses: current.bosses };
    onProgressRef.current?.({ kills, bosses, gameFinished, score: current.score });
  }

  function start() {
    report(false);
    reported.current = { kills: 0, bosses: 0 };
    launch(game);
    input.target = null;
    input.firing = false;
    setNewBest(false);
    setPaused(false);
    setHud(snapshot(game));
    // Drop focus so Space fires instead of pressing the button again.
    if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
  }

  function onEvents(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "wave") setBanner(event.boss ? `Wave ${event.wave} · Mothership incoming` : `Wave ${event.wave}`);
      if (event.type === "clear") {
        setBanner(`Wave ${event.wave} cleared  +${event.wave * 100}`);
        report(false);
      }
      if (event.type === "over") {
        report(true);
        if (game.score > bestRef.current) {
          bestRef.current = game.score;
          setBest(game.score);
          setNewBest(true);
          void AsyncStorage.setItem(BEST_KEY, String(game.score)).catch(() => undefined);
        }
      }
    }
    setHud(snapshot(game));
  }

  useEffect(() => {
    void AsyncStorage.getItem(BEST_KEY)
      .then((value) => {
        bestRef.current = Number(value) || 0;
        setBest(bestRef.current);
      })
      .catch(() => undefined);
    const timer = setInterval(() => setHud(snapshot(gameRef.current)), 100);
    return () => {
      clearInterval(timer);
      report(false);
    };
  }, []);

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => setBanner(""), 1900);
    return () => clearTimeout(timer);
  }, [banner]);

  // Opening Challenges, How to play or Feedback pauses the fight.
  useEffect(() => {
    if (blocked && gameRef.current.phase === "playing") {
      input.firing = false;
      setPaused(true);
    }
  }, [blocked]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const held = new Set<string>();
    const steer = () => {
      const has = (...codes: string[]) => (codes.some((code) => held.has(code)) ? 1 : 0);
      inputRef.current.moveX = has("ArrowRight", "KeyD") - has("ArrowLeft", "KeyA");
      inputRef.current.moveZ = has("ArrowDown", "KeyS") - has("ArrowUp", "KeyW");
      if (inputRef.current.moveX || inputRef.current.moveZ) inputRef.current.target = null;
    };
    const release = () => {
      held.clear();
      steer();
      inputRef.current.firing = false;
    };
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (blockedRef.current || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (event.code === "KeyP" && gameRef.current.phase === "playing") {
        setPaused((value) => !value);
        return;
      }
      if (!/^(Space|Arrow(Up|Down|Left|Right)|Key[WASD])$/.test(event.code)) return;
      if (gameRef.current.phase !== "playing") return;
      event.preventDefault();
      if (event.code === "Space") inputRef.current.firing = true;
      else held.add(event.code);
      steer();
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") inputRef.current.firing = false;
      held.delete(event.code);
      steer();
    };
    const away = () => {
      release();
      if (gameRef.current.phase === "playing") setPaused(true);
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
  const small = width < 600;

  return (
    <GameFrame game="galaxy" gap={10}>
      <View>
        <View nativeID="galaxy-stage" style={[styles.stage, small && styles.stageTall]} accessibilityLabel="3D space shooter">
          <View nativeID={playing && !paused ? "galaxy-flying" : "galaxy-idle"} style={StyleSheet.absoluteFill}>
            <GalaxyStage game={game} input={input} paused={paused || blocked} onEvents={onEvents} />
          </View>

          {hud.phase !== "ready" ? (
            <View style={styles.hud} pointerEvents="none">
              <View>
                <Text style={styles.hudLabel}>SCORE</Text>
                <Text style={[styles.score, small && styles.scoreSmall]}>{hud.score}</Text>
              </View>
              <View style={styles.hudMiddle}>
                <Text style={styles.wave}>WAVE {hud.wave}</Text>
                {hud.bossShare !== null ? (
                  <View style={[styles.bossTrack, small && styles.bossTrackSmall]}>
                    <View style={[styles.bossFill, { width: `${hud.bossShare * 100}%` }]} />
                  </View>
                ) : null}
              </View>
              <View style={styles.hullBox}>
                <Text style={styles.hudLabel}>HULL</Text>
                <View style={styles.hull}>
                  {Array.from({ length: MAX_HULL }, (_, index) => (
                    <View key={index} style={[styles.pip, index < hud.hull && styles.pipFull]} />
                  ))}
                </View>
              </View>
            </View>
          ) : null}

          {playing ? (
            <View style={styles.powers} pointerEvents="none">
              {(["spread", "rapid", "shield"] as const).map((kind) =>
                hud[kind] > 0 ? (
                  <Text key={kind} style={[styles.power, { color: POWER_COLORS[kind], borderColor: POWER_COLORS[kind] }]}>
                    {POWER_NAMES[kind]} {hud[kind]}s
                  </Text>
                ) : null,
              )}
            </View>
          ) : null}

          {playing && banner ? (
            <View style={styles.bannerDock} pointerEvents="none">
              <Text style={[styles.banner, small && styles.bannerSmall]}>{banner}</Text>
            </View>
          ) : null}

          {hud.phase === "ready" ? (
            <View style={styles.overlay}>
              <Text style={[styles.title, small && styles.titleSmall]}>GALAXY BLITZ</Text>
              <Text style={styles.copy}>Blast asteroids and alien fighters. A mothership arrives every third wave.</Text>
              <Text style={styles.copy}>Move with the mouse or arrow keys. Hold the mouse button or Space to fire.</Text>
              <Pressable accessibilityRole="button" style={styles.button} onPress={start}>
                <Text style={styles.buttonLabel}>Launch</Text>
              </Pressable>
              {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
            </View>
          ) : null}
          {hud.phase === "over" ? (
            <View style={styles.overlay}>
              <Text style={[styles.title, small && styles.titleSmall]}>GAME OVER</Text>
              <Text style={styles.finalScore}>{hud.score}</Text>
              <Text style={styles.copy}>You reached wave {hud.wave}.</Text>
              <Text style={styles.best}>{newBest ? "New best score!" : `Best score ${best}`}</Text>
              <Pressable accessibilityRole="button" style={styles.button} onPress={start}>
                <Text style={styles.buttonLabel}>Play again</Text>
              </Pressable>
            </View>
          ) : null}
          {playing && paused ? (
            <View style={styles.overlay}>
              <Text style={[styles.title, small && styles.titleSmall]}>PAUSED</Text>
              <Pressable
                accessibilityRole="button"
                style={styles.button}
                onPress={() => {
                  setPaused(false);
                  if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
                }}
              >
                <Text style={styles.buttonLabel}>Resume</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
        <MaximizeButton />
      </View>
      <Text style={styles.hint}>Mouse or arrow keys (WASD) to fly. Hold the mouse button or Space to fire. P pauses.</Text>
    </GameFrame>
  );
}

const glow = { textShadowColor: "rgba(80, 170, 255, 0.9)", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 14 };

const styles = StyleSheet.create({
  stage: {
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#05060f",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#d9a441",
    overflow: "hidden",
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(72, 128, 255, 0.3)",
  },
  stageTall: { aspectRatio: 4 / 5 },
  // The right padding leaves the corner free for the maximize button.
  hud: { position: "absolute", top: 10, left: 14, right: 58, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  hudMiddle: { alignItems: "center", gap: 6 },
  hudLabel: { color: "#8fb4ff", fontSize: 11, fontWeight: "900", letterSpacing: 2 },
  score: { color: "#ffffff", fontSize: 28, fontWeight: "900", ...glow },
  scoreSmall: { fontSize: 20 },
  wave: { color: "#ffe2a8", fontSize: 14, fontWeight: "900", letterSpacing: 2 },
  bossTrack: { width: 260, height: 10, borderRadius: 5, borderWidth: 1, borderColor: "#ff7a9c", backgroundColor: "rgba(20, 4, 12, 0.8)", overflow: "hidden" },
  bossTrackSmall: { width: 120 },
  bossFill: { height: "100%", backgroundColor: "#ff2f63" },
  hullBox: { alignItems: "flex-end", gap: 5 },
  hull: { flexDirection: "row", gap: 5 },
  pip: { width: 22, height: 10, borderRadius: 3, borderWidth: 1, borderColor: "#5f79b8", transform: [{ skewX: "-20deg" }] },
  pipFull: { backgroundColor: "#54e6ff", borderColor: "#d6faff" },
  powers: { position: "absolute", left: 12, bottom: 10, flexDirection: "row", gap: 8 },
  power: { fontSize: 12, fontWeight: "900", borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: "rgba(8, 12, 28, 0.78)" },
  bannerDock: { position: "absolute", left: 0, right: 0, top: "34%", alignItems: "center" },
  banner: { color: "#ffffff", fontSize: 30, fontWeight: "900", letterSpacing: 3, textAlign: "center", ...glow },
  bannerSmall: { fontSize: 18 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, padding: 20, backgroundColor: "rgba(4, 6, 18, 0.62)" },
  title: { color: "#ffffff", fontSize: 46, fontWeight: "900", letterSpacing: 6, textAlign: "center", ...glow },
  titleSmall: { fontSize: 28, letterSpacing: 3 },
  copy: { color: "#dbe6ff", fontSize: 14, textAlign: "center", maxWidth: 520 },
  finalScore: { color: "#ffe2a8", fontSize: 44, fontWeight: "900" },
  best: { color: "#f0c36a", fontSize: 15, fontWeight: "800" },
  button: { marginTop: 6, backgroundColor: "#f08232", borderColor: "#ffd18a", borderWidth: 2, borderRadius: 14, paddingHorizontal: 44, paddingVertical: 12 },
  buttonLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 20 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
