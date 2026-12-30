import { join, leave, useQueues } from "../club/duel";
import { newShotEventId, walletHeaders } from "../wallet";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { GameFrame, MaximizeButton, gameStageFrame } from "../GameFrame";
import { GameTabs } from "../GameTabs";
import { StagePoster } from "../StagePoster";
import type { DailyChallenge, WalletState } from "../wallet";
import type { Progress } from "../challengeQueue";
import {
  loadChallenges, loadIdentity, loadLeaderboard, submitScore,
  type HyperPuckEntry, type HyperPuckIdentity, type HyperPuckReport,
} from "./api";
import { shouldResetTable } from "./autoEnter";
import { announcedByOverlay } from "./autoEnter";
import { DIFFICULTIES, WIN_GOALS, newGame, newInput, start, type Difficulty, type Game, type GameEvent } from "./game";
import { HyperPuckChallenges, HyperPuckLeaderboard, HyperPuckNotice } from "./Panels";
import { activeKeys, newSteer, reconcileLocalMallet, steerKeyDown, steerPointer } from "./controls";
import { mirrorKeys, predictMallet, type OnlineEvent } from "./online";
import {
  cancelQueue as storeCancel, getOnlineSession, interp as storeInterp, leaveMatch as storeLeave, resumeOnlineIfActive,
  predicted as storePredicted, puckPredictor as storePuckPredictor, queueClock, seenEvents as storeSeen, sendOnlineInput,
  useOnlineSession,
} from "./onlineStore";
import { hyperPuckSounds } from "./sound";
import { HyperPuckStage } from "./Stage";
import type { Pointer } from "./World";
import { useSpacebarStartReplay } from "../useSpacebarStartReplay";
import { useGameSession, useGameSessionOwnsOnline, useGameSessionVisible } from "../gameSessionContext";
import { BoostBar } from "../boosts/BoostBar";
import { useBoosts } from "../boosts/useBoosts";

const poster = require("../../assets/arena/hyper-puck.jpg") as number;
const BEST_KEY = "hyper-puck-best";
const LEVEL_KEY = "hyper-puck-level";
const LEVELS: Difficulty[] = ["rookie", "pro", "legend"];

function snapshot(game: Game) {
  return { phase: game.phase, goals: game.goals, aiGoals: game.aiGoals, score: game.score, streak: game.streak };
}

const blur = () => {
  if (Platform.OS === "web") (document.activeElement as HTMLElement | null)?.blur();
};

type Banner = { title: string; detail?: string; color: string; id: number };

