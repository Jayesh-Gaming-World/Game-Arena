import { useEffect, useState } from "react";
import { Animated, Easing, Image, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  snowBeamArt,
  ornamentBlue,
  ornamentGreen,
  ornamentRed,
  snowflakeA,
  snowflakeB,
  nightBackdrop,
  snowCapA,
  snowCapB,
} from "./winterArt";
import { useGraphicsQuality } from "./graphicsQuality";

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

const BEAM_RATIO = 2880 / 625;
// Smaller copies for Medium, built by tools/build-medium-art.py.
const mediumBackdrop = require("../assets/winter/medium/night-backdrop.webp");
const mediumBeam = require("../assets/winter/medium/snow-beam.webp");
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

type FlakeProps = {
  left: number;
  size: number;
  delay: number;
  duration: number;
  art: number;
};

// Keep decorative motion off the browser's JS thread while the lobby loads.
const webMotion = {
  position: "absolute" as const,
  top: 0,
  animationKeyframes: {
    from: { transform: "translateY(-40px)" },
    to: { transform: "translateY(calc(100vh + 40px))" },
  },
  animationFillMode: "both",
  animationIterationCount: "infinite",
  animationTimingFunction: "linear",
};
const motion = Platform.OS === "web" ? StyleSheet.create({ fall: webMotion }) : null;

function Snowflake(props: FlakeProps) {
  if (!motion) return <NativeSnowflake {...props} />;
  const { left, size, delay, duration, art } = props;
  const timing = {
    width: size,
    height: size,
    left: `${left}%` as const,
    animationDuration: `${duration}ms`,
    animationDelay: `${delay}ms`,
  };
  return <Image pointerEvents="none" source={art} resizeMode="contain" style={[motion.fall, timing]} />;
}

