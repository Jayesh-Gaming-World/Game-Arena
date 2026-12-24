import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { GameFrame, MaximizeButton } from "../GameFrame";
import { KICKS, newDraw, newGame, newInput, releaseCharge, start, startCharge, SWEET_HIGH, SWEET_LOW, type Game, type GameEvent } from "./game";
import { effects } from "./sound";
import { PenaltyStage } from "./Stage";
import { SettingsButton } from "../SettingsPanel";
import { PenaltyActions, PenaltyChallenges, PenaltyLeaderboard, PenaltyNotice } from "./PenaltyPanels";
import {
  loadPenaltyChallenges,
  loadPenaltyIdentity,
  loadPenaltyLeaderboard,
  newShotEventId,
  recordPenaltyKick,
  submitPenaltyScore,
  type PenaltyIdentity,
  type PenaltyLeaderboardEntry,
} from "./penaltyApi";
import type { DailyChallenge, WalletState } from "../wallet";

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
    power: game.phase === "charging" || game.phase === "runup" ? Math.round(game.power * 100) : 0,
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
  onSettings,
}: {
  blocked: boolean;
  onExit: () => void;
  name: string;
  onSettings?: () => void;
}) {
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
  blockedRef.current = blocked;
  const size = useRef({ width: 1, height: 1 });
  // Leaderboard and daily challenges, kept inside Penalty Kings.
  const identity = useRef<Promise<PenaltyIdentity> | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [board, setBoard] = useState<PenaltyLeaderboardEntry[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState(false);
  const [challengesOpen, setChallengesOpen] = useState(false);
  const [challenges, setChallenges] = useState<DailyChallenge[]>([]);
  const [challengesLoading, setChallengesLoading] = useState(false);
  const [challengesError, setChallengesError] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const [notice, setNotice] = useState("");
  const nameRef = useRef(name);
  nameRef.current = name;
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
  async function reportKick(kick: PenaltyKick) {
    try {
      const id = await who();
      if (!id.token && !id.guestId) return;
      applyChallenges(await recordPenaltyKick(id, {
        event_id: newShotEventId(),
        kicks: 1,
        goals: kick.goals,
        crowns: kick.crowns,
        game_score: kick.gameScore,
        game_finished: kick.gameFinished,
      }));
    } catch {
      // Challenge progress is best effort; the shootout itself carries on.
    }
  }
  async function saveScore(score: number, goals: number) {
    setSaveStatus("Saving score…");
    try {
      await submitPenaltyScore(await who(), nameRef.current, score, goals);
      setSaveStatus("Score saved to the Penalty Kings leaderboard · " + score + " pts");
    } catch {
      setSaveStatus("Could not save score. You can still play again.");
    }
  }
  blockedRef.current = blocked || boardOpen || challengesOpen;
  const { width } = useWindowDimensions();
  const small = width < 640;

  const game = gameRef.current;
  const input = inputRef.current;

  function refresh() {
    const next = snapshot(gameRef.current);
    const key = Object.values(next).join("|");
    if (key === hudKey.current) return;
    hudKey.current = key;
    setHud(next);
  }

  function begin() {
    soundRef.current.unlock();
    start(game);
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

  function charge() {
    if (blockedRef.current) return;
    soundRef.current.unlock();
    startCharge(gameRef.current);
  }

  function release() {
    releaseCharge(gameRef.current);
    blur();
  }

  function onEvents(events: GameEvent[]) {
    for (const event of events) {
      if (event.type === "kick") soundRef.current.kick(event.power);
      if (event.type === "result") {
        const { outcome, crown } = event.shot;
        soundRef.current[outcome === "goal" ? "goal" : outcome === "saved" ? "saved" : outcome === "post" ? "post" : "miss"]();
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

  // The banner clears when the next kick is ready.
  useEffect(() => {
    if (hud.phase === "aim") setBanner(null);
  }, [hud.phase]);

  useEffect(() => {
    void refreshChallenges();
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
        if (!event.repeat) charge();
      }
    };
    const onUp = (event: KeyboardEvent) => {
      const direction = keys[event.code];
      if (direction) inputRef.current[direction] = false;
      if (event.code === "Space" && !typing(event)) {
        event.preventDefault();
        release();
      }
    };

    // Mouse: move to aim, hold to build power, let go to shoot. Touch: drag to aim, then hold SHOOT.
    const stage = document.getElementById("penalty-stage");
    let touching = false;
    let mouseHeld = false;
    const aim = (event: PointerEvent) => {
      const box = stage!.getBoundingClientRect();
      inputRef.current.pointer = {
        x: ((event.clientX - box.left) / box.width) * 2 - 1,
        y: 1 - ((event.clientY - box.top) / box.height) * 2,
      };
    };
    const onCanvas = (event: PointerEvent) => (event.target as HTMLElement).tagName === "CANVAS";
    const move = (event: PointerEvent) => {
      if (sketching) {
        const p = local(event);
        const last = drawStroke.current[drawStroke.current.length - 1];
        if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= 2) {
          drawStroke.current.push(p);
          inputRef.current.stroke = [...drawStroke.current];
          setSketch([...drawStroke.current]);
        }
        return;
      }
      if (gameRef.current.draw.mode !== "off") return;
      if (onCanvas(event) && (event.pointerType === "mouse" || touching)) aim(event);
    };
    const local = (event: PointerEvent) => {
      const box = stage!.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    let sketching = false;
    const press = (event: PointerEvent) => {
      const mode = gameRef.current.draw.mode;
      if (mode === "drawing") {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if ((event.target as HTMLElement).closest?.('[role="button"]')) return;
        if (gameRef.current.phase !== "aim") return;
        event.preventDefault();
        sketching = true;
        drawStroke.current = [local(event)];
        inputRef.current.stroke = [...drawStroke.current];
        return;
      }
      if (!onCanvas(event)) return;
      if (mode === "locked") {
        // Path locked: hold the stage to charge, like the normal mouse hold.
        if (event.pointerType === "mouse") {
          if (event.button !== 0) return;
          mouseHeld = true;
          charge();
        }
        return;
      }
      aim(event);
      if (event.pointerType === "mouse") {
        if (event.button !== 0) return;
        mouseHeld = true;
        // The aim is applied on the next frame, so the power starts after it.
        charge();
      } else touching = true;
    };
    const lift = (event: PointerEvent) => {
      if (sketching) {
        sketching = false;
        const stroke = [...drawStroke.current, local(event)];
        inputRef.current.drawnStroke = stroke;
        inputRef.current.stroke = null;
        setSketch(stroke);
        return;
      }
      touching = false;
      if (event.pointerType === "mouse" && mouseHeld) {
        mouseHeld = false;
        release();
      }
    };
    const clear = () => {
      const i = inputRef.current;
      i.left = i.right = i.up = i.down = false;
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", clear);
    stage?.addEventListener("pointermove", move);
    stage?.addEventListener("pointerdown", press);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", lift);
    window.addEventListener("pointercancel", lift);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", clear);
      stage?.removeEventListener("pointermove", move);
      window.removeEventListener("pointermove", move);
      stage?.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", lift);
      window.removeEventListener("pointercancel", lift);
    };
  }, []);

  // ---------- Draw your shot ----------
  const drawStroke = useRef<{ x: number; y: number }[]>([]);
  const [sketch, setSketch] = useState<{ x: number; y: number }[]>([]);
  const drawMode = hud.draw as "off" | "drawing" | "locked";
  const drawReady = hud.drawReady;

  function toggleDraw() {
    const g = gameRef.current;
    if (g.phase !== "aim") return;
    if (g.draw.mode === "off") g.draw = { mode: "drawing", stroke: [], path: null };
    else if (g.draw.mode === "drawing") g.draw = newDraw();
    else g.draw = { mode: "drawing", stroke: [], path: null }; // Redraw
    drawStroke.current = [];
    setSketch([]);
    inputRef.current.stroke = null;
    inputRef.current.drawnStroke = null;
    blur();
    refresh();
  }

  function cancelDraw() {
    gameRef.current.draw = newDraw();
    drawStroke.current = [];
    setSketch([]);
    inputRef.current.stroke = null;
    inputRef.current.drawnStroke = null;
    blur();
    refresh();
  }

  function touchAim(event: GestureResponderEvent) {
    const { locationX, locationY } = event.nativeEvent;
    input.pointer = { x: (locationX / size.current.width) * 2 - 1, y: 1 - (locationY / size.current.height) * 2 };
  }

  const results = hud.results ? hud.results.split(",") : [];
  const playing = hud.phase !== "ready" && hud.phase !== "over";
  const canShoot = hud.phase === "aim" || hud.phase === "charging";

  return (
    <View style={styles.wrap}>
      <PenaltyNotice text={notice} />
      <View style={styles.header}>
        <Pressable accessibilityRole="button" style={styles.back} onPress={onExit}>
          <Text style={styles.backLabel}>‹ Arena</Text>
        </Pressable>
        <Text style={styles.heading}>Penalty Kings</Text>
        {onSettings ? <SettingsButton compact iconOnly={width < 520} onPress={onSettings} /> : null}
      </View>
      <PenaltyActions onLeaderboard={openBoard} onChallenges={openChallenges} />
      <PenaltyChallenges open={challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={() => setChallengesOpen(false)} />
      {boardOpen ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setBoardOpen(false)}>
          <View style={styles.backdrop}>
            <ScrollView style={{ width: "100%", maxWidth: 560, maxHeight: "90%" }} contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}>
              <PenaltyLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={() => setBoardOpen(false)} />
            </ScrollView>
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
              size.current = event.nativeEvent.layout;
            }}
          >
            <View style={StyleSheet.absoluteFill}>
              <PenaltyStage game={game} input={input} paused={blocked} onEvents={onEvents} onFrame={refresh} />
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
                <View style={styles.panel}>
                  <Text style={styles.hudLabel}>SCORE</Text>
                  <Text style={[styles.score, small && styles.scoreSmall]}>{hud.score}</Text>
                </View>
                <View style={[styles.panel, styles.center]}>
                  <Text style={styles.hudLabel}>
                    KICK {Math.min(KICKS, results.length + (hud.phase === "result" ? 0 : 1))} OF {KICKS}
                  </Text>
                  <View style={styles.dots}>
                    {Array.from({ length: KICKS }, (_, i) => (
                      <View
                        key={i}
                        style={[styles.dot, small && styles.dotSmall, results[i] === "goal" && styles.dotGoal, results[i] && results[i] !== "goal" ? styles.dotMiss : null]}
                      />
                    ))}
                  </View>
                </View>
                <View style={[styles.panel, styles.right]}>
                  <Text style={styles.hudLabel}>STREAK</Text>
                  <Text style={[styles.streak, small && styles.scoreSmall]}>×{hud.streak}</Text>
                </View>
              </View>
            ) : null}

            {banner && hud.phase === "result" ? (
              <View style={styles.bannerDock} pointerEvents="none">
                <Text style={[styles.banner, !banner.good && styles.bannerBad, small && styles.bannerSmall]}>{banner.title}</Text>
                <Text style={[styles.bannerDetail, small && styles.bannerDetailSmall]}>{banner.detail}</Text>
              </View>
            ) : null}

            {drawMode === "drawing" && sketch.length > 1 && canShoot ? <SketchOverlay points={sketch} width={size.current.width} height={size.current.height} /> : null}

            {playing && canShoot && drawMode !== "off" ? (
              <View style={[styles.drawPrompt, small && styles.drawPromptSmall]} pointerEvents="none">
                <Text style={[styles.drawPromptText, small && styles.drawPromptTextSmall]}>
                  {drawMode === "drawing"
                    ? sketch.length > 1 ? "Keep drawing, release to lock it in" : "Hold & drag to draw your shot"
                    : drawReady
                      ? (hud.curl ? hud.curl + " · " : "") + (hud.phase === "charging" ? "Release in the green!" : small ? "Path locked · hold SHOOT, release in the green" : "Path locked · hold Space or SHOOT, release in the green")
                      : "Locking in your path…"}
                </Text>
              </View>
            ) : null}

            {playing ? (
              <View style={styles.controls} pointerEvents="box-none">
                {canShoot ? (
                  <View style={[styles.drawTools, small && styles.drawToolsSmall]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={drawMode === "locked" ? "Redraw" : "Draw your shot"}
                      nativeID="penalty-draw"
                      style={[styles.drawButton, small && styles.drawButtonSmall, drawMode !== "off" && styles.drawButtonOn]}
                      onPress={toggleDraw}
                    >
                      <Text style={[styles.drawIcon, drawMode !== "off" && styles.drawLabelOn]} selectable={false}>✎</Text>
                      <Text style={[styles.drawLabel, small && styles.drawLabelSmall, drawMode !== "off" && styles.drawLabelOn]} selectable={false}>
                        {drawMode === "locked" ? "Redraw" : drawMode === "drawing" ? "Drawing…" : "Draw your shot"}
                      </Text>
                    </Pressable>
                    {drawMode !== "off" ? (
                      <Pressable accessibilityRole="button" accessibilityLabel="Cancel drawn shot" nativeID="penalty-draw-cancel" style={[styles.cancelButton, small && styles.drawButtonSmall]} onPress={cancelDraw}>
                        <Text style={[styles.cancelLabel, small && styles.drawLabelSmall]} selectable={false}>Cancel</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
                <View style={styles.meterBox} pointerEvents="none">
                  <Text style={[styles.hudLabel, small && styles.meterLabelSmall]} numberOfLines={1}>
                    {hud.phase === "charging"
                      ? "RELEASE TO SHOOT"
                      : drawMode === "drawing"
                        ? small ? "DRAW PATH" : "DRAW YOUR PATH"
                        : drawMode === "locked"
                          ? small ? "HOLD SHOOT" : "HOLD FOR POWER"
                          : small ? "DRAG TO AIM" : "AIM, THEN HOLD FOR POWER"}
                  </Text>
                  <View style={styles.meter} accessibilityLabel={"Power " + hud.power + " percent"}>
                    <View style={[styles.sweet, { left: `${SWEET_LOW * 100}%`, width: `${(SWEET_HIGH - SWEET_LOW) * 100}%` }]} />
                    <View style={[styles.danger, { left: "86%", width: "14%" }]} />
                    <View style={[styles.fill, { width: `${hud.power}%` }, hud.power > 86 ? styles.fillHot : hud.power >= SWEET_LOW * 100 ? styles.fillSweet : null]} />
                  </View>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Shoot"
                  nativeID="penalty-shoot"
                  style={[styles.shoot, small && styles.shootSmall, hud.phase === "charging" && styles.shootDown, (!canShoot || drawMode === "drawing") && styles.shootOff]}
                  onPressIn={drawMode === "drawing" ? undefined : charge}
                  onPressOut={drawMode === "drawing" ? undefined : release}
                >
                  <Text style={styles.shootLabel} selectable={false}>SHOOT</Text>
                </Pressable>
              </View>
            ) : null}

            {hud.phase === "ready" ? (
              <View style={styles.startDock} pointerEvents="box-none">
                <View style={[styles.card, small && styles.cardSmall]}>
                  <Text style={[styles.title, small && styles.titleSmall]}>PENALTY KINGS</Text>
                  <Text style={styles.copy}>Ten penalties under the lights. Beat the keeper, hit the crown ring for +150, and keep your streak alive.</Text>
                  <Text style={styles.copy}>
                    {Platform.OS !== "web" || small
                      ? "Drag on the goal to aim. Hold SHOOT and let go for power."
                      : "Mouse or arrows aim. Hold the mouse or Space to charge, let go to shoot."}
                  </Text>
                  <Pressable accessibilityRole="button" style={styles.button} onPress={begin}>
                    <Text style={styles.buttonLabel}>Start shootout</Text>
                  </Pressable>
                  {best > 0 ? <Text style={styles.best}>Best score {best}</Text> : null}
                </View>
              </View>
            ) : null}
            {hud.phase === "over" ? (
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
        <Text style={styles.hint}>
          Aim with the mouse, a drag, or the arrow keys. Hold Space, the mouse, or SHOOT, then let go in the green. Red power flies over.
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

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  header: { flexDirection: "row", alignItems: "center", gap: 14, paddingRight: 110 },
  back: { backgroundColor: "rgba(34, 44, 71, 0.95)", borderColor: "rgba(255, 207, 107, 0.35)", borderWidth: 1, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 },
  backLabel: { color: "#f4f6ff", fontWeight: "800" },
  heading: { color: "#ffe2a8", fontSize: 28, fontWeight: "900", textShadowColor: "rgba(232, 119, 46, 0.55)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 14 },
  stage: {
    width: "100%",
    aspectRatio: 940 / 580,
    backgroundColor: "#041a14",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#d9a441",
    overflow: "hidden",
    userSelect: "none",
    cursor: "pointer",
    boxShadow: "0 0 0 1px rgba(255, 207, 107, 0.25), 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 36px rgba(40, 230, 140, 0.28)",
    ...(Platform.OS === "web" ? ({ touchAction: "none" } as object) : null),
  },
  stageTall: { aspectRatio: 4 / 5 },
  // The right padding leaves the corner free for the maximize button.
  hud: { position: "absolute", top: 10, left: 10, right: 58, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  panel: { backgroundColor: "rgba(3, 20, 16, 0.72)", borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: "rgba(255, 207, 107, 0.4)" },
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
