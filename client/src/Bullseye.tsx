import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { BullseyeStage } from "./BullseyeStage";
import { GameFrame } from "./GameFrame";
import { BULL_THROW_MS } from "./BullseyeWorld";
import { playDartThrow, preloadDartThrow } from "./bullseyeSound";
import { DART_LAND_S, dartSticksInBoard, playDartHit, unlockDartHitSound } from "./bullseyeHitSound";

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const DARTS = 5;
const CX = 300;
const CY = 280;
const R = 220;

type Dart = { x: number; y: number; score: number; label: string };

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
function swayAt(t: number, base: { x: number; y: number }) {
  return {
    x: base.x + Math.sin(t * 1.6) * 9 + Math.sin(t * 2.7 + 1.1) * 4,
    y: base.y + Math.sin(t * 1.25 + 0.6) * 8 + Math.cos(t * 2.1) * 3,
  };
}

export function Bullseye({ onDart }: { onDart?: (dart: Dart, gameFinished: boolean, gameScore: number) => void }) {
  const [darts, setDarts] = useState<Dart[]>([]);
  const [aim, setAim] = useState({ x: CX, y: CY });
  const [flight, setFlight] = useState<Dart | null>(null);
  const [flightStart, setFlightStart] = useState(0);
  const aimRef = useRef(aim);
  const pointerRef = useRef({ x: CX, y: CY });
  const timeRef = useRef(0);
  const busy = useRef(false);
  const dartsRef = useRef<Dart[]>([]);
  const onDartRef = useRef(onDart);
  const hitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  onDartRef.current = onDart;
  const done = darts.length >= DARTS && !flight;
  const total = darts.reduce((sum, dart) => sum + dart.score, 0);
  const last = darts[darts.length - 1];

  useEffect(() => {
    preloadDartThrow();
  }, []);

  useEffect(() => {
    let frame = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      if (!busy.current && dartsRef.current.length < DARTS) {
        timeRef.current += dt;
        const next = swayAt(timeRef.current, pointerRef.current);
        aimRef.current = next;
        setAim(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  function pointAt(x: number, y: number) {
    pointerRef.current = { x, y };
  }

  function throwDart() {
    if (busy.current || dartsRef.current.length >= DARTS) return;
    busy.current = true;
    const point = aimRef.current;
    const result = scoreAt(point.x, point.y);
    const dart = { ...point, ...result };
    setFlight(dart);
    playDartThrow();
    const started = performance.now();
    setFlightStart(started);
    // Play the board impact at the moment the dart lands (LAND seconds into the throw).
    unlockDartHitSound();
    if (dartSticksInBoard(dart.x, dart.y)) {
      hitTimer.current = setTimeout(playDartHit, DART_LAND_S * 1000);
    }
    const animate = (now: number) => {
      // A bullseye plays the slower fin-separation and petal-fall animation.
      if (now - started < (dart.label === "Bullseye" ? BULL_THROW_MS : 2700)) {
        requestAnimationFrame(animate);
        return;
      }
      const next = [...dartsRef.current, dart];
      onDartRef.current?.(dart, next.length >= DARTS, next.reduce((sum, item) => sum + item.score, 0));
      dartsRef.current = next;
      setDarts(next);
      setFlight(null);
      busy.current = false;
    };
    requestAnimationFrame(animate);
  }

  useEffect(() => {
    // Preload the impact sound; drop a pending one if the game closes mid-flight.
    unlockDartHitSound();
    return () => {
      if (hitTimer.current) clearTimeout(hitTimer.current);
    };
  }, []);

  function reset() {
    dartsRef.current = [];
    setDarts([]);
    setFlight(null);
    busy.current = false;
  }

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        event.preventDefault();
        throwDart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // All five darts of the game stay on the board.
  const shown = darts;

  return (
    <GameFrame game="bullseye" gap={10}>
      <BullseyeStage aim={aim} stuck={shown} flight={flight} flightStart={flightStart} done={done} onAim={pointAt} onThrow={throwDart} />
      <View style={styles.hud}>
        <Text style={styles.score}>Score {total}</Text>
        <Text style={styles.status}>
          {done ? "Game over" : `Dart ${Math.min(DARTS, darts.length + 1)} / ${DARTS}`}
          {last ? `  ·  ${last.label} +${last.score}` : ""}
        </Text>
      </View>
      {done ? (
        <Pressable accessibilityRole="button" style={styles.button} onPress={reset}>
          <Text style={styles.buttonLabel}>Play again</Text>
        </Pressable>
      ) : (
        <Pressable accessibilityRole="button" style={styles.button} onPress={throwDart}>
          <Text style={styles.buttonLabel}>Throw dart</Text>
        </Pressable>
      )}
      <Text style={styles.hint}>Move the mouse to aim. Your hand sways a little. Click the board or press Throw dart. Throw 5 darts and get the highest score you can. Bullseye is 50.</Text>
    </GameFrame>
  );
}

const styles = StyleSheet.create({
  hud: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  score: { color: "#f6efe6", fontSize: 22, fontWeight: "700" },
  status: { color: "#f0c36a", fontSize: 16, fontWeight: "600" },
  button: {
    backgroundColor: "#f08232",
    borderColor: "#ffd18a",
    borderWidth: 2,
    borderRadius: 14,
    minHeight: 56,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { color: "#1b0f06", fontWeight: "900", fontSize: 20 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
