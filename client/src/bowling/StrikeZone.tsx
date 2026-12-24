import { angles, type Angle } from "./camera";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Canvas } from "./Canvas";
import { Lane } from "./Lane";
import { advance, newMatch, simulate, symbols, totals, type Roll, type Shot } from "./game";
import { effects } from "./sound";

const BEST="strike-zone-device-best";
const initial:Shot={start:0,aim:0,hook:0,speed:30};
const colors=["#7939f6","#0286c7","#d82750"];
type Turn={roll:Roll; replay:boolean; color:string};
const controls = [
  ["start","Position",.25,1.5],["aim","Aim",.1,2.6],["hook","Hook",.2,2],["speed","Power",2,38]
] as const;

function Button({title,action,disabled=false,primary=false,label}:{
  title:string;action:()=>void;disabled?:boolean;primary?:boolean;label?:string
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label??title} disabled={disabled} onPress={action}
    style={({pressed})=>[styles.btn,primary&&styles.primary,(disabled||pressed)&&{opacity:.48}]}>
    <Text style={[styles.txt,primary&&{color:"#251537",fontSize:17}]}>{title}</Text>
  </Pressable>;
}

export function StrikeZone({onExit}:{onExit:()=>void}) {
  const [match,setMatch]=useState(()=>newMatch(1));
  const [shot,setShot]=useState(initial);
  const [turn,setTurn]=useState<Turn|null>(null);
  const [last,setLast]=useState<Turn|null>(null);
  const [result,setResult]=useState("Aim just off center for a strike");
  const [best,setBest]=useState(0);
  const [help,setHelp]=useState(false);
  const [angle,setAngle]=useState<Angle>("Classic");
  const [sound,setSound]=useState(true);
  const [color,setColor]=useState(0);
  const [reset,setReset]=useState(false);
  const [audio]=useState(effects);
  const busy=useRef(false);
  const {width,height}=useWindowDimensions();
  const card=match.cards[match.player];
  const frame=card[card.length-1];
  const locked=!!turn||match.done||reset;
  const scores=match.cards.map(c=>totals(c).reduce<number>((v,n)=>n??v,0));
  useEffect(()=>{
    void AsyncStorage.getItem(BEST).then(v=>setBest(n=>Math.max(n,Number(v)||0))).catch(()=>{});
    return ()=>audio.close();
  },[audio]);

  function change(key:keyof Shot,delta:number){
    const max=controls.find(c=>c[0]===key)![3];
    setShot(s=>({...s,[key]:Math.max(key==="speed"?22:-max,Math.min(max,Math.round((s[key]+delta)*100)/100))}));
  }
  function launch(replay=false){
    if(busy.current||reset||(!replay&&match.done)||(replay&&!last)) return;
    busy.current=true;
    const next=replay&&last?{...last,replay:true}:{roll:simulate(shot,match.rack),replay:false,color:colors[color]};
    setTurn(next);
    if(sound) audio.roll(next.roll.impact);
  }
  function finish(){
    if(!turn||!busy.current) return;
    busy.current=false;
    setTurn(null);
    if(turn.replay) return;
    const {left,gutter}=turn.roll;
    const count=match.rack.length-left.length;
    const next=advance(match,left);
    setResult(gutter?"Gutter ball":count===10?"Strike!":!left.length?"Spare!":count===0?"Miss":count+" pin"+(count===1?"":"s")+" down");
    setMatch(next);
    setLast(turn);
    setShot(initial);
    if(next.done){
      const high=Math.max(...next.cards.map(c=>totals(c)[9]??0));
      if(high>best){
        setBest(high);
        void AsyncStorage.setItem(BEST,String(high)).catch(()=>{});
      }
    }
  }
  function start(players:number){
    setMatch(newMatch(players));setShot(initial);setLast(null);setReset(false);
    setResult("Aim just off center for a strike");
  }
  useEffect(()=>{
    if(Platform.OS!=="web")return;
    function key(e:KeyboardEvent){
      if(locked||e.altKey||e.ctrlKey||e.metaKey||help)return;
      if(e.key==="ArrowLeft"||e.key==="ArrowRight")change("aim",e.key==="ArrowLeft"?-.1:.1);
      else if(e.code==="Space" && !(e.target as HTMLElement)?.closest?.('button,[role="button"]')){
        if(!e.repeat)launch();
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });

  const outcome=scores.length===1? scores[0]+" / 300":scores[0]===scores[1]?"Tie game":"Player "+(scores[0]>scores[1]?1:2)+" wins";
  return <>
    <View style={styles.row}>
      <Button title="‹ Arena" action={onExit}/>
      <Text style={styles.title}>Strike Zone</Text>
      <Button title={help?"Close":"How to play"} action={()=>setHelp(!help)}/>
    </View>
    {help&&<Text style={styles.copy}>Set your starting position, aim and hook. The dots show the ball’s path. A red dot means gutter risk. Power changes the speed and impact. Use the arrows to aim and Space to roll, or tap the controls.{"\n"}A strike (X) adds the next two rolls. A spare (/) adds the next roll. Frame 10 awards bonus throws. Two players share the device and alternate after each frame. Best scores are saved on this device.{"\n"}Live switches angles during the roll. Classic follows the ball continuously and swings right during replay. Choose Follow, Rail, Above, Pins or Fixed to stay on one view. You can switch during replays too.</Text>}
    {match.cards.map((c,p)=>{
      const values=totals(c);
      return <View key={p} style={styles.board}>
        <View style={styles.row}>
          <Text style={styles.txt}>{!match.done&&match.player===p?"▶  ":""}Player {p+1}   ·   {scores[p]}</Text>
          <Text style={styles.gold}>{p===0?"Best  "+best:""}</Text>
        </View>
        <View style={{flexDirection:"row"}}>
          {Array.from({length:10},(_,i)=><View key={i} style={[styles.cell,{flex:i===9?1.65:1},!match.done&&match.player===p&&i===c.length-1&&styles.active]}>
            <Text style={styles.frame}>{i+1}</Text>
            <Text numberOfLines={1} adjustsFontSizeToFit style={styles.mark}>{symbols(c[i]??[])||" "}</Text>
            <Text style={styles.mark}>{values[i]??" "}</Text>
          </View>)}
        </View>
      </View>;
    })}
    <View style={[styles.stage,{height:Math.max(205,Math.min(500,height*.46,(width-40)*.8))}]}>
      <Canvas camera={{position:[0,2.36,78.3],near:.07,far:125,fov:34}} gl={{antialias:true,alpha:false}}>
        <Lane shot={shot} rack={match.rack} roll={turn?.roll??null} replay={!!turn?.replay}
          color={turn?.color??colors[color]} angle={angle} onFinish={finish}
          onHit={()=>{if(sound&&turn)audio.hit(turn.roll.contacts.length);}}/>
      </Canvas>
      <View pointerEvents="none" style={styles.overlay}>
        <Text style={styles.chip}>{turn?.replay?"REPLAY":match.done?"FINAL":"P"+(match.player+1)+"   ·   Frame "+card.length+"   ·   Ball "+(frame.length+1)}</Text>
        <Text accessibilityLiveRegion="polite" style={styles.chip}>{turn?"":match.done?outcome:result}</Text>
      </View>
    </View>
    <View style={[styles.cameras,width<440&&{flexWrap:"wrap"}]}>
      {angles.map(option=><Pressable key={option} accessibilityRole="button"
        accessibilityLabel={option+" camera"} accessibilityState={{selected:angle===option}}
        style={[styles.camera,width<440&&{minWidth:"25%"},angle===option&&styles.selectedCamera]} onPress={()=>setAngle(option)}>
        <Text style={[styles.cameraLabel,angle===option&&{color:"#19132a"}]}>{option}</Text>
      </Pressable>)}
    </View>
    {reset||match.done?<View style={styles.row}>
      <Button title="Solo" disabled={!!turn} action={()=>start(1)} primary/>
      <Button title="2 players" disabled={!!turn} action={()=>start(2)} primary/>
      {reset&&<Button title="Cancel" action={()=>setReset(false)}/>}
    </View>:<>
      <View style={styles.row}>
        {controls.map(([key,label,step,max])=><View key={key} style={{flex:1,gap:4}}>
          <Text style={styles.small}>{label}</Text>
          <Text style={styles.gold}>{key==="speed"?(shot.speed*.9).toFixed(1)+" km/h":shot[key]===0?"Center":(shot[key]<0?"L ":"R ")+Math.abs(shot[key]).toFixed(2)}</Text>
          <View style={{flexDirection:"row",gap:2}}>
            {[-1,1].map(d=><Button key={d} label={label+(d<0?" decrease":" increase")} title={d<0?"−":"+"}
              disabled={locked||(d<0?shot[key]<=(key==="speed"?22:-max):shot[key]>=max)}
              action={()=>change(key,d*step)}/>)}
          </View>
        </View>)}
      </View>
      <View style={styles.row}>
        <Button title={turn?"Rolling…":"Roll ball"} primary action={()=>launch()} disabled={locked}/>
        <Button title="Reset aim" action={()=>setShot(initial)} disabled={locked}/>
      </View>
    </>}
    <View style={styles.row}>
      <Button title="Replay" action={()=>launch(true)} disabled={!last||!!turn||reset}/>
      <Button title={last?"New game":match.cards.length===1?"2 players":"Solo"} disabled={!!turn||reset}
        action={()=>last?setReset(true):start(match.cards.length===1?2:1)}/>
    </View>
    <View style={styles.row}>
      <Button title={"Ball · "+["Violet","Ocean","Cherry"][color]} action={()=>setColor((color+1)%3)} disabled={!!turn}/>
      {Platform.OS==="web"&&<Button title={sound?"Sound on":"Sound off"} action={()=>{if(sound)audio.close();setSound(!sound);}}/>}
    </View>
  </>;
}
const styles=StyleSheet.create({
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:6},
  btn:{flex:1,minHeight:42,backgroundColor:"#402f33",alignItems:"center",justifyContent:"center",borderRadius:9,paddingHorizontal:2},
  primary:{backgroundColor:"#ffc16b",flex:2,minHeight:48},
  txt:{color:"#fff5ee",fontWeight:"700",textAlign:"center",fontSize:13},
  title:{color:"#fff0db",fontSize:21,fontWeight:"900"},
  gold:{color:"#ffce84",fontSize:13,fontWeight:"800",textAlign:"center"},
  copy:{color:"#f8ecdc",lineHeight:21},
  small:{color:"#f6ecdf",fontSize:12,textAlign:"center"},
  board:{backgroundColor:"#261f2e",padding:6,gap:5,borderRadius:10},
  cell:{alignItems:"center",borderLeftWidth:1,borderColor:"#59495c",paddingVertical:2},
  active:{backgroundColor:"#624499",borderRadius:5},
  frame:{fontSize:10,color:"#ffce84"},
  mark:{fontSize:11,fontWeight:"700",color:"#fff"},
  cameras:{flexDirection:"row",backgroundColor:"#251e35",padding:3,borderRadius:12},
  camera:{flex:1,alignItems:"center",justifyContent:"center",minHeight:40,borderRadius:9},
  selectedCamera:{backgroundColor:"#82e5ed"},
  cameraLabel:{color:"#e5ddfa",fontSize:12,fontWeight:"700"},
  stage:{overflow:"hidden",borderRadius:14,backgroundColor:"#161326",borderColor:"#71527b",borderWidth:1},
  overlay:{position:"absolute",top:8,left:8,right:8,flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",gap:3},
  chip:{backgroundColor:"#150f28cc",color:"#ffebc7",fontSize:12,fontWeight:"700",padding:6,borderRadius:6},
});
