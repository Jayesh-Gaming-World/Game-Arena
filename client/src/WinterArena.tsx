import { useEffect, useState } from "react";
import { Animated, Easing, Image, StyleSheet, useWindowDimensions, View } from "react-native";
import garlandArt from "../assets/winter/garland.png";
import iciclesArt from "../assets/winter/icicles.png";
import ornamentBlue from "../assets/winter/ornament-blue.png";
import ornamentGreen from "../assets/winter/ornament-green.png";
import ornamentRed from "../assets/winter/ornament-red.png";
import snowflakeA from "../assets/winter/snowflake-a.png";
import snowflakeB from "../assets/winter/snowflake-b.png";
import woodWall from "../assets/winter/wood-wall.png";

type OrnamentTint = "red" | "blue" | "green";

type OrnamentSpot = {
  left: number;
  top: number;
  size: number;
  tint: OrnamentTint;
};

const ORNAMENT_ART = {
  red: ornamentRed,
  blue: ornamentBlue,
  green: ornamentGreen,
};

const ICE_TIP_RATIO = 449 / 620;
const GARLAND_BAND_END = 220 / 320;
const COMPACT_WIDTH = 900;

const SNOWFLAKES = [
  { left: 2, size: 36, delay: 0, duration: 7800, art: snowflakeA },
  { left: 6, size: 44, delay: 900, duration: 9200, art: snowflakeB },
  { left: 4, size: 30, delay: 1800, duration: 7000, art: snowflakeA },
  { left: 8, size: 38, delay: 2600, duration: 8600, art: snowflakeB },
  { left: 3, size: 42, delay: 3400, duration: 9800, art: snowflakeA },
  { left: 7, size: 32, delay: 4200, duration: 7400, art: snowflakeB },
  { left: 88, size: 38, delay: 400, duration: 8400, art: snowflakeB },
  { left: 91, size: 44, delay: 1300, duration: 7600, art: snowflakeA },
  { left: 86, size: 30, delay: 2100, duration: 9400, art: snowflakeB },
  { left: 93, size: 36, delay: 2900, duration: 8100, art: snowflakeA },
  { left: 84, size: 42, delay: 3700, duration: 8900, art: snowflakeA },
  { left: 90, size: 32, delay: 4500, duration: 7200, art: snowflakeB },
  { left: 12, size: 28, delay: 600, duration: 10100, art: snowflakeA },
  { left: 85, size: 28, delay: 1500, duration: 9700, art: snowflakeB },
  { left: 14, size: 24, delay: 2400, duration: 8800, art: snowflakeA },
  { left: 80, size: 24, delay: 3200, duration: 9300, art: snowflakeB },
  { left: 9, size: 34, delay: 5000, duration: 8600, art: snowflakeA },
  { left: 87, size: 34, delay: 5600, duration: 9100, art: snowflakeB },
  { left: 5, size: 26, delay: 6200, duration: 7900, art: snowflakeB },
  { left: 92, size: 26, delay: 6800, duration: 8300, art: snowflakeA },
  { left: 1, size: 22, delay: 200, duration: 9600, art: snowflakeA },
  { left: 11, size: 20, delay: 1100, duration: 8700, art: snowflakeB },
  { left: 83, size: 22, delay: 800, duration: 9900, art: snowflakeB },
  { left: 96, size: 20, delay: 1700, duration: 8500, art: snowflakeA },
  { left: 15, size: 18, delay: 3900, duration: 9400, art: snowflakeA },
  { left: 81, size: 18, delay: 4700, duration: 9000, art: snowflakeB },
];

function Snowflake({
  left,
  size,
  delay,
  duration,
  art,
}: {
  left: number;
  size: number;
  delay: number;
  duration: number;
  art: number;
}) {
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
    <Animated.Image
      pointerEvents="none"
      source={art}
      resizeMode="contain"
      style={[
        styles.snowflake,
        {
          left: `${left}%`,
          width: size,
          height: size,
          transform: [
            {
              translateY: travel.interpolate({
                inputRange: [0, 1],
                outputRange: [-40, height + 40],
              }),
            },
          ],
        },
      ]}
    />
  );
}

function ornamentSpots(width: number, garlandTop: number, compact: boolean): OrnamentSpot[] {
  if (compact) {
    return [
      { left: 8, top: garlandTop + 34, size: 58, tint: "red" },
      { left: 48, top: garlandTop + 78, size: 46, tint: "blue" },
      { left: width - 72, top: garlandTop + 34, size: 58, tint: "green" },
      { left: width - 108, top: garlandTop + 80, size: 46, tint: "red" },
    ];
  }
  return [
    { left: 10, top: garlandTop + 46, size: 86, tint: "red" },
    { left: 22, top: garlandTop + 128, size: 70, tint: "blue" },
    { left: 14, top: garlandTop + 208, size: 64, tint: "green" },
    { left: width - 100, top: garlandTop + 46, size: 86, tint: "green" },
    { left: width - 98, top: garlandTop + 130, size: 70, tint: "red" },
    { left: width - 86, top: garlandTop + 210, size: 64, tint: "blue" },
  ];
}

