import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, G, Line, Path, Rect } from "react-native-svg";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import { analyzeCircuit, CIRCUITS, E, isRotatable, N, portNames, rotateTile, S, startCircuit, W } from "./emberCircuit";

const chapters = [
  {
    title: "The silent harbor",
    briefing: "A storm has extinguished every light in Lumen Bay. Apprentice engineer Nia finds an emergency transformer whose last charge can guide ships to shore.",
    objective: "Connect the transformer to the harbor beacon. Rotate conductors until every wire joins.",
    success: "The beacon burns across the bay. A returning tug carries a message from the stranded tram crews.",
  },
  {
    title: "Last tram home",
    briefing: "Nia follows the silent tram rails into the old town. Two platforms are stranded on opposite branches of the same line.",
    objective: "Route the feeder through the junction to both tram platforms without any open wires.",
    success: "The trams carry families to shelter. A hospital signal breaks through the emergency radio.",
  },
  {
    title: "Lights of Mercy",
    briefing: "The hospital's backup batteries are fading. Its pharmacy, ward, and rooftop relay must run together to keep the district connected.",
    objective: "Light all three receivers around the four-way junction and seal every connection.",
    success: "The wards are bright again. Nia learns that the flood severed the network linking the city's water pumps.",
  },
  {
    title: "River of brass",
    briefing: "With stormwater rising, Nia reaches an old switching station. Four pump controls lie at the ends of a tangled network of splitters.",
    objective: "Restore four pump districts and leave no exposed connectors before the fuse reserve runs out.",
    success: "Pumps clear the flooded tunnels. The intact city core is within reach — but its emergency network is fractured.",
  },
  {
    title: "The heart of Lumen Bay",
    briefing: "At dawn, Nia discovers the heart of the city: two redundant loops and five dark districts. One final route can return light to everyone.",
    objective: "Rebuild the complete interconnected grid. Restore every district and close every circuit.",
    success: "The city comes alive — one window at a time. Nia places the last intact fuse into the wall of remembrance.",
  },
] as const;

