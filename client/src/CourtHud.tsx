import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import {
  ACCURACY_WINDOW,
  IDEAL_POWER,
  isMakeCelebration,
  readMeter,
  SHORT_POWER,
  SHOTS_PER_SESSION,
  STRONG_POWER,
  type PracticeState,
} from "./freeThrow";

const SCREEN_CONFETTI_COLORS = ["#ff4d6d", "#ffd166", "#4cc9f0", "#80ed99", "#f72585", "#ffffff", "#ff9f1c", "#b5179e"];

const FONT = "system-ui, -apple-system, Segoe UI, sans-serif";
const SHOT_LABELS = { make: "MAKE!", short: "TOO SHORT", strong: "TOO STRONG", rim: "RIM OUT", miss: "MISS" };
const VIEW_W = 960;
const VIEW_H = 540;

function moveMarker(name: "power" | "accuracy", y: number) {
  if (typeof document === "undefined") {
    return;
  }
  const element = document.querySelector(`#hoops-${name}-marker`);
  element?.setAttribute("transform", `translate(0 ${y})`);
}

export function CourtHud({ practice }: { practice: PracticeState }) {
  const waitingToStart = practice.phase === "ready";

  useEffect(() => {
    if (waitingToStart) return;
    let frame = 0;
    const tick = () => {
      const current = readMeter(practice);
      moveMarker("power", meterAt(current.power));
      moveMarker("accuracy", accuracyAt(current.accuracy));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [practice, waitingToStart]);

  if (waitingToStart) return null;

  const reading = readMeter(practice);
  const shot = practice.lastShot;
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
  const powerY = meterAt(reading.power);
  const accuracyY = accuracyAt(reading.accuracy);

  return (
    <Svg style={styles.hud} width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} pointerEvents="none">
      <SideMeter name="power" markerY={powerY} live={practice.phase === "power"} />
      <Rect x="24" y="102" width="500" height="28" rx="14" fill="rgba(8, 12, 24, 0.7)" />
      <SvgText x="40" y="121" fill="#e8eeff" fontSize="14" fontFamily={FONT}>
        {practice.phase === "power"
          ? "Lock power in the green on the right. Left/right aim."
          : practice.phase === "accuracy"
            ? "Shoot in the green on the left. Left/right aim."
            : "Shot released"}
      </SvgText>
      {practice.phase === "power" ? null : (
        <SideMeter name="accuracy" markerY={accuracyY} live={practice.phase === "accuracy"} />
      )}
      <Rect x="24" y="18" width="236" height="76" rx="14" fill="rgba(8, 12, 24, 0.82)" stroke="rgba(255, 207, 107, 0.55)" />
      <Rect x="24" y="34" width="6" height="44" fill="#e8772e" />
      <SvgText x="46" y="52" fill="#ffffff" fontSize="27" fontWeight="900" fontFamily={FONT}>
        {`Makes ${practice.makes}`}
      </SvgText>
      <SvgText x="46" y="78" fill="#9fb4d8" fontSize="15" fontWeight="700" fontFamily={FONT}>
        {`Free throw ${shotNumber} / ${SHOTS_PER_SESSION}`}
      </SvgText>
      {practice.phase === "result" && shot ? (
        <>
          <Rect x="320" y="40" width="320" height="74" rx="18" fill="rgba(8, 12, 24, 0.82)" stroke={shot.made ? "#6ee682" : "#ff8a6a"} strokeWidth="3" />
          <SvgText x="480" y="91" fill={shot.made ? "#d9ffd4" : "#ffd0c4"} fontSize="40" fontWeight="900" fontFamily={FONT} textAnchor="middle">
            {SHOT_LABELS[shot.kind]}
          </SvgText>
        </>
      ) : null}
      {isMakeCelebration(practice) ? <ScreenConfetti /> : null}
    </Svg>
  );
}

const METER_TOP = 196;
const METER_HEIGHT = 206;
const METER_CX = 890;

function meterAt(power: number) {
  return METER_TOP + (1 - power) * METER_HEIGHT;
}

function accuracyAt(value: number) {
  return meterAt((value + 1) / 2);
}

function SideMeter({ name, markerY, live }: { name: "accuracy" | "power"; markerY: number; live: boolean }) {
  const accuracy = name === "accuracy";
  const top = METER_TOP;
  const greenTop = accuracy ? accuracyAt(ACCURACY_WINDOW) : meterAt(STRONG_POWER);
  const greenBottom = accuracy ? accuracyAt(-ACCURACY_WINDOW) : meterAt(SHORT_POWER);
  const center = accuracy ? accuracyAt(0) : meterAt(IDEAL_POWER);
  const ticks = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]
    .map((mark) => top + mark * METER_HEIGHT)
    .filter((y) => y < greenTop - 4 || y > greenBottom + 4);
  return (
    <G transform={accuracy ? "translate(-820 0)" : undefined}>
      <Defs>
        <LinearGradient id={name + "-track"} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#c9302e" />
          <Stop offset={accuracy ? "0.27" : "0.1"} stopColor="#f08a2c" />
          <Stop offset={accuracy ? "0.5" : "0.3"} stopColor="#f9e27a" />
          <Stop offset={accuracy ? "0.73" : "0.58"} stopColor="#f08a2c" />
          <Stop offset="1" stopColor="#c9302e" />
        </LinearGradient>
        <LinearGradient id={name + "-sweet"} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#b6ffc4" />
          <Stop offset="0.5" stopColor="#46d86a" />
          <Stop offset="1" stopColor="#1d9c48" />
        </LinearGradient>
        <LinearGradient id={name + "-gloss"} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.06" />
          <Stop offset="1" stopColor="#000000" stopOpacity="0.3" />
        </LinearGradient>
      </Defs>
      <Rect x="838" y="138" width="104" height="296" rx="20" fill="rgba(8, 12, 24, 0.86)" stroke="rgba(255, 207, 107, 0.75)" strokeWidth="1.5" />
      <SvgText x={METER_CX} y="160" fill="#ffe2a8" fontSize="14" fontWeight="900" letterSpacing={accuracy ? 1 : 2.5} textAnchor="middle" fontFamily={FONT}>
        {name.toUpperCase()}
      </SvgText>
      <SvgText x={METER_CX} y="177" fill={live ? "#b8c8ee" : "#8ff0a4"} fontSize="11.5" fontWeight="700" textAnchor="middle" fontFamily={FONT}>
        {live ? "Lock in the green" : "Locked"}
      </SvgText>
      <Rect x="871" y={top - 6} width="38" height={METER_HEIGHT + 12} rx="19" fill="#05070f" stroke="rgba(255, 255, 255, 0.18)" />
      <Rect x="877" y={top} width="26" height={METER_HEIGHT} rx="13" fill={`url(#${name}-track)`} />
      {ticks.map((y) => (
        <Rect key={y} x="884" y={y - 0.75} width="12" height="1.5" fill="rgba(20, 8, 0, 0.45)" />
      ))}
      <Rect x="874" y={greenTop} width="32" height={greenBottom - greenTop} rx="7" fill={`url(#${name}-sweet)`} stroke="#eafff0" strokeWidth="1.5" />
      <Rect x="878" y={center - 0.75} width="24" height="1.5" fill="rgba(4, 50, 20, 0.75)" />
      <Rect x="877" y={top} width="26" height={METER_HEIGHT} rx="13" fill={`url(#${name}-gloss)`} />
      <G id={`hoops-${name}-marker`} transform={`translate(0 ${markerY})`}>
        <Rect x={METER_CX - 22} y="-8" width="44" height="16" rx="8" fill="rgba(255, 255, 255, 0.22)" />
        <Rect x={METER_CX - 20} y="-3.5" width="40" height="7" rx="3.5" fill="#ffffff" stroke="#2a1a05" strokeWidth="1.5" />
        <Path d={`M${METER_CX - 31} -8 L${METER_CX - 31} 8 L${METER_CX - 21} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
        <Path d={`M${METER_CX + 31} -8 L${METER_CX + 31} 8 L${METER_CX + 21} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
      </G>
    </G>
  );
}

function ScreenConfetti() {
  const [now, setNow] = useState(0);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      setNow(Date.now() / 1000);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <>
      {Array.from({ length: 110 }, (_, index) => {
        const speed = 0.32 + (index % 9) * 0.045;
        const fall = (now * speed + index * 0.137) % 1.2;
        const sway = Math.sin(now * (2.2 + (index % 5) * 0.4) + index) * (10 + (index % 4) * 4);
        const x = 8 + ((index * 97) % 944) + sway;
        const y = -24 + fall * 620;
        const tilt = (index * 29 + now * (90 + (index % 6) * 25)) % 360;
        const ribbon = index % 5 === 0;
        const width = ribbon ? 5 : index % 3 === 0 ? 12 : 8;
        const height = ribbon ? 16 : index % 2 === 0 ? 7 : 11;
        return (
          <Rect
            key={`screen-confetti-${index}`}
            x={x}
            y={y}
            width={width}
            height={height}
            rx={index % 4 === 0 ? 3 : 1}
            fill={SCREEN_CONFETTI_COLORS[index % SCREEN_CONFETTI_COLORS.length]}
            opacity={0.92}
            transform={`rotate(${tilt} ${x + width / 2} ${y + height / 2})`}
          />
        );
      })}
    </>
  );
}

const styles = StyleSheet.create({
  hud: {
    ...StyleSheet.absoluteFill,
    zIndex: 1,
  },
});
