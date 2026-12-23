import { StyleSheet, View } from "react-native";
import Svg, { Circle, Ellipse, Line, Polygon, Polyline, Rect, Text as SvgText } from "react-native-svg";
import {
  ACCURACY_WINDOW,
  flightPoint,
  HOOP_Y,
  IDEAL_POWER,
  POWER_WINDOW,
  readMeter,
  SHOTS_PER_SESSION,
  type PracticeState,
  type Vec3,
} from "./freeThrow";

const VIEW_W = 960;
const VIEW_H = 540;
const CAMERA = { x: 0, y: 1.55, z: -3.4, focal: 420 };

function project(point: Vec3): { x: number; y: number; scale: number } {
  const depth = Math.max(0.35, point.z - CAMERA.z);
  const scale = CAMERA.focal / depth;
  return {
    x: VIEW_W / 2 + (point.x - CAMERA.x) * scale,
    y: 318 - (point.y - CAMERA.y) * scale,
    scale,
  };
}

function poly(points: Vec3[]): string {
  return points
    .map((point) => {
      const screen = project(point);
      return `${screen.x},${screen.y}`;
    })
    .join(" ");
}

export function Court({ practice }: { practice: PracticeState }) {
  const shot = practice.lastShot;
  const ballWorld = shot
    ? practice.phase === "flying"
      ? flightPoint(shot, practice.flightTime)
      : shot.arc[shot.arc.length - 1]
    : { x: 0.28, y: 1.28, z: 0.85 };
  const ball = project(ballWorld);
  const reading = readMeter(practice);
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);
  const hoop = project({ x: practice.hoopX, y: HOOP_Y, z: practice.hoopZ });
  const boardZ = practice.hoopZ + 0.35;
  const rimRx = Math.max(10, 0.23 * hoop.scale);
  const rimRy = Math.max(4, 0.08 * hoop.scale);
  const powerTop = 168;
  const powerHeight = 220;
  const powerY = powerTop + (1 - reading.power) * powerHeight;
  const greenTop = powerTop + (1 - (IDEAL_POWER + POWER_WINDOW)) * powerHeight;
  const greenHeight = POWER_WINDOW * 2 * powerHeight;
  const accuracyX = 300 + ((reading.accuracy + 1) / 2) * 360;
  const accuracyGreenX = 300 + ((-ACCURACY_WINDOW + 1) / 2) * 360;
  const accuracyGreenW = ACCURACY_WINDOW * 360;
  const aim = project({ x: reading.direction * 2.6, y: 0.02, z: 11.6 });
  const shooter = project({ x: 0, y: 0, z: 0.2 });

  return (
    <View style={styles.court} accessibilityLabel="3D free-throw practice court">
      <Svg width="100%" height="100%" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}>
        <Rect x="0" y="0" width={VIEW_W} height={VIEW_H} fill="#142033" />
        <Polygon points={poly([
          { x: -7.2, y: 0, z: -1.2 },
          { x: 7.2, y: 0, z: -1.2 },
          { x: 4.4, y: 0, z: 16.5 },
          { x: -4.4, y: 0, z: 16.5 },
        ])} fill="#c9844a" />
        <Polygon points={poly([
          { x: -2.45, y: 0.01, z: 7.4 },
          { x: 2.45, y: 0.01, z: 7.4 },
          { x: 2.45, y: 0.01, z: 13.4 },
          { x: -2.45, y: 0.01, z: 13.4 },
        ])} fill="#b56d38" />
        <Polyline
          points={poly([
            { x: -1.8, y: 0.02, z: 0.1 },
            { x: 1.8, y: 0.02, z: 0.1 },
          ])}
          fill="none"
          stroke="#f3e2c8"
          strokeWidth="3"
        />
        <Line
          x1={shooter.x}
          y1={shooter.y}
          x2={aim.x}
          y2={aim.y}
          stroke="rgba(255, 224, 138, 0.85)"
          strokeWidth="2"
        />
        <Rect
          x={project({ x: practice.hoopX - 0.9, y: 3.95, z: boardZ }).x}
          y={project({ x: practice.hoopX, y: 3.95, z: boardZ }).y}
          width={project({ x: practice.hoopX + 0.9, y: 2.85, z: boardZ }).x - project({ x: practice.hoopX - 0.9, y: 3.95, z: boardZ }).x}
          height={project({ x: practice.hoopX, y: 2.85, z: boardZ }).y - project({ x: practice.hoopX, y: 3.95, z: boardZ }).y}
          fill="#efe7dc"
          stroke="#c9c1b6"
        />
        <Rect
          x={hoop.x - 16}
          y={hoop.y - 22}
          width="32"
          height="22"
          fill="none"
          stroke="#d9d3cb"
          strokeWidth="2"
        />
        <Ellipse cx={hoop.x} cy={hoop.y} rx={rimRx} ry={rimRy} fill="none" stroke="#e25822" strokeWidth="4" />
        <Rect x={shooter.x - 10} y={shooter.y - 78} width="20" height="52" fill="#1f4e79" />
        <Circle cx={shooter.x} cy={shooter.y - 90} r="12" fill="#f0c7a0" />
        {shot ? (
          <Polyline
            points={shot.arc
              .map((point) => {
                const screen = project(point);
                return `${screen.x},${screen.y}`;
              })
              .join(" ")}
            fill="none"
            stroke="rgba(255, 244, 214, 0.92)"
            strokeWidth="3"
          />
        ) : null}
        <Circle cx={ball.x} cy={ball.y} r={Math.max(6, 0.12 * ball.scale)} fill="#e8772e" />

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
                  {practice.phase === "accuracy"
                    ? "Accuracy: time Shoot in the green"
                    : "Accuracy locked"}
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
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  court: {
    width: "100%",
    aspectRatio: 960 / 540,
    borderWidth: 3,
    borderColor: "#6d432c",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#142033",
  },
});
