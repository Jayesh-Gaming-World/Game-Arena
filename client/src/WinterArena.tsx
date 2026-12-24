import { useEffect, useState } from "react";
import { Animated, Easing, Image, StyleSheet, useWindowDimensions, View } from "react-native";
import snowBeamArt from "../assets/winter/snow-beam.png";
import ornamentBlue from "../assets/winter/orb-blue.png";
import ornamentGreen from "../assets/winter/orb-green.png";
import ornamentRed from "../assets/winter/orb-red.png";
import snowflakeA from "../assets/winter/snowflake-a.png";
import snowflakeB from "../assets/winter/snowflake-b.png";
import nightBackdrop from "../assets/winter/night-backdrop.jpg";
import snowCapA from "../assets/winter/snow-cap-a.png";
import snowCapB from "../assets/winter/snow-cap-b.png";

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

const COMPACT_WIDTH = 900;
const BEAM_RATIO = 2880 / 625;
// Share of the beam art's height that its lowest hanging decoration reaches.
const BEAM_DROP = 0.54;
export const TITLE_RATIO = 1600 / 257;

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

function ornamentSpots(width: number, beamBottom: number, compact: boolean): OrnamentSpot[] {
  if (compact) return [];
  return [
    { left: 34, top: beamBottom + 6, size: 78, tint: "red" },
    { left: 92, top: beamBottom + 96, size: 54, tint: "blue" },
    { left: width - 112, top: beamBottom + 20, size: 78, tint: "green" },
    { left: width - 146, top: beamBottom + 118, size: 54, tint: "red" },
  ];
}

export function winterArenaLayout(width: number, height = 800) {
  const compact = width < COMPACT_WIDTH;
  const beamHeight = Math.round(
    compact ? Math.min(Math.max(width / 3, 128), 180) : Math.min(Math.max(width / BEAM_RATIO, 230), 300),
  );
  const beamBottom = Math.round(beamHeight * BEAM_DROP);
  const contentTop = beamBottom + (compact ? 30 : 4);
  const ornaments = ornamentSpots(width, beamBottom, compact);
  const trimHeight = Math.max(beamHeight, contentTop, ...ornaments.map((spot) => spot.top + spot.size * 1.25));
  const sidePad = compact ? 12 : Math.max(150, Math.round(width * 0.125));
  const titleSize = compact ? Math.min(52, Math.floor((width - 32) / TITLE_RATIO)) : height < 760 ? 68 : 88;
  const titleGap = compact ? 6 : 8;
  const gridGap = compact ? 8 : 12;
  const feedbackHeight = compact ? 52 : 56;
  const bottomPad = 8;
  const rows = compact ? 4 : 2;
  // Room for the "Welcome back" line that signed in players see.
  const welcomeLine = compact ? 0 : 34;
  const reserved =
    contentTop + welcomeLine + titleSize + titleGap + feedbackHeight + bottomPad + gridGap * (rows - 1) + titleGap;
  const cardHeight = Math.max(
    compact ? 78 : 118,
    Math.floor((height - reserved) / rows),
  );

  return {
    compact,
    beamHeight,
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

/** Snow lying along the top edge of a game tile. */
export function TileSnow({ index }: { index: number }) {
  return (
    <Image
      source={index % 2 ? snowCapB : snowCapA}
      resizeMode="stretch"
      style={styles.tileSnow}
      accessibilityIgnoresInvertColors
    />
  );
}

export function WinterArenaBackdrop() {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
      <Image source={nightBackdrop} resizeMode="cover" style={styles.wood} accessibilityIgnoresInvertColors />
      <View nativeID="arena-vignette" style={StyleSheet.absoluteFill} />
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
      {/* Side drops come first, so their cords run up behind the snowy beam. */}
      {layout.ornaments.map((spot, index) => (
        <View key={`${spot.tint}-${index}`} style={StyleSheet.absoluteFill}>
          <View style={[styles.cord, { left: spot.left + spot.size / 2 - 1, height: spot.top + spot.size * 0.1 }]} />
          <Image
            source={ORNAMENT_ART[spot.tint]}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
            style={[styles.ornament, { left: spot.left, top: spot.top, width: spot.size, height: spot.size * 1.25 }]}
          />
        </View>
      ))}
      {/* Repeated at its own shape, so wide windows never stretch or cut the decorations. */}
      <View style={[styles.beam, { height: layout.beamHeight }]}>
        {Array.from({ length: Math.ceil(width / (layout.beamHeight * BEAM_RATIO)) | 1 }, (_, index) => (
          <Image
            key={index}
            source={snowBeamArt}
            resizeMode="stretch"
            style={{ width: layout.beamHeight * BEAM_RATIO, height: layout.beamHeight }}
            accessibilityIgnoresInvertColors
          />
        ))}
      </View>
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
  trim: {
    width: "100%",
    position: "relative",
    overflow: "visible",
    zIndex: 1,
  },
  beam: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    overflow: "hidden",
  },
  cord: {
    position: "absolute",
    top: 0,
    width: 2,
    backgroundColor: "#c9a24e",
  },
  tileSnow: {
    position: "absolute",
    top: -2,
    left: 0,
    width: "100%",
    height: 24,
    zIndex: 2,
  },
  ornament: {
    position: "absolute",
  },
  snowflake: {
    position: "absolute",
    top: 0,
  },
});
