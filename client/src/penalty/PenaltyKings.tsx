import { PanelBackdrop } from "../PanelHeader";
import { StagePoster } from "../StagePoster";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { GameFrame, MaximizeButton, gameStageFrame } from "../GameFrame";
import { useDuel, type ArenaDuel } from "../club/arenaDuel";
import { BoostBar } from "../boosts/BoostBar";
import { useBoosts } from "../boosts/useBoosts";
import { canRetryKick, retryKick, KICKS, duelGoals, duelShot, replayDuelKick, startDuel, newDraw, newGame, pathLocked, newInput, lockPower, start, POWER_MIN, POWER_MAX, SWEET_HIGH, SWEET_LOW, type Game, type GameEvent } from "./game";
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import { effects } from "./sound";
import { PenaltyStage } from "./Stage";
import { GameTabs } from "../GameTabs";
import { PenaltyChallenges, PenaltyLeaderboard, PenaltyNotice } from "./PenaltyPanels";
import {
  loadPenaltyChallenges,
  loadPenaltyIdentity,
  loadPenaltyLeaderboard,
  newShotEventId,
  submitPenaltyScore,
  type PenaltyIdentity,
  type PenaltyLeaderboardEntry,
} from "./penaltyApi";
import type { DailyChallenge, WalletState } from "../wallet";
import type { Progress } from "../challengeQueue";
import { useSpacebarStartReplay } from "../useSpacebarStartReplay";
import { useGameSession, useGameSessionVisible } from "../gameSessionContext";

const ZONES = ["Low left", "Low middle", "Low right", "High left", "High middle", "High right"];
function shootingTurn(match: ArenaDuel | null, kick: number, sending: boolean) {
  return !match || (match.live && match.seat === kick % 2 && match.events.length === kick * 2 + 1 && !sending);
}

const BEST_KEY = "penalty-kings-best";

/** One finished kick, for the daily challenges. */
export type PenaltyKick = { goals: number; crowns: number; gameScore: number; gameFinished: boolean };

function snapshot(game: Game) {
  return {
    phase: game.phase,
    score: game.score,
    goals: game.goals,
    crowns: game.crowns,
    streak: game.streak,
    bestStreak: game.bestStreak,
    results: game.results.join(),
    power: Math.round(game.power * 100),
    draw: game.draw.mode,
    drawReady: game.draw.mode === "locked" && Boolean(game.draw.path?.ready),
    curl: game.draw.path?.ready ? game.draw.path.label : "",
    stroke: game.draw.stroke.length,
  };
}

const blur = () => {
  if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
};

type Banner = { title: string; detail: string; good: boolean };

function bannerFor(event: Extract<GameEvent, { type: "result" }>): Banner {
  const { shot } = event;
  if (shot.outcome === "goal") {
    const title = shot.crown ? "CROWN SHOT!" : shot.topCorner ? "TOP CORNER!" : "GOAL!";
    return { title, detail: "+" + shot.points, good: true };
  }
  if (shot.outcome === "saved") return { title: "SAVED!", detail: "The keeper got there", good: false };
  if (shot.outcome === "post") return { title: "OFF THE WOODWORK!", detail: "So close", good: false };
  if (shot.outcome === "over") return { title: "OVER THE BAR!", detail: "Ease off the power", good: false };
  return { title: "WIDE!", detail: "Bring your aim in", good: false };
}

