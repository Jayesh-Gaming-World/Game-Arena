import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop, Text as SvgText } from "react-native-svg";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import {
  canManeuver, crossSector, FLIGHT_ACTIONS, MANEUVERS, MAX_ALTITUDE, MAX_CHARGE, SKYBOUND_LEVELS,
  startFlight, type FlightAction, type FlightLevel, type FlightState,
} from "./skyboundCourier";

const chapters = [
  {
    title: "The last mailship",
    briefing: "Pilot Nia inherits a battered windship from her grandfather. A storm has severed the mountain settlements from the coast, but his final mailbag holds a map to the forgotten courier route.",
    objective: "Carry the map to Beacon Dock. Learn to glide, climb and dive between the harbor obstacles.",
    success: "The dockmaster recognizes the old courier seal. He hands Nia the first distress message: a weather station has gone silent.",
  },
  {
    title: "Windward pass",
    briefing: "The weather station needs the map to track an approaching superstorm. Strong rising air and sudden downdrafts sweep across the ridge.",
    objective: "Cross six wind sectors and reach the station. Allow for the wind before crossing each safe altitude band.",
    success: "The station lights turn on. Its forecast reveals the northern ridge is already cut off. Children at a refuge need the medicine in Nia’s next cargo.",
  },
  {
    title: "The frozen sky",
    briefing: "Snow buries the old flight markers. A narrow cavern and broken masts leave little room for mistakes, and the cold has drained the battery.",
    objective: "Carry the medicine through seven tight sectors. Save enough charge for the steep wind gap.",
    success: "The refuge receives the medicine. A mechanic repairs the windship and gives Nia the parts needed to reopen the mountain communication relay.",
  },
  {
    title: "Eye of the storm",
    briefing: "The relay hangs above a canyon full of turbines and cables. Nia can use the storm’s powerful updrafts, but her battery must last until the final tower.",
    objective: "Deliver relay parts through eight sectors. Recover charge by diving where the flight corridor permits.",
    success: "The relay begins to broadcast again. Hospital Haven sends a final urgent request: its generator needs the replacement core Nia carries.",
  },
  {
    title: "The sunrise delivery",
    briefing: "With the other settlements calling out safe corridors, Nia takes the hardest route to Haven. The mountain's last hospital depends on this flight.",
    objective: "Navigate all ten sectors, conserving power for the sunrise ascent. Land on the hospital roof with the generator core.",
    success: "The hospital's lights return as dawn breaks. Nia's grandfather’s route is alive again.",
  },
] as const;

const themes = [
  ["#193557", "#a9c4ce", "#63778e"],
  ["#203b4b", "#84b8aa", "#567c68"],
  ["#243e5c", "#a8d4df", "#8aaec5"],
  ["#2c284d", "#7579a3", "#595676"],
  ["#58425e", "#e5a97d", "#805b79"],
] as const;
const windLabel = (wind: number) => wind > 0 ? "Updraft +1" : wind < 0 ? "Downdraft −1" : "Calm";
const windGlyph = (wind: number) => wind > 0 ? "+1" : wind < 0 ? "−1" : "0";

