import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, G, Line, Path, Text as SvgText } from "react-native-svg";

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const DARTS = 9;
const CX = 300;
const CY = 280;
const R = 220;

type Dart = { x: number; y: number; score: number; label: string };

function polar(radius: number, degrees: number) {
  const a = ((degrees - 90) * Math.PI) / 180;
  return { x: CX + Math.cos(a) * radius, y: CY + Math.sin(a) * radius };
}

function sector(r0: number, r1: number, a0: number, a1: number) {
  const p0 = polar(r1, a0);
  const p1 = polar(r1, a1);
  const p2 = polar(r0, a1);
  const p3 = polar(r0, a0);
  return `M ${p0.x} ${p0.y} A ${r1} ${r1} 0 0 1 ${p1.x} ${p1.y} L ${p2.x} ${p2.y} A ${r0} ${r0} 0 0 0 ${p3.x} ${p3.y} Z`;
}

function scoreAt(x: number, y: number): { score: number; label: string } {
  const dx = x - CX;
  const dy = y - CY;
  const r = Math.hypot(dx, dy) / R;
  if (r > 1) return { score: 0, label: "Miss" };
  if (r <= 0.045) return { score: 50, label: "Bullseye" };
  if (r <= 0.1) return { score: 25, label: "Outer bull" };
  let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90 + 9;
  angle = (angle + 360) % 360;
  const value = ORDER[Math.floor(angle / 18) % 20];
  if (r >= 0.94) return { score: value * 2, label: `Double ${value}` };
  if (r >= 0.58 && r <= 0.64) return { score: value * 3, label: `Triple ${value}` };
  return { score: value, label: `${value}` };
}

function aimAt(t: number) {
  return {
    x: CX + Math.sin(t * 1.7) * 150 + Math.sin(t * 0.63) * 40,
    y: CY + Math.sin(t * 1.15 + 0.8) * 130 + Math.cos(t * 0.41) * 30,
  };
}

