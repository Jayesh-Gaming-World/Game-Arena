import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createElement, useContext, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { BoostBar } from "../boosts/BoostBar";
import { BoostWalletContext, useBoosts } from "../boosts/useBoosts";
import { GameFrame, MaximizeButton } from "../GameFrame";
import { GameGateContext } from "../gameGateContext";
import { useGameSession, useGameSessionVisible } from "../gameSessionContext";
import { GameTabs } from "../GameTabs";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { useSpacebarStartReplay } from "../useSpacebarStartReplay";
import type { DailyChallenge } from "../wallet";
import { loadChallenges, loadLeaderboard, recordProgress, submitScore, type Entry, type Report } from "./api";
import {
  LEVELS, MALLET_R, WIN_GOALS, newGame, newInput, saveGoal, start, step, type Difficulty, type Game, type GameEvent,
} from "./engine";
import { drawFrame, drawTable, fitView, newEffects, toRink, toScreen, type View as RinkView } from "./render";
import { puckSounds } from "./sound";
import type { HyperPuckV2Props } from "./types";

const DIFFICULTIES: Difficulty[] = ["casual", "pro", "master"];
const LEVEL_KEY = "hyper-puck-v2-level";
const BEST_KEY = "hyper-puck-v2-best";
const MUTE_KEY = "hyper-puck-v2-muted";
/** Height of the one-row Arena Boosts bar under the table. */
const BOOST_ROW = 58;
/** A finger sits this far behind the mallet so it never hides it. */
const TOUCH_LEAD = 52;
const KEYS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], KeyA: [-1, 0], ArrowRight: [1, 0], KeyD: [1, 0],
  ArrowUp: [0, -1], KeyW: [0, -1], ArrowDown: [0, 1], KeyS: [0, 1],
};

type Hud = { phase: Game["phase"]; goals: number; aiGoals: number; streak: number; score: number };
const snapshot = (g: Game): Hud => ({ phase: g.phase, goals: g.goals, aiGoals: g.aiGoals, streak: g.streak, score: g.score });
type Panel = "help" | "board" | "challenges" | null;
type Toast = { title: string; detail: string; mine: boolean };

const blur = () => (document.activeElement as HTMLElement | null)?.blur();