// Draw the current flight window as an illustrated corridor. The cyan box marks
// safe altitudes, the two dark regions above/below it are blocked airspace.
// Text labels and the data panel expose all gameplay information without color.
function FlightMap({ level, state, theme }: { level: FlightLevel; state: FlightState; theme: typeof themes[number] }) {
  const first = Math.min(state.step, level.sectors.length - 1);
  const visible = level.sectors.slice(first, first + 3);
  const left = 64;
  const stride = 94;
  const bandHeight = 22;
  const y = (n: number) => 34 + (MAX_ALTITUDE - n) * bandHeight;
  const planeY = y(Math.max(1, Math.min(MAX_ALTITUDE, state.altitude))) + bandHeight / 2;
  return (
    <View accessibilityLabel="Skybound flight corridor illustration" style={styles.map}>
      <Svg width="100%" height="100%" viewBox="0 0 360 224" accessibilityElementsHidden>
        <Defs>
          <LinearGradient id="skybound-sky" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0" stopColor={theme[0]} />
            <Stop offset="1" stopColor={theme[1]} />
          </LinearGradient>
          <LinearGradient id="skybound-floor" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0" stopColor="#344153" stopOpacity=".48" />
            <Stop offset="1" stopColor="#101d2c" stopOpacity=".95" />
          </LinearGradient>
        </Defs>
        <Rect width="360" height="224" fill="url(#skybound-sky)" />
        <Circle cx="285" cy="30" r="18" fill="#fbe1a3" opacity=".8" />
        <Path d="M0 141 28 116 42 135 87 85 118 126 145 105 180 156 221 77 265 134 292 98 360 148 V224H0Z" fill={theme[2]} opacity=".7" />
        <Path d="M0 172 24 146 40 168 79 112 126 180 157 151 193 192 236 142 265 171 320 106 360 162V224H0Z" fill="url(#skybound-floor)" />
        <Path d="M0 19 Q25 12 50 19 T114 19 M170 22Q198 15 220 22 T265 22" stroke="#fff1cf" strokeWidth="3" opacity=".35" fill="none" />
        {Array.from({ length: MAX_ALTITUDE }, (_, i) => MAX_ALTITUDE - i).map(n => (
          <G key={n}>
            <Path d={`M45 ${y(n) + bandHeight / 2} H356`} stroke="#f4f0da" strokeWidth=".7" strokeDasharray="3 5" opacity=".37" />
            <SvgText x={28} y={y(n) + 15} fill="#fff5dd" fontSize="11" textAnchor="middle" fontWeight="700">{n}</SvgText>
          </G>
        ))}
        {visible.map((sector, i) => {
          const x = left + i * stride;
          const top = y(sector.ceiling);
          const bottom = y(sector.floor) + bandHeight;
          return (
            <G key={first + i}>
              <Rect x={x} y="34" width={stride - 7} height="154" rx="3" fill="#10202d" opacity={i === 0 ? ".54" : ".65"} />
              <Rect x={x} y={top} width={stride - 7} height={bottom - top} rx="4" fill="#74e3da" fillOpacity={i === 0 ? ".38" : ".23"} stroke={i === 0 ? "#d2fff1" : "#79c5c0"} strokeWidth={i === 0 ? "2" : "1"} />
              {top > 34 && <Path d={`M${x + 8} ${top - 4} l15 -5 l15 5 l15 -5 l15 5`} stroke="#f0ae9b" fill="none" opacity=".7" />}
              {bottom < 188 && <Path d={`M${x + 8} ${bottom + 4} l15 5 l15 -5 l15 5 l15 -5`} stroke="#f0ae9b" fill="none" opacity=".7" />}
              <SvgText x={x + 43} y="29" fill={i === 0 ? "#fff6d6" : "#d0dce1"} textAnchor="middle" fontSize="10" fontWeight="700">{i === 0 ? "NEXT" : String(first + i + 1)}</SvgText>
              <SvgText x={x + 43} y="204" fill="#fff5dd" textAnchor="middle" fontSize="11" fontWeight="700">{windGlyph(sector.wind)} wind</SvgText>
            </G>
          );
        })}
        <G transform={`translate(42 ${planeY})`}>
          <Circle r="17" fill="#0a1728" opacity=".85" />
          <Path d="M-14 1 14 -2 2 -7 -4 -4 -10 -7 -7 -1 -14 1Z M-4 -1 -4 8 5 3" fill="#ffcf73" stroke="#fff2ca" strokeWidth="1.2" strokeLinejoin="round" />
          <Path d="M15 0 h7" stroke="#ffe4a0" strokeWidth="2" strokeLinecap="round" />
        </G>
        <SvgText x="9" y="218" fill="#f9e6a8" fontSize="10" fontWeight="700">NIA • WINDCHASER</SvgText>
      </Svg>
    </View>
  );
}