export function winterArenaLayout(width: number, height = 800) {
  const compact = width < COMPACT_WIDTH;
  const icicleHeight = Math.round(
    compact
      ? Math.min(Math.max(width * (620 / 2000) * 1.38, 172), 214)
      : Math.min(Math.max(width * (620 / 2000) * 1.24, 262), 312),
  );
  const garlandHeight = Math.round(
    compact
      ? Math.min(Math.max(width * (320 / 2000) * 1.2, 98), 124)
      : Math.min(Math.max(width * (320 / 2000) * 1.1, 116), 154),
  );
  const iceTip = icicleHeight * ICE_TIP_RATIO;
  const ornamentAnchor = Math.round(compact ? iceTip - garlandHeight * 0.28 : iceTip + 6);
  const garlandTop = Math.round(compact ? iceTip - garlandHeight * 0.68 : iceTip - garlandHeight * 0.42);
  const garlandBottom = Math.round(garlandTop + garlandHeight * GARLAND_BAND_END);
  const ornaments = ornamentSpots(width, ornamentAnchor, compact);
  const ornamentBottom = Math.max(...ornaments.map((spot) => spot.top + spot.size * 1.25));
  const contentTop = Math.round(
    compact ? Math.max(garlandBottom + 8, ornamentBottom + 8) : garlandBottom + 4,
  );
  const trimHeight = Math.round(Math.max(icicleHeight, garlandTop + garlandHeight, ornamentBottom) + 4);
  const sidePad = compact ? 12 : Math.max(118, Math.round(width * 0.09));
  const titleSize = compact ? 34 : 40;
  const titleGap = compact ? 6 : 8;
  const gridGap = compact ? 8 : 12;
  const feedbackHeight = compact ? 52 : 56;
  const bottomPad = 8;
  const rows = compact ? 4 : 2;
  const reserved =
    contentTop + titleSize + titleGap + feedbackHeight + bottomPad + gridGap * (rows - 1) + titleGap;
  const cardHeight = Math.max(
    compact ? 78 : 118,
    Math.floor((height - reserved) / rows),
  );

  return {
    compact,
    icicleHeight,
    garlandHeight,
    garlandTop,
    ornaments,
    contentTop,
    trimHeight,
    sidePad,
    titleSize,
    titleGap,
    gridGap,
    feedbackHeight,
    cardHeight,
  };
}

export function WinterArenaBackdrop() {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
      <Image source={woodWall} resizeMode="cover" style={styles.wood} accessibilityIgnoresInvertColors />
      <View style={styles.warmWash} />
      {SNOWFLAKES.map((flake) => (
        <Snowflake key={`${flake.left}-${flake.delay}`} {...flake} />
      ))}
    </View>
  );
}

export function WinterArenaTrim() {
  const { width, height } = useWindowDimensions();
  const layout = winterArenaLayout(width, height);

  return (
    <View
      pointerEvents="none"
      style={[
        styles.trim,
        {
          height: layout.trimHeight,
          marginBottom: layout.contentTop - layout.trimHeight,
        },
      ]}
    >
      <Image
        source={iciclesArt}
        resizeMode="stretch"
        style={[styles.icicles, { height: layout.icicleHeight }]}
        accessibilityIgnoresInvertColors
      />
      <Image
        source={garlandArt}
        resizeMode="stretch"
        style={[styles.garland, { height: layout.garlandHeight, top: layout.garlandTop }]}
        accessibilityIgnoresInvertColors
      />
      {layout.ornaments.map((spot, index) => (
        <Image
          key={`${spot.tint}-${index}`}
          source={ORNAMENT_ART[spot.tint]}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          style={[
            styles.ornament,
            {
              left: spot.left,
              top: spot.top,
              width: spot.size,
              height: spot.size * 1.25,
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  clip: {
    overflow: "hidden",
  },
  wood: {
    ...StyleSheet.absoluteFill,
    width: "100%",
    height: "100%",
  },
  warmWash: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: "30%",
    height: "36%",
    backgroundColor: "rgba(232, 132, 46, 0.12)",
  },
  trim: {
    width: "100%",
    position: "relative",
    overflow: "visible",
    zIndex: 1,
  },
  icicles: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    width: "100%",
  },
  garland: {
    position: "absolute",
    left: 0,
    right: 0,
    width: "100%",
  },
  ornament: {
    position: "absolute",
  },
  snowflake: {
    position: "absolute",
    top: 0,
  },
});
