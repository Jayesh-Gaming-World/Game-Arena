import { roomRandom, useDuel } from "./club/arenaDuel";
import { StagePoster } from "./StagePoster";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { extraLife, launch, MAX_HULL, newGame, OVERDRIVE_SECONDS, streakMultiplier, type Game, type GameEvent, type Input } from "./turbo";
import { BoostBar } from "./boosts/BoostBar";
import { useBoosts } from "./boosts/useBoosts";
import { GaragePanel } from "./garage/GaragePanel";
import { useGarage } from "./garage/useGarage";
import { rivalGap } from "./turboRival";
import { DEFAULT_TURBO_TRACK, onlineTurboTrack, TURBO_TRACKS, turboTrackById, type TurboTrackId } from "./turboTracks";
import { TurboStage } from "./TurboStage";
import { GameFrame, MaximizeButton, gameStageFrame } from "./GameFrame";
import { createTurboSounds } from "./turboSound";
import { useSpacebarStartReplay } from "./useSpacebarStartReplay";
import { useGameSession, useGameSessionVisible } from "./gameSessionContext";
import { HARDCORE_BADGE, HARDCORE_LOCK, hardcoreRun, maxLives } from "./hardcore";
import { HardcoreBadge, HardcoreToggle } from "./HardcoreControls";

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
    streak: game.streak,
    multiplier: streakMultiplier(game.streak),
    streakEnding: game.streakTime < 3,
    hull: game.hull,
    hardcore: game.hardcore,
    carBonus: game.carBonus,
    nitro: Math.round(game.nitro * 100),
    boosting: game.boosting,
    overdrive: Math.ceil(game.overdrive),
  };
}

const blur = () => {
  if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
};