function FlightStage({ level, blocked, win, lose }: { level: number; blocked: boolean; win: () => void; lose: (reason: string) => void }) {
  const plan = SKYBOUND_LEVELS[level];
  const [state, setState] = useState(() => startFlight(plan));
  const live = useRef(state);
  const next = plan.sectors[state.step];
  const [notice, setNotice] = useState("Select a flight control to cross the next sector.");
  function maneuver(action: FlightAction) {
    if (blocked || !canManeuver(live.current, action)) return;
    const result = crossSector(plan, live.current, action);
    if (result === live.current) return;
    const last = plan.sectors[live.current.step];
    live.current = result;
    setState(result);
    if (result.status === "landed") win();
    else if (result.status === "crashed") lose(result.reason);
    else setNotice(`${last.name} cleared. Altitude ${result.altitude}, charge ${result.charge}.`);
  }
  return (
    <View style={styles.flight} nativeID="skybound-stage">
      <View style={styles.metrics}>
        <View style={styles.metric}><Text style={styles.metricLabel}>ALTITUDE</Text><Text style={styles.metricValue}>{state.altitude} / {MAX_ALTITUDE}</Text></View>
        <View style={styles.metric}><Text style={styles.metricLabel}>CHARGE</Text><Text style={styles.metricValue}>{state.charge} / {MAX_CHARGE}</Text>
          <View style={styles.meter}><View style={[styles.meterFill, { flex: state.charge, backgroundColor: state.charge <= 2 ? "#efad83" : "#92ded8" }]} /><View style={{ flex: MAX_CHARGE - state.charge }} /></View>
        </View>
        <View style={styles.metric}><Text style={styles.metricLabel}>CLEARED</Text><Text style={styles.metricValue}>{state.step} / {plan.sectors.length}</Text></View>
      </View>
      <FlightMap level={plan} state={state} theme={themes[level]} />
      {next ? <View style={styles.route}>
        <View style={styles.next}>
          <Text style={styles.eyebrow}>NEXT SECTOR · {state.step + 1}</Text>
          <Text style={styles.nextTitle}>{next.name}</Text>
          <Text style={styles.routeText}>Safe altitude {next.floor}–{next.ceiling} · {windLabel(next.wind)}</Text>
        </View>
        {plan.sectors[state.step + 1] ? <View style={styles.forecast}>
          <Text style={styles.eyebrow}>AFTER NEXT</Text>
          <Text style={styles.forecastTitle}>{plan.sectors[state.step + 1].name}</Text>
          <Text style={styles.routeText}>{plan.sectors[state.step + 1].floor}–{plan.sectors[state.step + 1].ceiling} · {windLabel(plan.sectors[state.step + 1].wind)}</Text>
        </View> : null}
      </View> : null}
      <View style={styles.pad}>
        {[FLIGHT_ACTIONS.slice(0, 2), FLIGHT_ACTIONS.slice(2)].map((row, i) => <View key={i} style={styles.controlRow}>
          {row.map(action => {
            const move = MANEUVERS[action];
            const disabled = blocked || !canManeuver(state, action);
            const target = state.altitude + move.lift + (next?.wind ?? 0);
            return <Pressable key={action} nativeID={`skybound-${action}`} accessibilityRole="button" accessibilityLabel={move.label}
              accessibilityHint={`Cross the next sector at altitude ${target}. Charge ${move.charge === 0 ? "unchanged" : move.charge > 0 ? "recovers 1" : "costs " + -move.charge}.`}
              accessibilityState={{ disabled }} disabled={disabled} onPress={() => maneuver(action)}
              style={({ pressed }) => [styles.control, action === "boost" && styles.boost, disabled && styles.disabled, pressed && styles.pressed]}>
              <Text style={styles.controlTitle}>{move.label} <Text style={styles.controlArrow}>{move.lift > 0 ? "↑".repeat(move.lift) : move.lift < 0 ? "↓" : "→"}</Text></Text>
              <Text style={styles.controlDetail}>Alt. {target} · {move.charge === 0 ? "No charge" : move.charge > 0 ? "+1 charge" : `${move.charge} charge`}</Text>
            </Pressable>;
          })}
        </View>)}
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>
      <Text style={styles.help}>One maneuver crosses one sector. The wind adds or subtracts altitude. Glide uses no charge; dive earns one charge; climb and boost use charge. Land at a safe altitude in every sector.</Text>
    </View>
  );
}

