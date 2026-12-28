import { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Polygon, Polyline, Rect } from "react-native-svg";
import { useGraphicsQuality } from "../graphicsQuality";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import { StoryStage, type StoryControl } from "./StoryStage";
import { EMBER_CELL, EMBER_LEVELS, emberDistance, emberRoute, nextEmberRepair, REPAIR_RANGE, startEmber, type EmberLevel, type EmberState } from "./emberCircuit";
import { EmberWorld } from "./emberWorld";

const chapters = [
  {
    title:"The silent harbor",
    briefing:"A storm has extinguished every light in Lumen Bay. Apprentice engineer Nia finds an emergency transformer whose last charge can guide ships to shore.",
    objective:"Explore the harbor and hold Repair beside the broken transformer to restore the harbor beacon.",
    success:"The beacon burns across the bay. A returning tug carries a message from the stranded tram crews.",
  },
  {
    title:"Last tram home",
    briefing:"Nia follows the silent tram rails into the old town. Two platforms are stranded on opposite branches of the same line.",
    objective:"Reach both tram power stations. Avoid the live water crossing the track.",
    success:"The trams carry families to shelter. A hospital signal breaks through the emergency radio.",
  },
  {
    title:"Lights of Mercy",
    briefing:"The hospital's backup batteries are fading. Its pharmacy, ward, and rooftop relay must run together to keep the district connected.",
    objective:"Repair three stations across the emergency hospital grounds. Recharge the tool at the green supply point if necessary.",
    success:"The wards are bright again. Nia learns that the flood severed the network linking the city's water pumps.",
  },
  {
    title:"River of brass",
    briefing:"With stormwater rising, Nia reaches an old switching station. Four pump controls lie at the ends of a tangled network of splitters.",
    objective:"Restore the four pump stations, using the marker route through the machinery. Avoid sparking ground and replenish tool power.",
    success:"Pumps clear the flooded tunnels. The intact city core is within reach — but its emergency network is fractured.",
  },
  {
    title:"The heart of Lumen Bay",
    briefing:"At dawn, Nia discovers the heart of the city: two redundant loops and five dark districts. One final route can return light to everyone.",
    objective:"Navigate the generator hall and repair all five power stations to restart Lumen Bay's grid.",
    success:"The city comes alive — one window at a time. Nia places the last intact fuse into the wall of remembrance.",
  },
] as const;
const controls:readonly StoryControl[]=[
  {id:"forward",label:"Move forward",keys:["KeyW","ArrowUp"]},
  {id:"left",label:"Move left",keys:["KeyA","ArrowLeft"]},
  {id:"back",label:"Move back",keys:["KeyS","ArrowDown"]},
  {id:"right",label:"Move right",keys:["KeyD","ArrowRight"]},
  {id:"sprint",label:"Sprint",keys:["ShiftLeft","ShiftRight"]},
  {id:"repair",label:"Repair",keys:["KeyE","KeyF"]},
];
const accent="#f7b96b", powered="#8de5b4";

