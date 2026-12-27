import { roomRandom, useDuel } from "./club/arenaDuel";
import { StagePoster } from "./StagePoster";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { BoostBar } from "./boosts/BoostBar";
import { useBoosts } from "./boosts/useBoosts";
import { launch, MAX_HULL, newGame, type Game, type GameEvent, type Input, type PowerKind } from "./galaxy";
import { GalaxyStage } from "./GalaxyStage";
import { POWER_COLORS } from "./GalaxyWorld";
import { GameFrame, MaximizeButton, gameStageFrame } from "./GameFrame";
import { useSpacebarStartReplay } from "./useSpacebarStartReplay";
import { useGameSession } from "./gameSessionContext";
import { gainLife, HARDCORE_BADGE, HARDCORE_LOCK, hardcoreRun, maxLives, points } from "./hardcore";
import { HardcoreBadge, HardcoreToggle } from "./HardcoreControls";

const BEST_KEY = "galaxy-blitz-best";
const OVERCHARGE_SECONDS = 12;
const POWER_NAMES: Record<Exclude<PowerKind, "repair">, string> = { spread: "Wide shot", rapid: "Rapid fire", shield: "Shield" };

export type GalaxyReport = { kills: number; bosses: number; gameFinished: boolean; score: number };

function snapshot(game: Game) {
  return {
    phase: game.phase,
    score: game.score,
    wave: game.wave,
    hull: game.hull,
    hardcore: game.hardcore,
    bossShare: game.boss ? Math.max(0, game.boss.hp / game.boss.maxHp) : null,
    spread: Math.ceil(game.power.spread),
    rapid: Math.ceil(game.power.rapid),
    shield: Math.ceil(game.power.shield),
  };
}

