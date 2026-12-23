import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Svg, { G, Rect, Text as SvgText } from "react-native-svg";
import {
  ACCURACY_WINDOW,
  IDEAL_POWER,
  isMakeCelebration,
  POWER_WINDOW,
  readMeter,
  SHOTS_PER_SESSION,
  type PracticeState,
} from "./freeThrow";

const SCREEN_CONFETTI_COLORS = ["#ff4d6d", "#ffd166", "#4cc9f0", "#80ed99", "#f72585", "#ffffff", "#ff9f1c", "#b5179e"];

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
          <Rect x="868" y={powerTop} width="42" height={powerHeight} fill="rgba(27, 18, 12, 0.82)" stroke="#f6efe6" />
          <Rect x="874" y={greenTop} width="30" height={greenHeight} fill="rgba(125, 206, 130, 0.45)" />
          <G dataSet={{ meter: "power" } as never} transform={`translate(0 ${powerY})`}>
            <Rect x="860" y="-3" width="58" height="6" fill="#ffe08a" />
          </G>
          <SvgText x="889" y="156" fill="#f6efe6" fontSize="14" textAnchor="middle">
            {practice.phase === "power" ? "Power" : "Power locked"}
          </SvgText>
          <SvgText x="24" y="108" fill="#f6efe6" fontSize="14">
            {practice.phase === "power"
              ? "Time Shoot to lock power on the green. Left/right aim."
              : practice.phase === "accuracy"
                ? "Power is locked. Time Shoot to lock accuracy. Left/right aim."
                : "Shot released"}
          </SvgText>
          {practice.phase === "power" ? null : (
            <>
              <Rect x="300" y="486" width="360" height="28" fill="rgba(27, 18, 12, 0.82)" stroke="#f6efe6" />
              <Rect x={accuracyGreenX} y="490" width={accuracyGreenW} height="20" fill="rgba(125, 206, 130, 0.45)" />
              <G dataSet={{ meter: "accuracy" } as never} transform={`translate(${accuracyX} 0)`}>
                <Rect x="-3" y="482" width="6" height="36" fill="#ffe08a" />
              </G>
              <SvgText x="300" y="478" fill="#f6efe6" fontSize="14">
                {practice.phase === "accuracy" ? "Accuracy: time Shoot in the green" : "Accuracy locked"}
              </SvgText>
            </>
          )}
        </>
      )}
      <Rect x="24" y="18" width="280" height="70" fill="rgba(27, 18, 12, 0.72)" />
      <SvgText x="40" y="48" fill="#f6efe6" fontSize="22" fontWeight="700">
        {`Makes ${practice.makes}`}
      </SvgText>
      <SvgText x="40" y="72" fill="#f6efe6" fontSize="16">
        {`Free throw ${shotNumber} / ${SHOTS_PER_SESSION}`}
      </SvgText>
      {practice.phase === "result" && shot ? (
        <SvgText
          x="480"
          y="120"
          fill={shot.made ? "#d9ffd4" : "#ffd0c4"}
          fontSize="48"
          fontWeight="700"
          textAnchor="middle"
        >
          {shot.made ? "MAKE" : "MISS"}
        </SvgText>
      ) : null}
      {isMakeCelebration(practice) ? <ScreenConfetti /> : null}
    </Svg>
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
