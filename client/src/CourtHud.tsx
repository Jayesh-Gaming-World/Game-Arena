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
  const powerY = POWER_TOP + (1 - reading.power) * POWER_HEIGHT;
  const accuracyX = 300 + ((reading.accuracy + 1) / 2) * 360;

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const current = readMeter(practice);
      moveMarker("power", 0, POWER_TOP + (1 - current.power) * POWER_HEIGHT);
      moveMarker("accuracy", 300 + ((current.accuracy + 1) / 2) * 360, 0);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [practice]);
  const accuracyGreenX = 300 + ((-ACCURACY_WINDOW + 1) / 2) * 360;
  const accuracyGreenW = ACCURACY_WINDOW * 360;

  return (
    <Svg style={styles.hud} width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} pointerEvents="none">
      {practice.phase === "ready" ? null : (
        <>
          <PowerBar markerY={powerY} live={practice.phase === "power"} />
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

// Vertical twin of the accuracy bar: same panel, recessed groove, warm track, green sweet spot,
// glass gloss and gold-tipped needle, turned upright on the right side of the court.
// The marker is moved every frame through its data attribute.
const POWER_TOP = 196;
const POWER_HEIGHT = 206;
const POWER_CX = 890;

function powerAt(power: number) {
  return POWER_TOP + (1 - power) * POWER_HEIGHT;
}

function PowerBar({ markerY, live }: { markerY: number; live: boolean }) {
  const top = POWER_TOP;
  const strongY = powerAt(STRONG_POWER);
  const shortY = powerAt(SHORT_POWER);
  const idealY = powerAt(IDEAL_POWER);
  const ticks = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]
    .map((mark) => top + mark * POWER_HEIGHT)
    .filter((y) => y < strongY - 4 || y > shortY + 4);
  return (
    <>
      <Defs>
        <LinearGradient id="power-track" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#c9302e" />
          <Stop offset="0.1" stopColor="#e0602f" />
          <Stop offset="0.2" stopColor="#f3b23c" />
          <Stop offset="0.3" stopColor="#f9e27a" />
          <Stop offset="0.42" stopColor="#f6cf4a" />
          <Stop offset="0.58" stopColor="#f08a2c" />
          <Stop offset="0.8" stopColor="#d63a35" />
          <Stop offset="1" stopColor="#c9302e" />
        </LinearGradient>
        <LinearGradient id="power-sweet" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#b6ffc4" />
          <Stop offset="0.5" stopColor="#46d86a" />
          <Stop offset="1" stopColor="#1d9c48" />
        </LinearGradient>
        <LinearGradient id="power-gloss" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0.45" />
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.06" />
          <Stop offset="1" stopColor="#000000" stopOpacity="0.3" />
        </LinearGradient>
      </Defs>
      <Rect x="838" y="138" width="104" height="296" rx="20" fill="rgba(8, 12, 24, 0.86)" stroke="rgba(255, 207, 107, 0.75)" strokeWidth="1.5" />
      <SvgText x={POWER_CX} y="160" fill="#ffe2a8" fontSize="14" fontWeight="900" letterSpacing="2.5" textAnchor="middle" fontFamily={FONT}>
        POWER
      </SvgText>
      <SvgText x={POWER_CX} y="177" fill={live ? "#b8c8ee" : "#8ff0a4"} fontSize="11.5" fontWeight="700" textAnchor="middle" fontFamily={FONT}>
        {live ? "Lock in the green" : "Locked"}
      </SvgText>
      <Rect x="871" y={top - 6} width="38" height={POWER_HEIGHT + 12} rx="19" fill="#05070f" stroke="rgba(255, 255, 255, 0.18)" />
      <Rect x="877" y={top} width="26" height={POWER_HEIGHT} rx="13" fill="url(#power-track)" />
      {ticks.map((y) => (
        <Rect key={y} x="884" y={y - 0.75} width="12" height="1.5" fill="rgba(20, 8, 0, 0.45)" />
      ))}
      <Rect x="874" y={strongY} width="32" height={shortY - strongY} rx="7" fill="url(#power-sweet)" stroke="#eafff0" strokeWidth="1.5" />
      <Rect x="878" y={idealY - 0.75} width="24" height="1.5" fill="rgba(4, 50, 20, 0.75)" />
      <Rect x="877" y={top} width="26" height={POWER_HEIGHT} rx="13" fill="url(#power-gloss)" />
      <G dataSet={{ meter: "power" } as never} transform={`translate(0 ${markerY})`}>
        <Rect x={POWER_CX - 22} y="-8" width="44" height="16" rx="8" fill="rgba(255, 255, 255, 0.22)" />
        <Rect x={POWER_CX - 20} y="-3.5" width="40" height="7" rx="3.5" fill="#ffffff" stroke="#2a1a05" strokeWidth="1.5" />
        <Path d={`M${POWER_CX - 31} -8 L${POWER_CX - 31} 8 L${POWER_CX - 21} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
        <Path d={`M${POWER_CX + 31} -8 L${POWER_CX + 31} 8 L${POWER_CX + 21} 0 Z`} fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2" />
      </G>
    </>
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