export function SkyboundCourier({ blocked, saveKey }: CampaignProps) {
  return <CampaignFrame blocked={blocked} saveKey={saveKey} id="skybound-courier" title="Skybound Courier" accent="#92ded8"
    chapters={chapters} finale="Nia becomes the first courier to reopen the entire route. All five deliveries are complete, the mountain's hospital is powered, and the Windchaser's next journey can wait."
    renderStage={({ level, blocked: stageBlocked, win, lose }) => <FlightStage level={level} blocked={stageBlocked} win={win} lose={lose} />} />;
}

const styles = StyleSheet.create({
  flight: { gap: 10, padding: 10, borderRadius: 14, backgroundColor: "#142039", borderWidth: 1, borderColor: "#526d7b" },
  metrics: { flexDirection: "row", gap: 6 },
  metric: { flex: 1, minWidth: 0, backgroundColor: "#0e1a2c", borderColor: "#435b69", borderWidth: 1, borderRadius: 8, padding: 8, gap: 3, alignItems: "center" },
  metricLabel: { fontSize: 10, fontWeight: "700", color: "#b3c8d1", letterSpacing: .4 },
  metricValue: { fontSize: 17, fontWeight: "800", color: "#fff3d2", fontVariant: ["tabular-nums"] },
  meter: { width: "100%", height: 4, borderRadius: 4, backgroundColor: "#34445a", flexDirection: "row", overflow: "hidden" },
  meterFill: { height: "100%" },
  map: { width: "100%", aspectRatio: 360 / 224, borderRadius: 10, borderWidth: 1, borderColor: "#718ea0", overflow: "hidden", backgroundColor: "#101e35" },
  route: { gap: 5 },
  next: { borderWidth: 1, borderColor: "#74c8c0", backgroundColor: "#162e3d", borderRadius: 9, padding: 10, gap: 3 },
  forecast: { borderWidth: 1, borderColor: "#4e6479", backgroundColor: "#1b293d", borderRadius: 8, padding: 8, gap: 3 },
  eyebrow: { color: "#94d9d2", fontWeight: "700", fontSize: 10, letterSpacing: .8 },
  nextTitle: { color: "#fff3d2", fontWeight: "800", fontSize: 17 },
  forecastTitle: { color: "#f5eedb", fontWeight: "700", fontSize: 14 },
  routeText: { color: "#dfdfd5", fontSize: 13, lineHeight: 18 },
  pad: { gap: 6 },
  controlRow: { flexDirection: "row", gap: 6 },
  control: { flex: 1, minHeight: 58, minWidth: 0, justifyContent: "center", padding: 8, gap: 3, borderRadius: 9, backgroundColor: "#243d4a", borderWidth: 1, borderColor: "#6b9da1" },
  boost: { backgroundColor: "#4b342b", borderColor: "#bd9367" },
  disabled: { opacity: .45 },
  pressed: { opacity: .8 },
  controlTitle: { fontSize: 15, fontWeight: "800", color: "#fff0cc", textAlign: "center" },
  controlArrow: { color: "#a7e1dc" },
  controlDetail: { fontSize: 11, textAlign: "center", color: "#d9e5e2", lineHeight: 16 },
  notice: { color: "#d3eee8", fontSize: 13, lineHeight: 18 },
  help: { color: "#c0ccd7", fontSize: 12, lineHeight: 18 },
});
