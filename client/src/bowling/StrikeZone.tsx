import { angles, type Angle } from "./camera";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { Canvas } from "./Canvas";
import { Lane } from "./Lane";
import { advance, newMatch, simulate, symbols, totals, type Roll, type Shot } from "./game";
import { effects } from "./sound";
import { GameFrame, MaximizeButton } from "../GameFrame";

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

// One report per real roll (never for replays). Challenges and the leaderboard follow Player 1,
// the person signed in on this device.
export type BowlingReport = {pins:number;strikes:number;spares:number;gameFinished:boolean;score:number};
export type BowlingResult = {score:number;balls:number;marks:number;maxStrikeStreak:number};

function summarize(card:number[][]):BowlingResult {
  const marks=card.flatMap(f=>symbols(f).split(" ").filter(Boolean));
  let run=0,maxStrikeStreak=0;
  marks.forEach(m=>{run=m==="X"?run+1:0;maxStrikeStreak=Math.max(maxStrikeStreak,run);});
  return {
    score:totals(card).reduce<number>((v,n)=>n??v,0),
    balls:marks.length,
    marks:marks.filter(m=>m==="X"||m==="/").length,
    maxStrikeStreak,
  };
}

export function StrikeZone({blocked,onRoll,onGameOver}:{
  blocked:boolean;
  onRoll:(report:BowlingReport)=>void;
  onGameOver:(result:BowlingResult)=>Promise<string>;
}) {
  const [match,setMatch]=useState(()=>newMatch(1));
  const [shot,setShot]=useState(initial);
  const [turn,setTurn]=useState<Turn|null>(null);
  const [last,setLast]=useState<Turn|null>(null);
  const [result,setResult]=useState("Aim just off center for a strike");
  const [best,setBest]=useState(0);
  const [saveStatus,setSaveStatus]=useState("");
  const gameRef=useRef(0);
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
    const mine=match.player===0;
    const mark=mine?symbols(next.cards[0][card.length-1]).split(" ").pop():"";
    const summary=summarize(next.cards[0]);
    if(mine||next.done) onRoll({
      pins:mine?count:0,strikes:mark==="X"?1:0,spares:mark==="/"?1:0,
      gameFinished:next.done,score:summary.score,
    });
    if(next.done){
      const game=gameRef.current;
      setSaveStatus("Saving score…");
      void onGameOver(summary).then(status=>{if(gameRef.current===game)setSaveStatus(status);});
    }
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
    gameRef.current+=1;setSaveStatus("");
  }
  useEffect(()=>{
    if(Platform.OS!=="web")return;
    function key(e:KeyboardEvent){
      if(locked||blocked||e.altKey||e.ctrlKey||e.metaKey)return;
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
  return <GameFrame game="bowling" gap={14}>
    <View nativeID="bowling-board" style={styles.section}>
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
    </View>
    <View nativeID="bowling-stage" style={[styles.stage,{height:Math.max(205,Math.min(500,height*.46,(width-40)*.8))}]}>
      <Canvas camera={{position:[0,2.36,78.3],near:.07,far:125,fov:34}} gl={{antialias:true,alpha:false}}>
        <Lane shot={shot} rack={match.rack} roll={turn?.roll??null} replay={!!turn?.replay}
          color={turn?.color??colors[color]} angle={angle} onFinish={finish}
          onHit={()=>{if(sound&&turn)audio.hit(turn.roll.contacts.length);}}/>
      </Canvas>
      <View pointerEvents="none" style={styles.overlay}>
        <Text style={styles.chip}>{turn?.replay?"REPLAY":match.done?"FINAL":"P"+(match.player+1)+"   ·   Frame "+card.length+"   ·   Ball "+(frame.length+1)}</Text>
        <Text accessibilityLiveRegion="polite" style={styles.chip}>{turn?"":match.done?outcome:result}</Text>
      </View>
      <MaximizeButton />
    </View>
    <View nativeID="bowling-controls" style={styles.section}>
    {match.done&&!turn?<View nativeID="bowling-gameover" style={styles.gameOver}>
      <Text style={styles.gameOverTitle}>Game over</Text>
      <Text style={styles.copy}>{match.cards.length===1?scores[0]+" of 300 points":outcome+" · "+scores.join(" – ")}</Text>
      <Text style={styles.gold}>{saveStatus}</Text>
    </View>:null}
    <View nativeID="bowling-cameras" style={[styles.cameras,width<440&&{flexWrap:"wrap"}]}>
      {angles.map(option=><Pressable key={option} accessibilityRole="button"
        accessibilityLabel={option+" camera"} accessibilityState={{selected:angle===option}}
        style={[styles.camera,width<440&&{minWidth:"25%"},angle===option&&styles.selectedCamera]} onPress={()=>setAngle(option)}>
        <Text style={[styles.cameraLabel,angle===option&&{color:"#19132a"}]}>{option}</Text>
      </Pressable>)}
    </View>
    {reset||match.done?<View nativeID="bowling-newgame" style={styles.row}>
      <Button title="Solo" disabled={!!turn} action={()=>start(1)} primary/>
      <Button title="2 players" disabled={!!turn} action={()=>start(2)} primary/>
      {reset&&<Button title="Cancel" action={()=>setReset(false)}/>}
    </View>:<>
      <View nativeID="bowling-settings" style={styles.row}>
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
      <View nativeID="bowling-roll" style={styles.row}>
        <Button title={turn?"Rolling…":"Roll ball"} primary action={()=>launch()} disabled={locked}/>
        <Button title="Reset aim" action={()=>setShot(initial)} disabled={locked}/>
      </View>
    </>}
    <View nativeID="bowling-replay" style={styles.row}>
      <Button title="Replay" action={()=>launch(true)} disabled={!last||!!turn||reset}/>
      <Button title={last?"New game":match.cards.length===1?"2 players":"Solo"} disabled={!!turn||reset}
        action={()=>last?setReset(true):start(match.cards.length===1?2:1)}/>
    </View>
    <View nativeID="bowling-ball" style={styles.row}>
      <Button title={"Ball · "+["Violet","Ocean","Cherry"][color]} action={()=>setColor((color+1)%3)} disabled={!!turn}/>
      {Platform.OS==="web"&&<Button title={sound?"Sound on":"Sound off"} action={()=>{if(sound)audio.close();setSound(!sound);}}/>}
    </View>
    </View>
  </GameFrame>;
}
const styles=StyleSheet.create({
  section:{gap:14},
  gameOver:{backgroundColor:"#261f2e",borderRadius:10,borderWidth:1,borderColor:"#71527b",padding:12,gap:4,alignItems:"center"},
  gameOverTitle:{color:"#fff0db",fontSize:21,fontWeight:"900"},
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:6},
  btn:{flex:1,minHeight:42,backgroundColor:"#402f33",alignItems:"center",justifyContent:"center",borderRadius:9,paddingHorizontal:2},
  primary:{backgroundColor:"#ffc16b",flex:2,minHeight:48},
  txt:{color:"#fff5ee",fontWeight:"700",textAlign:"center",fontSize:13},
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
  overlay:{position:"absolute",top:8,left:8,right:56,flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",gap:3},
  chip:{backgroundColor:"#150f28cc",color:"#ffebc7",fontSize:12,fontWeight:"700",padding:6,borderRadius:6},
});
