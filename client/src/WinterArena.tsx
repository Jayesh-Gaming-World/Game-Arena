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

function ornamentSpots(width: number): OrnamentSpot[] {
  if (width < 760) {
    return [
      { left: 12, top: 108, size: 64, tint: "red" },
      { left: 62, top: 148, size: 52, tint: "blue" },
      { left: width - 80, top: 108, size: 64, tint: "green" },
      { left: width - 126, top: 150, size: 52, tint: "red" },
    ];
  }
  return [
    { left: 18, top: 138, size: 98, tint: "red" },
    { left: 90, top: 196, size: 80, tint: "blue" },
    { left: 24, top: 268, size: 72, tint: "green" },
    { left: width - 122, top: 138, size: 98, tint: "green" },
    { left: width - 186, top: 198, size: 80, tint: "red" },
    { left: width - 112, top: 270, size: 72, tint: "blue" },
  ];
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
  const { width } = useWindowDimensions();
  const icicleHeight = Math.round(Math.min(Math.max(width * (620 / 2000), 128), 220));
  const garlandHeight = Math.round(Math.min(Math.max(width * (320 / 2000), 84), 136));
  const trimHeight = icicleHeight + garlandHeight + 72;

  return (
    <View pointerEvents="none" style={[styles.trim, { height: trimHeight }]}>
      <Image
        source={iciclesArt}
        resizeMode="stretch"
        style={[styles.icicles, { height: icicleHeight }]}
        accessibilityIgnoresInvertColors
      />
      <Image
        source={garlandArt}
        resizeMode="stretch"
        style={[styles.garland, { height: garlandHeight, top: icicleHeight - 22 }]}
        accessibilityIgnoresInvertColors
      />
      {ornamentSpots(width).map((spot, index) => (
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