function NativeSnowflake({ left, size, delay, duration, art }: FlakeProps) {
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

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Hanging ornaments live in the top corners, inside the band above the game grid
 * (never lower than maxBottom), so a wide 2x4 grid can reach close to the screen edges.
 */
function ornamentSpots(width: number, beamBottom: number, maxBottom: number): OrnamentSpot[] {
  if (width < 640) return [];
  const unit = clamp(width / 1440, 0.62, 2.4);
  const big = Math.round(74 * unit);
  const small = Math.round(50 * unit);
  const bigDrop = big * 1.25;
  const smallDrop = small * 1.25;
  // Stay below the player badge and wallet chips that sit along the top edge.
  const topBig = Math.max(beamBottom * 0.5, 54);
  const spots: OrnamentSpot[] = [];
  // Tall corner ornaments, only when they finish above the grid.
  if (topBig + bigDrop <= maxBottom) {
    spots.push({ left: Math.round(width * 0.012), top: Math.round(topBig), size: big, tint: "red" });
    spots.push({ left: Math.round(width - width * 0.012 - big), top: Math.round(topBig + 8 * unit), size: big, tint: "green" });
  }
  // Smaller ornaments tucked higher, beside the tall ones.
  const topSmall = Math.max(beamBottom * 0.3, 52);
  if (topSmall + smallDrop <= maxBottom) {
    const inset = Math.round(width * 0.012 + big * 0.95);
    spots.push({ left: inset, top: Math.round(topSmall), size: small, tint: "blue" });
    spots.push({ left: Math.round(width - inset - small), top: Math.round(topSmall + 6 * unit), size: small, tint: "red" });
  }
  return spots;
}

export function winterArenaLayout(width: number, height = 800, gameCount = 12) {
  const columns = Platform.OS === "web" && width < 640 && height >= width ? 2 : 4;
  const rows = Math.max(1, Math.ceil(gameCount / columns));
  const compact = width < 640;
  const narrow = width < 480;
  const short = height < 520;
  // Viewport scale: 1 on a ~1280x760 laptop, ~1.4 on 1080p TVs, ~2.8 on 4K TVs.
  const scale = clamp(Math.min(width / 1280, height / 760), 0.6, 3);

  const sidePad = Math.round(clamp(width * 0.035, 8, 150));
  const gridGap = Math.round(clamp(Math.min(width, height) * 0.017, narrow ? 6 : 8, 44));

  // Snowy beam: lush on TVs, modest on laptops and short landscape phones.
  const beamHeight = Math.round(
    clamp(height * (short ? 0.17 : 0.15), short ? 56 : 96, 420) * (compact && !short ? 0.9 : 1),
  );
  const beamBottom = Math.round(beamHeight * BEAM_DROP);

  const titleSize = Math.round(
    clamp(
      Math.min((width - sidePad * 2) / TITLE_RATIO, height * (short ? 0.15 : 0.125)),
      short ? 24 : 30,
      280,
    ),
  );
  const titleGap = Math.round(clamp(9 * scale, short ? 3 : 5, 26));
  const welcomeSize = Math.round(clamp(titleSize * 0.3, 13, 60));
  const welcomeLine = Math.round(welcomeSize * 1.3) + 2;

  // The footer sits outside the scrollable grid. Narrow screens put the
  // build status above the buttons, leaving the actions together.
  const footerHeight = Platform.OS === "web" && width < 640 ? 88 : 48;
  const bottomPad = Math.round(clamp(10 * scale, 6, 24));

  const cardWidth = Math.floor((width - sidePad * 2 - gridGap * (columns - 1)) / columns);

  // Card chrome scales with the card itself.
  // Card labels are sized to fit the longest game name (~7.9x its font size in bold), so fit it to the card.
  const labelFont =
    Math.round(clamp(Math.min(Math.max(cardWidth * 0.072, columns === 2 ? 13 : 9), (cardWidth - 10) / 7.9), 7, 44) * 10) / 10;
  const labelPadV = Math.round(clamp(cardWidth * 0.026, 3, 18));
  const labelHeight = Math.round(labelFont * 1.3 + labelPadV * 2 + 2);
  const cardRadius = Math.round(clamp(cardWidth * 0.05, 8, 34));
  const cardBorder = cardWidth < 130 ? 1.5 : cardWidth < 420 ? 2 : 3;
  const ribbonWidth = Math.round(clamp(cardWidth * 0.6, 58, 380));
  const ribbonFont = Math.round(clamp(ribbonWidth * 0.078, 6.5, 26) * 10) / 10;
  const snowHeight = Math.round(clamp(cardWidth * 0.085, 10, 56));

  // The top-right currency / profile dock. On narrow screens the title spans almost the
  // full width, so the content starts below the dock instead of sliding under it.
  const dockScale = clamp(scale, narrow ? 0.78 : 0.85, 2.4);
  const stackWallet = width < 460;
  // Leave room for the wallet and gear when they occupy separate rows.
  const dockBottom = stackWallet ? 106 : 58;
  const contentTop = Math.max(dockBottom, beamBottom + (short ? 4 : Math.round(clamp(6 * scale, 4, 18))));

  // Room above the grid where corner ornaments may hang.
  const shopHeight = 44; // Lobby Shop & Inventory entry, including its touch target.
  const gridTop = contentTop + welcomeLine + titleSize + shopHeight + titleGap * 3;
  const ornaments = ornamentSpots(width, beamBottom, gridTop - 4);
  const trimHeight = Math.max(beamHeight, contentTop, ...ornaments.map((spot) => spot.top + spot.size * 1.25));

  const reserved =
    contentTop + welcomeLine + titleSize + shopHeight + titleGap * 3 + gridGap * (rows - 1) + bottomPad;
  const available = Math.max(60, height - reserved - footerHeight);
  const rowSpace = Math.floor(available / rows);
  // Keep cards nicely proportioned: never much taller than wide, and never a thin strip.
  const maxRatio = narrow ? 2.2 : width < 820 && height > width ? 1.65 : 1.12;
  // Keep the top badges above the label even in a wide, shallow window.
  const badgeAndTitle = 33 + Math.round(labelFont * 1.3) + labelPadV;
  const cardHeight = Math.max(columns === 2 ? 84 : 56, badgeAndTitle, Math.min(rowSpace, Math.round(cardWidth * maxRatio)));

  return {
    minimumContentHeight: reserved - contentTop + rows * cardHeight,
    columns,
    compact,
    narrow,
    scale,
    beamHeight,
    ornaments,
    contentTop,
    trimHeight,
    sidePad,
    titleSize,
    titleGap,
    gridGap,
    footerHeight,
    bottomPad,
    cardWidth,
    cardHeight,
    labelFont,
    labelPadV,
    labelHeight,
    cardRadius,
    cardBorder,
    ribbonWidth,
    ribbonFont,
    snowHeight,
    welcomeSize,
    welcomeLine,
    dockScale,
    stackWallet,
  };
}

/** Snow lying along the top edge of a game tile. */
export function TileSnow({ index, height }: { index: number; height?: number }) {
  // Medium leaves out the snow caps.
  if (useGraphicsQuality().medium) return null;
  return (
    <Image
      source={index % 2 ? snowCapB : snowCapA}
      resizeMode="stretch"
      style={[styles.tileSnow, height ? { height, top: -Math.round(height * 0.08) } : null]}
      accessibilityIgnoresInvertColors
    />
  );
}

export function WinterArenaBackdrop() {
  const { low, medium } = useGraphicsQuality();
  // Data Saver: the screen's CSS gradient is the whole backdrop.
  if (low) return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]}>
      <Image source={medium ? mediumBackdrop : nightBackdrop} resizeMode="cover" style={styles.wood} accessibilityIgnoresInvertColors />
      <View nativeID="arena-vignette" style={StyleSheet.absoluteFill} />
      {medium ? null : SNOWFLAKES.map((flake) => (
        <Snowflake key={`${flake.left}-${flake.delay}`} {...flake} />
      ))}
    </View>
  );
}

export function WinterArenaTrim() {
  const { width, height } = useWindowDimensions();
  const layout = winterArenaLayout(width, height);
  const { low, medium } = useGraphicsQuality();
  // Keep the same clearance for the header chips, without the beam or ornaments.
  if (low) return <View style={{ height: layout.contentTop }} pointerEvents="none" />;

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
      {medium ? null : layout.ornaments.map((spot, index) => (
        <View
          key={`${spot.tint}-${index}`}
          {...({ dataSet: { part: "ornament" } } as object)}
          // Rotate only this drop. Rotating a full-width layer widens the document.
          style={{
            position: "absolute", top: 0, left: spot.left,
            width: spot.size, height: spot.top + spot.size * 1.25,
            transformOrigin: `${spot.size / 2}px 0px`,
          }}
        >
          <View style={[styles.cord, { left: spot.size / 2 - 1, height: spot.top + spot.size * 0.1 }]} />
          <Image
            source={ORNAMENT_ART[spot.tint]}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
            style={[styles.ornament, { left: 0, top: spot.top, width: spot.size, height: spot.size * 1.25 }]}
          />
        </View>
      ))}
      {/* Repeated at its own shape, so wide windows never stretch or cut the decorations. */}
      <View style={[styles.beam, { height: layout.beamHeight }]}>
        {Array.from({ length: Math.ceil(width / (layout.beamHeight * BEAM_RATIO)) | 1 }, (_, index) => (
          <Image
            key={index}
            source={medium ? mediumBeam : snowBeamArt}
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