export function HyperPuck({ blocked, onExit, name, onSettings, onFeedback, onBrowseGames, reportProgress, progressWallet }: {
  blocked: boolean;
  onExit: () => void;
  name: string;
  onSettings: () => void;
  onFeedback: () => void;
  onBrowseGames?: () => void;
  reportProgress: (report: Progress) => boolean;
  progressWallet?: WalletState;
}) {
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef(newInput());
  const pointerRef = useRef<Pointer>({ x: 0, y: 0, moved: false });
  const steerRef = useRef(newSteer());
  const soundRef = useRef(hyperPuckSounds());
  const stageRef = useRef<React.ComponentRef<typeof View>>(null);
  const size = useRef({ width: 1, height: 1 });
  const [hud, setHud] = useState(() => snapshot(gameRef.current));
  const hudKey = useRef("");
  const [level, setLevel] = useState<Difficulty>("pro");
  const [banner, setBanner] = useState<Banner | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const bestRef = useRef(0);
  const [saveStatus, setSaveStatus] = useState("");
  const [bonus, setBonus] = useState(0);
  const [help, setHelp] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  const [board, setBoard] = useState<HyperPuckEntry[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [boardError, setBoardError] = useState(false);
  const [challengesOpen, setChallengesOpen] = useState(false);
  const [challenges, setChallenges] = useState<DailyChallenge[]>([]);
  const [challengesLoading, setChallengesLoading] = useState(false);
  const [challengesError, setChallengesError] = useState(false);
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"ai" | "online">("ai");
  const visible = useGameSessionVisible();
  const ownsOnline = useGameSessionOwnsOnline();
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const invitation = useQueues().find(q=>q.game==="hyper_puck");
  const session = useOnlineSession();
  const onlinePhase = ownsOnline ? session.phase : "idle";
  const queueInfo = { position: session.position, waiting: session.waiting, since: session.since };
  const transport = session.transport;
  const onlineError = session.error;
  const opponentName = session.opponent;
  const opponentGone = session.opponentGone;
  const onlineScore = session.score;
  const result = session.result;
  const seatRef = useRef(session.seat);
  seatRef.current = session.seat;
  const predicted = storePredicted;
  const seenEvents = storeSeen;
  const interpRef = { current: storeInterp };
  const identity = useRef<Promise<HyperPuckIdentity> | null>(null);
  const nameRef = useRef(name);
  nameRef.current = name;
  const sharedPause = ownsOnline && mode === "online" && Boolean(session.pauseState);
  const boosts = useBoosts("hyper_puck");
  const paused = blocked || help || boardOpen || challengesOpen || sharedPause || !!boosts.pending;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const { width, height } = useWindowDimensions();
  const small = width < 640 || (Platform.OS === "web" && height <= 500);

  function who() {
    if (!identity.current) identity.current = loadIdentity();
    return identity.current;
  }
  function applyChallenges(next: WalletState) {
    setChallenges(next.challenges ?? []);
    setChallengesError(false);
    const done = next.newly_completed ?? [];
    if (done.length) {
      setNotice(done.map((c) => c.name).join(", ") + " complete · +" + done.reduce((n, c) => n + c.reward_ac, 0));
    }
  }
  async function refreshChallenges() {
    setChallengesLoading(true);
    try {
      const id = await who();
      if (id.token || id.guestId) applyChallenges(await loadChallenges(id));
    } catch {
      setChallengesError(true);
    } finally {
      setChallengesLoading(false);
    }
  }
  async function refreshBoard() {
    setBoardLoading(true);
    try {
      setBoard(await loadLeaderboard(await who()));
      setBoardError(false);
    } catch {
      setBoardError(true);
    } finally {
      setBoardLoading(false);
    }
  }
  function report(progress: HyperPuckReport) {
    reportProgress({ game: "hyper_puck", data: { ...progress, event_id: newShotEventId() } });
  }
  useEffect(() => {
    if (!progressWallet) return;
    setChallenges(progressWallet.challenges ?? []);
    setChallengesError(false);
  }, [progressWallet]);
  async function saveScore(score: number, goals: number, conceded: number) {
    if (score <= 0) return;
    setSaveStatus("Saving score…");
    try {
      await submitScore(await who(), nameRef.current, score, goals, conceded);
      setSaveStatus("Saved to the Hyper Puck leaderboard");
    } catch {
      setSaveStatus("Could not save score. You can still play again.");
    }
  }


  // Start below any seq so returning from another game right as a match is found still shows the banner.
  const foundSeen = useRef(0);
  useEffect(() => {
    if (visible && session.foundSeq !== foundSeen.current) {
      foundSeen.current = session.foundSeq;
      setMode("online");
      // Close Hyper Puck's own panels so the live table is visible right away.
      setBoardOpen(false);
      setHelp(false);
      setChallengesOpen(false);
      soundRef.current.unlock();
      if (!announcedByOverlay(session.matchId)) flash("MATCH FOUND!", "#7dffb0", "vs " + session.opponent, 2600);
    }
  }, [session.foundSeq, visible]);

  const overSeen = useRef(false);
  useEffect(() => {
    if (visible && onlinePhase === "over" && result && !overSeen.current) {
      overSeen.current = true;
      clearTimeout(bannerTimer.current);
      setBanner(null);
      if (result.won) soundRef.current.victory();
      else soundRef.current.defeat();
    }
    if (onlinePhase !== "over") overSeen.current = false;
  }, [onlinePhase, result, visible]);

  // Find New Match, the queue badge and Cancel all leave the last online match on the table.
  useEffect(() => {
    if (!shouldResetTable(modeRef.current, onlinePhase, gameRef.current.phase)) return;
    Object.assign(gameRef.current, newGame(level));
    setBanner(null);
    refresh();
  }, [onlinePhase]);

  // Coming back from another game while queued or mid-match lands straight in Online 1v1.
  useEffect(() => {
    resumeOnlineIfActive();
    if (getOnlineSession().phase !== "idle") setMode("online");
  }, []);

  useEffect(() => {
    if (visible && (invitation || onlinePhase !== "idle") && mode !== "online") setMode("online");
  }, [invitation, onlinePhase, mode, visible]);

  async function findMatch() {
    soundRef.current.unlock();
    setMode("online");
    blur();
    const id = await who();
    if (getOnlineSession().phase === "over") storeCancel();
    join(id.apiBase, "hyper_puck", walletHeaders(id.token,id.guestId), undefined, nameRef.current || "Guest");
  }

  function cancelQueue() {
    leave("hyper_puck");
    storeCancel();
    blur();
  }

  function leaveMatch() {
    storeLeave();
    setBanner(null);
    Object.assign(gameRef.current, newGame(level));
    refresh();
    blur();
  }

  function backToAi() {
    storeLeave();
    setMode("ai");
    Object.assign(gameRef.current, newGame(level));
    refresh();
    blur();
  }

  /** Called every frame by the 3D stage during an online match: predict, interpolate, send input. */
  function driveOnline(game: Game, dt: number): GameEvent[] {
    const seat = seatRef.current;
    const view = interpRef.current.view();
    const input = inputRef.current;
    const steer = steerRef.current;
    const localKeys = activeKeys(steer, input.keys);
    const keys = mirrorKeys(seat, localKeys);
    const events: GameEvent[] = [];
    if (!view) return events;
    const state = view.state;
    const holding = Boolean(state.pause_state);
    // The pause request can be acknowledged before the simulation owner publishes the
    // frozen frame. Keep the displayed pose until that authoritative frame arrives.
    if (getOnlineSession().pauseState && !holding) return events;
    const serverMe = state.mallets[seat - 1];
    if (!predicted.current) predicted.current = { x: serverMe.x, z: serverMe.z };
    // The local mallet is driven by the player's own input. Delayed server snapshots never
    // snap it back during play (that snap-back was the online mallet vibration).
    const mine = holding ? serverMe
      : reconcileLocalMallet(predictMallet(predicted.current, input.target, keys, seat, dt), serverMe, state.phase);
    predicted.current = mine;
    const them = view.mallets[2 - seat];
    const put = (body: { x: number; z: number; vx: number; vz: number }, src: { x: number; z: number; vx?: number; vz?: number }) => {
      body.x = src.x;
      body.z = src.z;
      body.vx = src.vx ?? 0;
      body.vz = src.vz ?? 0;
    };
    put(seat === 1 ? game.player : game.ai, mine);
    put(seat === 1 ? game.ai : game.player, them);
    put(game.puck, holding ? view.puck : storePuckPredictor.update(view.puck, state, mine, seat, dt));
    game.phase = state.phase === "play" ? "play" : state.phase === "goal" ? "goal" : state.phase === "over" ? "over" : "faceoff";
    game.timer = state.timer;
    game.goals = state.goals[seat - 1];
    game.aiGoals = state.goals[2 - seat];
    if (holding) {
      seenEvents.current = Math.max(seenEvents.current, state.event_seq);
      return events;
    }
    // Keyboard steering: park the server target on our mallet so releasing the keys never
    // pulls the server mallet back to a stale pointer spot.
    const keyboard = steer.mode === "keys";
    sendOnlineInput(keyboard || !input.target ? { x: mine.x, z: mine.z } : input.target, keys);
    for (const event of state.events as OnlineEvent[]) {
      if (event.id <= seenEvents.current) continue;
      seenEvents.current = event.id;
      if (event.type === "hit") {
        events.push({ type: "hit", by: event.by === seat ? "player" : "ai", speed: event.speed ?? 1, x: (event as { x?: number }).x ?? game.puck.x, z: (event as { z?: number }).z ?? game.puck.z, smash: Boolean(event.smash) });
      } else if (event.type === "wall") {
        const wall = event as { x?: number; z?: number; nx?: number; nz?: number };
        events.push({ type: "wall", speed: event.speed ?? 1, x: wall.x ?? game.puck.x, z: wall.z ?? game.puck.z, nx: wall.nx ?? 0, nz: wall.nz ?? 0 });
      } else if (event.type === "count") {
        events.push({ type: "count", n: event.n ?? 1 });
      } else if (event.type === "faceoff") {
        events.push({ type: "faceoff" });
      } else if (event.type === "goal") {
        events.push({ type: "goal", by: event.by === seat ? "player" : "ai", points: 0, bank: Boolean(event.bank), smash: Boolean(event.smash), streak: 0 });
      }
    }
    return events;
  }
  const driveRef = useRef(driveOnline);
  driveRef.current = driveOnline;
  const driveStable = useRef((game: Game, dt: number) => driveRef.current(game, dt)).current;

  const [, setClockTick] = useState(0);
  useEffect(() => {
    if (onlinePhase !== "searching") return;
    const timer = setInterval(() => setClockTick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [onlinePhase]);
  const queueSeconds = Math.max(0, Math.floor((Date.now() - queueInfo.since) / 1000));

  function refresh() {
    const next = snapshot(gameRef.current);
    const key = Object.values(next).join("|");
    if (key === hudKey.current) return;
    hudKey.current = key;
    setHud(next);
  }

  function flash(title: string, color: string, detail?: string, ms = 1400) {
    clearTimeout(bannerTimer.current);
    setBanner({ title, color, detail, id: Date.now() });
    bannerTimer.current = setTimeout(() => setBanner(null), ms);
  }

  function onEvents(events: GameEvent[]) {
    const sound = soundRef.current;
    const game = gameRef.current;
    for (const event of events) {
      if (event.type === "hit") {
        if (event.smash) {
          sound.smash();
          if (event.by === "player") flash("POWER SMASH!", "#ffb02e", undefined, 650);
        }
        sound.hit(event.speed);
      } else if (event.type === "wall") {
        sound.wall(event.speed);
      } else if (event.type === "count") {
        sound.count();
        flash(String(event.n), "#ffffff", undefined, 750);
      } else if (event.type === "faceoff") {
        sound.drop();
        flash("GO!", "#7dffb0", undefined, 500);
      } else if (event.type === "goal" && modeRef.current === "online") {
        const mine = event.by === "player";
        sound.goal(mine);
        flash(mine ? "GOAL!" : "OPPONENT SCORES", mine ? "#35e4ff" : "#ff4a6e", undefined, 1400);
      } else if (event.type === "over" && modeRef.current === "online") {
        // Online results are decided by the server and shown by finishOnline.
      } else if (event.type === "goal") {
        const mine = event.by === "player";
        sound.goal(mine);
        const tags = [event.bank ? "BANK SHOT" : "", event.smash ? "POWER SMASH" : "", event.streak > 1 ? event.streak + " IN A ROW" : ""].filter(Boolean);
        flash(mine ? "GOAL!" : "CPU SCORES", mine ? "#35e4ff" : "#ff4a6e", mine ? ["+" + event.points, ...tags].join("  ·  ") : "Shake it off", 1600);
        if (mine) {
          void report({ goals: 1, bank_shots: event.bank ? 1 : 0, power_smashes: event.smash ? 1 : 0, game_score: game.score });
        }
      } else if (event.type === "over") {
        clearTimeout(bannerTimer.current);
        setBanner(null);
        if (event.won) sound.victory();
        else sound.defeat();
        setBonus(event.bonus);
        const better = event.score > bestRef.current;
        setNewBest(better && event.score > 0);
        if (better) {
          bestRef.current = event.score;
          setBest(event.score);
          void AsyncStorage.setItem(BEST_KEY, String(event.score)).catch(() => {});
        }
        void report({ matches_finished: 1, matches_won: event.won ? 1 : 0, game_score: event.score });
        void saveScore(event.score, game.goals, game.aiGoals);
      }
    }
  }

  function choose(next: Difficulty) {
    setLevel(next);
    blur();
    void AsyncStorage.setItem(LEVEL_KEY, next).catch(() => {});
  }

  function begin() {
    soundRef.current.unlock();
    inputRef.current.target = null;
    pointerRef.current.moved = false;
    start(gameRef.current, level);
    boosts.newRun();
    setNewBest(false);
    setSaveStatus("");
    setBonus(0);
    soundRef.current.count();
    flash("3", "#ffffff", "First to " + WIN_GOALS, 750);
    refresh();
    // Drop focus so Space and arrows play instead of pressing this button again.
    blur();
  }

  function quitToMenu() {
    Object.assign(gameRef.current, newGame(level));
    setSaveStatus("");
    setBanner(null);
    refresh();
    blur();
  }

  useEffect(() => {
    void AsyncStorage.getItem(BEST_KEY).then((value) => {
      bestRef.current = Number(value) || 0;
      setBest(bestRef.current);
    }).catch(() => {});
    void AsyncStorage.getItem(LEVEL_KEY).then((value) => {
      if (value && value in DIFFICULTIES) setLevel(value as Difficulty);
    }).catch(() => {});
    const sound = soundRef.current;
    // Never leave the art covering a playable table, even if a model fails to load.
    const cover = setTimeout(() => setReady(true), 6000);
    return () => {
      clearTimeout(cover);
      clearTimeout(bannerTimer.current);
      sound.close();
    };
  }, []);

  // Web pointer: the mouse steers from anywhere on the page, a finger drags on the ice.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = stageRef.current as unknown as HTMLElement | null;
    if (!node) return;
    const aim = (event: PointerEvent) => {
      if (pausedRef.current) return;
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
      // Last input wins: while the keyboard steers, ignore trackpad jitter under 4px.
      if (!steerPointer(steerRef.current, event.clientX, event.clientY)) return;
      inputRef.current.keys = { x: 0, z: 0 };
      pointerRef.current.x = ((event.clientX - box.left) / box.width) * 2 - 1;
      pointerRef.current.y = 1 - ((event.clientY - box.top) / box.height) * 2;
      pointerRef.current.moved = true;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "mouse" || node.contains(event.target as Node)) aim(event);
    };
    const down = (event: PointerEvent) => {
      soundRef.current.unlock();
      aim(event);
    };
    window.addEventListener("pointermove", move);
    node.addEventListener("pointerdown", down);
    return () => {
      window.removeEventListener("pointermove", move);
      node.removeEventListener("pointerdown", down);
    };
  }, []);

  const beginRef = useRef(begin);
  beginRef.current = begin;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const held = new Set<string>();
    const keys: Record<string, [number, number]> = {
      arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0], arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1],
    };
    const apply = () => {
      let x = 0;
      let z = 0;
      held.forEach((key) => {
        x += keys[key][0];
        z += keys[key][1];
      });
      inputRef.current.keys = activeKeys(steerRef.current, { x: Math.sign(x), z: Math.sign(z) });
    };
    const typing = (target: EventTarget | null) => target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(target.tagName);
    const onDown = (event: KeyboardEvent) => {
      if (pausedRef.current || typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (keys[key]) {
        event.preventDefault();
        if (!held.has(key)) {
          // A fresh key press takes steering from the pointer and drops the stale pointer target.
          steerKeyDown(steerRef.current, inputRef.current);
          pointerRef.current.moved = false;
        }
        held.add(key);
        apply();
      } else if (key === "enter" && modeRef.current === "ai" && (gameRef.current.phase === "ready" || gameRef.current.phase === "over")) {
        // Space on these screens is handled by useSpacebarStartReplay below.
        event.preventDefault();
        beginRef.current();
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (held.delete(event.key.toLowerCase())) apply();
    };
    const clear = () => {
      held.clear();
      apply();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", clear);
      clear();
    };
  }, [sharedPause]);

  useEffect(() => {
    if (!sharedPause) return;
    Object.assign(inputRef.current, newInput());
    Object.assign(steerRef.current, newSteer());
    pointerRef.current.moved = false;
  }, [sharedPause]);

  function drag(event: GestureResponderEvent) {
    if (pausedRef.current) return;
    const { locationX, locationY } = event.nativeEvent;
    if (!steerPointer(steerRef.current, locationX, locationY)) return;
    inputRef.current.keys = { x: 0, z: 0 };
    pointerRef.current.x = (locationX / size.current.width) * 2 - 1;
    pointerRef.current.y = 1 - (locationY / size.current.height) * 2;
    pointerRef.current.moved = true;
  }

  // Space starts (Drop the puck / Queue) or replays (Play again / Find new match), vs AI and online.
  const spaceStartsAi = mode === "ai" && (hud.phase === "ready" || hud.phase === "over");
  const spaceQueuesOnline = mode === "online" && hud.phase === "ready" && (onlinePhase === "idle");
  const spaceRematchOnline = mode === "online" && onlinePhase === "over" && Boolean(result);
  useSpacebarStartReplay(
    spaceStartsAi || spaceQueuesOnline || spaceRematchOnline,
    () => {
      if (modeRef.current === "ai") beginRef.current();
      else void findMatch();
    },
    paused,
  );

  const onlineLive = mode === "online" && (onlinePhase === "found" || onlinePhase === "playing");
  const playing = mode === "online" ? onlineLive : hud.phase !== "ready" && hud.phase !== "over";
  useGameSession(onlineLive ? "online" : playing ? "solo" : "idle", {
    summarize: () => `Goals ${gameRef.current.goals}–${gameRef.current.aiGoals}`,
    quit: storeLeave,
  });
  const shownYou = mode === "online" ? onlineScore.you : hud.goals;
  const shownThem = mode === "online" ? onlineScore.them : hud.aiGoals;
  const themLabel = mode === "online" ? opponentName.toUpperCase() : "CPU";
  // Hide the pointer only while the player is steering the mallet and no overlay or modal is up.
  const hideCursor = playing && !paused;
  const won = hud.goals > hud.aiGoals;
  const levelPills = (
    <View style={styles.levels}>
      {LEVELS.map((key) => (
        <Pressable
          key={key}
          accessibilityRole="button"
          accessibilityLabel={DIFFICULTIES[key].label + " difficulty"}
          accessibilityState={{ selected: level === key }}
          style={[styles.level, level === key && styles.levelOn]}
          onPress={() => choose(key)}
        >
          <Text style={[styles.levelLabel, level === key && styles.levelLabelOn]}>{DIFFICULTIES[key].label}</Text>
        </Pressable>
      ))}
    </View>
  );

  return (
    <GameFrame game="hyperpuck" gap={10}>
      <View nativeID="hyperpuck-base" style={styles.wrap}>
        <HyperPuckNotice text={notice} />
        <GameTabs
          id="hyperpuck-topbar"
          title="Hyper Puck"
          onArena={onExit}
          onLeaderboard={() => { setBoardOpen(true); void refreshBoard(); }}
          onFeedback={onFeedback}
          onChallenges={() => { setChallengesOpen(true); void refreshChallenges(); }}
          onSettings={onSettings}
          onHowToPlay={() => setHelp(true)}
        />

        <View
          ref={stageRef}
          nativeID="hyperpuck-stage"
          // While a match is on, the mouse cursor is hidden over the table (see arenaTiles.css).
          {...(Platform.OS === "web" ? ({ dataSet: { hpPlaying: hideCursor ? "true" : "false" } } as object) : null)}
          style={[styles.stage, small && styles.stageTall, hideCursor && styles.stagePlaying]}
          onLayout={(event) => { size.current = event.nativeEvent.layout; }}
          {...(Platform.OS === "web" ? {} : {
            onStartShouldSetResponder: () => playing && !paused,
            onMoveShouldSetResponder: () => playing && !paused,
            onResponderGrant: drag,
            onResponderMove: drag,
          })}
        >
          {/* The card art sits under the canvas while shaders compile, and over it until the models are drawn. */}
          <StagePoster source={poster} />
          <HyperPuckStage
            game={gameRef.current}
            input={inputRef.current}
            pointer={pointerRef.current}
            paused={sharedPause || (!onlineLive && paused)}
            onEvents={onEvents}
            onFrame={refresh}
            onReady={() => setReady(true)}
            mirror={mode === "online" && seatRef.current === 2 && (onlinePhase === "found" || onlinePhase === "playing" || onlinePhase === "over")}
            drive={mode === "online" && (onlinePhase === "found" || onlinePhase === "playing" || onlinePhase === "over") ? driveStable : undefined}
          />
          {!ready ? <View pointerEvents="none" style={styles.cover}><StagePoster source={poster} /></View> : null}

          {playing ? (
            <View pointerEvents="none" style={styles.hud}>
              {mode === "online" ? (
                // Online play awards no points; an empty slot keeps the scoreboard centred.
                <View style={[styles.sideGap, small && styles.sideGapSmall]} />
              ) : (
                <View style={[styles.side, small && styles.sideSmall]}>
                  <Text style={styles.hudLabel}>SCORE</Text>
                  <Text style={[styles.points, small && styles.pointsSmall]}>{hud.score}</Text>
                </View>
              )}
              <View style={[styles.board, small && styles.boardSmall]} accessibilityLabel={"You " + shownYou + ", " + themLabel + " " + shownThem}>
                <View style={styles.team}>
                  <Text style={[styles.teamLabel, styles.cyan]}>YOU</Text>
                  <Text style={[styles.goals, styles.cyanGlow, small && styles.goalsSmall]}>{shownYou}</Text>
                </View>
                <Text style={styles.dash}>:</Text>
                <View style={styles.team}>
                  <Text style={[styles.goals, styles.redGlow, small && styles.goalsSmall]}>{shownThem}</Text>
                  <Text numberOfLines={1} style={[styles.teamLabel, styles.red, { maxWidth: small ? 70 : 120 }]}>{themLabel}</Text>
                </View>
              </View>
              <View style={[styles.side, styles.sideRight, small && styles.sideSmall]}>
                <Text style={styles.hudLabel}>{mode === "online" ? "LINK" : "STREAK"}</Text>
                {mode === "online" ? (
                  <Text style={[styles.points, small && styles.pointsSmall, { fontSize: small ? 11 : 14, color: opponentGone ? "#ffb02e" : "#7dffb0" }]}>
                    {opponentGone ? "● Waiting" : transport === "http" ? "● Online" : "● Live"}
                  </Text>
                ) : (
                  <Text style={[styles.points, small && styles.pointsSmall]}>{hud.streak > 1 ? "🔥 " : ""}{hud.streak}</Text>
                )}
              </View>
            </View>
          ) : null}

          {playing && mode === "online" && opponentGone ? (
            <View pointerEvents="none" style={styles.goneDock} accessibilityLiveRegion="polite">
              <Text style={styles.gone}>Opponent reconnecting…</Text>
            </View>
          ) : null}

          {banner && playing ? (
            <View pointerEvents="none" style={styles.bannerDock}>
              <Text key={banner.id} style={[styles.banner, small && styles.bannerSmall, { color: banner.color, textShadowColor: banner.color }]}>{banner.title}</Text>
              {banner.detail ? <Text style={[styles.bannerDetail, small && styles.bannerDetailSmall]}>{banner.detail}</Text> : null}
            </View>
          ) : null}

          {hud.phase === "ready" && !(mode === "online" && (onlinePhase === "found" || onlinePhase === "playing" || onlinePhase === "over")) ? (
            <View pointerEvents="box-none" style={styles.startDock}>
              <View style={[styles.card, small && styles.cardSmall]}>
                <Text style={[styles.title, small && styles.titleSmall]}>HYPER PUCK</Text>
                <Text style={styles.copy}>{small ? "Drag your blue mallet. First to 7 wins." : "Steer your blue mallet with the mouse or WASD. First to 7 goals wins."}</Text>

                <View style={styles.modes}>
                  <Pressable accessibilityRole="button" accessibilityLabel="Play vs AI" accessibilityState={{ selected: mode === "ai" }} style={[styles.mode, mode === "ai" && styles.modeOn]} onPress={() => { cancelQueue(); setMode("ai"); }}>
                    <Text style={[styles.modeLabel, mode === "ai" && styles.modeLabelOn]}>vs AI</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="Play Online 1v1" accessibilityState={{ selected: mode === "online" }} style={[styles.mode, mode === "online" && styles.modeOn]} onPress={() => { setMode("online"); blur(); }}>
                    <Text style={[styles.modeLabel, mode === "online" && styles.modeLabelOn]}>Online 1v1</Text>
                  </Pressable>
                </View>
                {mode === "ai" ? levelPills : null}
                {mode === "ai" ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Drop the puck" style={styles.play} onPress={begin}>
                    <Text style={styles.playLabel}>DROP THE PUCK</Text>
                  </Pressable>
                ) : invitation ? (
                  <View style={styles.queueBox}>
                    <Text style={styles.copy}>{invitation.error || "Use the queue badge at the top to join when a player is available."}</Text>
                    <Pressable accessibilityRole="button" style={styles.cancel} onPress={cancelQueue}><Text style={styles.copy}>Cancel queue</Text></Pressable>
                  </View>
                ) : onlinePhase === "searching" ? (
                  <View style={styles.queueBox}>
                    <Text style={styles.searching}>Searching for opponent…</Text>
                    <Text style={styles.copy}>You can play other games while you wait!</Text>
                    <Text style={styles.queueTime}>{queueClock(queueInfo.since)}</Text>
                    <Text style={styles.hint}>
                      {queueInfo.waiting > 1 ? "Queue position " + queueInfo.position + " · " + queueInfo.waiting + " players waiting" : "Waiting for another player to join the queue"}
                    </Text>
                    <View style={styles.queueActions}>
                      {onBrowseGames ? (
                        <Pressable accessibilityRole="button" accessibilityLabel="Play Other Games" style={styles.browse} onPress={() => { blur(); onBrowseGames(); }}>
                          <Text style={styles.browseLabel}>PLAY OTHER GAMES</Text>
                        </Pressable>
                      ) : null}
                      <Pressable accessibilityRole="button" accessibilityLabel="Cancel Queue" style={styles.cancel} onPress={cancelQueue}>
                        <Text style={styles.cancelLabel}>CANCEL</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <View style={styles.queueBox}>
                    <Text style={styles.copy}>Playing as <Text style={styles.youName}>{name || "Guest"}</Text></Text>
                    <Text style={styles.hint}>Get paired live with another online player. First to 7 goals wins.</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Queue for Online 1v1" style={styles.play} onPress={() => void findMatch()}>
                      <Text style={styles.playLabel}>QUEUE</Text>
                    </Pressable>
                    <Text style={styles.onlineDot}>● Online queue ready</Text>
                  </View>
                )}
                {onlineError && mode === "online" ? <Text style={styles.hint}>{onlineError}</Text> : null}
                {mode === "ai" && best > 0 ? <Text style={styles.hint}>Your best: {best}</Text> : null}
              </View>
            </View>
          ) : null}

          {mode === "online" && onlinePhase === "over" && result ? (
            <View style={styles.overlay}>
              <View style={[styles.card, small && styles.cardSmall]}>
                <Text style={[styles.title, small && styles.titleSmall, !result.won && styles.lost]}>{result.title}</Text>
                <Text style={styles.final}>{result.you} : {result.them} vs {result.opponent}</Text>
                <Text style={styles.copy}>{result.detail}</Text>
                <Text style={styles.hint}>Online matches are not posted to the vs AI leaderboard.</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="Find New Match" style={styles.play} onPress={() => void findMatch()}>
                  <Text style={styles.playLabel}>FIND NEW MATCH</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="Play vs AI" onPress={backToAi}>
                  <Text style={styles.link}>Play vs AI</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {hud.phase === "over" && mode === "ai" ? (
            <View style={styles.overlay}>
              <View style={[styles.card, small && styles.cardSmall]}>
                <Text style={[styles.title, small && styles.titleSmall, !won && styles.lost]}>{won ? "VICTORY!" : "DEFEAT"}</Text>
                <Text style={styles.final}>{hud.goals} : {hud.aiGoals} vs {DIFFICULTIES[gameRef.current.difficulty].label}</Text>
                <Text style={styles.total}>{hud.score} pts{newBest ? " · NEW BEST!" : ""}</Text>
                <Text style={styles.copy}>
                  Bank shots {gameRef.current.bankShots} · Power smashes {gameRef.current.smashes} · Best streak {gameRef.current.bestStreak}
                  {bonus ? " · Victory bonus +" + bonus : ""}
                </Text>
                {saveStatus ? <Text style={styles.hint}>{saveStatus}</Text> : null}
                <Pressable accessibilityRole="button" accessibilityLabel="Play Again" style={styles.play} onPress={begin}>
                  <Text style={styles.playLabel}>PLAY AGAIN</Text>
                </Pressable>
                {levelPills}
                <Pressable accessibilityRole="button" onPress={quitToMenu}>
                  <Text style={styles.link}>Back to table</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
          {onlineLive && onlinePhase === "playing" ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Leave Match" style={styles.leave} onPress={leaveMatch}>
              <Text style={styles.leaveLabel}>Leave Match</Text>
            </Pressable>
          ) : null}
          <MaximizeButton />
        </View>

        <HyperPuckChallenges open={visible && challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={() => setChallengesOpen(false)} />
        {mode === "ai" && playing ? (
          <BoostBar boosts={boosts} blocked={blocked || help || boardOpen || challengesOpen} controls={{
            extra_life: { ready: hud.aiGoals > 0, apply: () => {
              const game = gameRef.current;
              if (game.aiGoals > 0) game.aiGoals -= 1;
              setHud(snapshot(game));
            } },
          }} />
        ) : null}
        {visible && boardOpen ? (
          <Modal visible transparent animationType="fade" onRequestClose={() => setBoardOpen(false)}>
            <View style={styles.backdrop}>
              <PanelBackdrop onClose={() => setBoardOpen(false)} />
              <HyperPuckLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={() => setBoardOpen(false)} />
            </View>
          </Modal>
        ) : null}
        {visible && help ? (
          <Modal visible transparent animationType="fade" onRequestClose={() => setHelp(false)}>
            <View style={styles.backdrop}>
              <PanelBackdrop onClose={() => setHelp(false)} />
              <View style={[styles.card, styles.helpCard]}>
                <PanelHeader label="Close how to play" onClose={() => setHelp(false)}>
                  <Text style={styles.helpTitle}>How to play Hyper Puck</Text>
                </PanelHeader>
                <ScrollView style={{ flexShrink: 1 }}>
                  <Text style={styles.helpCopy}>
                    {"Knock the puck into the red goal and protect your cyan goal. First to 7 goals wins.\n\n"
                      + "Mouse: your mallet follows the pointer. Keyboard: WASD or arrow keys. Touch: drag on the ice.\n\n"
                      + "Swing into the puck fast for a Power Smash. Bounce it off a rail into the goal for a Bank Shot.\n\n"
                      + "Scoring: goal 250, Bank Shot +100, Power Smash +120. Goals in a row multiply up to ×2. Winning adds a bonus for your margin and difficulty (Rookie ×1, Pro ×1.5, Legend ×2.2)."}
                  </Text>
                </ScrollView>
                <Pressable accessibilityRole="button" style={styles.play} onPress={() => setHelp(false)}>
                  <Text style={styles.playLabel}>GOT IT</Text>
                </Pressable>
              </View>
            </View>
          </Modal>
        ) : null}
      </View>
    </GameFrame>
  );
}

const shadow = { textShadowColor: "rgba(0, 0, 0, 0.85)", textShadowOffset: { width: 0, height: 2 }, textShadowRadius: 8 };

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  stage: {
    ...gameStageFrame,
    width: "100%",
    aspectRatio: 16 / 10,
    backgroundColor: "#04060d",
    userSelect: "none",
    ...(Platform.OS === "web"
      ? ({ touchAction: "none", cursor: "crosshair", boxShadow: "0 18px 48px rgba(0,0,0,0.65), 0 0 42px rgba(20,150,255,0.3), 0 0 80px rgba(255,30,80,0.14)" } as object)
      : null),
  },
  stagePlaying: (Platform.OS === "web" ? ({ cursor: "none" } as object) : {}),
  stageTall: { aspectRatio: 3 / 4.5 },
  // The right padding leaves the corner free for the maximize button.
  cover: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 2 },
  // The canvas is raised to z-index 1 by the arena styles, so everything drawn over it sits higher.
  hud: { zIndex: 3, position: "absolute", top: 10, left: 12, right: 56, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  side: { minWidth: 70, backgroundColor: "rgba(5, 10, 26, 0.7)", borderRadius: 10, borderWidth: 1, borderColor: "rgba(90, 170, 255, 0.35)", paddingHorizontal: 10, paddingVertical: 4 },
  sideSmall: { minWidth: 52, paddingHorizontal: 6 },
  boardSmall: { gap: 6, paddingHorizontal: 8 },
  sideRight: { alignItems: "flex-end" },
  sideGap: { width: 70 },
  sideGapSmall: { width: 52 },
  goneDock: { zIndex: 4, position: "absolute", top: 62, left: 0, right: 0, alignItems: "center" },
  gone: { color: "#ffb02e", fontSize: 13, fontWeight: "800", backgroundColor: "rgba(5, 8, 22, 0.86)", borderColor: "rgba(255, 176, 46, 0.7)", borderWidth: 1.5, borderRadius: 999, paddingVertical: 6, paddingHorizontal: 14, overflow: "hidden" },
  hudLabel: { color: "#9fc4ff", fontSize: 10, fontWeight: "900", letterSpacing: 2 },
  points: { color: "#ffffff", fontSize: 24, fontWeight: "900", ...shadow },
  pointsSmall: { fontSize: 17 },
  board: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: "rgba(5, 8, 22, 0.78)", borderRadius: 14, borderWidth: 1.5, borderColor: "rgba(130, 170, 255, 0.45)", paddingHorizontal: 14, paddingVertical: 2 },
  team: { flexDirection: "row", alignItems: "center", gap: 8 },
  teamLabel: { fontSize: 11, fontWeight: "900", letterSpacing: 2 },
  cyan: { color: "#35e4ff" },
  red: { color: "#ff5a7a" },
  goals: { color: "#ffffff", fontSize: 38, fontWeight: "900", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 16 },
  goalsSmall: { fontSize: 26 },
  cyanGlow: { textShadowColor: "#00d4ff" },
  redGlow: { textShadowColor: "#ff1e4d" },
  dash: { color: "#8fa0c8", fontSize: 22, fontWeight: "900" },
  bannerDock: { zIndex: 3, position: "absolute", left: 0, right: 0, top: "36%", alignItems: "center" },
  banner: { fontSize: 62, fontWeight: "900", fontStyle: "italic", letterSpacing: 3, textAlign: "center", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 26 },
  bannerSmall: { fontSize: 36 },
  bannerDetail: { color: "#ffffff", fontSize: 20, fontWeight: "900", textAlign: "center", ...shadow },
  bannerDetailSmall: { fontSize: 13 },
  // The start card sits low so the table stays in view.
  startDock: { zIndex: 3, position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", padding: 12 },
  overlay: { zIndex: 4, position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 12, backgroundColor: "rgba(3, 5, 14, 0.55)" },
  card: { maxWidth: 560, gap: 8, paddingVertical: 14, paddingHorizontal: 22, borderRadius: 18, alignItems: "center", backgroundColor: "rgba(6, 10, 28, 0.86)", borderWidth: 1.5, borderColor: "rgba(80, 190, 255, 0.6)" },
  cardSmall: { paddingVertical: 10, paddingHorizontal: 12, gap: 6 },
  title: { color: "#ffffff", fontSize: 38, fontWeight: "900", fontStyle: "italic", letterSpacing: 4, textAlign: "center", textShadowColor: "#00b4ff", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 22 },
  titleSmall: { fontSize: 26, letterSpacing: 2 },
  lost: { textShadowColor: "#ff1e4d" },
  copy: { color: "#cfe0ff", fontSize: 13, textAlign: "center" },
  final: { color: "#ffffff", fontSize: 22, fontWeight: "900" },
  total: { color: "#ffc23d", fontSize: 26, fontWeight: "900" },
  hint: { color: "#8fa8d8", fontSize: 12 },
  link: { color: "#9fd8ff", fontSize: 13, textDecorationLine: "underline" },
  modes: { flexDirection: "row", gap: 6, padding: 4, borderRadius: 999, backgroundColor: "rgba(8, 16, 40, 0.9)", borderWidth: 1, borderColor: "rgba(130, 170, 255, 0.45)" },
  mode: { borderRadius: 999, paddingVertical: 7, paddingHorizontal: 18 },
  modeOn: { backgroundColor: "#0a84d6" },
  modeLabel: { color: "#cfe0ff", fontWeight: "900", letterSpacing: 0.6 },
  modeLabelOn: { color: "#ffffff" },
  queueBox: { alignItems: "center", gap: 8 },
  queueActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10 },
  browse: { borderRadius: 12, backgroundColor: "#0a84d6", borderWidth: 1.5, borderColor: "#8fe6ff", paddingVertical: 8, paddingHorizontal: 18 },
  browseLabel: { color: "#ffffff", fontWeight: "900", letterSpacing: 1 },
  searching: { color: "#ffffff", fontSize: 20, fontWeight: "900", letterSpacing: 0.5 },
  dots: { color: "#35e4ff" },
  queueTime: { color: "#ffc23d", fontSize: 28, fontWeight: "900" },
  cancel: { borderRadius: 12, borderWidth: 1.5, borderColor: "rgba(255, 120, 150, 0.8)", paddingVertical: 8, paddingHorizontal: 22 },
  cancelLabel: { color: "#ffd0da", fontWeight: "900", letterSpacing: 1 },
  youName: { color: "#35e4ff", fontWeight: "900" },
  onlineDot: { color: "#7dffb0", fontSize: 12, fontWeight: "800" },
  leave: { position: "absolute", left: 12, bottom: 12, zIndex: 5, backgroundColor: "rgba(20, 8, 18, 0.82)", borderColor: "rgba(255, 90, 122, 0.8)", borderWidth: 1.5, borderRadius: 12, paddingVertical: 7, paddingHorizontal: 12 },
  leaveLabel: { color: "#ffd0da", fontWeight: "800", fontSize: 12 },
  levels: { flexDirection: "row", gap: 8 },
  level: { borderRadius: 999, borderWidth: 1.5, borderColor: "rgba(130, 170, 255, 0.5)", paddingVertical: 6, paddingHorizontal: 16 },
  levelOn: { backgroundColor: "#0a84d6", borderColor: "#8fe6ff" },
  levelLabel: { color: "#cfe0ff", fontWeight: "800" },
  levelLabelOn: { color: "#ffffff" },
  play: { backgroundColor: "#ff7a00", borderColor: "#ffd18a", borderWidth: 2, borderRadius: 14, paddingVertical: 11, paddingHorizontal: 34, alignItems: "center" },
  playLabel: { color: "#1b0b02", fontSize: 17, fontWeight: "900", letterSpacing: 1.5 },
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", padding: 16, backgroundColor: "rgba(3, 5, 12, 0.8)" },
  helpCard: { width: "100%", maxHeight: "90%", alignItems: "stretch" },
  helpTitle: { color: "#ffffff", fontSize: 22, fontWeight: "900" },
  helpCopy: { color: "#d6e4ff", lineHeight: 21 },
});
