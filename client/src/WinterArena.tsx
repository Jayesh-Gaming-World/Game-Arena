import { useEffect, useMemo, useState } from "react";
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Ellipse, Line, Path, Rect } from "react-native-svg";

const PLANK_COLORS = ["#6b3d22", "#5c331c", "#744426", "#63381f", "#7a4a2a", "#583018"];

type OrnamentColor = "#e23b3b" | "#2f6dff" | "#2fbf5a";

type OrnamentSpot = {
  left: number;
  top: number;
  size: number;
  color: OrnamentColor;
};

const SNOWFLAKES = [
  { left: 2, size: 26, delay: 0, duration: 7800 },
  { left: 6, size: 32, delay: 900, duration: 9200 },
  { left: 4, size: 22, delay: 1800, duration: 7000 },
  { left: 8, size: 28, delay: 2600, duration: 8600 },
  { left: 3, size: 30, delay: 3400, duration: 9800 },
  { left: 7, size: 24, delay: 4200, duration: 7400 },
  { left: 91, size: 28, delay: 400, duration: 8400 },
  { left: 95, size: 32, delay: 1300, duration: 7600 },
  { left: 93, size: 22, delay: 2100, duration: 9400 },
  { left: 97, size: 26, delay: 2900, duration: 8100 },
  { left: 90, size: 30, delay: 3700, duration: 8900 },
  { left: 96, size: 24, delay: 4500, duration: 7200 },
  { left: 16, size: 20, delay: 600, duration: 10100 },
  { left: 84, size: 20, delay: 1500, duration: 9700 },
  { left: 22, size: 18, delay: 2400, duration: 8800 },
  { left: 78, size: 18, delay: 3200, duration: 9300 },
];

function WoodWalls() {
  const planks = useMemo(() => Array.from({ length: 18 }, (_, index) => index), []);
  return (
    <View style={styles.wood}>
      {planks.map((index) => (
        <View
          key={index}
          style={[
            styles.plank,
            {
              backgroundColor: PLANK_COLORS[index % PLANK_COLORS.length],
              borderRightColor: index % 2 === 0 ? "#3d2214" : "#4a2a18",
            },
          ]}
        />
      ))}
      <View style={styles.warmGlow} />
      <View style={styles.roof} />
    </View>
  );
}

function Icicles({ width }: { width: number }) {
  const icicles = useMemo(() => {
    const count = Math.max(10, Math.round(width / 42));
    return Array.from({ length: count }, (_, index) => {
      const x = 10 + (index * (width - 20)) / Math.max(count - 1, 1);
      const length = 28 + ((index * 17) % 36);
      return { x, length, key: index };
    });
  }, [width]);

  return (
    <Svg width={width} height={86} style={styles.icicleLayer} pointerEvents="none">
      {icicles.map((icicle) => (
        <Path
          key={icicle.key}
          d={`M ${icicle.x - 7} 10 L ${icicle.x} ${10 + icicle.length} L ${icicle.x + 7} 10 Z`}
          fill="#e8f4ff"
          stroke="#ffffff"
          strokeWidth={1.2}
        />
      ))}
    </Svg>
  );
}

function Garland({ width }: { width: number }) {
  const lights = useMemo(() => {
    const count = Math.max(12, Math.round(width / 36));
    return Array.from({ length: count }, (_, index) => ({
      x: 16 + (index * (width - 32)) / Math.max(count - 1, 1),
      y: 18 + Math.sin(index * 0.9) * 6,
      key: index,
    }));
  }, [width]);

  return (
    <View pointerEvents="none" style={styles.garlandLayer}>
      <View style={styles.garlandBand} />
      {lights.map((light) => (
        <View
          key={light.key}
          style={[
            styles.garlandLight,
            { left: Math.max(8, light.x - 5), top: 8 + (light.key % 2) * 6 },
          ]}
        />
      ))}
    </View>
  );
}

function HollowOrnament({ size, color }: { size: number; color: OrnamentColor }) {
  const radius = size / 2 - 4;
  return (
    <View style={{ width: size, height: size + 10, alignItems: "center" }}>
      <View style={[styles.ornamentString, { height: 12 }]} />
      <Svg width={size} height={size}>
        <Circle cx={size / 2} cy={size / 2 + 1} r={radius} fill={color} fillOpacity={0.28} stroke={color} strokeWidth={4} />
        <Circle cx={size / 2} cy={size / 2 + 1} r={radius - 6} fill={color} fillOpacity={0.14} />
        <Circle cx={size / 2} cy={size / 2 + 3} r={7} fill="#fff4c4" />
        <Circle cx={size / 2} cy={size / 2 + 3} r={12} fill="#ffe08a" fillOpacity={0.4} />
        <Ellipse cx={size / 2 - radius * 0.35} cy={size / 2 - radius * 0.28} rx={5} ry={9} fill="#ffffff" fillOpacity={0.55} />
        <Rect x={size / 2 - 5} y={3} width={10} height={6} rx={1.5} fill="#d8c07a" />
        <Line x1={size / 2} y1={0} x2={size / 2} y2={4} stroke="#d8c07a" strokeWidth={1.5} />
      </Svg>
    </View>
  );
}