export function HyperPuckV2({ blocked, onExit, name, onSettings, onFeedback }: HyperPuckV2Props) {
  const gate = useContext(GameGateContext);
  const wallet = useContext(BoostWalletContext);
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const visible = useGameSessionVisible();
  const boosts = useBoosts("hyper_puck_v2");
  const window_ = useWindowDimensions();
  const short = window_.height <= 500 && window_.width > window_.height;
  // The table is always vertical. On wide screens (desktop, landscape) the score, controls and
  // boosts move to a column beside it, so the upright table can use the full height.
  const beside = window_.width > window_.height;

  const gameRef = useRef(newGame());
  const inputRef = useRef(newInput());
  const effectsRef = useRef(newEffects());
  const soundRef = useRef(puckSounds());
  const keysRef = useRef(new Set<string>());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tableRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<RinkView>(fitView(380, 600, true));
  const playRef = useRef<React.ComponentRef<typeof View>>(null);
  const slotRef = useRef<React.ComponentRef<typeof View>>(null);
  const belowRef = useRef<React.ComponentRef<typeof View>>(null);

  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const [level, setLevel] = useState<Difficulty>("casual");
  const [userPaused, setUserPaused] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [muted, setMuted] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const [status, setStatus] = useState("");
  const [run, setRun] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Always vertical: the CPU defends the top goal and you defend the bottom goal, on every screen.
  const vertical = true;
  const [board, setBoard] = useState<Entry[] | null | "error">(null);
  const [challenges, setChallenges] = useState<DailyChallenge[] | null | "error">(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hudKey = useRef("");

  const playing = hud.phase === "drop" || hud.phase === "play" || hud.phase === "goal";
  const paused = blocked || !visible || userPaused || panel !== null || !!boosts.pending;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  function refresh() {
    const next = snapshot(gameRef.current);
    const key = Object.values(next).join("|");
    if (key === hudKey.current) return;
    hudKey.current = key;
    setHud(next);
  }

  function flash(next: Toast) {
    clearTimeout(toastTimer.current);
    setToast(next);
    toastTimer.current = setTimeout(() => setToast(null), 1150);
  }

  function report(progress: Report) {
    const current = walletRef.current;
    if (!current) return;
    void recordProgress(current, progress).then(state => {
      current.setBalance(state.balance);
      if (state.newly_completed?.length) setStatus("Challenge complete. AC added.");
    }).catch(() => {});
  }

  function onEvents(events: GameEvent[]) {
    const sound = soundRef.current;
    const game = gameRef.current;
    for (const event of events) {
      if (event.type === "hit") sound.hit(event.speed);
      else if (event.type === "wall") sound.wall(event.speed);
      else if (event.type === "drop") sound.drop();
      else if (event.type === "goal") {
        const mine = event.by === "player";
        sound.goal(mine);
        effectsRef.current.ripple = { u: event.u, v: event.v, age: 0, mine };
        effectsRef.current.trail = [];
        flash({ mine, title: mine ? "Goal!" : "CPU scores", detail: mine ? (game.streak > 1 ? game.streak + " in a row" : "+" + event.points) : "Your puck" });
        if (mine) report({ goals: 1, game_score: game.score });
      } else {
        sound.end(event.won);
        clearTimeout(toastTimer.current);
        setToast(null);
        report({ matches_finished: 1, matches_won: event.won ? 1 : 0, game_score: event.score });
        if (event.score > best) {
          setBest(event.score);
          setNewBest(true);
          void AsyncStorage.setItem(BEST_KEY, String(event.score)).catch(() => {});
        }
        const current = walletRef.current;
        if (current && event.score > 0) {
          setStatus("Saving score…");
          void submitScore(current, name, event.score, game.goals, game.aiGoals)
            .then(() => setStatus("Score saved to the leaderboard."))
            .catch(() => setStatus("Score could not be saved."));
        }
      }
    }
  }
  const eventsRef = useRef(onEvents);
  eventsRef.current = onEvents;

  function begin(next: Difficulty = level) {
    start(gameRef.current, next);
    effectsRef.current = newEffects();
    inputRef.current.target = null;
    keysRef.current.clear();
    boosts.newRun();
    setRun(value => value + 1);
    setUserPaused(false);
    setNewBest(false);
    setStatus("");
    setToast(null);
    soundRef.current.drop();
    refresh();
    blur();
  }

  function toMenu() {
    Object.assign(gameRef.current, newGame(level));
    effectsRef.current = newEffects();
    setUserPaused(false);
    setStatus("");
    setToast(null);
    refresh();
    blur();
  }

  function choose(next: Difficulty) {
    setLevel(next);
    void AsyncStorage.setItem(LEVEL_KEY, next).catch(() => {});
    blur();
  }

  function toggleSound() {
    setMuted(value => {
      soundRef.current.setMuted(!value);
      void AsyncStorage.setItem(MUTE_KEY, value ? "0" : "1").catch(() => {});
      return !value;
    });
    blur();
  }

  function openPanel(next: Panel) {
    setPanel(next);
    if (playing) setUserPaused(true);
    const current = walletRef.current;
    if (next === "board") {
      setBoard(null);
      if (current) void loadLeaderboard(current).then(setBoard).catch(() => setBoard("error"));
    }
    if (next === "challenges") {
      setChallenges(null);
      if (current) void loadChallenges(current).then(state => setChallenges(state.challenges ?? [])).catch(() => setChallenges("error"));
    }
  }

  useGameSession(playing ? "solo" : "idle", {
    runKey: run,
    summarize: () => gameRef.current.goals + "–" + gameRef.current.aiGoals + " · First to " + WIN_GOALS,
    quit: toMenu,
  });
  useSpacebarStartReplay(!playing && !panel, () => begin(), blocked || !visible);

  useEffect(() => {
    void AsyncStorage.getItem(LEVEL_KEY).then(value => { if (value && value in LEVELS) setLevel(value as Difficulty); }).catch(() => {});
    void AsyncStorage.getItem(BEST_KEY).then(value => setBest(Number(value) || 0)).catch(() => {});
    void AsyncStorage.getItem(MUTE_KEY).then(value => { setMuted(value === "1"); soundRef.current.setMuted(value === "1"); }).catch(() => {});
    const sound = soundRef.current;
    return () => { clearTimeout(toastTimer.current); sound.close(); };
  }, []);

  // Leaving the screen mid-match waits for the player before play goes on.
  useEffect(() => {
    if (!visible && playing) setUserPaused(true);
  }, [visible, playing]);
  useEffect(() => {
    const hide = () => {
      keysRef.current.clear();
      const phase = gameRef.current.phase;
      if (document.hidden && phase !== "ready" && phase !== "over") setUserPaused(true);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);

  // Size the upright table to the room left under the header.
  useEffect(() => {
    const slot = slotRef.current as unknown as HTMLElement | null;
    if (!slot) return;
    let frame = 0;
    const measure = () => {
      const root = playRef.current as unknown as HTMLElement;
      const box = slot.getBoundingClientRect();
      if (!root || !box.width) return;
      const scroller = root.closest<HTMLElement>("#game-scroll");
      const maximized = root.closest("[id^='game-max-']");
      const top = box.top + (!maximized && scroller ? scroller.scrollTop : 0);
      // Keep the boost row's space free from the start, so the table never jumps when a match begins.
      // Beside the table (wide screens) the boosts sit in the side column instead of below.
      const measured = (belowRef.current as unknown as HTMLElement | null)?.offsetHeight ?? 0;
      const below = beside ? 0 : Math.max(measured, walletRef.current ? BOOST_ROW : 0) + 8;
      const room = Math.floor(window.innerHeight - top - below - (maximized ? 14 : 12));
      const height = Math.max(beside ? 200 : 360, room);
      setSize(current => {
        const view = fitView(box.width, height, true);
        return current.width === view.width && current.height === view.height ? current : { width: view.width, height: view.height };
      });
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    observer.observe(slot);
    if (!beside && belowRef.current) observer.observe(belowRef.current as unknown as HTMLElement);
    window.addEventListener("resize", schedule);
    // The header can settle a moment after the first layout (fonts, badges, loading cover).
    const late = [setTimeout(measure, 250), setTimeout(measure, 900)];
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      late.forEach(clearTimeout);
    };
  }, [beside, window_.width, window_.height, playing, blocked, visible]);

  // Draw loop. The simulation only advances while nothing holds the game.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.width) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * ratio);
    canvas.height = Math.round(size.height * ratio);
    const view = fitView(size.width, size.height, vertical);
    viewRef.current = view;
    const table = (tableRef.current ??= document.createElement("canvas"));
    table.width = canvas.width;
    table.height = canvas.height;
    const ctx = canvas.getContext("2d");
    const tableContext = table.getContext("2d");
    if (!ctx || !tableContext) return;
    drawTable(tableContext, view, ratio);
    // Lets browser tests read where the puck and mallets are.
    (canvas as unknown as { rink: unknown }).rink = { game: gameRef.current, screen: (u: number, v: number) => toScreen(view, u, v) };
    let frame = 0;
    let last = performance.now();
    let ready = false;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const game = gameRef.current;
      const input = inputRef.current;
      let du = 0;
      let dv = 0;
      for (const code of keysRef.current) {
        const [x, y] = KEYS[code];
        du += view.vertical ? -y : x;
        dv += view.vertical ? x : y;
      }
      input.du = Math.sign(du);
      input.dv = Math.sign(dv);
      if (!pausedRef.current && !document.hidden) {
        const events = step(game, input, dt);
        if (events.length) eventsRef.current(events);
        refresh();
      }
      drawFrame(ctx, table, view, ratio, game, effectsRef.current, pausedRef.current ? 0 : dt);
      if (!ready) { ready = true; gate?.sceneReady(); }
      else gate?.frame(game.phase === "play");
    };
    tick(last);
    return () => cancelAnimationFrame(frame);
  }, [size.width, size.height]);

  // Mouse steers from anywhere on the page; a finger or pen drags on the table.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let finger: number | null = null;
    const aim = (event: PointerEvent) => {
      if (pausedRef.current) return;
      const box = canvas.getBoundingClientRect();
      const view = viewRef.current;
      const lead = event.pointerType === "mouse" ? 0 : Math.max(TOUCH_LEAD, MALLET_R * view.scale + 14);
      const x = event.clientX - box.left + (view.vertical ? 0 : lead);
      const y = event.clientY - box.top - (view.vertical ? lead : 0);
      inputRef.current.target = toRink(view, x, y);
      keysRef.current.clear();
    };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") {
        if (finger !== null) return;
        finger = event.pointerId;
        canvas.setPointerCapture?.(event.pointerId);
      }
      event.preventDefault();
      blur();
      aim(event);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "mouse" ? true : event.pointerId === finger) aim(event);
    };
    const up = (event: PointerEvent) => { if (event.pointerId === finger) finger = null; };
    canvas.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      canvas.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);

  useEffect(() => {
    const typing = (target: EventTarget | null) => target instanceof Element && !!target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']");
    const down = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || blocked || !visible || panel) return;
      const phase = gameRef.current.phase;
      const live = phase !== "ready" && phase !== "over";
      if (live && (event.code === "Escape" || event.code === "KeyP")) {
        // Escape also leaves the maximized view; only P toggles there.
        if (event.code === "Escape" && document.querySelector("[id^='game-max-']")) return;
        event.preventDefault();
        setUserPaused(value => !value);
      } else if (live && KEYS[event.code]) {
        event.preventDefault();
        keysRef.current.add(event.code);
        inputRef.current.target = null;
      } else if (!live && event.code === "Enter" && !(event.target instanceof Element && event.target.closest("button, [role='button']"))) {
        event.preventDefault();
        begin();
      }
    };
    const up = (event: KeyboardEvent) => { keysRef.current.delete(event.code); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  const steering = playing && !paused;
  // Gap from the table's left edge to the side column. Start, pause and result cards are up to
  // 340 wide and centered, so on a narrow upright table (landscape) the column steps further
  // left to stay clear of them.
  const cardHalf = Math.min(340, window_.width - 20) / 2;
  const sideGap = Math.max((size.width || 0) / 2 + (short ? 12 : 18), Math.ceil(cardHalf + 36));
  // On narrower wide screens the column's left edge (window/2 - sideGap - columnWidth) would run
  // off-screen. Slide the column, the table and the cards right together by just enough to keep
  // the column at least 8px inside the window, so the gaps between them never change.
  const columnWidth = short ? 196 : 228;
  const columnLeft = window_.width / 2 - sideGap - columnWidth;
  const wantedShift = beside && size.width ? Math.max(0, Math.ceil(8 - columnLeft)) : 0;
  // Never slide so far that the centered start, pause or result card (or the table) runs past the
  // right edge; whatever the column still lacks on the left comes from narrowing the column.
  const roomRight = Math.floor(window_.width / 2 - Math.max(cardHalf, (size.width || 0) / 2) - 8);
  const railShift = Math.min(wantedShift, Math.max(0, roomRight));
  const railWidth = columnWidth - Math.max(0, wantedShift - railShift);
  const railSlide = railShift ? ({ transform: [{ translateX: railShift }] } as const) : null;
  const scoreboard = (
    <View nativeID="hyperpuck2-score" style={[styles.score, beside && styles.scoreShort]}
      accessibilityLabel={"You " + hud.goals + ", CPU " + hud.aiGoals}>
      <View style={styles.team}>
        <Text style={[styles.teamLabel, styles.mine]}>YOU</Text>
        <Text style={styles.goals}>{hud.goals}</Text>
      </View>
      <View style={[styles.middle, window_.width < 360 && styles.hidden]}>
        <Text numberOfLines={1} style={styles.rule}>First to {WIN_GOALS}</Text>
        <Text numberOfLines={1} style={styles.note}>{hud.streak > 1 ? hud.streak + " in a row" : LEVELS[playing || hud.phase === "over" ? gameRef.current.difficulty : level].label}</Text>
      </View>
      <View style={styles.team}>
        <Text style={[styles.teamLabel, styles.theirs]}>CPU</Text>
        <Text style={styles.goals}>{hud.aiGoals}</Text>
      </View>
    </View>
  );
  const controls = (
    <View style={styles.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel={userPaused ? "Resume" : "Pause"} disabled={!playing}
        onPress={() => { setUserPaused(value => !value); blur(); }} style={[styles.icon, !playing && styles.off]}>
        <Text style={styles.iconText}>{userPaused ? "▶" : "❚❚"}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute sound" : "Mute sound"} onPress={toggleSound} style={styles.icon}>
        <Text style={[styles.iconText, muted && styles.struck]}>♪</Text>
      </Pressable>
      <MaximizeButton inline />
    </View>
  );
  const boostBar = playing ? (
    <BoostBar boosts={boosts} blocked={blocked || panel !== null} controls={{
      extra_life: { ready: hud.aiGoals > 0, apply: () => { saveGoal(gameRef.current); refresh(); } },
    }} />
  ) : null;

  const card = userPaused && playing ? (
    <View style={styles.card} nativeID="hyperpuck2-pause">
      <Text style={styles.cardTitle}>Paused</Text>
      <Button label="Resume" primary onPress={() => { setUserPaused(false); blur(); }} />
      <View style={styles.row}>
        <Button label="Restart" onPress={() => begin(gameRef.current.difficulty)} />
        <Button label="End match" onPress={toMenu} />
      </View>
    </View>
  ) : hud.phase === "ready" ? (
    <View style={styles.card} nativeID="hyperpuck2-start">
      <Text style={styles.cardTitle}>Hyper Puck V2</Text>
      <Text style={styles.copy}>{short ? "Drag your blue mallet. First to 7 wins." : "Move your blue mallet with the mouse, a finger or the arrow keys. First to 7 wins."}</Text>
      <View style={styles.row} accessibilityRole="radiogroup" accessibilityLabel="Difficulty">
        {DIFFICULTIES.map(key => (
          <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: level === key }} aria-checked={level === key}
            onPress={() => choose(key)} style={[styles.level, level === key && styles.levelOn]}>
            <Text style={[styles.levelText, level === key && styles.levelTextOn]}>{LEVELS[key].label}</Text>
          </Pressable>
        ))}
      </View>
      <Button label="Play" primary onPress={() => begin()} />
      {best ? <Text style={styles.note}>Your best: {best}</Text> : null}
    </View>
  ) : hud.phase === "over" ? (
    <View style={styles.card} nativeID="hyperpuck2-over">
      <Text style={styles.cardTitle}>{hud.goals > hud.aiGoals ? "You win!" : "CPU wins"}</Text>
      <Text style={styles.final}>{hud.goals} – {hud.aiGoals}</Text>
      <Text style={styles.copy}>Score {hud.score}{newBest ? " · New best!" : ""}</Text>
      {status ? <Text accessibilityLiveRegion="polite" style={styles.note}>{status}</Text> : null}
      <Button label="Play again" primary onPress={() => begin()} />
      <Button label="Change difficulty" onPress={toMenu} />
    </View>
  ) : null;

  return (
    <GameFrame game="hyperpuckv2" gap={8}>
      <GameTabs title="Hyper Puck V2" onArena={onExit} onLeaderboard={() => openPanel("board")} onFeedback={onFeedback}
        onChallenges={() => openPanel("challenges")} onSettings={onSettings} onHowToPlay={() => openPanel("help")} />
      <View ref={playRef} nativeID="hyperpuck2-play" style={styles.play}
        {...({ dataSet: { phase: hud.phase, goals: String(hud.goals), aiGoals: String(hud.aiGoals), paused: String(paused), steering: String(steering), vertical: String(vertical) } } as object)}>
        {beside ? (
          <View style={[styles.side, short && styles.sideShort, styles.sideFloat, { marginRight: sideGap - railShift, width: railWidth }]}>
            {scoreboard}
            {controls}
            <View ref={belowRef} style={styles.sideBoosts}>{boostBar}</View>
          </View>
        ) : (
          <View style={[styles.bar, { maxWidth: Math.max(size.width, 340) }]}>
            {scoreboard}
            {controls}
          </View>
        )}
        <View ref={slotRef} style={styles.slot}>
          <View style={[{ width: size.width || "100%", height: size.height || 300 }, railSlide]}>
            {createElement("canvas", {
              ref: canvasRef,
              id: "hyperpuck2-canvas",
              "aria-label": "Air hockey table. You defend the " + (vertical ? "bottom" : "left") + " goal.",
              role: "img",
              style: { width: size.width, height: size.height, display: "block", touchAction: "none", userSelect: "none" },
            })}
            {toast && playing && !userPaused ? (
              <View pointerEvents="none" style={styles.toastWrap}>
                <View nativeID="hyperpuck2-toast" style={[styles.toast, { borderColor: toast.mine ? "#2a63ab" : "#bd3b4f" }]}>
                  <Text accessibilityLiveRegion="polite" style={[styles.toastTitle, { color: toast.mine ? "#173d70" : "#8f2435" }]}>{toast.title}</Text>
                  <Text style={styles.toastDetail}>{toast.detail}</Text>
                </View>
              </View>
            ) : null}
          </View>
        </View>
        {!beside && boostBar ? <View ref={belowRef} style={[styles.below, { maxWidth: Math.max(size.width, 340) }]}>{boostBar}</View> : null}
        {card ? (
          <View style={[styles.overlay, railSlide]} pointerEvents="box-none">
            <ScrollView style={styles.cardScroll} contentContainerStyle={styles.cardScrollBody}>{card}</ScrollView>
          </View>
        ) : null}
      </View>
      {panel ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setPanel(null)}>
          <View style={styles.shade}>
            <PanelBackdrop onClose={() => setPanel(null)} />
            <View style={styles.dialog}>
              <PanelHeader label={"Close " + (panel === "help" ? "how to play" : panel === "board" ? "leaderboard" : "challenges")} onClose={() => setPanel(null)}>
                <Text style={styles.cardTitle}>{panel === "help" ? "How to play" : panel === "board" ? "Leaderboard" : "Daily challenges"}</Text>
              </PanelHeader>
              <ScrollView contentContainerStyle={styles.dialogBody}>
                {panel === "help" ? (
                  <>
                    <Text style={styles.copy}>Hit the puck into the CPU goal. First to {WIN_GOALS} wins.</Text>
                    <Text style={styles.copy}>Mouse or trackpad: your mallet follows the pointer.</Text>
                    <Text style={styles.copy}>Touch: drag on the table. The mallet stays just ahead of your finger.</Text>
                    <Text style={styles.copy}>Keyboard: arrows or WASD to move, P to pause, Space to start.</Text>
                  </>
                ) : panel === "board" ? (
                  board === "error" ? <Text style={styles.copy}>Leaderboard unavailable.</Text>
                  : !board ? <Text style={styles.copy}>Loading leaderboard…</Text>
                  : !board.length ? <Text style={styles.copy}>No scores yet. Be the first.</Text>
                  : board.map(entry => <Text key={entry.rank} style={styles.copy}>{entry.rank}. {entry.player_name} — {entry.score}</Text>)
                ) : (
                  challenges === "error" ? <Text style={styles.copy}>Challenges unavailable.</Text>
                  : !challenges ? <Text style={styles.copy}>Loading challenges…</Text>
                  : challenges.map(item => (
                    <View key={item.id} style={styles.challenge}>
                      <Text style={styles.challengeName}>{item.name} · {item.reward_ac} AC{item.completed ? " ✓" : ""}</Text>
                      <Text style={styles.note}>{item.description} ({Math.min(item.progress, item.target)}/{item.target})</Text>
                    </View>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>
      ) : null}
    </GameFrame>
  );
}

function Button({ label, onPress, primary }: { label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.primary, pressed && { opacity: 0.8 }]}>
      <Text style={[styles.buttonText, primary && styles.primaryText]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  play: { alignSelf: "stretch", alignItems: "center", gap: 8 },
  // Sits just left of the centered upright table, vertically centered against it.
  sideFloat: { position: "absolute", right: "50%", top: 0, bottom: 0, justifyContent: "center", zIndex: 2 },
  side: { width: 228, gap: 10, alignItems: "stretch" },
  sideShort: { width: 196, gap: 8 },
  sideBoosts: { alignSelf: "stretch" },
  bar: { alignSelf: "center", width: "100%", flexDirection: "row", alignItems: "center", gap: 8 },
  slot: { alignSelf: "stretch", minWidth: 0, alignItems: "center" },
  below: { alignSelf: "center", width: "100%" },
  score: {
    flexGrow: 1, flexShrink: 1, minWidth: 0, height: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: "#3b475a", backgroundColor: "#182130",
  },
  scoreShort: { flexGrow: 0, paddingHorizontal: 10 },
  team: { flexDirection: "row", alignItems: "center", gap: 6 },
  teamLabel: { fontSize: 11, fontWeight: "900", letterSpacing: 1 },
  mine: { color: "#8dbcf2" },
  theirs: { color: "#f0939f" },
  goals: { color: "#ffffff", fontSize: 28, fontWeight: "900", fontVariant: ["tabular-nums"], minWidth: 18, textAlign: "center" },
  middle: { flexShrink: 1, minWidth: 0, alignItems: "center" },
  rule: { color: "#e6edf7", fontSize: 12, fontWeight: "800" },
  note: { color: "#9fb0c6", fontSize: 12, textAlign: "center" },
  hidden: { display: "none" },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  icon: { width: 44, height: 44, borderRadius: 12, borderWidth: 1, borderColor: "#3b475a", backgroundColor: "#182130", alignItems: "center", justifyContent: "center" },
  iconText: { color: "#e6edf7", fontSize: 15, fontWeight: "900" },
  struck: { textDecorationLine: "line-through", color: "#7d8ba0" },
  off: { opacity: 0.4 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 10, zIndex: 4 },
  cardScroll: { flexGrow: 0, maxHeight: "100%", width: "100%", maxWidth: 340 },
  cardScrollBody: { flexGrow: 0 },
  card: {
    alignItems: "center", gap: 10, padding: 16, borderRadius: 18, borderWidth: 1, borderColor: "#4a586e",
    backgroundColor: "rgba(21, 29, 43, 0.95)", boxShadow: "0 18px 40px rgba(5, 10, 20, 0.45)",
  },
  cardTitle: { color: "#ffffff", fontSize: 22, fontWeight: "900", textAlign: "center" },
  copy: { color: "#c5d2e4", fontSize: 14, lineHeight: 20, textAlign: "center" },
  final: { color: "#ffffff", fontSize: 40, fontWeight: "900" },
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  level: { minHeight: 44, minWidth: 82, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: "#4a586e", alignItems: "center", justifyContent: "center" },
  levelOn: { backgroundColor: "#eef4fa", borderColor: "#eef4fa" },
  levelText: { color: "#c5d2e4", fontWeight: "800" },
  levelTextOn: { color: "#162033" },
  button: { minHeight: 44, minWidth: 120, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: "#5a6a83", alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: "#e8a33d", borderColor: "#f4c377", minWidth: 180 },
  buttonText: { color: "#e6edf7", fontWeight: "900" },
  primaryText: { color: "#241703", fontSize: 16 },
  toastWrap: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  toast: { paddingVertical: 8, paddingHorizontal: 22, borderRadius: 14, borderWidth: 2, backgroundColor: "rgba(255, 255, 255, 0.95)", alignItems: "center" },
  toastTitle: { fontSize: 24, fontWeight: "900" },
  toastDetail: { color: "#44536b", fontSize: 12, fontWeight: "700" },
  shade: { flex: 1, alignItems: "center", justifyContent: "center", padding: 14, backgroundColor: "rgba(3, 6, 16, 0.75)" },
  dialog: { width: "100%", maxWidth: 400, maxHeight: "100%", padding: 14, gap: 10, borderRadius: 18, borderWidth: 1, borderColor: "#4a586e", backgroundColor: "#151d2b" },
  dialogBody: { gap: 10 },
  challenge: { gap: 2, alignItems: "center" },
  challengeName: { color: "#ffffff", fontWeight: "900" },
});
