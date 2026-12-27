// Low Quality (Data Saver) lobby pieces: flat tiles and small vector icons instead of artwork.
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

const TILES: Record<string, { accent: string; back: string; icon: string; dots?: [number, number, number][] }> = {
  basketball: { accent: "#ff9d3d", back: "#3a2110", icon: "M24 6a18 18 0 1 0 0.01 0M6 24h36M24 6v36M11 11c9 8 9 18 0 26M37 11c-9 8-9 18 0 26" },
  bullseye: { accent: "#ff6a3d", back: "#3a1710", icon: "M24 6a18 18 0 1 0 0.01 0M24 14a10 10 0 1 0 0.01 0", dots: [[24, 24, 4]] },
  "galaxy-blitz": { accent: "#b98cff", back: "#241a40", icon: "M24 5c7 8 8 18 5 28h-10c-3-10-2-20 5-28zM19 26l-9 10v6l9-6M29 26l9 10v6l-9-6M21 38v5M27 38v5" },
  "turbo-rush": { accent: "#ff5d73", back: "#3a1420", icon: "M5 32v-7l8-3 6-8h12l7 8 5 3v7zM14 22h22", dots: [[14, 33, 4], [35, 33, 4]] },
  "penalty-kings": { accent: "#5ce59a", back: "#10301f", icon: "M24 6a18 18 0 1 0 0.01 0M24 16l8 6-3 9h-10l-3-9zM24 16V6M32 22l10-3M29 31l6 8M19 31l-6 8M16 22L6 19" },
  "strike-zone": { accent: "#e677ff", back: "#30143a", icon: "M20 5c4 0 6 4 5 9l-1 5c6 7 7 14 3 24h-14c-4-10-3-17 3-24l-1-5c-1-5 1-9 5-9zM15 17h10", dots: [[37, 36, 7]] },
  "cricket-smash": { accent: "#58b8ff", back: "#10263a", icon: "M30 6l12 12-22 22-9 1-1-1 1-9zM11 31l6 6M6 42l5-5", dots: [[37, 36, 5]] },
  "pool-masters": { accent: "#53f3bc", back: "#122038", icon: "M24 5a19 19 0 1 0 .01 0M24 15a5 5 0 1 0 .01 0M24 25a5 5 0 1 0 .01 0" },
  "spin-clash": { accent: "#ff7765", back: "#122038", icon: "M18 30L7 40l3 3 11-10C49 42 49 2 27 6Q9 9 18 30Z" },
  "arrow-legends": { accent: "#ffcc61", back: "#122038", icon: "M8 6Q50 24 8 42L18 24ZM10 24h33l-6-6M43 24l-6 6" },
  "mini-golf-paradise": { accent: "#9eed59", back: "#122038", icon: "M20 35V6l19 8-19 6M15 31a15 6 0 1 0 11 0" },
  "hyper-puck": { accent: "#3fe6ff", back: "#0d2c36", icon: "M7 30c0-5 7-8 15-8s15 3 15 8-7 8-15 8-15-3-15-8zM16 23v-9c0-4 12-4 12 0v9", dots: [[39, 12, 5]] },
  "hyper-puck-v2": { accent: "#8dbcf2", back: "#1a2638", icon: "M5 13h38v22H5zM24 13v22M12 24a4 4 0 1 0 0.01 0M36 24a4 4 0 1 0 0.01 0", dots: [[29, 20, 3]] },
};

const FALLBACK = TILES.basketball;

export function LiteTileArt({ slug, size }: { slug: string; size: number }) {
  const { accent, back, icon, dots } = TILES[slug] ?? FALLBACK;
  return (
    <View style={[styles.art, { backgroundColor: back, borderColor: accent }]}>
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Path d={icon} stroke={accent} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" fill="none" />
        {dots?.map(([cx, cy, r]) => <Circle key={cx + "-" + cy} cx={cx} cy={cy} r={r} fill={accent} />)}
      </Svg>
    </View>
  );
}

/** Text title with a small marker, in place of the lettering artwork. */
export function LiteTitle({ size, compact = false }: { size: number; compact?: boolean }) {
  return (
    <View style={[styles.title, { height: size }]}>
      <Text accessibilityRole="header" style={[styles.titleText, { fontSize: Math.round(size * 0.72), lineHeight: size }]} numberOfLines={1}>
        GAME ARENA
      </Text>
      {!compact ? <Text nativeID="arena-low-chip" style={styles.chip}>Low Quality</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  art: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", paddingBottom: "18%", borderWidth: 2, borderRadius: 8 },
  title: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  titleText: { color: "#ffe2a8", fontWeight: "900", letterSpacing: 1 },
  chip: { color: "#9fb4d8", borderColor: "#4a5a80", borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 1, fontSize: 11, fontWeight: "700" },
});
