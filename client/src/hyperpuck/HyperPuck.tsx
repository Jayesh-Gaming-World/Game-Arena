import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { GameFrame, MaximizeButton } from "../GameFrame";
import { SettingsButton } from "../SettingsPanel";
import { StagePoster } from "../StagePoster";
import type { DailyChallenge, WalletState } from "../wallet";
import {
  loadChallenges, loadIdentity, loadLeaderboard, recordProgress, submitScore,
  type HyperPuckEntry, type HyperPuckIdentity, type HyperPuckReport,
} from "./api";
import { DIFFICULTIES, WIN_GOALS, newGame, newInput, start, type Difficulty, type Game, type GameEvent } from "./game";
import { HyperPuckChallenges, HyperPuckLeaderboard, HyperPuckNotice } from "./Panels";
import {
  Interpolator, OnlineLink, mirrorKeys, newPlayerId, predictMallet,
  type MatchState, type OnlineEvent, type QueueStatus, type Seat,
} from "./online";
import { hyperPuckSounds } from "./sound";
import { HyperPuckStage } from "./Stage";
import type { Pointer } from "./World";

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

type OnlinePhase = "idle" | "searching" | "found" | "playing" | "over";
type OnlineResult = { won: boolean; title: string; detail: string; you: number; them: number; opponent: string };

function onlinePlayerId(): string {
  try {
    const saved = sessionStorage.getItem("hyper-puck-online-id");
    if (saved) return saved;
    const fresh = newPlayerId();
    sessionStorage.setItem("hyper-puck-online-id", fresh);
    return fresh;
  } catch {
    return newPlayerId();
  }
}

function TopButton({ text, go }: { text: string; go: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={text} style={styles.topButton} onPress={go}>
      <Text style={styles.topLabel}>{text}</Text>
    </Pressable>
  );
}

