import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { BullseyeStage } from "./BullseyeStage";
import { useDuel } from "./club/arenaDuel";
import { GameFrame } from "./GameFrame";
import { BULL_THROW_MS } from "./BullseyeWorld";
import { playDartThrow, preloadDartThrow } from "./bullseyeSound";
import { DART_LAND_S, dartSticksInBoard, playDartHit, unlockDartHitSound } from "./bullseyeHitSound";
import { useSpacebarStartReplay } from "./useSpacebarStartReplay";
import { useGameSession } from "./gameSessionContext";
import { BoostBar } from "./boosts/BoostBar";
import { useBoosts } from "./boosts/useBoosts";

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const DARTS = 5;
const CX = 300;
const CY = 280;
const R = 220;
const ZOOM_DARTS = 2;
const ZOOM_SWAY = 0.35;

type Dart = { x: number; y: number; score: number; label: string };

function totalScore(darts: Dart[], seat?: number) {
  return darts.reduce((sum, dart, i) => sum + (seat === undefined || i % 2 === seat ? dart.score : 0), 0);
}

function scoreAt(x: number, y: number): { score: number; label: string } {
  const dx = x - CX;
  const dy = y - CY;
  const r = Math.hypot(dx, dy) / R;
  if (r > 1) return { score: 0, label: "Miss" };
  if (r <= 0.045) return { score: 50, label: "Bullseye" };
  if (r <= 0.1) return { score: 7, label: "Outer bull" };
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90 + 9;
  angle = (angle + 360) % 360;
  const value = ORDER[Math.floor(angle / 18) % 20];
  // No double or triple rings: every part of a segment scores its face value.
  return { score: value, label: `${value}` };
}

// A small hand sway around the point the player is aiming at.
function swayAt(t: number, base: { x: number; y: number }, scale = 1) {
  return {
    x: base.x + (Math.sin(t * 1.6) * 9 + Math.sin(t * 2.7 + 1.1) * 4) * scale,
    y: base.y + (Math.sin(t * 1.25 + 0.6) * 8 + Math.cos(t * 2.1) * 3) * scale,
  };
}