export function GalaxyBlitz({ blocked, onProgress }: { blocked: boolean; onProgress?: (report: GalaxyReport) => void }) {
  const duel = useDuel("galaxy_blitz");
  const duelRef = useRef(duel);
  duelRef.current = duel;
  const [game] = useState(newGame);
  const [input] = useState<Input>({ target: null, moveX: 0, moveZ: 0, firing: false });
  const inputRef = useRef(input);
  const reported = useRef({ kills: 0, bosses: 0 });
  const reportRef = useRef(report);
  const [hud, setHud] = useState(() => snapshot(game));
  const [paused, setPaused] = useState(false);
  const [banner, setBanner] = useState("");
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  // Armed for the next Solo run; the run in progress keeps game.hardcore.
  const [armed, setArmed] = useState(false);
  const bestRef = useRef(0);
  const onlineHeld = !!duel && (!duel.live || !!duel.pauseState);
  const blockedRef = useRef(blocked);
  const boosts = useBoosts("galaxy_blitz");
  blockedRef.current = blocked || onlineHeld || !!boosts.pending;
  const held = useRef(new Set<string>());
  useEffect(() => {
    reportRef.current = report;
  });
  const { width, height } = useWindowDimensions();

  /** Sends what has happened since the last report to the daily challenges. */
  function report(gameFinished: boolean) {
    if (duel) return;
    const current = game;
    const kills = current.kills - reported.current.kills;
    const bosses = current.bosses - reported.current.bosses;
    if (!gameFinished && kills === 0 && bosses === 0) return;
    reported.current = { kills: current.kills, bosses: current.bosses };
    onProgress?.({ kills, bosses, gameFinished, score: current.score });
  }

  function start() {
    const input = inputRef.current;
    report(false);
    reported.current = { kills: 0, bosses: 0 };
    launch(game, undefined, hardcoreRun(armed, !!duel));
    boosts.newRun();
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
        setBanner(`Wave ${event.wave} cleared  +${points(event.wave * 100, game.hardcore)}`);
        report(false);
      }
      if (event.type === "over") {
        report(true);
        if (!duel && game.score > bestRef.current) {
          bestRef.current = game.score;
          setBest(game.score);
          setNewBest(true);
          void AsyncStorage.setItem(BEST_KEY, String(game.score)).catch(() => undefined);
        }
      }
    }
    // A held online run keeps the score it last showed and reported.
    if (!duelRef.current || duelRef.current.live) setHud(snapshot(game));
  }

  useEffect(() => {
    if (!duel || blocked) return;
    duel.ready();
    if (!duel.live || game.phase !== "ready") return;
    inputRef.current.target = null;
    inputRef.current.firing = false;
    launch(game, {
      wave: roomRandom(duel.room + "/waves"),
      drops: roomRandom(duel.room + "/drops"),
      fragments: roomRandom(duel.room + "/fragments"),
      fire: roomRandom(duel.room + "/fire"),
    });
  }, [duel, duel?.live, blocked, game]);

  useEffect(() => {
    if (duel?.live && hud.phase !== "ready") duel.progress(hud.score, hud.phase === "over");
  }, [duel, duel?.live, hud.score, hud.phase]);

  useEffect(() => {
    if (!duel) void AsyncStorage.getItem(BEST_KEY)
      .then((value) => {
        bestRef.current = Number(value) || 0;
        setBest(bestRef.current);
      })
      .catch(() => undefined);
    // Online, report the score in the same tick that shows it, and hold both once
    // the run is held, so the result matches what was on screen.
    const timer = setInterval(() => {
      if (duel && !duel.live) return;
      const next = snapshot(game);
      setHud(next);
      if (next.phase !== "ready") duel?.progress(next.score, next.phase === "over");
    }, 100);
    return () => {
      clearInterval(timer);
      reportRef.current(false);
    };
  }, [duel, game]);

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => setBanner(""), 1900);
    return () => clearTimeout(timer);
  }, [banner]);

  // Opening Challenges, How to play or Feedback pauses the fight.
  useEffect(() => {
    if ((!blocked && !onlineHeld) || game.phase !== "playing") return;
    held.current.clear();
    inputRef.current.firing = false;
    inputRef.current.moveX = inputRef.current.moveZ = 0;
  }, [blocked, onlineHeld, game]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const input = inputRef.current;
    const keys = held.current;
    const steer = () => {
      const has = (...codes: string[]) => (codes.some((code) => keys.has(code)) ? 1 : 0);
      input.moveX = has("ArrowRight", "KeyD") - has("ArrowLeft", "KeyA");
      input.moveZ = has("ArrowDown", "KeyS") - has("ArrowUp", "KeyW");
      if (input.moveX || input.moveZ) input.target = null;
    };
    const release = () => {
      keys.clear();
      steer();
      input.firing = false;
    };
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (blockedRef.current || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (!duel && event.code === "KeyP" && game.phase === "playing") {
        setPaused((value) => !value);
        return;
      }
      if (!/^(Space|Arrow(Up|Down|Left|Right)|Key[WASD])$/.test(event.code)) return;
      if (game.phase !== "playing") return;
      event.preventDefault();
      if (event.code === "Space") input.firing = true;
      else keys.add(event.code);
      steer();
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") input.firing = false;
      keys.delete(event.code);
      if (!blockedRef.current) steer();
    };
    const away = () => {
      release();
      if (!duel && game.phase === "playing") setPaused(true);
    };
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", away);
    };
  }, [duel, game]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const style = document.createElement("style");
    style.id = "galaxy-maximize-style";
    style.textContent = GALAXY_MAXIMIZE_CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  // Space launches from the ready card and plays again after Game over (without firing).
  useSpacebarStartReplay(!duel && (hud.phase === "ready" || hud.phase === "over"), start, blocked);

  const playing = hud.phase === "playing";
  useGameSession(duel ? (duel.live ? "online" : "idle") : playing ? "solo" : "idle", {
    summarize: () => `${game.hardcore ? HARDCORE_BADGE + " · " : ""}${game.score} points · Wave ${game.wave}`,
  });
  const short = Platform.OS === "web" && height <= 500;
  const small = width < 600 || short;

  return (
    <GameFrame game="galaxy" gap={10}>
      <View nativeID="galaxy-stage-wrap">
        <View nativeID="galaxy-stage" style={[styles.stage, small && styles.stageTall]} accessibilityLabel="3D space shooter">
          <View nativeID={playing && !paused ? "galaxy-flying" : "galaxy-idle"} style={StyleSheet.absoluteFill}>
            <StagePoster source={require("../assets/arena/galaxy-blitz.jpg")} />
            <GalaxyStage game={game} input={input} paused={duel ? onlineHeld : paused || blocked || !!boosts.pending} onEvents={onEvents} />
          </View>

          <View style={styles.cockpit} pointerEvents="none" />
          <View style={[styles.bracket, styles.bracketTL]} pointerEvents="none" />
          <View style={[styles.bracket, styles.bracketBL]} pointerEvents="none" />
          <View style={[styles.bracket, styles.bracketBR]} pointerEvents="none" />

          {/* Short screens need the whole stage for the result card. */}
          {hud.phase !== "ready" && !(short && hud.phase === "over") ? (
            <View style={styles.hud} pointerEvents="none">
              <View style={styles.scoreColumn}>
                <View style={styles.hudChip}>
                  <Text style={styles.hudLabel}>SCORE</Text>
                  <Text style={[styles.score, small && styles.scoreSmall]}>{hud.score}</Text>
                </View>
                {hud.hardcore ? <HardcoreBadge id="galaxy-hardcore-badge" /> : null}
              </View>
              <View style={[styles.hudMiddle, styles.hudChip]}>
                <Text style={styles.wave}>WAVE {hud.wave}</Text>
                {hud.bossShare !== null ? (
                  <View style={[styles.bossTrack, small && styles.bossTrackSmall]}>
                    <View style={[styles.bossFill, { width: `${hud.bossShare * 100}%` }]} />
                  </View>
                ) : null}
              </View>
              <View style={[styles.hullBox, styles.hudChip]}>
                <Text style={styles.hudLabel}>HULL</Text>
                <View nativeID="galaxy-hull" style={styles.hull}>
                  {Array.from({ length: maxLives(MAX_HULL, hud.hardcore) }, (_, index) => (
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

          {!duel && hud.phase === "ready" ? (
            <View style={styles.overlay}>
              <View style={[styles.startCard, small && styles.startCardSmall, short && styles.startCardShort]}>
              {short ? null : <Text style={styles.eyebrow}>STARFIGHTER COMMAND</Text>}
              <Text style={[styles.title, small && styles.titleSmall]}>GALAXY BLITZ</Text>
              {short ? null : <View style={styles.titleRule} />}
              <Text style={styles.copy}>Blast asteroids and alien fighters. A mothership arrives every third wave.</Text>
              <Text style={styles.copy}>Touch and drag to fly and fire. With a keyboard, steer with arrows and hold Space.</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]} onPress={start}>
                <View style={styles.buttonShine} pointerEvents="none" />
                <Text style={styles.buttonLabel}>LAUNCH</Text>
              </Pressable>
              <HardcoreToggle value={armed} onChange={setArmed} />
              {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
              </View>
            </View>
          ) : null}
          {!duel && hud.phase === "over" ? (
            <View nativeID="galaxy-gameover" style={[styles.overlay, small && styles.overlaySmall]}>
              <Text style={[styles.title, small && styles.titleSmall]}>GAME OVER</Text>
              {hud.hardcore ? <View style={styles.badgeRow}><HardcoreBadge id="galaxy-result-badge" /></View> : null}
              <Text style={styles.finalScore}>{hud.score}</Text>
              <Text style={styles.copy}>You reached wave {hud.wave}.</Text>
              <Text style={styles.best}>{newBest ? "New best score!" : `Best score ${best}`}</Text>
              <Pressable accessibilityRole="button" style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]} onPress={start}>
                <View style={styles.buttonShine} pointerEvents="none" />
                <Text style={styles.buttonLabel}>PLAY AGAIN</Text>
              </Pressable>
              <HardcoreToggle value={armed} onChange={setArmed} />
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
      {!duel && playing ? (
        <BoostBar boosts={boosts} blocked={blocked} controls={{
          extra_life: { locked: hud.hardcore ? HARDCORE_LOCK : undefined, ready: hud.hull < MAX_HULL, apply: () => {
            game.hull = gainLife(game.hull, MAX_HULL, game.hardcore);
            setHud(snapshot(game));
          } },
          power_boost: { ready: hud.spread === 0 || hud.rapid === 0, active: Math.min(hud.spread, hud.rapid), apply: () => {
            game.power.spread = OVERCHARGE_SECONDS;
            game.power.rapid = OVERCHARGE_SECONDS;
            setHud(snapshot(game));
          } },
        }} />
      ) : null}
      <Text style={styles.hint}>Drag to fly and fire. Mouse or arrow keys (WASD) to fly. Hold the mouse button or Space to fire.{duel ? "" : " P pauses."}</Text>
    </GameFrame>
  );
}

const glow = { textShadowColor: "rgba(80, 170, 255, 0.9)", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 14 };

const GALAXY_MAXIMIZE_CSS = [
  "#galaxy-stage-wrap > #maximize-button {",
  "  background: linear-gradient(180deg, rgba(30, 60, 120, 0.92) 0%, rgba(8, 16, 40, 0.94) 100%) !important;",
  "  border: 1.5px solid rgba(120, 210, 255, 0.85) !important;",
  "  border-radius: 9px !important;",
  "  box-shadow: inset 0 1px 0 rgba(200, 235, 255, 0.35), 0 0 16px rgba(70, 170, 255, 0.45) !important;",
  "  transition: transform 120ms ease, box-shadow 120ms ease;",
  "}",
  "#galaxy-stage-wrap > #maximize-button:hover { transform: translateY(-1px); box-shadow: inset 0 1px 0 rgba(220, 245, 255, 0.5), 0 0 24px rgba(100, 200, 255, 0.75) !important; }",
  "#galaxy-stage-wrap > #maximize-button:active { transform: translateY(1px); }",
].join("\n");

const styles = StyleSheet.create({
  scoreColumn: { gap: 5, alignItems: "flex-start" },
  badgeRow: { flexDirection: "row", justifyContent: "center" },
  overlaySmall: { gap: 6, padding: 10 },
  cockpit: {
    ...StyleSheet.absoluteFill,
    boxShadow: "inset 0 0 120px rgba(2, 4, 16, 0.75), inset 0 40px 80px rgba(40, 90, 200, 0.10), inset 0 -50px 90px rgba(90, 40, 180, 0.14)",
  },
  bracket: { position: "absolute", width: 26, height: 26, borderColor: "rgba(120, 210, 255, 0.75)" },
  bracketTL: { top: 8, left: 8, borderTopWidth: 2, borderLeftWidth: 2, borderTopLeftRadius: 8 },
  bracketBL: { bottom: 8, left: 8, borderBottomWidth: 2, borderLeftWidth: 2, borderBottomLeftRadius: 8 },
  bracketBR: { bottom: 8, right: 8, borderBottomWidth: 2, borderRightWidth: 2, borderBottomRightRadius: 8 },
  hudChip: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 10,
    backgroundColor: "rgba(6, 12, 32, 0.55)",
    borderWidth: 1,
    borderColor: "rgba(110, 180, 255, 0.35)",
    boxShadow: "inset 0 1px 0 rgba(180, 220, 255, 0.18), 0 0 18px rgba(60, 130, 255, 0.18)",
  },
  startCard: {
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 44,
    paddingVertical: 26,
    borderRadius: 22,
    backgroundColor: "rgba(6, 10, 30, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(120, 190, 255, 0.45)",
    boxShadow: "inset 0 1px 0 rgba(200, 230, 255, 0.25), 0 20px 60px rgba(0, 0, 0, 0.55), 0 0 50px rgba(70, 120, 255, 0.28)",
  },
  startCardSmall: { paddingHorizontal: 18, paddingVertical: 18, borderRadius: 18 },
  startCardShort: { paddingVertical: 8, gap: 5 },
  eyebrow: { color: "#7fd8ff", fontSize: 11, fontWeight: "900", letterSpacing: 5 },
  titleRule: { width: 180, height: 2, borderRadius: 1, backgroundColor: "rgba(120, 200, 255, 0.7)", boxShadow: "0 0 12px rgba(90, 180, 255, 0.9)", marginBottom: 2 },
  stage: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#05060f",
    boxShadow: "0 0 0 1px rgba(160, 210, 255, 0.35), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 44px rgba(72, 128, 255, 0.38)",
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
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, padding: 20, backgroundColor: "rgba(3, 5, 16, 0.42)" },
  title: { color: "#ffffff", fontSize: 46, fontWeight: "900", letterSpacing: 6, textAlign: "center", ...glow },
  titleSmall: { fontSize: 28, letterSpacing: 3 },
  copy: { color: "#dbe6ff", fontSize: 14, textAlign: "center", maxWidth: 520 },
  finalScore: { color: "#ffe2a8", fontSize: 44, fontWeight: "900" },
  best: { color: "#f0c36a", fontSize: 15, fontWeight: "800" },
  button: {
    marginTop: 6,
    backgroundColor: "#1f7fe0",
    borderColor: "#9fe3ff",
    borderWidth: 2,
    borderRadius: 12,
    paddingHorizontal: 48,
    paddingVertical: 12,
    overflow: "hidden",
    alignItems: "center",
    boxShadow: "inset 0 2px 0 rgba(220, 245, 255, 0.55), inset 0 -4px 0 rgba(8, 40, 110, 0.6), 0 8px 22px rgba(0, 0, 0, 0.45), 0 0 26px rgba(60, 170, 255, 0.55)",
  },
  buttonPressed: { transform: [{ translateY: 2 }], boxShadow: "inset 0 3px 8px rgba(4, 20, 70, 0.6), 0 0 14px rgba(60, 170, 255, 0.45)" },
  buttonShine: { position: "absolute", left: 8, right: 8, top: 3, height: "42%", borderRadius: 9, backgroundColor: "rgba(255, 255, 255, 0.18)" },
  buttonLabel: { color: "#f2fbff", fontWeight: "900", fontSize: 19, letterSpacing: 3 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