export function HyperPuck({ blocked, onExit, name, onSettings, onFeedback }: {
  blocked: boolean;
  onExit: () => void;
  name: string;
  onSettings?: () => void;
  onFeedback?: () => void;
}) {
  const gameRef = useRef<Game>(newGame());
  const inputRef = useRef(newInput());
  const pointerRef = useRef<Pointer>({ x: 0, y: 0, moved: false });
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
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [onlinePhase, setOnlinePhase] = useState<OnlinePhase>("idle");
  const onlinePhaseRef = useRef<OnlinePhase>("idle");
  onlinePhaseRef.current = onlinePhase;
  const [queueInfo, setQueueInfo] = useState({ position: 1, waiting: 1, since: 0 });
  const [queueSeconds, setQueueSeconds] = useState(0);
  const [transport, setTransport] = useState<"websocket" | "http" | "connecting">("connecting");
  const [onlineError, setOnlineError] = useState("");
  const [opponentName, setOpponentName] = useState("Opponent");
  const [opponentGone, setOpponentGone] = useState(false);
  const [onlineScore, setOnlineScore] = useState({ you: 0, them: 0 });
  const [result, setResult] = useState<OnlineResult | null>(null);
  const linkRef = useRef<OnlineLink | null>(null);
  const interpRef = useRef(new Interpolator());
  const seatRef = useRef<Seat>(1);
  const predicted = useRef<{ x: number; z: number } | null>(null);
  const seenEvents = useRef(0);
  const matchRef = useRef<string>("");
  const foundTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const identity = useRef<Promise<HyperPuckIdentity> | null>(null);
  const nameRef = useRef(name);
  nameRef.current = name;
  const paused = blocked || help || boardOpen || challengesOpen;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const { width } = useWindowDimensions();
  const small = width < 640;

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
  async function report(progress: HyperPuckReport) {
    try {
      const id = await who();
      if (id.token || id.guestId) applyChallenges(await recordProgress(id, progress));
    } catch {
      // Challenge progress is best effort; the match carries on.
    }
  }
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


  function setPhase(next: OnlinePhase) {
    onlinePhaseRef.current = next;
    setOnlinePhase(next);
  }

  function finishOnline(state: MatchState) {
    const seat = seatRef.current;
    const you = state.goals[seat - 1];
    const them = state.goals[2 - seat];
    const won = state.winner === seat;
    let title = won ? "VICTORY!" : "DEFEAT";
    let detail = won ? "You won the online match" : "Your opponent won the online match";
    if (state.reason === "forfeit") {
      title = won ? "OPPONENT LEFT" : "YOU LEFT";
      detail = won ? "Opponent left the match — You win!" : "You left the match";
    } else if (state.reason === "disconnect") {
      title = won ? "OPPONENT DISCONNECTED" : state.winner ? "DISCONNECTED" : "MATCH ENDED";
      detail = won ? "Opponent disconnected — You win!" : state.winner ? "You lost connection — match over" : "Both players disconnected";
    }
    if (state.winner === null) {
      title = "MATCH ENDED";
    }
    setResult({ won, title, detail, you, them, opponent: state.opponent });
    setOnlineScore({ you, them });
    setPhase("over");
    clearTimeout(bannerTimer.current);
    setBanner(null);
    if (won) soundRef.current.victory();
    else soundRef.current.defeat();
  }

  function onOnlineMessage(message: QueueStatus | MatchState | { type: "error"; detail: string }) {
    if ("type" in message && message.type === "error") {
      setOnlineError(String(message.detail || "Online play is unavailable right now"));
      return;
    }
    const state: MatchState | null = "type" in message && message.type === "state"
      ? message
      : "status" in message && (message.status === "matched" || message.status === "ended") ? message.state : null;
    if (!state) {
      if ("status" in message && message.status === "queued" && onlinePhaseRef.current === "searching") {
        setQueueInfo((prev) => ({ position: message.position, waiting: message.waiting, since: prev.since }));
      }
      return;
    }
    if (matchRef.current !== state.match_id) {
      matchRef.current = state.match_id;
      seatRef.current = state.seat;
      interpRef.current = new Interpolator();
      predicted.current = null;
      seenEvents.current = 0;
      setOpponentName(state.opponent);
      setResult(null);
      setOnlineScore({ you: 0, them: 0 });
      setPhase("found");
      soundRef.current.unlock();
      flash("MATCH FOUND", "#7dffb0", "vs " + state.opponent, 2200);
    }
    interpRef.current.push(state);
    setOpponentGone(!state.opponent_connected && state.phase !== "over");
    if (state.phase === "over" && onlinePhaseRef.current !== "over") finishOnline(state);
  }

  async function findMatch() {
    soundRef.current.unlock();
    linkRef.current?.close();
    setOnlineError("");
    setResult(null);
    matchRef.current = "";
    setTransport("connecting");
    setQueueInfo({ position: 1, waiting: 1, since: Date.now() });
    setQueueSeconds(0);
    setPhase("searching");
    blur();
    const id = await who();
    if (onlinePhaseRef.current !== "searching") return;
    const link = new OnlineLink(id.apiBase, onlinePlayerId(), nameRef.current || "Guest", onOnlineMessage);
    link.onTransport = setTransport;
    linkRef.current = link;
    await link.join();
  }

  function cancelQueue() {
    linkRef.current?.close();
    linkRef.current = null;
    setPhase("idle");
    blur();
  }

  function leaveMatch() {
    linkRef.current?.leave();
    linkRef.current?.close();
    linkRef.current = null;
    matchRef.current = "";
    setPhase("idle");
    setBanner(null);
    Object.assign(gameRef.current, newGame(level));
    refresh();
    blur();
  }

  function backToAi() {
    linkRef.current?.close();
    linkRef.current = null;
    matchRef.current = "";
    setPhase("idle");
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
    const keys = mirrorKeys(seat, input.keys);
    const events: GameEvent[] = [];
    if (!view) return events;
    const state = view.state;
    const serverMe = state.mallets[seat - 1];
    if (!predicted.current) predicted.current = { x: serverMe.x, z: serverMe.z };
    let mine = predictMallet(predicted.current, input.target, keys, seat, dt);
    // Reconcile gently with the authoritative mallet; snap only on a big disagreement.
    const gap = Math.hypot(serverMe.x - mine.x, serverMe.z - mine.z);
    if (gap > 0.7) mine = { x: serverMe.x, z: serverMe.z };
    else mine = { x: mine.x + (serverMe.x - mine.x) * 0.08, z: mine.z + (serverMe.z - mine.z) * 0.08 };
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
    put(game.puck, view.puck);
    game.phase = state.phase === "play" ? "play" : state.phase === "goal" ? "goal" : state.phase === "over" ? "over" : "faceoff";
    game.timer = state.timer;
    game.goals = state.goals[seat - 1];
    game.aiGoals = state.goals[2 - seat];

    linkRef.current?.sendInput(input.target, keys);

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
    if (onlinePhaseRef.current === "found" && state.phase !== "countdown") setPhase("playing");
    if (onlinePhaseRef.current === "found" && state.phase === "countdown") {
      // Keep the Match Found banner up briefly, then show the live HUD.
    }
    const you = state.goals[seat - 1];
    const themGoals = state.goals[2 - seat];
    setOnlineScore((prev) => (prev.you === you && prev.them === themGoals ? prev : { you, them: themGoals }));
    return events;
  }
  const driveRef = useRef(driveOnline);
  driveRef.current = driveOnline;
  const driveStable = useRef((game: Game, dt: number) => driveRef.current(game, dt)).current;

  useEffect(() => {
    if (onlinePhase !== "searching") return;
    const timer = setInterval(() => setQueueSeconds(Math.floor((Date.now() - queueInfo.since) / 1000)), 250);
    return () => clearInterval(timer);
  }, [onlinePhase, queueInfo.since]);

  useEffect(() => {
    if (onlinePhase !== "found") return;
    foundTimer.current = setTimeout(() => {
      if (onlinePhaseRef.current === "found") setPhase("playing");
    }, 1800);
    return () => clearTimeout(foundTimer.current);
  }, [onlinePhase]);

  useEffect(() => () => {
    linkRef.current?.close();
  }, []);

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
      const box = node.getBoundingClientRect();
      if (!box.width || !box.height) return;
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
      inputRef.current.keys = { x: Math.sign(x), z: Math.sign(z) };
    };
    const typing = (target: EventTarget | null) => target instanceof HTMLElement && /INPUT|TEXTAREA|SELECT/.test(target.tagName);
    const onDown = (event: KeyboardEvent) => {
      if (pausedRef.current || typing(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (keys[key]) {
        event.preventDefault();
        held.add(key);
        apply();
      } else if ((key === " " || key === "enter") && modeRef.current === "ai" && (gameRef.current.phase === "ready" || gameRef.current.phase === "over")) {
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
    };
  }, []);

  function drag(event: GestureResponderEvent) {
    const { locationX, locationY } = event.nativeEvent;
    pointerRef.current.x = (locationX / size.current.width) * 2 - 1;
    pointerRef.current.y = 1 - (locationY / size.current.height) * 2;
    pointerRef.current.moved = true;
  }

  const onlineLive = mode === "online" && (onlinePhase === "found" || onlinePhase === "playing");
  const playing = mode === "online" ? onlineLive : hud.phase !== "ready" && hud.phase !== "over";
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
        <View nativeID="hyperpuck-topbar" style={styles.topbar}>
          <Text accessibilityRole="header" style={styles.heading}>Hyper Puck</Text>
          <View style={styles.actions}>
            <TopButton text="Game Arena" go={onExit} />
            <TopButton text="Leaderboard" go={() => { setBoardOpen(true); void refreshBoard(); }} />
            {onFeedback ? <TopButton text="Feedback" go={onFeedback} /> : null}
            <TopButton text="Challenges" go={() => { setChallengesOpen(true); void refreshChallenges(); }} />
            {onSettings ? <SettingsButton variant="game" onPress={onSettings} /> : null}
            <TopButton text="How to play" go={() => setHelp(true)} />
          </View>
        </View>

        <View
          ref={stageRef}
          nativeID="hyperpuck-stage"
          // While a match is on, the mouse cursor is hidden over the table (see arenaTiles.css).
          {...(Platform.OS === "web" ? ({ dataSet: { hpPlaying: hideCursor ? "true" : "false" } } as object) : null)}
          style={[styles.stage, small && styles.stageTall, hideCursor && styles.stagePlaying]}
          onLayout={(event) => { size.current = event.nativeEvent.layout; }}
          {...(Platform.OS === "web" ? {} : {
            onStartShouldSetResponder: () => playing,
            onMoveShouldSetResponder: () => playing,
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
            paused={paused}
            onEvents={onEvents}
            onFrame={refresh}
            onReady={() => setReady(true)}
            mirror={mode === "online" && seatRef.current === 2 && (onlinePhase === "found" || onlinePhase === "playing" || onlinePhase === "over")}
            drive={mode === "online" && (onlinePhase === "found" || onlinePhase === "playing" || onlinePhase === "over") ? driveStable : undefined}
          />
          {!ready ? <View pointerEvents="none" style={styles.cover}><StagePoster source={poster} /></View> : null}

          {playing ? (
            <View pointerEvents="none" style={styles.hud}>
              <View style={[styles.side, small && styles.sideSmall]}>
                <Text style={styles.hudLabel}>SCORE</Text>
                <Text style={[styles.points, small && styles.pointsSmall]}>{hud.score}</Text>
              </View>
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
                    {opponentGone ? "Opponent reconnecting…" : transport === "http" ? "● Online" : "● Live"}
                  </Text>
                ) : (
                <Text style={[styles.points, small && styles.pointsSmall]}>{hud.streak > 1 ? "🔥 " : ""}{hud.streak}</Text>
                )}
                <Text style={[styles.points, small && styles.pointsSmall]}>{hud.streak > 1 ? "🔥 " : ""}{hud.streak}</Text>
              </View>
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
                  <Pressable accessibilityRole="button" accessibilityLabel="Play vs AI" accessibilityState={{ selected: mode === "ai" }} style={[styles.mode, mode === "ai" && styles.modeOn]} onPress={() => { setMode("ai"); cancelQueue(); setMode("ai"); }}>
                    <Text style={[styles.modeLabel, mode === "ai" && styles.modeLabelOn]}>vs AI</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel="Play Online 1v1" accessibilityState={{ selected: mode === "online" }} style={[styles.mode, mode === "online" && styles.modeOn]} onPress={() => { setMode("online"); setPhase("idle"); blur(); }}>
                    <Text style={[styles.modeLabel, mode === "online" && styles.modeLabelOn]}>Online 1v1</Text>
                  </Pressable>
                </View>
                {mode === "ai" ? levelPills : null}
                {mode === "ai" ? (
                  <Pressable accessibilityRole="button" accessibilityLabel="Drop the puck" style={styles.play} onPress={begin}>
                    <Text style={styles.playLabel}>DROP THE PUCK</Text>
                  </Pressable>
                ) : onlinePhase === "searching" ? (
                  <View style={styles.queueBox}>
                    <Text style={styles.searching}>Searching for opponent<Text style={styles.dots}>…</Text></Text>
                    <Text style={styles.queueTime}>{Math.floor(queueSeconds / 60)}:{String(queueSeconds % 60).padStart(2, "0")}</Text>
                    <Text style={styles.hint}>
                      {queueInfo.waiting > 1 ? "Queue position " + queueInfo.position + " · " + queueInfo.waiting + " players waiting" : "Waiting for another player to join the queue"}
                    </Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Cancel Queue" style={styles.cancel} onPress={cancelQueue}>
                      <Text style={styles.cancelLabel}>CANCEL QUEUE</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.queueBox}>
                    <Text style={styles.copy}>Playing as <Text style={styles.youName}>{name || "Guest"}</Text></Text>
                    <Text style={styles.hint}>Get paired live with another online player. First to 7 goals wins.</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel="Find Match" style={styles.play} onPress={() => void findMatch()}>
                      <Text style={styles.playLabel}>FIND MATCH</Text>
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

        <HyperPuckChallenges open={challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={() => setChallengesOpen(false)} />
        {boardOpen ? (
          <Modal visible transparent animationType="fade" onRequestClose={() => setBoardOpen(false)}>
            <View style={styles.backdrop}>
              <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetBody}>
                <HyperPuckLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={() => setBoardOpen(false)} />
              </ScrollView>
            </View>
          </Modal>
        ) : null}
        {help ? (
          <Modal visible transparent animationType="fade" onRequestClose={() => setHelp(false)}>
            <View style={styles.backdrop}>
              <View style={[styles.card, styles.helpCard]}>
                <Text style={styles.helpTitle}>How to play Hyper Puck</Text>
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
  topbar: { gap: 12 },
  heading: { paddingRight: 110, color: "#7fe9ff", fontSize: 32, fontWeight: "900", fontStyle: "italic", letterSpacing: 1, textShadowColor: "rgba(0, 180, 255, 0.7)", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 16 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  topButton: { backgroundColor: "#131c36", borderColor: "rgba(64, 196, 255, 0.65)", borderWidth: 1.5, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center" },
  topLabel: { color: "#eaf6ff", fontWeight: "800", letterSpacing: 0.2 },
  stage: {
    width: "100%",
    aspectRatio: 16 / 10,
    backgroundColor: "#04060d",
    borderRadius: 18,
    borderWidth: 2,
    borderColor: "rgba(64, 196, 255, 0.7)",
    overflow: "hidden",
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
  sheet: { width: "100%", maxWidth: 560, maxHeight: "90%" },
  sheetBody: { flexGrow: 1, justifyContent: "center" },
  helpCard: { width: "100%", maxHeight: "90%", alignItems: "stretch" },
  helpTitle: { color: "#ffffff", fontSize: 22, fontWeight: "900" },
  helpCopy: { color: "#d6e4ff", lineHeight: 21 },
});