function MiniMap({level,state}:{level:EmberLevel;state:EmberState}){
  const w=level.rows[0].length,h=level.rows.length,scale=5.2,pad=3.5;
  const mapX=(x:number)=>(x/EMBER_CELL+(w-1)/2+.5)*scale+pad;
  const mapY=(z:number)=>(z/EMBER_CELL+(h-1)/2+.5)*scale+pad;
  const meX=mapX(state.x),meY=mapY(state.z);
  const target=nextEmberRepair(level,state);
  const route=target?emberRoute(level,state,target):[];
  return <View style={styles.minimap} accessible accessibilityLabel="District map, gold is the next repair, green is the tool charger">
    <Svg width={w*scale+pad*2} height={h*scale+pad*2} viewBox={"0 0 "+(w*scale+pad*2)+" "+(h*scale+pad*2)}>
      {level.rows.map((row,r)=>Array.from(row).map((tile,c)=>tile==="#"?<Rect key={r+":"+c}
        x={c*scale+pad} y={r*scale+pad} width={scale-.45} height={scale-.45} fill="#7d8b9a" opacity={.64}/>:tile==="!"?<Rect key={r+":"+c}
        x={c*scale+pad} y={r*scale+pad} width={scale} height={scale} fill="#b46757" opacity={.75}/>:null))}
      {route.length>0?<Polyline points={[meX+","+meY,...route.map(p=>mapX(p.x)+","+mapY(p.z))].join(" ")} stroke={accent} strokeWidth={.9} fill="none" strokeDasharray="2 1.5"/>:null}
      {level.chargers.map(c=><Rect key={c.x+","+c.z} x={mapX(c.x)-1.7} y={mapY(c.z)-1.7} width={3.4} height={3.4} rx={.8} fill={powered}/>)}
      {level.repairs.map(r=><Circle key={r.id} cx={mapX(r.x)} cy={mapY(r.z)} r={2.3} fill={state.repaired.includes(r.id)?powered:accent}/>)}
      <Polygon points={meX+","+(meY-3.2)+" "+(meX-2.5)+","+(meY+2.2)+" "+(meX+2.5)+","+(meY+2.2)} fill="#fff4d9" stroke="#111a25" strokeWidth=".4" rotation={-state.heading*180/Math.PI} originX={meX} originY={meY}/>
    </Svg>
    <Text style={styles.mapCaption}>N ↑</Text>
  </View>;
}
function Meter({name,value,color}:{name:string;value:number;color:string}){
  return <View style={styles.meter}>
    <View style={styles.meterLabel}><Text style={styles.small}>{name}</Text><Text style={styles.value}>{Math.round(value)}</Text></View>
    <View style={styles.track}><View style={[styles.fill,{backgroundColor:color,width:Math.max(0,Math.min(100,value))+"%"}]}/></View>
  </View>;
}
function EmberHud({level,state}:{level:EmberLevel;state:EmberState}){
  const target=nextEmberRepair(level,state);
  const distance=target?emberDistance(target,state):0;
  const close=distance<=REPAIR_RANGE&&!!target;
  return <View style={styles.hud} pointerEvents="none">
    <View style={styles.status}>
      <View style={styles.metrics}>
        <View style={styles.meterRow}>
          <Meter name="SUIT" value={state.health} color={state.health<30?"#ec867a":powered}/>
          <Meter name="TOOL" value={state.power} color={accent}/>
          <Meter name="SPRINT" value={state.stamina} color="#91bcdf"/>
        </View>
        <View style={styles.objective}>
          <View style={{flex:1,minWidth:0}}>
            <Text style={styles.eyebrow}>REPAIRS • {state.repaired.length} / {level.repairs.length}</Text>
            <Text nativeID="ember-objective" numberOfLines={1} style={styles.task}>{target?.name??"District restored"}</Text>
          </View>
          <Text style={styles.distance}>{close?"NEAR":Math.ceil(distance)+"m"}</Text>
        </View>
        {state.repairing!==null?
          <View style={styles.repairTrack}><View style={[styles.fill,{width:state.repairProgress*100+"%"}]}/></View>:null}
        <Text nativeID="ember-status" accessibilityLiveRegion="polite" numberOfLines={2} style={styles.notice}>{close&&state.repairing===null?(target&&state.power<target.energy?"Recharge tool at a green station.":"Hold Repair / E beside the power station."):state.notice}</Text>
      </View>
      <MiniMap level={level} state={state}/>
    </View>
  </View>;
}
function CircuitStage({level,blocked,win,lose}:{level:number;blocked:boolean;win:()=>void;lose:(reason:string)=>void}){
  const map=EMBER_LEVELS[level];
  const state=useRef(startEmber(map)),input=useRef(new Set<string>());
  const [hud,setHud]=useState(state.current);
  const {high,low}=useGraphicsQuality();
  const terminal=useRef(false);
  const onHud=useCallback((next:EmberState)=>setHud(next),[]);
  const onFinish=useCallback((next:EmberState)=>{
    if(terminal.current)return;terminal.current=true;
    if(next.status==="won")win();
    else if(next.status==="lost")lose(next.notice);
  },[win,lose]);
  return <StoryStage id="ember-circuit-stage" blocked={blocked} controls={controls} input={input}
    hud={<EmberHud level={map} state={hud}/>} background="#526e89"
    camera={{position:[map.start.x+.68,4.35,map.start.z+7.3],fov:58,near:.1,far:140}}>
    <EmberWorld level={map} input={input} state={state} blocked={blocked} onHud={onHud} onFinish={onFinish} high={high} low={low}/>
  </StoryStage>;
}
export function EmberCircuit({blocked,saveKey}:CampaignProps){
  return <CampaignFrame blocked={blocked} saveKey={saveKey} id="ember-circuit" title="Ember Circuit" accent={accent}
    chapters={chapters}
    finale="At sunrise, Lumen Bay gathers on the quay beneath a thousand lights. Nia is named the first keeper of the renewed grid. She leaves her tools beside the next apprentice: a city stays bright when everyone shares the work."
    renderStage={({level,blocked,win,lose})=><CircuitStage level={level} blocked={blocked} win={win} lose={lose}/>}/>;
}
const styles=StyleSheet.create({
  hud:{width:"100%"},
  status:{flexDirection:"row",alignItems:"flex-start",gap:6},
  metrics:{flex:1,minWidth:0,maxWidth:400,gap:3},
  meterRow:{flexDirection:"row",gap:4,padding:5,backgroundColor:"rgba(16,25,36,0.86)",borderWidth:1,borderColor:"#637385",borderRadius:7},
  meter:{flex:1,minWidth:0,gap:3},
  meterLabel:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:2},
  small:{fontSize:9,color:"#c0c9ce",fontWeight:"800",letterSpacing:.25},
  value:{fontSize:10,color:"#fff1d4",fontWeight:"800",fontVariant:["tabular-nums"]},
  track:{height:4,borderRadius:2,backgroundColor:"#3b444c",overflow:"hidden"},
  fill:{height:"100%",borderRadius:2,backgroundColor:accent},
  objective:{backgroundColor:"rgba(16,25,36,0.88)",borderColor:"#ac8a50",borderWidth:1,borderRadius:6,paddingHorizontal:7,paddingVertical:4,flexDirection:"row",alignItems:"center",gap:6},
  eyebrow:{fontSize:9,fontWeight:"800",color:accent,letterSpacing:.75},
  task:{fontSize:12,fontWeight:"800",color:"#fdf1da"},
  distance:{fontSize:12,fontWeight:"900",color:accent,fontVariant:["tabular-nums"]},
  notice:{fontSize:11,color:"#f5e7cf",fontWeight:"600",lineHeight:15,backgroundColor:"rgba(16,25,36,0.80)",borderRadius:4,paddingHorizontal:6,paddingVertical:3},
  repairTrack:{height:5,borderRadius:2,backgroundColor:"#333b43",overflow:"hidden"},
  minimap:{backgroundColor:"rgba(14,22,31,0.86)",borderWidth:1,borderColor:"#77828d",borderRadius:8,alignItems:"center",padding:2},
  mapCaption:{fontSize:8,color:"#d9d2bb",fontWeight:"800"},
});