function Snowflake({ left, size, delay, duration }: { left: number; size: number; delay: number; duration: number }) {
  const [travel] = useState(() => new Animated.Value(0));
  const { height } = useWindowDimensions();

  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(travel, {
        toValue: 1,
        duration,
        delay,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [delay, duration, travel]);

  return (
    <Animated.Text
      pointerEvents="none"
      style={[
        styles.snowflake,
        {
          left: `${left}%`,
          fontSize: size,
          transform: [
            {
              translateY: travel.interpolate({
                inputRange: [0, 1],
                outputRange: [-30, height + 30],
              }),
            },
          ],
        },
      ]}
    >
      ❄
    </Animated.Text>
  );
}

function ornamentSpots(width: number): OrnamentSpot[] {
  if (width < 760) {
    return [
      { left: 6, top: 52, size: 42, color: "#e23b3b" },
      { left: 48, top: 64, size: 38, color: "#2f6dff" },
      { left: width - 86, top: 52, size: 42, color: "#2fbf5a" },
      { left: width - 44, top: 66, size: 38, color: "#e23b3b" },
    ];
  }
  return [
    { left: 14, top: 56, size: 58, color: "#e23b3b" },
    { left: 74, top: 82, size: 50, color: "#2f6dff" },
    { left: 26, top: 136, size: 48, color: "#2fbf5a" },
    { left: width - 72, top: 56, size: 58, color: "#2fbf5a" },
    { left: width - 128, top: 84, size: 50, color: "#e23b3b" },
    { left: width - 66, top: 138, size: 48, color: "#2f6dff" },
    { left: Math.max(160, width * 0.27), top: 60, size: 46, color: "#2f6dff" },
    { left: Math.min(width - 210, width * 0.67), top: 60, size: 46, color: "#e23b3b" },
  ];
}

export function WinterArenaBackdrop() {
  const { width } = useWindowDimensions();
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <WoodWalls />
      <Icicles width={width} />
      <Garland width={width} />
      {ornamentSpots(width).map((spot, index) => (
        <View key={`${spot.color}-${index}`} style={[styles.ornament, { left: spot.left, top: spot.top }]}>
          <HollowOrnament size={spot.size} color={spot.color} />
        </View>
      ))}
      <View style={styles.window}>
        <View style={styles.windowPaneRow}>
          <View style={styles.windowPane} />
          <View style={styles.windowPane} />
        </View>
        <View style={styles.windowPaneRow}>
          <View style={styles.windowPane} />
          <View style={styles.windowPane} />
        </View>
      </View>
      {SNOWFLAKES.map((flake) => (
        <Snowflake key={`${flake.left}-${flake.delay}`} {...flake} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wood: {
    ...StyleSheet.absoluteFill,
    flexDirection: "row",
    backgroundColor: "#5c331c",
  },
  plank: {
    flex: 1,
    borderRightWidth: 2,
  },
  warmGlow: {
    position: "absolute",
    right: 0,
    top: 0,
    bottom: 0,
    width: "28%",
    backgroundColor: "rgba(232, 140, 54, 0.16)",
  },
  roof: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 14,
    backgroundColor: "#3a2214",
    borderBottomColor: "#2a160c",
    borderBottomWidth: 2,
  },
  icicleLayer: {
    position: "absolute",
    top: 8,
    left: 0,
  },
  garlandLayer: {
    position: "absolute",
    top: 18,
    left: 0,
    right: 0,
    height: 28,
  },
  garlandBand: {
    position: "absolute",
    top: 6,
    left: 0,
    right: 0,
    height: 16,
    borderRadius: 10,
    backgroundColor: "#1f7a38",
    borderTopColor: "#2f9a4c",
    borderTopWidth: 4,
  },
  garlandLight: {
    position: "absolute",
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#ffe08a",
  },
  ornament: {
    position: "absolute",
  },
  ornamentString: {
    width: 1.5,
    backgroundColor: "#d8c07a",
  },
  window: {
    position: "absolute",
    top: 78,
    alignSelf: "center",
    width: 168,
    height: 92,
    borderWidth: 8,
    borderColor: "#4a2c18",
    backgroundColor: "#152238",
    overflow: "hidden",
  },
  windowPaneRow: {
    flex: 1,
    flexDirection: "row",
  },
  windowPane: {
    flex: 1,
    borderColor: "#4a2c18",
    borderWidth: 2,
    backgroundColor: "#1b2d4a",
  },
  snowflake: {
    position: "absolute",
    top: 0,
    color: "#ffffff",
    textShadowColor: "rgba(255,255,255,0.95)",
    textShadowRadius: 6,
  },
});
