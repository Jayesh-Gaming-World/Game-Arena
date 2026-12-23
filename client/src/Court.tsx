import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Line, Polyline, Rect } from "react-native-svg";
import {
  flightPoint,
  readMeter,
  SHOTS_PER_SESSION,
  type PracticeState,
} from "./freeThrow";

export function Court({ practice }: { practice: PracticeState }) {
  const shot = practice.lastShot;
  const ball = shot
    ? practice.phase === "flying"
      ? flightPoint(shot, practice.flightTime)
      : shot.arc[shot.arc.length - 1]
    : { x: 250, y: 300 };
  const reading = readMeter(practice.meterTime);
  const markerX = 300 + ((reading.direction + 1) / 2) * 360;
  const markerY = 455 + (1 - reading.power) * 58;
  const shotNumber = Math.min(practice.shotIndex + 1, SHOTS_PER_SESSION);

  return (
    <View style={styles.wrap}>
    <View style={styles.court} accessibilityLabel="Free-throw practice court">
      <Svg width="100%" height="100%" viewBox="0 0 960 540">
        <Rect x="0" y="0" width="960" height="540" fill="#d0894d" />
        {Array.from({ length: 20 }, (_, index) => (
          <Rect key={index} x={index * 48} y="0" width="24" height="540" fill="#c4783d" />
        ))}
        <Line x1="180" y1="470" x2="420" y2="470" stroke="#f3e2c8" strokeWidth="4" />
        <Rect x="700" y="430" width="180" height="8" fill="none" stroke="#f3e2c8" strokeWidth="4" />
        <Rect x="812" y="120" width="10" height="110" fill="#f4efe8" />
        <Rect x="778" y="132" width="44" height="58" fill="#d9d3cb" />
        <Line x1="742" y1="198" x2="798" y2="198" stroke="#e25822" strokeWidth="5" />
        <Rect x="228" y="332" width="34" height="70" fill="#1f4e79" />
        <Circle cx="245" cy="318" r="16" fill="#f0c7a0" />
        {shot ? (
          <Polyline
            points={shot.arc.map((point) => `${point.x},${point.y}`).join(" ")}
            fill="none"
            stroke="rgba(255, 244, 214, 0.9)"
            strokeWidth="3"
          />
        ) : null}
        <Circle cx={ball.x} cy={ball.y} r="11" fill="#e8772e" />
        {practice.phase === "aiming" ? (
          <>
            <Rect x="300" y="455" width="360" height="58" fill="rgba(27, 18, 12, 0.78)" stroke="#f6efe6" />
            <Rect x="436.8" y="471.2" width="86.4" height="25.5" fill="rgba(125, 206, 130, 0.35)" />
            <Circle cx={markerX} cy={markerY} r="8" fill="#ffe08a" />
          </>
        ) : null}
      </Svg>

      <View style={styles.hud}>
        <Text style={styles.hudMakes}>{`Makes ${practice.makes}`}</Text>
        <Text style={styles.hudShot}>{`Free throw ${shotNumber} / ${SHOTS_PER_SESSION}`}</Text>
      </View>

    </View>

      <View style={styles.statusSlot}>
        {practice.phase === "aiming" ? (
          <Text style={styles.meterCaption}>Shot meter: left/right is direction, up/down is power</Text>
        ) : null}
        {practice.phase === "result" && shot ? (
          <Text style={[styles.result, shot.made ? styles.make : styles.miss]}>
            {shot.made ? "MAKE" : "MISS"}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8 },
  statusSlot: { minHeight: 52, justifyContent: "center" },
  court: {
    width: "100%",
    aspectRatio: 960 / 540,
    borderWidth: 3,
    borderColor: "#6d432c",
    borderRadius: 16,
    overflow: "hidden",
    backgroundColor: "#c9844a",
  },
  hud: {
    position: "absolute",
    top: 12,
    left: 12,
    backgroundColor: "rgba(27, 18, 12, 0.72)",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  hudMakes: { color: "#f6efe6", fontSize: 18, fontWeight: "700" },
  hudShot: { color: "#f6efe6", fontSize: 14, marginTop: 2 },
  meterCaption: {
    color: "#f6efe6",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  result: {
    alignSelf: "center",
    fontSize: 36,
    fontWeight: "700",
  },
  make: { color: "#d9ffd4" },
  miss: { color: "#ffd0c4" },
});