export function Bullseye() {
  const [darts, setDarts] = useState<Dart[]>([]);
  const [aim, setAim] = useState(aimAt(0));
  const [flight, setFlight] = useState<Dart | null>(null);
  const [flightT, setFlightT] = useState(0);
  const aimRef = useRef(aim);
  const timeRef = useRef(0);
  const busy = useRef(false);
  const dartsRef = useRef<Dart[]>([]);
  const done = darts.length >= DARTS && !flight;
  const total = darts.reduce((sum, dart) => sum + dart.score, 0);
  const last = darts[darts.length - 1];

  useEffect(() => {
    let frame = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastNow) / 1000);
      lastNow = now;
      if (!busy.current && dartsRef.current.length < DARTS) {
        timeRef.current += dt;
        const next = aimAt(timeRef.current);
        aimRef.current = next;
        setAim(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  function throwDart() {
    if (busy.current || dartsRef.current.length >= DARTS) return;
    busy.current = true;
    const point = aimRef.current;
    const result = scoreAt(point.x, point.y);
    const dart = { ...point, ...result };
    setFlight(dart);
    const started = performance.now();
    const animate = (now: number) => {
      const t = Math.min(1, (now - started) / 280);
      setFlightT(t);
      if (t < 1) {
        requestAnimationFrame(animate);
        return;
      }
      const next = [...dartsRef.current, dart];
      dartsRef.current = next;
      setDarts(next);
      setFlight(null);
      setFlightT(0);
      busy.current = false;
    };
    requestAnimationFrame(animate);
  }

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

  const visible = darts.slice(Math.floor(Math.max(0, darts.length - 1) / 3) * 3);
  const shown = done ? darts.slice(6) : darts.length % 3 === 0 && darts.length > 0 ? darts.slice(-3) : visible;

  return (
    <View style={styles.wrap}>
      <View style={styles.stage}>
        <Svg width="100%" height="100%" viewBox="0 0 600 560">
          <Circle cx={CX} cy={CY} r={R + 28} fill="#1a120e" stroke="#6d432c" strokeWidth={8} />
          {ORDER.map((value, index) => {
            const a0 = index * 18 - 9;
            const a1 = index * 18 + 9;
            const dark = index % 2 === 0;
            const ring = dark ? "#c23b32" : "#2f8f4e";
            const single = dark ? "#1d1a18" : "#f3e6c8";
            const label = polar(R + 14, index * 18);
            return (
              <G key={value}>
                <Path d={sector(R * 0.1, R, a0, a1)} fill={single} stroke="#c8bba6" strokeWidth={1} />
                <Path d={sector(R * 0.58, R * 0.64, a0, a1)} fill={ring} stroke="#c8bba6" strokeWidth={1} />
                <Path d={sector(R * 0.94, R, a0, a1)} fill={ring} stroke="#c8bba6" strokeWidth={1} />
                <SvgText x={label.x} y={label.y + 5} fill="#f6efe6" fontSize={14} fontWeight="700" textAnchor="middle">
                  {value}
                </SvgText>
              </G>
            );
          })}
          <Circle cx={CX} cy={CY} r={R * 0.1} fill="#2f8f4e" stroke="#c8bba6" />
          <Circle cx={CX} cy={CY} r={R * 0.045} fill="#c23b32" stroke="#c8bba6" />
          {shown.map((dart, index) => (
            <DartMark key={`${index}-${dart.x}`} x={dart.x} y={dart.y} />
          ))}
          {flight ? (
            <DartMark
              x={CX + (flight.x - CX) * flightT}
              y={CY + 250 + (flight.y - (CY + 250)) * flightT}
            />
          ) : null}
          {!done ? (
            <G>
              <Circle cx={aim.x} cy={aim.y} r={12} fill="none" stroke="#1a120e" strokeWidth={6} />
              <Circle cx={aim.x} cy={aim.y} r={12} fill="none" stroke="#ffe08a" strokeWidth={3} />
              <Line x1={aim.x - 20} y1={aim.y} x2={aim.x + 20} y2={aim.y} stroke="#ffe08a" strokeWidth={3} />
              <Line x1={aim.x} y1={aim.y - 20} x2={aim.x} y2={aim.y + 20} stroke="#ffe08a" strokeWidth={3} />
            </G>
          ) : null}
        </Svg>
      </View>
      <View style={styles.hud}>
        <Text style={styles.score}>Score {total}</Text>
        <Text style={styles.status}>
          {done ? "Game over" : `Dart ${darts.length + (flight ? 0 : 1)} / ${DARTS}`}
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
      <Text style={styles.hint}>Throw when the yellow aim is on the bullseye. Bullseye is 50.</Text>
    </View>
  );
}

function DartMark({ x, y }: { x: number; y: number }) {
  return (
    <G>
      <Line x1={x} y1={y} x2={x + 14} y2={y + 32} stroke="#111" strokeWidth={6} />
      <Line x1={x} y1={y} x2={x + 14} y2={y + 32} stroke="#f4f4f4" strokeWidth={3} />
      <Path d={`M ${x + 10} ${y + 22} L ${x + 26} ${y + 40} L ${x + 8} ${y + 38} Z`} fill="#e23b32" stroke="#111" strokeWidth={1.5} />
      <Circle cx={x} cy={y} r={5} fill="#f0c36a" stroke="#111" strokeWidth={1.5} />
    </G>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  stage: {
    width: "100%",
    aspectRatio: 600 / 560,
    maxHeight: 560,
    backgroundColor: "#2a1c16",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#6d432c",
    overflow: "hidden",
  },
  hud: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  score: { color: "#f6efe6", fontSize: 22, fontWeight: "700" },
  status: { color: "#f0c36a", fontSize: 16, fontWeight: "600" },
  button: {
    backgroundColor: "#3b261b",
    borderRadius: 10,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonLabel: { color: "#f6efe6", fontWeight: "700", fontSize: 18 },
  hint: { color: "#e7d7c4", fontSize: 14 },
});
