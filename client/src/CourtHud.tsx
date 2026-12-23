import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Svg, { Rect, Text as SvgText } from "react-native-svg";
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
  const accuracyGreenX = 300 + ((-ACCURACY_WINDOW + 1) / 2) * 360;
  const accuracyGreenW = ACCURACY_WINDOW * 360;

  return (
    <Svg style={styles.hud} width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} pointerEvents="none">
      {practice.phase === "ready" ? null : (
        <>
          <Rect x="868" y={powerTop} width="42" height={powerHeight} fill="rgba(27, 18, 12, 0.82)" stroke="#f6efe6" />
          <Rect x="874" y={greenTop} width="30" height={greenHeight} fill="rgba(125, 206, 130, 0.45)" />
          <Rect x="860" y={powerY - 3} width="58" height="6" fill="#ffe08a" />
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
              <Rect x={accuracyX - 3} y="482" width="6" height="36" fill="#ffe08a" />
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
      {Array.from({ length: 48 }, (_, index) => {
        const fall = ((now * (0.38 + (index % 7) * 0.05) + index * 0.17) % 1.15);
        const x = 18 + ((index * 73) % 924);
        const y = -20 + fall * 580;
        const tilt = ((index * 29 + now * 80) % 50) - 25;
        return (
          <Rect
            key={`screen-confetti-${index}`}
            x={x}
            y={y}
            width={index % 3 === 0 ? 14 : 10}
            height={index % 2 === 0 ? 8 : 12}
            fill={SCREEN_CONFETTI_COLORS[index % SCREEN_CONFETTI_COLORS.length]}
            transform={`rotate(${tilt} ${x + 5} ${y + 5})`}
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