const accent = "#f7b96b";
const hot = "#66e8bc";
const ports = [{ mask: N, x: 32, y: 0 }, { mask: E, x: 64, y: 32 }, { mask: S, x: 32, y: 64 }, { mask: W, x: 0, y: 32 }];
function TileArt({ mask, active, endpoint, index }: { mask: number; active: boolean; endpoint?: "source" | "district"; index: number }) {
  const wire = active ? hot : "#7d879d";
  if (!mask) return (
    <Svg width="100%" height="100%" viewBox="0 0 64 64">
      <Rect x="8" y="27" width="13" height="29" rx="2" fill="#28313b"/>
      <Rect x="23" y={index % 2 ? "14" : "21"} width="17" height={index % 2 ? "42" : "35"} rx="2" fill="#253341"/>
      <Rect x="42" y="34" width="14" height="22" rx="2" fill="#303c47"/>
      <Path d="M13 33h3 m-3 7h3 m12 -18h5 m-5 7h5 m-5 7h5 m14 5h4 m-4 7h4" stroke="#414957" strokeWidth="2" strokeLinecap="round"/>
    </Svg>
  );
  const source = endpoint === "source";
  const end = Boolean(endpoint);
  return (
    <Svg width="100%" height="100%" viewBox="0 0 64 64">
      <G>
        {ports.filter(p => mask & p.mask).map(p => (
          <G key={p.mask}>
            <Line x1="32" y1="32" x2={p.x} y2={p.y} stroke="#0c111c" strokeWidth="12"/>
            <Line x1="32" y1="32" x2={p.x} y2={p.y} stroke={wire} strokeWidth="7"/>
            <Line x1="32" y1="32" x2={p.x} y2={p.y} stroke={active ? "#d2fff1" : "#bac3d3"} strokeWidth={active ? "2.7" : "1.5"} />
          </G>
        ))}
        {end ? (
          <>
            <Circle cx="32" cy="32" r="15" fill={source ? "#4d3218" : active ? "#123b2f" : "#1b2735"} stroke={source ? accent : wire} strokeWidth="2.4"/>
            {source ? <Path d="M34 20 L24 34 L31 34 L29 44 L40 29 L33 29 Z" fill={accent}/> :
              active ? <Path d="M25 32l5 5 10-11" stroke={hot} strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" fill="none"/> :
              <Path d="M26 39V25H38V39 M23 39H41 M29 29H35 M29 33H35" stroke="#afb9c9" strokeWidth="2.2" strokeLinejoin="round" fill="none"/>}
          </>
        ) : (
          <>
            <Circle cx="32" cy="32" r="7" fill={active ? "#163b31" : "#18202e"} stroke={wire} strokeWidth="2"/>
            <Circle cx="32" cy="32" r="2.7" fill={active ? "#c8fff0" : "#aeb7c6"}/>
          </>
        )}
      </G>
    </Svg>
  );
}
function CircuitStage({ level, blocked, win, lose }: { level: number; blocked: boolean; win:()=>void; lose:(reason:string)=>void }) {
  const map = CIRCUITS[level];
  const [state, setState] = useState(() => startCircuit(map));
  const current = useRef(state);
  const report = analyzeCircuit(map, state.masks);
  const remaining = map.budget - state.moves;
  function turn(index:number) {
    if (blocked) return;
    const next = rotateTile(map, current.current, index);
    if (next === current.current) return;
    current.current = next;
    setState(next);
    if (next.status === "won") win();
    else if (next.status === "lost") lose("The reserve fuse has burned out. Try this district again with fewer turns.");
  }
  return (
    <View style={styles.stage} nativeID="ember-circuit-stage">
      <View style={styles.meters}>
        <View style={styles.meter}>
          <Text style={styles.metricCaption}>DISTRICTS POWERED</Text>
          <Text style={[styles.metricValue, {color:hot}]} accessibilityLiveRegion="polite">{report.poweredDistricts} / {map.districts.length}</Text>
          <View style={styles.track}><View style={[styles.fill,{width:`${report.poweredDistricts/map.districts.length*100}%`}]}/></View>
        </View>
        <View style={styles.meter}>
          <Text style={styles.metricCaption}>FUSE TURNS LEFT</Text>
          <Text accessibilityLiveRegion="polite" style={[styles.metricValue,{color:remaining < 6 ? "#ff8a7b" : accent}]}>{remaining}</Text>
          <View style={styles.track}><View style={[styles.fill,{width:`${remaining/map.budget*100}%`,backgroundColor:remaining < 6 ? "#ff8a7b" : accent}]}/></View>
        </View>
      </View>
      <View style={styles.panel}>
        <View style={styles.panelHead}>
          <Text style={styles.panelLabel}>CIRCUIT SWITCHBOARD</Text>
          <Text style={styles.openCount} accessibilityLiveRegion="polite">{report.openPorts} open ends</Text>
        </View>
        <View style={styles.board} nativeID="ember-circuit-board">
          {Array.from({length:map.size},(_,row) => (
            <View key={row} style={styles.boardRow}>
              {Array.from({length:map.size},(_,column) => {
                const index = row * map.size + column;
                const mask = state.masks[index];
                const active = report.powered.has(index);
                const endpoint = index === map.source ? "source" : map.districts.includes(index) ? "district" : undefined;
                const rotatable = isRotatable(map, index);
                const tile = <View pointerEvents="none" style={styles.tileArt}><TileArt index={index} mask={mask} active={active} endpoint={endpoint}/></View>;
                const tileStyle = [styles.tile, active && styles.activeTile, !mask && styles.emptyTile];
                const location = `row ${row+1}, column ${column+1}`;
                if (!rotatable) return <View key={index} style={tileStyle} accessible={!!mask} accessibilityLabel={endpoint ? `${endpoint === "source" ? "Transformer" : "District"}, ${location}, ${active ? "powered" : "unpowered"}` : mask ? `Fixed junction, ${location}, ${active ? "powered" : "unpowered"}` : undefined}>{tile}</View>;
                return (
                  <Pressable key={index} nativeID={`ember-tile-${row+1}-${column+1}`} accessibilityRole="button"
                    accessibilityLabel={`Rotate conductor, ${location}, ports ${portNames(mask)}, ${active ? "powered" : "unpowered"}`}
                    accessibilityHint="Rotates clockwise one quarter turn" disabled={blocked || state.status !== "playing"} onPress={()=>turn(index)}
                    style={({pressed})=>[...tileStyle,pressed && styles.pressed]}>
                    {tile}
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        <View style={styles.legend}>
          <View style={styles.legendItem}><View style={[styles.dot,{backgroundColor:accent}]}/><Text style={styles.legendText}>Transformer</Text></View>
          <View style={styles.legendItem}><View style={[styles.dot,{backgroundColor:hot}]}/><Text style={styles.legendText}>Powered</Text></View>
          <View style={styles.legendItem}><View style={[styles.dot,{backgroundColor:"#7d879d"}]}/><Text style={styles.legendText}>Unpowered</Text></View>
        </View>
        <Text style={styles.instruction}>Tap or focus a conductor and press Enter to rotate clockwise. Source and district terminals are fixed. Connect matching ends and light every district before the fuse runs out.</Text>
      </View>
    </View>
  );
}

export function EmberCircuit({blocked,saveKey}:CampaignProps) {
  return (
    <CampaignFrame blocked={blocked} saveKey={saveKey} id="ember-circuit" title="Ember Circuit" accent={accent}
      chapters={chapters}
      finale="At sunrise, Lumen Bay gathers on the quay beneath a thousand lights. Nia is named the first keeper of the renewed grid. She leaves her tools beside the next apprentice: a city stays bright when everyone shares the work."
      renderStage={({level,blocked,win,lose})=><CircuitStage level={level} blocked={blocked} win={win} lose={lose}/>}
    />
  );
}

const styles = StyleSheet.create({
  stage:{gap:12},
  meters:{flexDirection:"row",gap:8},
  meter:{flex:1,minWidth:0,borderWidth:1,borderColor:"#604c35",backgroundColor:"#17212b",borderRadius:12,padding:9,gap:6},
  metricCaption:{fontSize:10,color:"#d0b48b",fontWeight:"800",letterSpacing:.4},
  metricValue:{fontSize:22,fontWeight:"900",fontVariant:["tabular-nums"]},
  track:{height:4,backgroundColor:"#394451",borderRadius:3,overflow:"hidden"},
  fill:{height:4,borderRadius:3,backgroundColor:hot},
  panel:{backgroundColor:"#101722",borderColor:"#6a5239",borderWidth:1,borderRadius:14,paddingHorizontal:2,paddingVertical:8,gap:10},
  panelHead:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:4,flexWrap:"wrap",paddingHorizontal:6},
  panelLabel:{fontSize:11,fontWeight:"800",color:accent,letterSpacing:1},
  openCount:{fontSize:12,color:"#b5c1d2",fontWeight:"700"},
  board:{alignSelf:"center",width:"100%",maxWidth:400,gap:2,padding:1,borderWidth:1,borderColor:"#425262",borderRadius:9,backgroundColor:"#0b111a"},
  boardRow:{flexDirection:"row",gap:2},
  tile:{flex:1,minWidth:0,aspectRatio:1,overflow:"hidden",borderRadius:5,borderWidth:1,borderColor:"#485675",backgroundColor:"#233140"},
  activeTile:{backgroundColor:"#214439",borderColor:"#529b84"},
  emptyTile:{borderColor:"#273341",backgroundColor:"#171e28"},
  pressed:{opacity:.75,borderColor:accent},
  tileArt:{flex:1},
  legend:{flexDirection:"row",flexWrap:"wrap",gap:10,alignItems:"center",justifyContent:"center"},
  legendItem:{flexDirection:"row",alignItems:"center",gap:5},
  dot:{width:9,height:9,borderRadius:5},
  legendText:{fontSize:11,color:"#e3d6c5"},
  instruction:{fontSize:13,color:"#d5c9b7",lineHeight:19,textAlign:"center",paddingHorizontal:6},
});
