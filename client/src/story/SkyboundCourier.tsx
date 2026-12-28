import { useRef,useState,type MutableRefObject } from "react";
import { Platform,Pressable,StyleSheet,Text,View } from "react-native";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { CampaignFrame,type CampaignProps } from "./CampaignFrame";
import { StoryStage,type StoryControl } from "./StoryStage";
import { useStoryActive } from "./StoryStage";
import { advanceFlight,arrivalDistance,activeGate,currentWind,flightObjective,SKYBOUND_LEVELS,startFlight,type FlightLevel,type FlightState } from "./skyboundCourier";
import { CourierAircraft,FlightEnvironment,flightPalette } from "./skyboundScene";

const chapters=[
  {title:"The last mailship",briefing:"Pilot Nia inherits her grandfather’s windship. The final mailbag holds a forgotten courier map after a storm severs the coastal settlements.",objective:"Fly through the harbor checkpoints, then brake and land on the Beacon Dock runway with the map.",success:"The dockmaster recognizes the old courier seal. He hands Nia a distress message: a ridge weather station has gone silent."},
  {title:"Windward pass",briefing:"The weather station needs the map to track a superstorm. Gusting air and sudden downdrafts sweep across the ridge.",objective:"Bank and climb through six mountain checkpoints, compensate for the wind, and land at the weather station.",success:"The station lights turn on. Its forecast reveals children at a remote refuge need the medicine in Nia’s next cargo."},
  {title:"The frozen sky",briefing:"Snow buries the old flight markers. Ice spires and remote masts obstruct the flight corridor.",objective:"Deliver the medicine along the narrow icy route. Conserve battery for climbs and descend carefully to the refuge runway.",success:"The refuge receives the medicine. Its mechanic gives Nia the parts needed to restore the mountain communications relay."},
  {title:"Eye of the storm",briefing:"A communications station stands above a windy canyon lined with dangerous towers. Crosswinds threaten the delivery.",objective:"Steer through eight storm checkpoints, avoid the towers, and land with the parts.",success:"The relay broadcasts again. Hospital Haven sends one urgent request: its generator needs the replacement core Nia carries."},
  {title:"The sunrise delivery",briefing:"The settlements call out safe flight corridors for the final run to Haven. The mountain’s last hospital depends on this flight.",objective:"Navigate all ten checkpoints through the high snowy canyon. Brake, descend and land on Hospital Haven’s fixed-wing runway with the generator core.",success:"The hospital lights return as dawn breaks. Nia’s grandfather’s courier route lives again."},
] as const;
const controls:readonly StoryControl[]=[
  {id:"left",label:"Bank left",keys:["KeyA","ArrowLeft"]},{id:"right",label:"Bank right",keys:["KeyD","ArrowRight"]},
  {id:"climb",label:"Climb",keys:["KeyW","ArrowUp"]},{id:"dive",label:"Dive",keys:["KeyS","ArrowDown"]},
  {id:"boost",label:"Boost",keys:["ShiftLeft","ShiftRight"]},{id:"brake",label:"Brake",keys:["Space"]},{id:"land",label:"Land",keys:["KeyL"]},
];
function FlightLoop({plan,live,input,running,onSnapshot,win,lose}:{plan:FlightLevel;live:MutableRefObject<FlightState>;input:MutableRefObject<Set<string>>;
  running:boolean;onSnapshot:(p:FlightState)=>void;win:()=>void;lose:(reason:string)=>void}){
  const visible=useStoryActive(),lastUpdate=useRef(-1),ended=useRef(false);
  const cameraPosition=useRef(new THREE.Vector3()),target=useRef(new THREE.Vector3());
  useFrame(({camera},dt)=>{
    if(running&&visible&&!ended.current){
      const keys=input.current;
      const landing=keys.has("land");
      const steer=(keys.has("right")?1:0)-(keys.has("left")?1:0),pitch=landing?-1:(keys.has("climb")?1:0)-(keys.has("dive")?1:0);
      const result=advanceFlight(plan,live.current,{steer,pitch,boost:keys.has("boost"),brake:landing||keys.has("brake")},dt);
      live.current=result;
      if(result.status!=="flying"){
        ended.current=true;onSnapshot(result);
        if(result.status==="landed")win();else lose(result.reason);
      }else if(result.elapsed-lastUpdate.current>=.10){lastUpdate.current=result.elapsed;onSnapshot(result);}
    }
    const s=live.current;
    cameraPosition.current.set(s.x-s.vx*.145,s.y+4.1,-s.distance+14.8);
    if(s.elapsed===0)camera.position.copy(cameraPosition.current);
    else camera.position.lerp(cameraPosition.current,1-Math.exp(-Math.max(0,dt)*8));
    target.current.set(s.x+s.vx*.15,s.y+.75,-s.distance-18);
    camera.lookAt(target.current);
  });
  return <><FlightEnvironment level={plan} live={live}/><CourierAircraft live={live}/></>;
}
function FlightStage({level,blocked,win,lose}:{level:number;blocked:boolean;win:()=>void;lose:(reason:string)=>void}){
  const plan=SKYBOUND_LEVELS[level];
  const [hud,setHUD]=useState(()=>startFlight(plan));
  const live=useRef(hud),input=useRef(new Set<string>());
  const [launched,setLaunched]=useState(false),[paused,setPaused]=useState(false);
  const gate=activeGate(plan,hud),distance=Math.floor(hud.distance);
  const remaining=Math.max(0,Math.ceil((gate?.distance??arrivalDistance(plan))-hud.distance));
  const landing=!gate&&hud.distance>=plan.runway.distance;
  const wind=currentWind(plan,hud.elapsed);
  function startOrPause(){input.current.clear();
    if(Platform.OS==="web")(document.activeElement as HTMLElement|null)?.blur();
    if(!launched){setLaunched(true);return;}setPaused(p=>!p);
  }
  const objective=flightObjective(plan,hud);
  return <View style={s.wrap}>
    <StoryStage id="skybound-stage" blocked={blocked||!launched||paused} controls={controls} input={input} background={flightPalette(plan).sky}
      camera={{position:[0,plan.altitude+4.1,14.8],fov:56,near:.1,far:360}}
      hud={<View style={s.hud} pointerEvents="box-none">
        <View style={s.row} pointerEvents="box-none">
          <View style={s.objective}>
            <Text style={s.eyebrow}>{gate?"NEXT CHECKPOINT":landing?"LANDING STRIP":"RUNWAY APPROACH"}</Text>
            <Text style={s.objectiveName} numberOfLines={2}>{objective}</Text>
            <Text style={s.muted}>{remaining} m · {gate?"Alt "+Math.round(gate.y-gate.height/2)+"–"+Math.round(gate.y+gate.height/2)+" m":"Brake · descend gently"}</Text>
          </View>
          <Pressable disabled={blocked} accessibilityRole="button" accessibilityLabel={!launched?"Launch flight":paused?"Resume flight":"Pause flight"} nativeID="skybound-launch" onPress={startOrPause}
            style={({pressed})=>[s.launch,pressed&&s.pressed]}><Text style={s.launchText}>{!launched?"Launch flight":paused?"Resume flight":"Ⅱ Pause"}</Text></Pressable>
        </View>
        <View style={s.metrics} pointerEvents="none">
          <Metric title="SPEED" id="skybound-speed" value={Math.round(hud.speed*3.6)+" km/h"}/>
          <Metric title="ALTITUDE" id="skybound-altitude" value={Math.round(hud.y)+" m"}/>
          <Metric title="CHARGE" id="skybound-charge" value={Math.round(hud.charge)+"%"}/>
          <Metric title="GATES" id="skybound-checkpoints" value={hud.checkpoint+" / "+plan.gates.length}/>
        </View>
        <View style={s.status} pointerEvents="none">
          <Text nativeID="skybound-distance" style={s.muted}>{distance} m</Text>
          <Text style={s.muted}>Wind {Math.abs(wind)<.2?"calm":wind>0?"→ "+wind.toFixed(1):"← "+Math.abs(wind).toFixed(1)} m/s</Text>
          {landing?<Text style={s.alert}>Hold Land or brake + dive</Text>:null}
        </View>
      </View>}>
      <FlightLoop plan={plan} live={live} input={input} running={!blocked&&launched&&!paused} onSnapshot={setHUD} win={win} lose={lose}/>
    </StoryStage>
    <Text style={s.help}>Fly through every gold gate. Bank left or right, climb or dive, and brake to approach the runway. Boost uses charge; descending regenerates it. Hold Land (L) over the runway to brake and descend together; steer to keep within the strip.</Text>
  </View>;
}
function Metric({title,id,value}:{title:string;id:string;value:string}){
  return <View style={s.metric}><Text style={s.eyebrow}>{title}</Text><Text style={s.val} nativeID={id}>{value}</Text></View>;
}
export function SkyboundCourier({blocked,saveKey}:CampaignProps){
  return <CampaignFrame blocked={blocked} saveKey={saveKey} id="skybound-courier" title="Skybound Courier" accent="#e7b674"
    chapters={chapters} finale="All five deliveries are complete. The mountain hospital is powered, the settlements are connected, and the old courier route can rest until the next adventure."
    renderStage={({level,blocked:stageBlocked,win,lose})=><FlightStage level={level} blocked={stageBlocked} win={win} lose={lose}/>}/>;
}
const s=StyleSheet.create({
  wrap:{gap:8},hud:{gap:5},row:{flexDirection:"row",alignItems:"flex-start",justifyContent:"space-between",gap:5},
  objective:{backgroundColor:"rgba(13,23,35,.86)",borderColor:"#ac936c",borderWidth:1,borderRadius:7,padding:6,flex:1,minWidth:0},
  objectiveName:{color:"#fff1d3",fontSize:14,fontWeight:"800"},eyebrow:{color:"#e4bd80",fontSize:10,fontWeight:"800"},
  muted:{color:"#e4ddd0",fontSize:11,fontVariant:["tabular-nums"]},launch:{minHeight:44,backgroundColor:"#daa862",borderColor:"#f2d4a3",borderWidth:1,borderRadius:7,paddingHorizontal:9,justifyContent:"center"},
  launchText:{color:"#241d18",fontWeight:"800",fontSize:12},pressed:{opacity:.76},
  metrics:{flexDirection:"row",gap:4},metric:{backgroundColor:"rgba(13,23,35,.83)",borderRadius:6,padding:5,borderWidth:1,borderColor:"#7d7668",flex:1,minWidth:0},
  val:{color:"#fff4dc",fontSize:13,fontWeight:"800",fontVariant:["tabular-nums"]},status:{flexDirection:"row",gap:8,flexWrap:"wrap",backgroundColor:"rgba(13,23,35,.72)",borderRadius:6,paddingHorizontal:6,paddingVertical:3},
  alert:{fontWeight:"800",color:"#ffd194",fontSize:11},help:{color:"#bdcad4",fontSize:12,lineHeight:17},
});
