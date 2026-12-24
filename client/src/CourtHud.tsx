import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import {
  ACCURACY_WINDOW,
  IDEAL_POWER,
  isMakeCelebration,
  POWER_WINDOW,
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

function moveMarker(name: string, x: number, y: number) {
  if (typeof document === "undefined") {
    return;
  }
  const element = document.querySelector(`[data-meter="${name}"]`);
  element?.setAttribute("transform", `translate(${x} ${y})`);
}

export function CourtHud({ practice }: { practice: PracticeState }) {
  const reading = readMeter(practice);
  const shot = practice.lastShot;
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
  const powerTop = 168;
  const powerHeight = 220;
  const powerY = powerTop + (1 - reading.power) * powerHeight;
  const greenTop = powerTop + (1 - (IDEAL_POWER + POWER_WINDOW)) * powerHeight;
  const greenHeight = POWER_WINDOW * 2 * powerHeight;
  const accuracyX = 300 + ((reading.accuracy + 1) / 2) * 360;

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const current = readMeter(practice);
      moveMarker("power", 0, powerTop + (1 - current.power) * powerHeight);
      moveMarker("accuracy", 300 + ((current.accuracy + 1) / 2) * 360, 0);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [practice, powerTop, powerHeight]);
  const accuracyGreenX = 300 + ((-ACCURACY_WINDOW + 1) / 2) * 360;
  const accuracyGreenW = ACCURACY_WINDOW * 360;

  return (
    <Svg style={styles.hud} width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} pointerEvents="none">
      {practice.phase === "ready" ? null : (
        <>
          <Rect x="862" y={powerTop - 34} width="54" height={powerHeight + 44} rx="14" fill="rgba(8, 12, 24, 0.78)" stroke="rgba(255, 207, 107, 0.55)" />
          <Rect x="874" y={powerTop} width="30" height={powerHeight} rx="6" fill="rgba(255, 255, 255, 0.1)" />
          <Rect x="874" y={powerTop} width="30" height={(1 - STRONG_POWER) * powerHeight + 6} rx="6" fill="rgba(255, 96, 72, 0.55)" />
          <Rect x="874" y={powerTop + (1 - SHORT_POWER) * powerHeight} width="30" height={SHORT_POWER * powerHeight} rx="6" fill="rgba(96, 156, 255, 0.4)" />
          <Rect x="874" y={greenTop} width="30" height={greenHeight} fill="rgba(110, 230, 130, 0.85)" />
          <G dataSet={{ meter: "power" } as never} transform={`translate(0 ${powerY})`}>
            <Rect x="860" y="-3" width="58" height="6" fill="#ffe08a" />
          </G>
          <SvgText fontFamily={FONT} fontWeight="700" x="889" y="156" fill="#f6efe6" fontSize="14" textAnchor="middle">
            {practice.phase === "power" ? "Power" : "Power locked"}
          </SvgText>
          <Rect x="24" y="102" width="500" height="28" rx="14" fill="rgba(8, 12, 24, 0.7)" />
          <SvgText x="40" y="121" fill="#e8eeff" fontSize="14" fontFamily={FONT}>
            {practice.phase === "power"
              ? "Time Shoot to lock power on the green. Left/right aim."
              : practice.phase === "accuracy"
                ? "Power is locked. Time Shoot to lock accuracy. Left/right aim."
                : "Shot released"}
          </SvgText>
          {practice.phase === "power" ? null : (
            <AccuracyBar markerX={accuracyX} greenX={accuracyGreenX} greenWidth={accuracyGreenW} live={practice.phase === "accuracy"} />
          )}
        </>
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

// The marker is moved every frame through its data attribute, between x = 300 and x = 660.
function AccuracyBar({ markerX, greenX, greenWidth, live }: { markerX: number; greenX: number; greenWidth: number; live: boolean }) {
  return (
    <>
      <Defs>
        <LinearGradient id="accuracy-track" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#d63a35" />
          <Stop offset="0.27" stopColor="#f08a2c" />
          <Stop offset="0.43" stopColor="#f6cf4a" />
          <Stop offset="0.5" stopColor="#f9e27a" />
          <Stop offset="0.57" stopColor="#f6cf4a" />
          <Stop offset="0.73" stopColor="#f08a2c" />
          <Stop offset="1" stopColor="#d63a35" />
        </LinearGradient>
        <LinearGradient id="accuracy-sweet" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#b6ffc4" />
          <Stop offset="0.5" stopColor="#46d86a" />
          <Stop offset="1" stopColor="#1d9c48" />
        </LinearGradient>
        <LinearGradient id="accuracy-gloss" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.06" />
          <Stop offset="1" stopColor="#000000" stopOpacity="0.3" />
        </LinearGradient>
      </Defs>
      <Rect x="274" y="442" width="412" height="88" rx="20" fill="rgba(8, 12, 24, 0.86)" stroke="rgba(255, 207, 107, 0.75)" strokeWidth="1.5" />
      <SvgText x="300" y="465" fill="#ffe2a8" fontSize="14" fontWeight="900" letterSpacing="2.5" fontFamily={FONT}>
        ACCURACY
      </SvgText>
      <SvgText x="660" y="465" fill={live ? "#b8c8ee" : "#8ff0a4"} fontSize="13" fontWeight="700" textAnchor="end" fontFamily={FONT}>
        {live ? "Stop it in the green" : "Locked"}
      </SvgText>
      <Rect x="294" y="478" width="372" height="34" rx="17" fill="#05070f" stroke="rgba(255, 255, 255, 0.18)" />
      <Rect x="300" y="483" width="360" height="24" rx="12" fill="url(#accuracy-track)" />
      {[0.125, 0.25, 0.375, 0.625, 0.75, 0.875].map((mark) => (
        <Rect key={mark} x={300 + mark * 360 - 0.75} y="489" width="1.5" height="12" fill="rgba(20, 8, 0, 0.45)" />
      ))}
      <Rect x={greenX} y="480" width={greenWidth} height="30" rx="7" fill="url(#accuracy-sweet)" stroke="#eafff0" strokeWidth="1.5" />
      <Rect x="479.25" y="484" width="1.5" height="22" fill="rgba(4, 50, 20, 0.75)" />
      <Rect x="300" y="483" width="360" height="24" rx="12" fill="url(#accuracy-gloss)" />
      <G dataSet={{ meter: "accuracy" } as never} transform={`translate(${markerX} 0)`}>
        <Rect x="-8" y="475" width="16" height="40" rx="8" fill="rgba(255, 255, 255, 0.22)" />
        <Rect x="-3.5" y="477" width="7" height="36" rx="3.5" fill="#ffffff" stroke="#2a1a05" strokeWidth="1.5" />
        <Path d="M-8 470 L8 470 L0 480 Z" fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
        <Path d="M-8 520 L8 520 L0 510 Z" fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
      </G>
    </>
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