export function TurboRush({ blocked, onProgress }: { blocked: boolean; onProgress?: (report: TurboReport) => void }) {
  const duel = useDuel("turbo_rush");
  const duelRef = useRef(duel);
  duelRef.current = duel;
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef<Input>({ steer: 0, targetX: null, boost: false, brake: false });
  const fingers = useRef(new Map<number, Control>());
  const held = useRef(new Set<string>());
  const reported = useRef({ distance: 0, near: 0 });
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const [gap, setGap] = useState({ text: "", short: "", marker: 50 });
  const [paused, setPaused] = useState(false);
  const [banner, setBanner] = useState<{ text: string; id: number } | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  // Armed for the next Solo run; the run in progress keeps game.hardcore.
  const [armed, setArmed] = useState(false);
  const bestRef = useRef(0);
  const sounds = useRef<ReturnType<typeof createTurboSounds> | null>(null);
  const wasBoosting = useRef(false);
  const onlineHeld = !!duel && (!duel.live || !!duel.pauseState);
  const blockedRef = useRef(blocked);
  const boosts = useBoosts("turbo_rush");
  // The shop can equip a car over this game, so reload once an overlay closes.
  const garage = useGarage(useGameSessionVisible() && !blocked);
  // Like the score multiplier, paint belongs to the run already in progress.
  const [runPaint, setRunPaint] = useState<string | null>(null);
  // Select the next Solo track in setup; a live race cannot change its theme.
  const [selectedTrack, setSelectedTrack] = useState<TurboTrackId>(DEFAULT_TURBO_TRACK);
  const [runTrack, setRunTrack] = useState<TurboTrackId>(DEFAULT_TURBO_TRACK);
  const [garageOpen, setGarageOpen] = useState(false);
  blockedRef.current = blocked || onlineHeld || !!boosts.pending;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const { width, height } = useWindowDimensions();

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
    fingers.current.clear();
    held.current.clear();
    input.targetX = null;
    drive();
  }

  function press(control: Control, down: boolean) {
    if (down) held.current.add(control);
    else held.current.delete(control);
    drive();
  }

  // Track each thumb separately so steering and boosting can overlap.
  function liftPad(event: { nativeEvent: { pointerId: number } }) {
    const id = event.nativeEvent.pointerId;
    const control = fingers.current.get(id);
    if (!control) return;
    fingers.current.delete(id);
    if (![...fingers.current.values()].includes(control)) press(control, false);
  }

  /** Sends what has happened since the last report to the daily challenges. */
  function report(gameFinished: boolean) {
    if (duel) return;
    const current = gameRef.current;
    const distance = Math.floor(current.distance) - reported.current.distance;
    const nearMisses = current.nearMisses - reported.current.near;
    if (!gameFinished && distance <= 0 && nearMisses === 0) return;
    reported.current = { distance: Math.floor(current.distance), near: current.nearMisses };
    onProgressRef.current?.({ distance: Math.max(0, distance), nearMisses, gameFinished, score: current.score });
  }

  function start() {
    if (!duel && (garage.loading || garage.busy)) return;
    setRunPaint(garage.car.paint);
    setRunTrack(duel ? onlineTurboTrack(duel.room) : selectedTrack);
    setGap({ text: "", short: "", marker: 50 });
    sounds.current?.unlock();
    wasBoosting.current = false;
    report(false);
    reported.current = { distance: 0, near: 0 };
    release();
    if (duel) {
      const { room, race } = duel;
      launch(game, { traffic: roomRandom(room + "/course"), pickups: roomRandom(room + "/pickups"), clock: race?.clock });
      if (race) race.pose = () => ({
        s: game.distance,
        x: game.x,
        v: game.speed,
        vx: game.vx,
        boost: game.boosting,
        wrecked: game.phase === "wrecking" || game.phase === "over",
      });
    } else launch(game, undefined, hardcoreRun(armed, false), garage.car.multiplier);
    boosts.newRun();
    setGarageOpen(false);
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
      if (event.type === "near") {
        if (event.raised) say(`${event.streak} near-miss streak! Score x${event.multiplier}`);
        else say(event.combo > 1 ? `Near miss x${event.combo}  +${event.points}` : `Near miss  +${event.points}`);
        sounds.current?.nearMiss(event.combo);
      }
      if (event.type === "nitro") say("Nitro!");
      if (event.type === "checkpoint") {
        say(`${event.km} km checkpoint  +${event.points}`);
        report(false);
      }
      if (event.type === "crash" && event.hull > 0) say(event.hull === 1 ? "Crash! One more ends the run" : "Crash!");
      if (event.type === "over") {
        report(true);
        release();
        if (!duel && game.score > bestRef.current) {
          bestRef.current = game.score;
          setBest(game.score);
          setNewBest(true);
          void AsyncStorage.setItem(BEST_KEY, String(game.score)).catch(() => undefined);
        }
        // A held online race keeps the score it last showed and reported.
        if (!duelRef.current || duelRef.current.live) setHud(snapshot(game));
      }
      if (event.type === "crash" && (!duelRef.current || duelRef.current.live))
        setHud(snapshot(game));
    }
  }

  useEffect(() => {
    if (!duel || blocked) return;
    duel.ready();
    if (duel.live && game.phase === "ready") start();
  }, [duel?.live, duel?.room, blocked]);

  useEffect(() => {
    if (duel?.live && hud.phase !== "ready") duel.progress(hud.score, hud.phase === "over");
  }, [duel?.live, hud.score, hud.phase]);

  useEffect(() => {
    if (!duel) void AsyncStorage.getItem(BEST_KEY)
      .then((value) => {
        bestRef.current = Number(value) || 0;
        setBest(bestRef.current);
      })
      .catch(() => undefined);
    const engine = createTurboSounds();
    sounds.current = engine;
    // Online, report the score in the same tick that shows it, and hold both once
    // the race is held, so the result matches what was on screen.
    const timer = setInterval(() => {
      const online = duelRef.current;
      if (online && !online.live) return;
      // The Solo ready HUD has no changing values. start() immediately takes a
      // new snapshot; polling it here invalidates a demand-rendered web canvas.
      if (Platform.OS === "web" && !online && gameRef.current.phase === "ready") return;
      const next = snapshot(gameRef.current);
      setHud(next);
      const rival = online?.race?.rival.view;
      const ahead = rival && rival.alpha > 0 ? rival.s - gameRef.current.distance : null;
      const text = ahead === null ? "" : rivalGap(ahead);
      // The rail spans +/- 200 m, but the label always shows the actual gap.
      // Quantize the marker to 2% steps to avoid needless frame-by-frame updates.
      const marker = ahead === null ? 50 : Math.round((50 + 46 * Math.max(-1, Math.min(1, ahead / 200))) / 2) * 2;
      setGap((old) => (old.text === text && old.marker === marker ? old : { text, short: ahead === null ? "" : rivalGap(ahead, true), marker }));
      if (next.phase !== "ready") online?.progress(next.score, next.phase === "over");
    }, 80);
    // Nitro boost has no game event of its own, so watch for it switching on.
    const boostWatch = setInterval(() => {
      const current = gameRef.current;
      const boosting = current.boosting && current.phase === "playing";
      // A paused race keeps its boost state, so don't fire the sound while it is frozen.
      if (boosting && !wasBoosting.current && !pausedRef.current && !blockedRef.current) engine.nitro();
      wasBoosting.current = boosting;
    }, 16);
    return () => {
      clearInterval(timer);
      clearInterval(boostWatch);
      sounds.current = null;
      engine.dispose();
      report(false);
    };
  }, []);

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => setBanner(null), 1300);
    return () => clearTimeout(timer);
  }, [banner]);

  const running = () => gameRef.current.phase === "countdown" || gameRef.current.phase === "playing";
  const soloStarted = hud.phase !== "ready" && hud.phase !== "over";
  useGameSession(duel ? (duel.live ? "online" : "idle") : soloStarted ? "solo" : "idle", {
    summarize: () => `${game.hardcore ? HARDCORE_BADGE + " · " : ""}${game.score} points · ${(game.distance / 1000).toFixed(1)} km`,
  });

  useEffect(() => {
    if ((blocked || onlineHeld) && running()) release();
  }, [blocked, onlineHeld]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const keyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (blockedRef.current || target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      if (!duel && event.code === "KeyP" && running()) {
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
      if (!duel && running()) setPaused(true);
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

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const style = document.createElement("style");
    style.id = "turbo-maximize-style";
    style.textContent = TURBO_MAXIMIZE_CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  // Space starts the race from the ready card and plays again after Wrecked (without boosting).
  const garagePending = garage.loading || !!garage.busy;
  useSpacebarStartReplay(!duel && (hud.phase === "ready" || hud.phase === "over"), start, blocked || garageOpen || garagePending);

  const playing = hud.phase === "playing";
  const onRoad = hud.phase !== "ready" && hud.phase !== "over";
  const touch = Platform.OS === "web" && typeof window !== "undefined" && window.matchMedia?.("(any-pointer: coarse)").matches;
  const small = width < 600 || !!touch;
  const short = width >= 600 && height < 520;
  const narrowResults = width < 380;
  const track = turboTrackById(duel ? onlineTurboTrack(duel.room) : onRoad ? runTrack : selectedTrack);
  const cycleTrack = () => {
    // The selector is only mounted before or after a Solo run.
    setSelectedTrack(id => TURBO_TRACKS[(TURBO_TRACKS.findIndex(item => item.id === id) + 1) % TURBO_TRACKS.length].id);
  };
  const trackButton = (
    <Pressable
      nativeID="turbo-track-select"
      accessibilityRole="button"
      accessibilityLabel={`Track: ${track.name}. ${track.description}. Select next track`}
      accessibilityHint="Cycles through four tracks"
      style={({ pressed }) => [styles.trackButton, pressed && styles.garagePressed]}
      onPress={cycleTrack}
    >
      <View style={[styles.trackSwatch, { backgroundColor: track.color }]} />
      <View style={styles.trackNameColumn}>
        <Text style={styles.trackEyebrow}>TRACK</Text>
        <Text nativeID="turbo-current-track" style={styles.trackName} numberOfLines={1}>{track.name}</Text>
      </View>
      <Text style={styles.trackCount}>{TURBO_TRACKS.findIndex(item => item.id === track.id) + 1}/{TURBO_TRACKS.length} ›</Text>
    </Pressable>
  );

  const garageButton = (
    <Pressable
      nativeID="turbo-garage-open"
      accessibilityRole="button"
      accessibilityLabel={`Garage. Driving ${garage.car.name}, score times ${garage.car.multiplier}`}
      style={({ pressed }) => [styles.garage, pressed && styles.garagePressed]}
      onPress={() => {
        garage.load();
        setGarageOpen(true);
      }}
    >
      <View style={[styles.garageSwatch, { backgroundColor: garage.car.swatch }]} />
      <Text style={styles.garageLabel} numberOfLines={1}>{short && width < 800 ? "GARAGE" : `GARAGE · ${garage.car.name} x${garage.car.multiplier}`}</Text>
    </Pressable>
  );

  // Side by side on a short, wide phone, where the stage is not tall enough for both.
  const setup = (
    <View style={[styles.setup, ((small && width >= 600) || short) && styles.setupRow, narrowResults && hud.phase === "over" && styles.tightResults]}>
      <HardcoreToggle value={armed} onChange={setArmed} />
      {garageButton}
    </View>
  );

  const pad = (control: Control, label: string, name: string, wide = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      style={({ pressed }) => [styles.pad, small && styles.padSmall, wide && styles.padWide, pressed && styles.padDown]}
      {...(Platform.OS === "web" ? {
        onPointerDown: (event: { nativeEvent: PointerEvent; currentTarget: HTMLElement }) => {
          if (blockedRef.current || pausedRef.current || event.nativeEvent.button !== 0) return;
          const id = event.nativeEvent.pointerId;
          event.currentTarget.setPointerCapture(id);
          fingers.current.set(id, control);
          press(control, true);
        },
        onPointerUp: liftPad,
        onPointerCancel: liftPad,
        onLostPointerCapture: liftPad,
      } as object : {
        onPressIn: () => press(control, true),
        onPressOut: () => press(control, false),
      })}
    >
      <Text style={[styles.padLabel, wide && styles.padLabelWide]} selectable={false}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <GameFrame game="turbo" gap={10}>
      <View nativeID="turbo-stage-wrap">
        <View nativeID="turbo-stage" style={[styles.stage, width < 600 && styles.stageTall]} accessibilityLabel="3D racing game">
          <View style={StyleSheet.absoluteFill}>
            <StagePoster source={require("../assets/arena/turbo-rush.jpg")} />
            <TurboStage game={game} input={input} paused={duel ? onlineHeld : paused || blocked || !!boosts.pending} rival={duel?.race?.rival} paint={onRoad ? runPaint : garage.car.paint} track={track.id} onEvents={onEvents} />
          </View>
          <View style={styles.lens} pointerEvents="none" />

          {onRoad ? (
            <View style={styles.hud} pointerEvents="none">
              <View style={styles.scoreColumn}>
                <View style={[styles.panel, small && styles.panelSmall]}>
                  <Text style={styles.hudLabel}>SCORE</Text>
                  <Text style={[styles.score, small && styles.scoreSmall]}>{hud.score}</Text>
                  {hud.multiplier > 1 ? (
                    <Text nativeID="turbo-streak" accessibilityLabel={`Score times ${hud.multiplier}, ${hud.streak} near misses in a row`} numberOfLines={1} style={[styles.streak, small && styles.gapSmall, hud.streakEnding && styles.streakEnding]}>
                      x{hud.multiplier} · {hud.streak}
                    </Text>
                  ) : null}
                </View>
                {hud.carBonus > 1 ? <Text nativeID="turbo-car-bonus" accessibilityLabel={`Car bonus, score times ${hud.carBonus}`} style={styles.carBonus}>CAR x{hud.carBonus}</Text> : null}
                {hud.hardcore ? <HardcoreBadge id="turbo-hardcore-badge" /> : null}
              </View>
              <View style={[styles.panel, styles.center, small && styles.panelSmall]}>
                <Text nativeID="turbo-current-track" numberOfLines={1} style={[styles.hudTrack, { color: track.color }]}>{track.name}</Text>
                <Text style={styles.hudLabel}>DISTANCE</Text>
                <Text style={[styles.distance, small && styles.scoreSmall]}>{hud.km} km</Text>
                {duel?.live && gap.text ? (
                  <>
                    <Text nativeID="turbo-rival-gap" accessibilityLabel={gap.text} numberOfLines={1} style={[styles.gap, small && styles.gapSmall]}>{small ? gap.short : gap.text}</Text>
                    <View nativeID="turbo-rival-dial" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.gapDial, small && styles.gapDialSmall]}>
                      <View style={styles.gapRail} />
                      <View style={styles.gapCenter} />
                      <View nativeID="turbo-rival-marker" style={[styles.gapMarker, { left: `${gap.marker}%` }]} />
                    </View>
                  </>
                ) : null}
              </View>
              <View style={[styles.panel, styles.right, small && styles.panelSmall]}>
                <Text style={styles.hudLabel}>CAR</Text>
                <View nativeID="turbo-hull" style={styles.hull}>
                  {Array.from({ length: maxLives(MAX_HULL, hud.hardcore) }, (_, index) => (
                    <View key={index} style={[styles.pip, small && styles.pipSmall, index < hud.hull && styles.pipFull]} />
                  ))}
                </View>
              </View>
            </View>
          ) : null}

          {duel && !onRoad ? (
            <View style={styles.onlineTrack} pointerEvents="none">
              <Text nativeID="turbo-current-track" style={[styles.hudTrack, { color: track.color }]}>{track.name}</Text>
            </View>
          ) : null}

          {onRoad ? (
            <View style={[styles.dash, small && styles.dashSmall]} pointerEvents="none">
              <View style={[styles.speedBox, styles.gauge, small && styles.gaugeSmall]}>
                <View style={styles.gaugeTicks} pointerEvents="none">
                  {Array.from({ length: 9 }, (_, index) => (
                    <View key={index} style={[styles.gaugeTick, index % 2 === 0 && styles.gaugeTickMajor, index / 8 <= Math.min(1, hud.kmh / 320) && styles.gaugeTickLit]} />
                  ))}
                </View>
                <Text style={[styles.speed, small && styles.speedSmall]}>{hud.kmh}</Text>
                <Text style={styles.hudLabel}>KM/H</Text>
              </View>
              <View style={[styles.nitroBox, styles.gauge, hud.boosting && styles.gaugeBoost, small && styles.gaugeSmall]}>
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
          {!duel && hud.phase === "countdown" ? (
            <View style={styles.bannerDock} pointerEvents="none">
              <Text style={styles.countdown}>{hud.count}</Text>
            </View>
          ) : null}

          {onRoad && small ? (
            <View nativeID="turbo-pads" style={styles.pads} pointerEvents="box-none">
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

          {!duel && hud.phase === "ready" ? (
            <View style={styles.startDock} pointerEvents="box-none">
              <View style={[styles.card, (small || short) && styles.cardSmall, ((small && width >= 600) || short) && styles.cardShort]}>
                <View style={styles.stripe} pointerEvents="none">
                  <View style={styles.stripeA} />
                  <View style={styles.stripeB} />
                </View>
                {trackButton}
                <Text style={[styles.title, small && styles.titleSmall]}>TURBO RUSH</Text>
                <Text style={styles.copy}>Dodge the traffic, skim past cars for nitro, and boost.</Text>
                {/* A phone has no room for this, and the hint under the stage says the same. */}
                {small || short ? null : <Text style={styles.copy}>Arrows or A and D steer. Space or Up boosts. Down brakes.</Text>}
                <Pressable accessibilityRole="button" disabled={garagePending} style={({ pressed }) => [styles.button, (pressed || garagePending) && styles.buttonPressed]} onPress={start}>
                  <View style={styles.buttonShine} pointerEvents="none" />
                  <Text style={styles.buttonLabel}>START RACE</Text>
                </Pressable>
                {setup}
                {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
              </View>
            </View>
          ) : null}
          {!duel && hud.phase === "over" ? (
            <View nativeID="turbo-gameover" style={[styles.overlay, (small || short) && styles.overlaySmall, narrowResults && styles.tightResults]}>
              <View style={[styles.setup, short && styles.setupRow, narrowResults && styles.tightResults]}>
                <Text style={[styles.title, (small || short) && styles.titleSmall]}>WRECKED</Text>
                <View style={[styles.setup, (short || narrowResults) && styles.setupRow]}>
                  {hud.hardcore ? <View style={styles.badgeRow}><HardcoreBadge id="turbo-result-badge" /></View> : null}
                  <Text style={[styles.finalScore, (short || narrowResults) && styles.finalScoreShort]}>{hud.score}</Text>
                </View>
              </View>
              <Text style={styles.copy}>
                {hud.km} km · top speed {hud.topKmh} km/h · {hud.near} near {hud.near === 1 ? "miss" : "misses"}
              </Text>
              <Text style={styles.best}>{newBest ? "New best score!" : `Best score ${best}`}</Text>
              <View style={[styles.setup, short && styles.setupRow, narrowResults && styles.tightResults]}>
                {trackButton}
                <Pressable accessibilityRole="button" disabled={garagePending} style={({ pressed }) => [styles.button, (pressed || garagePending) && styles.buttonPressed]} onPress={start}>
                  <View style={styles.buttonShine} pointerEvents="none" />
                  <Text style={styles.buttonLabel}>PLAY AGAIN</Text>
                </Pressable>
              </View>
              {setup}
            </View>
          ) : null}
          {!duel && garageOpen && !onRoad ? (
            <GaragePanel garage={garage} wide={width >= 600} blocked={blocked} onClose={() => {
              setGarageOpen(false);
              blur();
            }} />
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
        {garageOpen ? null : <MaximizeButton />}
      </View>
      {!duel && (hud.phase === "playing" || hud.phase === "wrecking") ? (
        <BoostBar boosts={boosts} blocked={blocked} controls={{
          extra_life: { locked: hud.hardcore ? HARDCORE_LOCK : undefined, ready: hud.phase === "wrecking" || hud.hull < MAX_HULL, apply: () => {
            if (extraLife(game)) setHud(snapshot(game));
          } },
          power_boost: { ready: hud.phase === "playing", active: hud.overdrive, apply: () => {
            game.overdrive = OVERDRIVE_SECONDS;
            game.nitro = 1;
            setHud(snapshot(game));
          } },
        }} />
      ) : null}
      <Text style={styles.hint}>{small ? "Drag or hold the arrows to steer. Hold Boost or Brake to change speed." : "Arrows or A/D to steer, or drag on the road. Space or Up to boost, Down to brake."}{!duel && !small ? " P pauses." : ""}</Text>
    </GameFrame>
  );
}

const shadow = { textShadowColor: "rgba(40, 6, 24, 0.9)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 };

const TURBO_MAXIMIZE_CSS = [
  "#turbo-stage-wrap > #maximize-button {",
  "  background: linear-gradient(180deg, rgba(90, 24, 40, 0.92) 0%, rgba(30, 8, 26, 0.94) 100%) !important;",
  "  border: 1.5px solid rgba(255, 170, 110, 0.9) !important;",
  "  border-radius: 10px !important;",
  "  box-shadow: inset 0 1px 0 rgba(255, 220, 180, 0.4), 0 0 16px rgba(255, 110, 70, 0.45) !important;",
  "  transition: transform 120ms ease, box-shadow 120ms ease;",
  "}",
  "#turbo-stage-wrap > #maximize-button:hover { transform: translateY(-1px); box-shadow: inset 0 1px 0 rgba(255, 235, 210, 0.55), 0 0 24px rgba(255, 140, 80, 0.75) !important; }",
  "#turbo-stage-wrap > #maximize-button:active { transform: translateY(1px); }",
].join("\n");

const styles = StyleSheet.create({
  lens: {
    ...StyleSheet.absoluteFill,
    boxShadow: "inset 0 0 110px rgba(30, 6, 26, 0.45), inset 0 -60px 80px rgba(20, 4, 18, 0.35)",
  },
  gauge: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: "rgba(22, 6, 26, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(255, 190, 120, 0.45)",
    boxShadow: "inset 0 1px 0 rgba(255, 220, 180, 0.22), 0 8px 20px rgba(0, 0, 0, 0.35)",
  },
  gaugeSmall: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 11 },
  gaugeBoost: { borderColor: "rgba(140, 225, 255, 0.85)", boxShadow: "inset 0 1px 0 rgba(200, 240, 255, 0.3), 0 0 22px rgba(60, 180, 255, 0.55)" },
  gaugeTicks: { position: "absolute", left: 12, right: 12, top: 3, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  gaugeTick: { width: 2, height: 4, borderRadius: 1, backgroundColor: "rgba(255, 200, 160, 0.35)" },
  gaugeTickMajor: { height: 7 },
  gaugeTickLit: { backgroundColor: "#ffb15a", boxShadow: "0 0 6px rgba(255, 150, 70, 0.9)" },
  stripe: { position: "absolute", top: 0, left: 0, right: 0, height: 6, flexDirection: "row", overflow: "hidden", borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  stripeA: { flex: 1, backgroundColor: "#ff4d3d" },
  stripeB: { flex: 1, backgroundColor: "#ffb347" },
  trackButton: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 44, maxWidth: "100%", paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255, 200, 140, 0.8)", backgroundColor: "rgba(60, 20, 56, 0.85)" },
  trackSwatch: { width: 9, height: 24, borderRadius: 4 },
  trackNameColumn: { flexShrink: 1 },
  trackEyebrow: { color: "#ffb27a", fontSize: 9, fontWeight: "900", letterSpacing: 2 },
  trackName: { color: "#fff6ea", fontSize: 14, fontWeight: "900" },
  trackCount: { color: "#ffd0a0", fontSize: 13, fontWeight: "800" },
  stage: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#3a1442",
    userSelect: "none",
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(255, 110, 70, 0.35)",
  },
  stageTall: { aspectRatio: 4 / 5 },
  // The right padding leaves the corner free for the maximize button.
  hud: { position: "absolute", top: 10, left: 10, right: 58, flexDirection: "row", gap: 4, justifyContent: "space-between", alignItems: "flex-start" },
  panel: { backgroundColor: "rgba(22, 6, 26, 0.64)", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 5, borderWidth: 1, borderColor: "rgba(255, 190, 120, 0.45)", borderTopWidth: 2, borderTopColor: "rgba(255, 120, 80, 0.8)", boxShadow: "inset 0 1px 0 rgba(255, 220, 180, 0.18), 0 8px 20px rgba(0, 0, 0, 0.35)" },
  panelSmall: { paddingHorizontal: 6 },
  center: { alignItems: "center", flexShrink: 1, minWidth: 0 },
  hudTrack: { fontSize: 10, fontWeight: "900", letterSpacing: 0.5, ...shadow },
  onlineTrack: { position: "absolute", top: 12, left: 10, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: "rgba(22, 6, 26, 0.76)", borderRadius: 8 },
  gapDial: { width: 120, maxWidth: "100%", height: 12, marginTop: 2, justifyContent: "center" },
  gapDialSmall: { width: 76 },
  gapRail: { height: 4, borderRadius: 2, backgroundColor: "rgba(127, 227, 255, 0.36)" },
  gapCenter: { position: "absolute", left: "50%", width: 2, height: 10, backgroundColor: "#f5e5cd" },
  gapMarker: { position: "absolute", width: 8, height: 8, borderRadius: 4, backgroundColor: "#7fe3ff", transform: [{ translateX: -4 }] },
  right: { alignItems: "flex-end", gap: 5 },
  hudLabel: { color: "#ffc59a", fontSize: 11, fontWeight: "900", letterSpacing: 2 },
  score: { color: "#ffffff", fontSize: 28, fontWeight: "900", ...shadow },
  distance: { color: "#ffe2a8", fontSize: 24, fontWeight: "900", ...shadow },
  gap: { color: "#7fe3ff", fontSize: 12, fontWeight: "900", ...shadow },
  streakEnding: { color: "#ff8f6b" },
  streak: { color: "#ffe45c", fontSize: 12, fontWeight: "900", ...shadow },
  gapSmall: { fontSize: 11 },
  scoreSmall: { fontSize: 17 },
  hull: { flexDirection: "row", gap: 5, paddingVertical: 4 },
  pip: { width: 24, height: 11, borderRadius: 3, borderWidth: 1, borderColor: "#a2606a", transform: [{ skewX: "-20deg" }] },
  pipSmall: { width: 12 },
  pipFull: { backgroundColor: "#ff3b30", borderColor: "#ffd0c8" },
  dash: { position: "absolute", left: 12, right: 12, bottom: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  // Above the thumb buttons on a phone.
  dashSmall: { bottom: 84 },
  speedBox: { flexDirection: "row", alignItems: "baseline", gap: 6, paddingTop: 8 },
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
  pad: { width: 62, height: 62, borderRadius: 31, borderWidth: 2, borderColor: "rgba(255, 200, 140, 0.9)", backgroundColor: "rgba(34, 8, 32, 0.72)", alignItems: "center", justifyContent: "center", userSelect: "none", boxShadow: "inset 0 2px 0 rgba(255, 225, 190, 0.28), inset 0 -4px 0 rgba(0, 0, 0, 0.4), 0 6px 14px rgba(0, 0, 0, 0.45)" },
  padSmall: { width: 58, height: 58 },
  padWide: { width: 70 },
  padDown: { backgroundColor: "rgba(240, 100, 50, 0.85)", transform: [{ scale: 0.95 }], boxShadow: "inset 0 3px 8px rgba(60, 10, 10, 0.6), 0 0 18px rgba(255, 130, 60, 0.7)" },
  padLabel: { color: "#ffffff", fontSize: 34, fontWeight: "900", lineHeight: 36, userSelect: "none" },
  padLabelWide: { fontSize: 13, lineHeight: 16 },
  // The start card sits to one side so the car stays in view.
  startDock: { ...StyleSheet.absoluteFill, alignItems: "flex-start", justifyContent: "flex-start", padding: 14 },
  scoreColumn: { gap: 5, alignItems: "flex-start" },
  carBonus: { color: "#ffe45c", fontSize: 11, fontWeight: "900", letterSpacing: 1, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, overflow: "hidden", backgroundColor: "rgba(22, 6, 26, 0.64)" },
  garage: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, maxWidth: "100%", paddingHorizontal: 14, borderRadius: 12, borderWidth: 1.5, borderColor: "rgba(255, 200, 140, 0.8)", backgroundColor: "rgba(60, 20, 56, 0.85)" },
  garagePressed: { opacity: 0.75 },
  garageSwatch: { width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: "rgba(255, 255, 255, 0.8)" },
  garageLabel: { color: "#fff6ea", fontSize: 13, fontWeight: "900", letterSpacing: 1, flexShrink: 1 },
  badgeRow: { flexDirection: "row", justifyContent: "center" },
  overlaySmall: { gap: 6, padding: 10 },
  tightResults: { gap: 4 },
  card: { maxWidth: 360, gap: 8, padding: 18, paddingTop: 20, borderRadius: 18, alignItems: "center", overflow: "hidden", backgroundColor: "rgba(28, 8, 32, 0.78)", borderWidth: 1, borderColor: "rgba(255, 180, 120, 0.6)", boxShadow: "inset 0 1px 0 rgba(255, 220, 190, 0.22), 0 20px 50px rgba(0, 0, 0, 0.5), 0 0 40px rgba(255, 110, 70, 0.25)" },
  cardShort: { maxWidth: 540 },
  setup: { alignItems: "center", gap: 8, maxWidth: "100%" },
  setupRow: { flexDirection: "row" },
  cardSmall: { alignSelf: "center", padding: 12, gap: 6 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, padding: 20, backgroundColor: "rgba(24, 6, 22, 0.66)" },
  title: { color: "#ffffff", fontSize: 40, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textAlign: "center", ...shadow },
  titleSmall: { fontSize: 26, letterSpacing: 2 },
  copy: { color: "#ffe9dc", fontSize: 14, textAlign: "center", maxWidth: 520 },
  finalScore: { color: "#ffe2a8", fontSize: 44, fontWeight: "900" },
  finalScoreShort: { fontSize: 30 },
  best: { color: "#f0c36a", fontSize: 15, fontWeight: "800" },
  button: {
    marginTop: 4,
    backgroundColor: "#f0562e",
    borderColor: "#ffd0a0",
    borderWidth: 2,
    borderRadius: 12,
    paddingHorizontal: 42,
    paddingVertical: 12,
    overflow: "hidden",
    alignItems: "center",
    transform: [{ skewX: "-8deg" }],
    boxShadow: "inset 0 2px 0 rgba(255, 236, 210, 0.55), inset 0 -4px 0 rgba(120, 26, 10, 0.55), 0 8px 20px rgba(0, 0, 0, 0.45), 0 0 24px rgba(255, 100, 60, 0.45)",
  },
  buttonPressed: { transform: [{ skewX: "-8deg" }, { translateY: 2 }], boxShadow: "inset 0 3px 8px rgba(90, 16, 6, 0.6), 0 3px 8px rgba(0, 0, 0, 0.4)" },
  buttonShine: { position: "absolute", left: 8, right: 8, top: 3, height: "42%", borderRadius: 8, backgroundColor: "rgba(255, 255, 255, 0.16)" },
  buttonLabel: { color: "#fff6ea", fontWeight: "900", fontSize: 19, letterSpacing: 2.5, fontStyle: "italic" },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