export function PenaltyKings({
  blocked,
  onExit,
  name,
  onFeedback,
  onSettings,
  onHowToPlay,
  reportProgress,
  progressWallet,
}: {
  blocked: boolean;
  onExit: () => void;
  name: string;
  onFeedback: () => void;
  onSettings: () => void;
  onHowToPlay: () => void;
  reportProgress: (report: Progress) => boolean;
  progressWallet?: WalletState;
}) {
  const duel = useDuel("penalty");
  const visible = useGameSessionVisible();
  // Web pointer and keyboard listeners outlive individual turns.
  const duelRef = useRef(duel);
  const pending = useRef<number | null>(null);
  const [submitted, setSubmitted] = useState<{ room: string; index: number } | null>(null);
  const sending = !!duel && submitted?.room === duel.room && submitted.index === duel.events.length;
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef(newInput());
  const soundRef = useRef(effects());
  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const hudKey = useRef("");
  const [banner, setBanner] = useState<Banner | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const bestRef = useRef(0);
  const blockedRef = useRef(blocked);
  // Leaderboard and daily challenges, kept inside Penalty Kings.
  const identity = useRef<Promise<PenaltyIdentity> | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [board, setBoard] = useState<PenaltyLeaderboardEntry[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState(false);
  const [challengesOpen, setChallengesOpen] = useState(false);
  const boosts = useBoosts("penalty_kings");
  // Re-renders the bar after a boost changes the game without changing the HUD.
  const [, setSweet] = useState(0);
  const held = blocked || boardOpen || challengesOpen || !!duel?.pauseState || !!boosts.pending;
  const [challenges, setChallenges] = useState<DailyChallenge[]>([]);
  const [challengesLoading, setChallengesLoading] = useState(false);
  const [challengesError, setChallengesError] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [notice, setNotice] = useState("");
  const nameRef = useRef(name);
  function who() {
    if (!identity.current) identity.current = loadPenaltyIdentity();
    return identity.current;
  }
  function applyChallenges(next: WalletState) {
    setChallenges(next.challenges ?? []);
    setChallengesError(false);
    const completed = next.newly_completed ?? [];
    if (completed.length === 1) setNotice(completed[0].name + " challenge complete · +" + completed[0].reward_ac);
    else if (completed.length > 1) setNotice(completed.map((c) => c.name).join(", ") + " complete · +" + completed.reduce((n, c) => n + c.reward_ac, 0));
  }
  async function refreshChallenges() {
    setChallengesLoading(true);
    try {
      const id = await who();
      if (!id.token && !id.guestId) return;
      applyChallenges(await loadPenaltyChallenges(id));
    } catch {
      setChallengesError(true);
    } finally {
      setChallengesLoading(false);
    }
  }
  async function refreshBoard() {
    setBoardLoading(true);
    try {
      setBoard(await loadPenaltyLeaderboard(await who()));
      setBoardError(false);
    } catch {
      setBoardError(true);
    } finally {
      setBoardLoading(false);
    }
  }
  function openBoard() {
    setBoardOpen(true);
    void refreshBoard();
  }
  function openChallenges() {
    setChallengesOpen(true);
    void refreshChallenges();
  }
  function reportKick(kick: PenaltyKick) {
    reportProgress({ game: "penalty", data: {
      event_id: newShotEventId(),
      kicks: 1,
      goals: kick.goals,
      crowns: kick.crowns,
      game_score: kick.gameScore,
      game_finished: kick.gameFinished,
    } });
  }
  useEffect(() => {
    if (!progressWallet) return;
    setChallenges(progressWallet.challenges ?? []);
    setChallengesError(false);
  }, [progressWallet]);
  async function saveScore(score: number, goals: number) {
    setSaveStatus("Saving score…");
    try {
      await submitPenaltyScore(await who(), nameRef.current, score, goals);
      setSaveStatus("Score saved to the Penalty Kings leaderboard · " + score + " pts");
    } catch {
      setSaveStatus("Could not save score. You can still play again.");
    }
  }
  useEffect(() => {
    blockedRef.current = held;
    nameRef.current = name;
    duelRef.current = duel;
  }, [held, name, duel]);
  const { width, height } = useWindowDimensions();
  const small = width < 640 || (Platform.OS === "web" && height <= 500);

  const game = gameRef.current;
  const input = inputRef.current;

  // ---------- Draw your shot ----------
  const drawStroke = useRef<{ x: number; y: number }[]>([]);
  const [nudge, setNudge] = useState(false);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const compactStage = small && size.height < 400;
  // The play area can be narrower than the screen. Keep all ten markers clear of Maximize.
  const narrowHud = size.width < 370;
  const panel = narrowHud ? [styles.panel, styles.panelNarrow] : styles.panel;
  const label = narrowHud ? [styles.hudLabel, styles.hudLabelNarrow] : styles.hudLabel;
  const [sketch, setSketch] = useState<{ x: number; y: number }[]>([]);
  const drawMode = hud.draw as "off" | "drawing" | "locked";
  const drawReady = hud.drawReady;

  function refresh() {
    const next = snapshot(gameRef.current);
    const key = Object.values(next).join("|");
    if (key === hudKey.current) return;
    hudKey.current = key;
    setHud(next);
  }

  useEffect(() => {
    if (duel && !blocked) duel.ready();
  }, [duel, blocked]);

  function onFrame() {
    // Advance the replay on the scene clock. The previous kick must settle
    // before the next revealed pair can start, even after a slow connection.
    if (duel?.live) {
      if (game.duelRoom !== duel.room) {
        startDuel(game, duel.room, duel.events);
        if (game.results.length) duel.progress(duelGoals(game.results, duel.seat), false);
        setBanner(null);
        soundRef.current.whistle();
      }
      if (replayDuelKick(game, duel.events)) {
        Object.assign(input, newInput());
        drawStroke.current = [];
        setSketch([]);
      }
    } else if (!duel && game.duelRoom) {
      Object.assign(game, newGame());
      Object.assign(input, newInput());
    }
    refresh();
  }

  // The shared transport resends the same move until its index is acknowledged.
  useEffect(() => {
    if (!sending) pending.current = null;
  }, [sending, duel?.events.length, duel?.room]);

  function submitMove(index: number, data: number[]) {
    const match = duelRef.current;
    if (!match?.live || blockedRef.current || match.events.length !== index || pending.current !== null) return;
    soundRef.current.unlock();
    pending.current = index;
    setSubmitted({ room: match.room, index });
    match.play(data);
    blur();
  }

  function canDraw() {
    const match = duelRef.current;
    const kick = gameRef.current.results.length;
    return shootingTurn(match, kick, pending.current !== null);
  }

  function begin() {
    if (duelRef.current) return;
    soundRef.current.unlock();
    start(game);
    boosts.newRun();
    drawStroke.current = [];
    setSketch([]);
    soundRef.current.whistle();
    setBanner(null);
    setNewBest(false);
    setSaveStatus("");
    refresh();
    // Drop focus so Space shoots instead of pressing this button again.
    blur();
  }

  // One tap or press locks the sweeping power needle and strikes the ball. No holding.
  function tapShoot() {
    if (blockedRef.current || !canDraw()) return;
    const g = gameRef.current;
    if ((g.phase === "aim" || g.phase === "charging") && !pathLocked(g)) {
      setNudge(true);
      return;
    }
    if (duelRef.current) {
      const move = duelShot(g);
      if (move) submitMove(g.results.length * 2 + 1, move);
      return;
    }
    soundRef.current.unlock();
    lockPower(g);
    blur();
  }

  const shootFromKeyboard = useRef(tapShoot);
  useEffect(() => {
    shootFromKeyboard.current = tapShoot;
  });

  function onEvents(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "kick") {
        soundRef.current.kick(event.power);
        drawStroke.current = [];
        setSketch([]);
        setBanner(null);
      }
      if (event.type === "result") {
        const { outcome, crown } = event.shot;
        soundRef.current[outcome === "goal" ? "goal" : outcome === "saved" ? "saved" : outcome === "post" ? "post" : "miss"]();
        const match = duelRef.current;
        if (match || game.duelRoom) {
          if (match && match.room === game.duelRoom) {
            const shooting = (game.results.length - 1) % 2 === match.seat;
            const goal = outcome === "goal";
            setBanner({
              title: goal ? "GOAL!" : bannerFor(event).title,
              good: goal === shooting,
              detail: shooting ? "Your kick" : "Opponent’s kick",
            });
            match.progress(duelGoals(game.results, match.seat), event.final);
          }
          continue;
        }
        setBanner(bannerFor(event));
        void reportKick({
          goals: outcome === "goal" ? 1 : 0,
          crowns: crown ? 1 : 0,
          gameScore: gameRef.current.score,
          gameFinished: event.final,
        });
        if (event.final) {
          const { score, goals } = gameRef.current;
          if (score > bestRef.current) {
            bestRef.current = score;
            setBest(score);
            setNewBest(true);
            void AsyncStorage.setItem(BEST_KEY, String(score));
          }
          void saveScore(score, goals);
        }
      }
      if (event.type === "over") setBanner(null);
    }
  }

  useEffect(() => {
    if (!duelRef.current) void refreshChallenges();
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    void AsyncStorage.getItem(BEST_KEY).then((value) => {
      bestRef.current = Math.max(bestRef.current, Number(value) || 0);
      setBest(bestRef.current);
    });
    const sound = soundRef.current;
    return () => sound.close();
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const keys: Record<string, "left" | "right" | "up" | "down"> = {
      ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right", ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down",
    };
    const typing = (event: KeyboardEvent) => ["INPUT", "TEXTAREA"].includes((event.target as HTMLElement | null)?.tagName ?? "");
    const onDown = (event: KeyboardEvent) => {
      if (blockedRef.current || typing(event)) return;
      const direction = keys[event.code];
      if (direction) {
        event.preventDefault();
        inputRef.current[direction] = true;
      } else if (event.code === "Space") {
        event.preventDefault();
        if (!event.repeat) shootFromKeyboard.current();
      }
    };
    const onUp = (event: KeyboardEvent) => {
      const direction = keys[event.code];
      if (direction) inputRef.current[direction] = false;
      if (event.code === "Space" && !blockedRef.current && !typing(event)) event.preventDefault();
    };

    // Draw-only: drag on the pitch to draw the shot, then tap Space or SHOOT to lock the sweeping power in the green.
    const stage = document.getElementById("penalty-stage");
    const onCanvas = (event: PointerEvent) => (event.target as HTMLElement).tagName === "CANVAS";
    const move = (event: PointerEvent) => {
      if (!blockedRef.current && sketching === event.pointerId) {
        const p = local(event);
        const last = drawStroke.current[drawStroke.current.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 2) {
          drawStroke.current.push(p);
          inputRef.current.stroke = [...drawStroke.current];
          setSketch([...drawStroke.current]);
        }
        return;
      }
      return;
    };
    const local = (event: PointerEvent) => {
      const box = stage!.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let sketching: number | null = null;
    const press = (event: PointerEvent) => {
      // Drawing is the only way to shoot: every press on the pitch starts a stroke,
      // and a new stroke replaces a path that was already locked in.
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if ((event.target as HTMLElement).closest?.('[role="button"]')) return;
      if (sketching !== null || !onCanvas(event) || blockedRef.current || !canDraw()) return;
      const g = gameRef.current;
      if (g.phase !== "aim" && g.phase !== "charging") return;
      event.preventDefault();
      if (g.draw.mode === "locked") g.draw = newDraw();
      if (g.phase === "charging") {
        g.phase = "aim";
        g.power = POWER_MIN;
      }
      setNudge(false);
      sketching = event.pointerId;
      drawStroke.current = [local(event)];
      inputRef.current.stroke = [...drawStroke.current];
      inputRef.current.drawnStroke = null;
      setSketch([]);
    };
    const lift = (event: PointerEvent) => {
      if (sketching === event.pointerId) {
        sketching = null;
        const stroke = [...drawStroke.current, local(event)];
        inputRef.current.drawnStroke = stroke;
        inputRef.current.stroke = null;
        setSketch(stroke);
        return;
      }
    };
    const cancel = (event?: PointerEvent) => {
      if (sketching === null || (event && event.pointerId !== sketching)) return;
      sketching = null;
      gameRef.current.draw.stroke = [];
      drawStroke.current = [];
      inputRef.current.stroke = null;
      inputRef.current.drawnStroke = null;
      setSketch([]);
    };
    const clear = () => {
      cancel();
      const i = inputRef.current;
      i.left = i.right = i.up = i.down = false;
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", clear);
    stage?.addEventListener("pointerdown", press);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", lift);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", clear);
      window.removeEventListener("pointermove", move);
      stage?.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", lift);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  useEffect(() => {
    if (!nudge) return;
    const timer = setTimeout(() => setNudge(false), 1800);
    return () => clearTimeout(timer);
  }, [nudge]);

  function redraw() {
    if (!canDraw()) return;
    const g = gameRef.current;
    if (g.phase !== "aim" && g.phase !== "charging") return;
    g.draw = newDraw();
    g.phase = "aim";
    g.power = POWER_MIN;
    drawStroke.current = [];
    setSketch([]);
    inputRef.current.stroke = null;
    inputRef.current.drawnStroke = null;
    blur();
    refresh();
  }

  function touchAim(event: GestureResponderEvent) {
    const { locationX, locationY } = event.nativeEvent;
    input.pointer = { x: (locationX / size.width) * 2 - 1, y: 1 - (locationY / size.height) * 2 };
  }

  const results = hud.results ? hud.results.split(",") : [];
  // Space starts the shootout from the ready card and plays again after full time.
  useSpacebarStartReplay(!duel && (hud.phase === "ready" || hud.phase === "over"), begin, blocked || boardOpen || challengesOpen);

  const playing = hud.phase !== "ready" && hud.phase !== "over";
  useGameSession(duel ? (duel.live ? "online" : "idle") : playing ? "solo" : "idle", {
    summarize: () => `${game.score} points · Kick ${Math.min(KICKS, game.results.length + 1)} of ${KICKS}`,
  });
  const aiming = hud.phase === "aim" || hud.phase === "charging";
  const canShoot = aiming && shootingTurn(duel, results.length, sending);
  const striker = duel?.seat === results.length % 2;
  const diveIndex = results.length * 2;
  const chooseDive = duel?.live && !striker && duel.events.length === diveIndex && !sending;
  const chosenZone = duel?.events[diveIndex]?.data[0];

  return (
    <View style={styles.wrap}>
      <PenaltyNotice text={notice} />
      <GameTabs
        title="Penalty Kings"
        onArena={onExit}
        onLeaderboard={openBoard}
        onFeedback={onFeedback}
        onChallenges={openChallenges}
        onSettings={onSettings}
        onHowToPlay={onHowToPlay}
      />
      <PenaltyChallenges open={visible && challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={() => setChallengesOpen(false)} />
      {visible && boardOpen ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setBoardOpen(false)}>
          <View style={styles.backdrop}>
            <PanelBackdrop onClose={() => setBoardOpen(false)} />
            <PenaltyLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={() => setBoardOpen(false)} />
          </View>
        </Modal>
      ) : null}
      <GameFrame game="penalty" gap={10}>
        <View>
          <View
            nativeID="penalty-stage"
            style={[styles.stage, small && styles.stageTall]}
            accessibilityLabel="3D penalty shootout"
            onLayout={(event) => {
              const { width, height } = event.nativeEvent.layout;
              setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
            }}
          >
            <View style={StyleSheet.absoluteFill}>
              <StagePoster source={require("../../assets/arena/penalty-kings.jpg")} />
              <PenaltyStage game={game} input={input} paused={held} onEvents={onEvents} onFrame={onFrame} />
            </View>
            {Platform.OS !== "web" ? (
              <View
                style={StyleSheet.absoluteFill}
                onStartShouldSetResponder={() => true}
                onResponderGrant={touchAim}
                onResponderMove={touchAim}
              />
            ) : null}

            {playing ? (
              <View style={styles.hud} pointerEvents="none">
                <View style={panel}>
                  <Text style={label}>{duel ? "YOU" : "SCORE"}</Text>
                  <Text style={[styles.score, (small || narrowHud) && styles.scoreSmall]}>{duel ? duelGoals(results, duel.seat) : hud.score}</Text>
                </View>
                <View style={[panel, styles.center]}>
                  <Text style={label}>
                    KICK {Math.min(KICKS, results.length + (hud.phase === "result" ? 0 : 1))} OF {KICKS}
                  </Text>
                  <View style={[styles.dots, narrowHud && styles.dotsNarrow]}>
                    {Array.from({ length: KICKS }, (_, i) => (
                      <View
                        key={i}
                        style={[styles.dot, (small || narrowHud) && styles.dotSmall, results[i] === "goal" && styles.dotGoal, results[i] && results[i] !== "goal" ? styles.dotMiss : null]}
                      />
                    ))}
                  </View>
                </View>
                <View style={[panel, styles.right]}>
                  <Text style={label}>{duel ? "RIVAL" : "STREAK"}</Text>
                  <Text style={[styles.streak, (small || narrowHud) && styles.scoreSmall]}>{duel ? duelGoals(results, 1 - duel.seat) : `×${hud.streak}`}</Text>
                </View>
              </View>
            ) : null}

            {banner && hud.phase === "result" ? (
              <View style={styles.bannerDock} pointerEvents="none">
                <Text style={[styles.banner, !banner.good && styles.bannerBad, small && styles.bannerSmall]}>{banner.title}</Text>
                <Text style={[styles.bannerDetail, small && styles.bannerDetailSmall]}>{banner.detail}</Text>
              </View>
            ) : null}

            {drawMode === "drawing" && sketch.length > 1 && canShoot ? <SketchOverlay points={sketch} width={size.width} height={size.height} /> : null}

            {playing && canShoot ? (
              <View style={[styles.drawPrompt, small && styles.drawPromptSmall, compactStage && styles.drawPromptCompact]} pointerEvents="none">
                <Text style={[styles.drawPromptText, small && styles.drawPromptTextSmall]}>
                  {drawMode === "drawing"
                    ? sketch.length > 1 ? "Keep drawing, release to lock it in" : nudge ? "Draw your shot first" : "1 · Hold & drag to draw your shot"
                    : drawReady
                      ? (hud.curl ? hud.curl + " · " : "") + (hud.phase === "charging" ? (small ? "Tap SHOOT in the green!" : "Tap Space or SHOOT in the green!") : small ? "Path locked · tap SHOOT in the green" : "Path locked · tap Space or SHOOT in the green")
                      : "Locking in your path…"}
                </Text>
              </View>
            ) : null}

            {duel?.live && aiming && !canShoot ? (
              <View style={styles.duelDock} pointerEvents="box-none">
                <View style={styles.duelCard}>
                  {chooseDive ? (
                    <>
                      <Text style={styles.duelTitle}>YOU’RE IN GOAL · PICK A DIVE</Text>
                      {[3, 0].map(row => (
                        <View key={row} style={styles.zoneRow}>
                          {[row, row + 1, row + 2].map(zone => (
                            <Pressable
                              key={zone}
                              accessibilityRole="button"
                              accessibilityLabel={"Dive " + ZONES[zone].toLowerCase()}
                              style={({ pressed }) => [styles.zone, pressed && styles.zonePressed]}
                              onPress={() => submitMove(diveIndex, [zone])}
                            >
                              <Text style={styles.zoneLabel}>{ZONES[zone]}</Text>
                            </Pressable>
                          ))}
                        </View>
                      ))}
                    </>
                  ) : (
                    <Text style={styles.duelTitle} accessibilityLiveRegion="polite">
                      {sending ? "Locking in…" : striker ? "Your kick · Waiting for the keeper" :
                        (ZONES[chosenZone ?? -1] ?? "Dive locked") + " · Waiting for the kick"}
                    </Text>
                  )}
                </View>
              </View>
            ) : null}

            {playing && (!duel || canShoot) ? <PowerBar power={hud.power / 100} live={hud.phase === "charging"} locked={hud.phase !== "aim" && hud.phase !== "charging"} small={small} compact={compactStage} /> : null}

            {playing && (!duel || canShoot) ? (
              <View style={[styles.controls, compactStage && styles.controlsCompact]} pointerEvents="box-none">
                {canShoot && drawMode === "locked" ? (
                  <View style={[styles.drawTools, small && styles.drawToolsSmall]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Redraw"
                      nativeID="penalty-draw"
                      style={[styles.drawButton, small && styles.drawButtonSmall]}
                      onPress={redraw}
                    >
                      <Text style={styles.drawIcon} selectable={false}>✎</Text>
                      <Text style={[styles.drawLabel, small && styles.drawLabelSmall]} selectable={false}>Redraw</Text>
                    </Pressable>
                  </View>
                ) : null}
                <View style={styles.meterSpacer} pointerEvents="none" />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Shoot"
                  nativeID="penalty-shoot"
                  style={[styles.shoot, small && styles.shootSmall, (!canShoot || !drawReady) && styles.shootOff]}
                  onPressIn={tapShoot}
                  onPress={tapShoot}
                >
                  <Text style={styles.shootLabel} selectable={false}>SHOOT</Text>
                </Pressable>
              </View>
            ) : null}

            {!duel && hud.phase === "ready" ? (
              <View style={styles.startDock} pointerEvents="box-none">
                <View style={[styles.card, small && styles.cardSmall]}>
                  <Text style={[styles.title, small && styles.titleSmall]}>PENALTY KINGS</Text>
                  <Text style={styles.copy}>Ten penalties under the lights. Beat the keeper, hit the crown ring for +150, and keep your streak alive.</Text>
                  <Text style={styles.copy}>
                    {Platform.OS !== "web" || small
                      ? "1. Drag on the pitch to draw a straight or curved line to the goal. 2. The power bar sweeps: tap SHOOT when the needle is in the green."
                      : "1. Hold left-click and drag to draw a straight or curved line to the goal. 2. The power bar sweeps: tap Space or SHOOT when the needle is in the green."}
                  </Text>
                  <Pressable accessibilityRole="button" style={styles.button} onPress={begin}>
                    <Text style={styles.buttonLabel}>Start shootout</Text>
                  </Pressable>
                  {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
                </View>
              </View>
            ) : null}
            {!duel && hud.phase === "over" ? (
              <View style={styles.overlay}>
                <Text style={[styles.title, small && styles.titleSmall]}>{hud.goals >= 8 ? "PENALTY KING!" : "FULL TIME"}</Text>
                <Text style={styles.finalScore}>{hud.score}</Text>
                <Text style={styles.copy}>
                  {hud.goals} of {KICKS} scored · {hud.crowns} crown {hud.crowns === 1 ? "shot" : "shots"} · best streak {hud.bestStreak}
                </Text>
                <Text style={styles.best}>{newBest ? "New best score!" : `Best score ${best}`}</Text>
                {saveStatus ? <Text style={styles.copy}>{saveStatus}</Text> : null}
                <Pressable accessibilityRole="button" style={styles.button} onPress={begin}>
                  <Text style={styles.buttonLabel}>Play again</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
          <MaximizeButton />
        </View>
        {!duel && playing ? (
          <BoostBar boosts={boosts} blocked={blocked || boardOpen || challengesOpen} controls={{
            retry_shot: { ready: canRetryKick(game), apply: () => { if (retryKick(game)) setBanner(null); } },
            power_boost: { ready: true, active: game.sweetKicks, apply: () => { game.sweetKicks = 2; setSweet(value => value + 1); } },
          }} />
        ) : null}
        <Text style={styles.hint}>
          {duel ? "Five kicks each. The keeper secretly picks a dive. As striker, draw your shot toward the goal and tap SHOOT in the green. Swap roles after every kick." :
            "1. Hold and drag on the pitch to draw a straight or curved line to the goal. 2. Watch the sweeping power bar and tap Space or SHOOT when the needle is in the green to bend the ball along your line. Too much power flies over; too little is easy to save."}
        </Text>
      </GameFrame>
    </View>
  );
}

/** Live ink while the player drags out a stroke: a glowing tapered line that follows the pointer. */
function SketchOverlay({ points, width, height }: { points: { x: number; y: number }[]; width: number; height: number }) {
  if (Platform.OS !== "web") return null;
  const d = points.map((p, i) => (i === 0 ? "M" : "L") + p.x.toFixed(1) + " " + p.y.toFixed(1)).join(" ");
  const end = points[points.length - 1]!;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {React.createElement(
        "svg",
        { width: "100%", height: "100%", viewBox: "0 0 " + Math.max(1, width) + " " + Math.max(1, height), style: { position: "absolute", inset: 0, overflow: "visible" } },
        React.createElement("path", { d, fill: "none", stroke: "#39c6ff", strokeOpacity: 0.28, strokeWidth: 16, strokeLinecap: "round", strokeLinejoin: "round" }),
        React.createElement("path", { d, fill: "none", stroke: "#bff4ff", strokeOpacity: 0.95, strokeWidth: 4, strokeLinecap: "round", strokeLinejoin: "round" }),
        React.createElement("circle", { cx: end.x, cy: end.y, r: 11, fill: "none", stroke: "#ffe08a", strokeWidth: 3 }),
      )}
    </View>
  );
}

const shadow = { textShadowColor: "rgba(0, 16, 10, 0.95)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 };


const FONT = Platform.select({ web: "system-ui, -apple-system, Segoe UI, sans-serif", default: undefined });

/**
 * Fast Hoops's vertical power bar, copied in design: recessed dark bevelled panel, warm
 * red-orange-yellow gradient track, green sweet-spot band, glass gloss and a gold-tipped needle.
 * The needle sweeps on its own once a drawn path is locked, and a tap freezes it.
 */
function PowerBar({ power, live, locked, small, compact }: { power: number; live: boolean; locked: boolean; small: boolean; compact: boolean }) {
  const W = small ? 62 : 84;
  const H = compact ? 142 : small ? 196 : 262;
  const trackTop = small ? 34 : 44;
  const trackH = H - trackTop - (small ? 10 : 12);
  const cx = W / 2;
  const tw = small ? 18 : 24;
  const at = (p: number) => trackTop + (1 - (Math.min(POWER_MAX, Math.max(POWER_MIN, p)) - POWER_MIN) / (POWER_MAX - POWER_MIN)) * trackH;
  const strongY = at(SWEET_HIGH);
  const shortY = at(SWEET_LOW);
  const idealY = at((SWEET_LOW + SWEET_HIGH) / 2);
  const markerY = at(power);
  const ticks = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]
    .map((mark) => trackTop + mark * trackH)
    .filter((y) => y < strongY - 4 || y > shortY + 4);
  const needle = small ? 15 : 20;
  return (
    <View
      style={[styles.powerDock, small && styles.powerDockSmall, compact && styles.powerDockCompact]}
      pointerEvents="none"
      accessibilityLabel={"Power " + Math.round(power * 100) + " percent"}
    >
      <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <Defs>
          <LinearGradient id="pk-power-track" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#c9302e" />
            <Stop offset="0.1" stopColor="#e0602f" />
            <Stop offset="0.2" stopColor="#f3b23c" />
            <Stop offset="0.3" stopColor="#f9e27a" />
            <Stop offset="0.42" stopColor="#f6cf4a" />
            <Stop offset="0.58" stopColor="#f08a2c" />
            <Stop offset="0.8" stopColor="#d63a35" />
            <Stop offset="1" stopColor="#c9302e" />
          </LinearGradient>
          <LinearGradient id="pk-power-sweet" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#b6ffc4" />
            <Stop offset="0.5" stopColor="#46d86a" />
            <Stop offset="1" stopColor="#1d9c48" />
          </LinearGradient>
          <LinearGradient id="pk-power-gloss" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
            <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.06" />
            <Stop offset="1" stopColor="#000000" stopOpacity="0.3" />
          </LinearGradient>
        </Defs>
        <Rect x="1" y="1" width={W - 2} height={H - 2} rx={small ? 14 : 18} fill="rgba(8, 12, 24, 0.86)" stroke="rgba(255, 207, 107, 0.75)" strokeWidth="1.5" />
        <SvgText x={cx} y={small ? 17 : 21} fill="#ffe2a8" fontSize={small ? 10 : 13} fontWeight="900" letterSpacing={small ? 1.6 : 2.5} textAnchor="middle" fontFamily={FONT}>
          POWER
        </SvgText>
        <SvgText x={cx} y={small ? 28 : 35} fill={live ? "#b8c8ee" : locked ? "#8ff0a4" : "#8f9bbd"} fontSize={small ? 8 : 10.5} fontWeight="700" textAnchor="middle" fontFamily={FONT}>
          {live ? "Lock in the green" : locked ? "Locked" : "Draw first"}
        </SvgText>
        <Rect x={cx - tw / 2 - 5} y={trackTop - 5} width={tw + 10} height={trackH + 10} rx={(tw + 10) / 2} fill="#05070f" stroke="rgba(255, 255, 255, 0.18)" />
        <Rect x={cx - tw / 2} y={trackTop} width={tw} height={trackH} rx={tw / 2} fill="url(#pk-power-track)" />
        {ticks.map((y) => (
          <Rect key={y} x={cx - tw / 4} y={y - 0.75} width={tw / 2} height="1.5" fill="rgba(20, 8, 0, 0.45)" />
        ))}
        <Rect x={cx - tw / 2 - 3} y={strongY} width={tw + 6} height={shortY - strongY} rx="6" fill="url(#pk-power-sweet)" stroke="#eafff0" strokeWidth="1.5" />
        <Rect x={cx - tw / 2 + 1} y={idealY - 0.75} width={tw - 2} height="1.5" fill="rgba(4, 50, 20, 0.75)" />
        <Rect x={cx - tw / 2} y={trackTop} width={tw} height={trackH} rx={tw / 2} fill="url(#pk-power-gloss)" />
        <G transform={`translate(0 ${markerY})`} opacity={live || locked ? 1 : 0.55}>
          <Rect x={cx - needle - 2} y="-7" width={(needle + 2) * 2} height="14" rx="7" fill="rgba(255, 255, 255, 0.22)" />
          <Rect x={cx - needle} y="-3.5" width={needle * 2} height="7" rx="3.5" fill="#ffffff" stroke="#2a1a05" strokeWidth="1.5" />
          <Path d={`M${cx - needle - 10} -7 L${cx - needle - 10} 7 L${cx - needle - 1} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
          <Path d={`M${cx + needle + 10} -7 L${cx + needle + 10} 7 L${cx + needle + 1} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
        </G>
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  stage: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#041a14",
    userSelect: "none",
    cursor: "pointer",
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(40, 230, 140, 0.28)",
    ...(Platform.OS === "web" ? ({ touchAction: "none" } as object) : null),
  },
  stageTall: { aspectRatio: 4 / 5 },
  // The right padding leaves the corner free for the maximize button.
  hud: { position: "absolute", top: 10, left: 10, right: 58, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  panel: { backgroundColor: "rgba(3, 20, 16, 0.72)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: "rgba(255, 207, 107, 0.4)" },
  panelNarrow: { paddingHorizontal: 4 },
  hudLabelNarrow: { fontSize: 10, letterSpacing: 1 },
  dotsNarrow: { gap: 2 },
  center: { alignItems: "center", gap: 4 },
  right: { alignItems: "flex-end" },
  hudLabel: { color: "#ffd98a", fontSize: 11, fontWeight: "900", letterSpacing: 2, ...shadow },
  score: { color: "#ffffff", fontSize: 28, fontWeight: "900", ...shadow },
  streak: { color: "#8dffbe", fontSize: 28, fontWeight: "900", ...shadow },
  scoreSmall: { fontSize: 17 },
  dots: { flexDirection: "row", gap: 4, paddingBottom: 3 },
  dot: { width: 13, height: 13, borderRadius: 7, borderWidth: 1.5, borderColor: "rgba(255, 255, 255, 0.55)" },
  dotSmall: { width: 8, height: 8 },
  dotGoal: { backgroundColor: "#3ee887", borderColor: "#c9ffe0" },
  dotMiss: { backgroundColor: "#f0433a", borderColor: "#ffd0c8" },
  bannerDock: { position: "absolute", left: 0, right: 0, top: "46%", alignItems: "center" },
  banner: { color: "#ffd45c", fontSize: 54, fontWeight: "900", fontStyle: "italic", letterSpacing: 2, textAlign: "center", ...shadow },
  bannerBad: { color: "#ffffff" },
  bannerSmall: { fontSize: 28 },
  bannerDetail: { color: "#ffffff", fontSize: 24, fontWeight: "900", ...shadow },
  bannerDetailSmall: { fontSize: 15 },
  duelDock: { position: "absolute", bottom: 10, left: 8, right: 8, alignItems: "center" },
  duelCard: { width: "100%", maxWidth: 354, gap: 5, padding: 8, backgroundColor: "rgba(3, 20, 16, 0.94)", borderRadius: 14, borderWidth: 1, borderColor: "#d9a441" },
  duelTitle: { textAlign: "center", color: "#ffe3a3", fontSize: 13, fontWeight: "900", paddingVertical: 3 },
  zoneRow: { flexDirection: "row", gap: 5 },
  zone: { flex: 1, minHeight: 44, backgroundColor: "#10583f", borderColor: "#5bbb92", borderWidth: 1, borderRadius: 7, justifyContent: "center" },
  zonePressed: { backgroundColor: "#16845f" },
  zoneLabel: { color: "#ffffff", fontSize: 13, fontWeight: "800", textAlign: "center" },
  meterSpacer: { flex: 1 },
  controlsCompact: { right: 74 },
  drawPromptCompact: { right: 64 },
  powerDock: { position: "absolute", right: 12, top: 92 },
  powerDockSmall: { right: 6, top: 118 },
  powerDockCompact: { top: 70 },
  controls: { position: "absolute", left: 12, right: 12, bottom: 10, flexDirection: "row", justifyContent: "flex-end", alignItems: "flex-end", gap: 14 },
  meterLabelSmall: { fontSize: 9, letterSpacing: 1 },
  meterBox: { flex: 1, maxWidth: 320, minWidth: 0, alignItems: "flex-end", gap: 5, paddingBottom: 8 },
  meter: { alignSelf: "stretch", height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: "#ffe2a8", backgroundColor: "rgba(3, 16, 12, 0.85)", overflow: "hidden" },
  sweet: { position: "absolute", top: 0, bottom: 0, backgroundColor: "rgba(62, 232, 135, 0.38)" },
  danger: { position: "absolute", top: 0, bottom: 0, backgroundColor: "rgba(240, 67, 58, 0.45)" },
  fill: { position: "absolute", left: 0, top: 4, bottom: 4, borderRadius: 4, backgroundColor: "#ffffff" },
  fillSweet: { backgroundColor: "#7dffb0" },
  fillHot: { backgroundColor: "#ff6a5c" },
  shoot: { width: 92, height: 92, borderRadius: 46, borderWidth: 3, borderColor: "#ffe2a8", backgroundColor: "#f08232", alignItems: "center", justifyContent: "center", userSelect: "none", boxShadow: "0 6px 18px rgba(0, 0, 0, 0.55)" },
  shootSmall: { width: 76, height: 76, borderRadius: 38 },
  shootDown: { backgroundColor: "#23c46b", transform: [{ scale: 0.94 }] },
  shootOff: { opacity: 0.45 },
  shootLabel: { color: "#1b0f06", fontSize: 17, fontWeight: "900", letterSpacing: 1, userSelect: "none" },
  // The start card sits to one side so the goal stays in view.
  startDock: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "flex-end", padding: 14 },
  card: { maxWidth: 560, gap: 7, padding: 16, borderRadius: 16, alignItems: "center", backgroundColor: "rgba(3, 20, 16, 0.86)", borderWidth: 1, borderColor: "rgba(255, 207, 107, 0.6)" },
  cardSmall: { padding: 12, gap: 6 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", gap: 10, padding: 20, backgroundColor: "rgba(2, 14, 11, 0.72)" },
  title: { color: "#ffd45c", fontSize: 40, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textAlign: "center", ...shadow },
  titleSmall: { fontSize: 26, letterSpacing: 2 },
  copy: { color: "#e8fff2", fontSize: 14, textAlign: "center", maxWidth: 520 },
  finalScore: { color: "#ffe2a8", fontSize: 44, fontWeight: "900" },
  best: { color: "#f0c36a", fontSize: 15, fontWeight: "800" },
  button: { marginTop: 4, backgroundColor: "#f08232", borderColor: "#ffd18a", borderWidth: 2, borderRadius: 14, paddingHorizontal: 40, paddingVertical: 12 },
  buttonLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 20 },
  hint: { color: "#e7d7c4", fontSize: 14 },
  drawTools: { marginRight: "auto", alignItems: "flex-start", gap: 8, paddingBottom: 4 },
  drawToolsSmall: { gap: 6 },
  drawButton: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 999, borderWidth: 2, borderColor: "rgba(255, 226, 168, 0.85)", backgroundColor: "rgba(4, 24, 20, 0.86)", userSelect: "none", boxShadow: "0 6px 18px rgba(0, 0, 0, 0.5)" },
  drawButtonSmall: { paddingHorizontal: 11, paddingVertical: 8 },
  drawButtonOn: { backgroundColor: "#ffd45c", borderColor: "#fff3cf", boxShadow: "0 0 0 3px rgba(255, 212, 92, 0.28), 0 0 26px rgba(255, 200, 80, 0.65)" },
  drawIcon: { color: "#ffe2a8", fontSize: 17, fontWeight: "900" },
  drawLabel: { color: "#ffe2a8", fontSize: 14, fontWeight: "900", letterSpacing: 0.6, userSelect: "none" },
  drawLabelSmall: { fontSize: 12 },
  drawLabelOn: { color: "#2a1a05" },
  cancelButton: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, borderWidth: 1.5, borderColor: "rgba(255, 255, 255, 0.45)", backgroundColor: "rgba(4, 24, 20, 0.8)", userSelect: "none" },
  cancelLabel: { color: "#f4f6ff", fontSize: 12, fontWeight: "800", letterSpacing: 0.5, userSelect: "none" },
  drawPrompt: { position: "absolute", left: 0, right: 0, top: 84, alignItems: "center" },
  drawPromptSmall: { top: 70 },
  drawPromptText: { color: "#fff6dc", fontSize: 15, fontWeight: "900", letterSpacing: 0.4, paddingHorizontal: 16, paddingVertical: 7, borderRadius: 999, backgroundColor: "rgba(3, 20, 16, 0.8)", borderWidth: 1, borderColor: "rgba(95, 227, 255, 0.7)", overflow: "hidden", ...shadow },
  drawPromptTextSmall: { fontSize: 12, paddingHorizontal: 11, paddingVertical: 5 },
  backdrop: { flex: 1, backgroundColor: "rgba(20, 10, 6, 0.72)", justifyContent: "center", alignItems: "center", padding: 20 },
});