export function Bullseye({ blocked = false, onDart }: { blocked?: boolean; onDart?: (dart: Dart, gameFinished: boolean, gameScore: number) => void }) {
  const duel = useDuel("bullseye");
  const duelRef = useRef(duel);
  duelRef.current = duel;
  const pending = useRef(false);
  const animation = useRef(0);
  const [started, setStarted] = useState(false);
  const [darts, setDarts] = useState<Dart[]>([]);
  const [aim, setAim] = useState({ x: CX, y: CY });
  const [flight, setFlight] = useState<Dart | null>(null);
  const flightTime = useRef(0);
  const flightFrame = useRef(0);
  const aimRef = useRef(aim);
  const pointerRef = useRef({ x: CX, y: CY });
  const timeRef = useRef(0);
  const busy = useRef(false);
  const dartsRef = useRef<Dart[]>([]);
  const onDartRef = useRef(onDart);
  onDartRef.current = onDart;
  const boosts = useBoosts("bullseye");
  const [zoomDarts, setZoomDarts] = useState(0);
  const sway = useRef(1);
  sway.current = zoomDarts ? ZOOM_SWAY : 1;
  const waitingToStart = !duel && !started;
  const held = blocked || waitingToStart || !!duel?.pauseState || !!boosts.pending;
  const blockedRef = useRef(held);
  blockedRef.current = held;
  useLayoutEffect(() => {
    flightFrame.current = performance.now();
  }, [held]);
  const done = darts.length >= (duel ? 2 : 1) * DARTS && !flight;
  const total = totalScore(darts, duel?.seat);
  const used = duel ? Math.floor((darts.length + 1 - duel.seat) / 2) : darts.length;
  const myTurn = !duel || darts.length % 2 === duel.seat;
  const canThrow = !held && !done && !flight && myTurn && !pending.current &&
    (!duel || (duel.live && duel.events.length === darts.length));
  const last = darts[darts.length - 1];
  const soloStarted = started && !done;
  useGameSession(duel ? (duel.live ? "online" : "idle") : soloStarted ? "solo" : "idle", {
    summarize: () => `${totalScore(dartsRef.current)} points · Dart ${Math.min(DARTS, dartsRef.current.length + 1)} of ${DARTS}`,
  });

  useEffect(() => {
    if (!blocked) duelRef.current?.ready();
  }, [blocked, duel?.room]);

  useEffect(() => {
    preloadDartThrow();
  }, []);

  useEffect(() => {
    if (waitingToStart) return;
    let frame = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      const current = duelRef.current;
      const count = dartsRef.current.length;
      if (!blockedRef.current && !busy.current && !pending.current && (current ? current.live && !current.pauseState && count % 2 === current.seat && count < 2 * DARTS : count < DARTS)) {
        timeRef.current += dt;
        const next = swayAt(timeRef.current, pointerRef.current, sway.current);
        aimRef.current = next;
        setAim(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [waitingToStart]);

  function pointAt(x: number, y: number) {
    if (blockedRef.current) return;
    pointerRef.current = { x, y };
    // A tap aims and throws in the same event, before the next animation frame.
    aimRef.current = swayAt(timeRef.current, pointerRef.current, sway.current);
  }

  function throwDart() {
    const current = duelRef.current;
    const count = dartsRef.current.length;
    if (busy.current || blockedRef.current || current?.pauseState || pending.current || count >= (current ? 2 : 1) * DARTS) return;
    if (current) {
      if (!current.live || current.seat !== count % 2 || current.events.length !== count) return;
      pending.current = true;
      const { x, y } = aimRef.current;
      current.play([x, y].map(n => Math.max(-600, Math.min(1200, n))));
      return;
    }
    animateDart(aimRef.current);
  }

  function animateDart(point: { x: number; y: number }) {
    busy.current = true;
    const result = scoreAt(point.x, point.y);
    const dart = { ...point, ...result };
    flightTime.current = 0;
    setFlight(dart);
    playDartThrow();
    unlockDartHitSound();
    flightFrame.current = performance.now();
    let awaitingImpact = dartSticksInBoard(dart.x, dart.y);
    const duration = (dart.label === "Bullseye" ? BULL_THROW_MS : 2700) / 1000;
    const animate = (now: number) => {
      // Use the same clock for scoring, sound and the rendered dart. Advance it
      // only during play, so even a dart in flight can be suspended.
      if (duelRef.current ? !duelRef.current.pauseState : !blockedRef.current) {
        flightTime.current += Math.max(0, now - flightFrame.current) / 1000;
      }
      flightFrame.current = now;
      if (awaitingImpact && flightTime.current >= DART_LAND_S) {
        awaitingImpact = false;
        playDartHit();
      }
      if (flightTime.current < duration) {
        animation.current = requestAnimationFrame(animate);
        return;
      }
      const next = [...dartsRef.current, dart];
      const current = duelRef.current;
      if (current) current.progress(totalScore(next, current.seat), next.length >= 2 * DARTS);
      else onDartRef.current?.(dart, next.length >= DARTS, totalScore(next));
      dartsRef.current = next;
      setDarts(next);
      setFlight(null);
      setZoomDarts(left => Math.max(0, left - 1));
      busy.current = false;
    };
    animation.current = requestAnimationFrame(animate);
  }

  useEffect(() => {
    if (held || !duel?.live || busy.current || duel.events.length <= darts.length) return;
    pending.current = false;
    // Rebuild the board on reconnect without making players watch every previous flight.
    if (duel.events.length > darts.length + 1) {
      dartsRef.current = duel.events.slice(0, -1).map(({ data: [x, y] }) => ({ x, y, ...scoreAt(x, y) }));
      setDarts(dartsRef.current);
    }
    const [x, y] = duel.events[duel.events.length - 1].data;
    animateDart({ x, y });
  }, [held, duel?.live, duel?.events.length, darts.length]);

  useEffect(() => {
    // Preload the impact sound before the first throw.
    unlockDartHitSound();
    return () => {
      cancelAnimationFrame(animation.current);
      busy.current = false;
    };
  }, []);

  function start() {
    setStarted(true);
  }

  function reset() {
    dartsRef.current = [];
    setDarts([]);
    setFlight(null);
    busy.current = false;
    setZoomDarts(0);
    boosts.newRun();
  }

  function retryDart() {
    if (busy.current) return;
    dartsRef.current = dartsRef.current.slice(0, -1);
    setDarts(dartsRef.current);
  }

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      // Space belongs to the open panel or text box, not the dart.
      if (blockedRef.current || tag === "INPUT" || tag === "TEXTAREA") return;
      if (event.code === "Space") {
        event.preventDefault();
        throwDart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const startOrReplay = waitingToStart ? start : reset;
  useSpacebarStartReplay(!duel && (waitingToStart || done), startOrReplay, blocked);

  return (
    <GameFrame game="bullseye" gap={10}>
      <BullseyeStage aim={aim} stuck={darts} flight={flight} flightTime={flightTime} done={waitingToStart || done || (!myTurn && !flight)} onAim={pointAt} onThrow={throwDart} zoom={zoomDarts > 0} />
      {!waitingToStart ? (
        <View nativeID="bullseye-hud" style={styles.hud}>
          <View style={styles.plaque}>
            <Text style={styles.plaqueLabel}>SCORE</Text>
            <Text style={styles.score}>{total}</Text>
          </View>
          <View style={styles.darts}>
            {Array.from({ length: DARTS }, (_, index) => (
              <View key={index} style={[styles.dartPip, index < used && styles.dartPipUsed, index === used && !done && myTurn && styles.dartPipNext]} />
            ))}
          </View>
          <View style={[styles.plaque, styles.plaqueRight]}>
            <Text style={styles.plaqueLabel}>{done ? "RESULT" : !duel ? "DART" : myTurn ? "YOUR DART" : "RIVAL"}</Text>
            <Text style={styles.status}>
              {done ? "Game over" : `${Math.min(DARTS, (duel ? Math.floor(darts.length / 2) : darts.length) + 1)} / ${DARTS}`}
              {last ? `  ·  ${last.label} +${last.score}` : ""}
            </Text>
          </View>
        </View>
      ) : null}
      {!duel && !done && !waitingToStart ? (
        <BoostBar boosts={boosts} blocked={blocked} controls={{
          // A bullseye already counted toward challenges, so it stays.
          retry_shot: { ready: !flight && !!last && last.label !== "Bullseye", apply: retryDart },
          aim_zoom: { ready: !flight, active: zoomDarts, apply: () => setZoomDarts(ZOOM_DARTS) },
        }} />
      ) : null}
      {(waitingToStart || done) && !duel ? (
        <Pressable
          nativeID={waitingToStart ? "bullseye-start" : undefined}
          accessibilityRole="button"
          disabled={blocked}
          style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
          onPress={startOrReplay}
        >
          <View style={styles.buttonShine} pointerEvents="none" />
          <Text style={styles.buttonLabel}>{waitingToStart ? "Start game" : "Play again"}</Text>
        </Pressable>
      ) : done ? null : (
        <Pressable accessibilityRole="button" disabled={!canThrow} style={({ pressed }) => [styles.button, pressed && styles.buttonPressed, !canThrow && { opacity: 0.65 }]} onPress={throwDart}>
          <View style={styles.buttonShine} pointerEvents="none" />
          <Text style={styles.buttonLabel}>{duel && !myTurn ? "Rival’s turn" : "Throw dart"}</Text>
        </Pressable>
      )}
      <Text style={styles.hint}>
        {waitingToStart ? "Throw five darts for the highest score. A bullseye is worth 50 points."
          : duel ? "Take turns throwing five darts each. Tap to throw or aim and press Space. Bullseye scores 50."
          : "Tap the board to throw, or move the mouse to aim. Your hand sways a little. Click the board or press Throw dart. Throw 5 darts and get the highest score you can. Bullseye is 50."}
      </Text>
    </GameFrame>
  );
}

const styles = StyleSheet.create({
  hud: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10 },
  plaque: {
    minWidth: 96,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: "#2a170d",
    borderWidth: 1,
    borderColor: "rgba(232, 178, 96, 0.65)",
    boxShadow: "inset 0 1px 0 rgba(255, 226, 170, 0.22), inset 0 -2px 0 rgba(0, 0, 0, 0.45), 0 6px 16px rgba(0, 0, 0, 0.35)",
  },
  plaqueRight: { alignItems: "flex-end" },
  plaqueLabel: { color: "#d9a45c", fontSize: 10, fontWeight: "900", letterSpacing: 2.4 },
  score: { color: "#fff4dc", fontSize: 24, fontWeight: "900", textShadowColor: "rgba(255, 170, 70, 0.45)", textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 10 },
  status: { color: "#f6c978", fontSize: 16, fontWeight: "800" },
  darts: { flexDirection: "row", gap: 7, alignItems: "center" },
  dartPip: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: "rgba(232, 178, 96, 0.55)", backgroundColor: "rgba(42, 23, 13, 0.8)" },
  dartPipUsed: { backgroundColor: "#8a5a32", borderColor: "#c99a5a" },
  dartPipNext: { backgroundColor: "#f08232", borderColor: "#ffd18a", boxShadow: "0 0 10px rgba(240, 130, 50, 0.8)" },
  button: {
    backgroundColor: "#e8742a",
    borderColor: "#ffd79a",
    borderWidth: 2,
    borderRadius: 16,
    minHeight: 58,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    boxShadow: "inset 0 2px 0 rgba(255, 236, 200, 0.55), inset 0 -4px 0 rgba(120, 46, 8, 0.55), 0 8px 20px rgba(0, 0, 0, 0.45), 0 0 22px rgba(240, 130, 50, 0.28)",
  },
  buttonPressed: { transform: [{ translateY: 2 }], boxShadow: "inset 0 3px 6px rgba(90, 30, 4, 0.55), 0 3px 8px rgba(0, 0, 0, 0.4)" },
  buttonShine: { position: "absolute", left: 10, right: 10, top: 4, height: "42%", borderRadius: 12, backgroundColor: "rgba(255, 255, 255, 0.16)" },
  buttonLabel: { color: "#1f0f05", fontWeight: "900", fontSize: 20, letterSpacing: 0.6 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
