import { useDuel } from "../club/arenaDuel";
import { StagePoster } from "../StagePoster";
import type { Angle } from "./camera";
import { CameraMenu } from "./CameraMenu";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { actionHeight, actionRailGap, actionRailRight, actionRailTop, portraitStageMinHeight, stageActionLayout } from "./stageActions";
import { Canvas } from "./Canvas";
import { Lane } from "./Lane";
import { advance, markRoll, newMatch, simulate, symbols, totals, type Roll, type Shot } from "./game";
import { effects } from "./sound";
import { GameFrame, MaximizeButton, gameStageFrame } from "../GameFrame";
import { WarmShaders } from "../warmShaders";
import {useCanvasQuality} from "../graphicsQuality";
import { StageNote } from "./StageNote";
import {useSpacebarStartReplay} from "../useSpacebarStartReplay";
import {useGameSession} from "../gameSessionContext";
import {BoostBar} from "../boosts/BoostBar";
import {useBoosts} from "../boosts/useBoosts";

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
    style={({pressed})=>[styles.btn,primary&&styles.primary,pressed&&styles.pressed,disabled&&styles.disabled]}>
    <View pointerEvents="none" style={[styles.btnGloss,primary&&styles.primaryGloss]}/>
    <Text style={[styles.txt,primary&&styles.primaryTxt]}>{title}</Text>
  </Pressable>;
}

type StageIcon = "players" | "replay" | "ball" | "sound";
function StageAction({title,shortTitle,icon,action,disabled=false,compact,width,ballColor,muted}:{
  title:string;shortTitle:string;icon:StageIcon;action:()=>void;disabled?:boolean;
  compact:boolean;width:number;ballColor?:string;muted?:boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{disabled}}
    disabled={disabled} onPress={action} {...(Platform.OS==="web"?{title} as object:{})}
    style={({pressed})=>[styles.stageAction,{width},
      pressed&&styles.pressed,disabled&&styles.disabled]}>
    <View pointerEvents="none" style={styles.actionIcon}>
      <Svg width={18} height={18} viewBox="0 0 24 24">
        {icon==="ball"?<>
          <Circle cx={12} cy={12} r={9.5} fill={ballColor} stroke="#ffe2a8" strokeWidth={1.4}/>
          <Path d="M8 7h.01M13 6h.01M10.5 11h.01" stroke="#19132a" strokeWidth={3} strokeLinecap="round"/>
        </>:<Path
          d={icon==="players"?"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8":icon==="replay"?"M3 12a9 9 0 1 1 2.6 6.4M3 4v8h8":muted?"M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6l-6 6":"M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"}
          stroke="#ffe2a8" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none"/>}
      </Svg>
    </View>
    <Text numberOfLines={1} style={[styles.stageActionText,compact&&styles.stageActionCompactText]}>{shortTitle}</Text>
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

function replayRoll([start,aim,hook,speed,knocked]:number[],rack:number[]) {
  const shot={start,aim,hook,speed};
  const roll=simulate(shot,rack);
  // The server used the accepted count for turn order. Keep it even on a rounding difference.
  if(roll.left.length!==rack.length-knocked){
    roll.left=[...roll.left,...rack.filter(id=>!roll.left.includes(id))].slice(0,rack.length-knocked);
  }
  return {shot,roll};
}

export function StrikeZone({blocked,onRoll,onGameOver}:{
  blocked:boolean;
  onRoll:(report:BowlingReport)=>void;
  onGameOver:(result:BowlingResult)=>Promise<string>;
}) {
  const quality=useCanvasQuality("percentage");
  const duel=useDuel("strike_zone");
  const pending=useRef(false);
  const [submitted,setSubmitted]=useState<number|null>(null);
  const [match,setMatch]=useState(()=>newMatch(duel?2:1));
  const [started,setStarted]=useState(false);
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
  const boosts=useBoosts("strike_zone");
  const [powerRolls,setPowerRolls]=useState(0);
  // The frame before the last open ball, so the Retry boost can put it back.
  const [undo,setUndo]=useState<{match:ReturnType<typeof newMatch>;last:Turn|null;result:string}|null>(null);
  const busy=useRef(false);
  const {width,height}=useWindowDimensions();
  const [stage,setStage]=useState({width:0,height:0});
  const compactCamera=stage.width<560;
  const portraitMin=width<=480&&height>width?portraitStageMinHeight:0;
  const stageHeight=Math.max(205,portraitMin,Math.min(500,height*.46,(width-40)*.8));
  const rail=stageActionLayout(stage.width||width-40,stage.height||stageHeight-6);
  const card=match.cards[match.player];
  const frame=card[card.length-1];
  const applied=match.cards.reduce((n,c)=>n+c.flat().length,0);
  const mine=!duel||duel.seat===match.player;
  const onlineHeld=!!duel?.pauseState;
  const waitingToStart=!duel&&!started;
  const choosingMatch=!duel&&(waitingToStart||reset||match.done);
  const locked=waitingToStart||!!turn||match.done||reset||blocked||!!boosts.pending||onlineHeld||submitted===applied||!mine||
    (!!duel&&(!duel.live||applied!==duel.events.length));
  const scores=match.cards.map(c=>totals(c).reduce<number>((v,n)=>n??v,0));
  const held=blocked||reset;
  const soloStarted=started&&!match.done;
  useGameSession(duel?(duel.live?"online":"idle"):soloStarted?"solo":"idle",{
    runKey:gameRef.current,
    summarize:()=>`${scores[0]} points · Frame ${card.length}`,
  });
  const pauseMotion=duel?onlineHeld:held;
  useEffect(()=>{audio.pause(pauseMotion);},[audio,pauseMotion]);
  useEffect(()=>{
    void AsyncStorage.getItem(BEST).then(v=>setBest(n=>Math.max(n,Number(v)||0))).catch(()=>{});
    return ()=>audio.close();
  },[audio]);

  useEffect(()=>{
    if(!blocked) duel?.ready();
  },[blocked,duel]);

  useEffect(()=>{
    if(!duel?.live||blocked||onlineHeld||busy.current||match.done||applied>=duel.events.length) return;
    pending.current=false;
    busy.current=true;
    // Catch up on a reconnect, then animate the latest accepted ball for both players.
    let current=match;
    for(let i=applied;i<duel.events.length-1;i++){
      current=advance(current,replayRoll(duel.events[i].data,current.rack).roll.left);
    }
    const event=duel.events[duel.events.length-1];
    const {shot,roll}=replayRoll(event.data,current.rack);
    setMatch(current);
    setShot(shot);
    setTurn({roll:markRoll(current,roll),replay:false,color:colors[color]});
    if(sound) audio.roll(roll.impact);
  },[blocked,onlineHeld,duel?.live,duel?.events,duel?.events.length,match,applied,audio,color,sound]);

  function change(key:keyof Shot,delta:number){
    const max=controls.find(c=>c[0]===key)![3];
    setShot(s=>({...s,[key]:Math.max(key==="speed"?22:-max,Math.min(max,Math.round((s[key]+delta)*100)/100))}));
  }
  function launch(replay=false){
    if(waitingToStart||busy.current||reset||blocked||(!replay&&match.done)||(replay&&!last)) return;
    if(duel){
      if(locked||pending.current||replay) return;
      pending.current=true;
      setSubmitted(applied);
      const count=match.rack.length-simulate(shot,match.rack).left.length;
      duel.play([shot.start,shot.aim,shot.hook,shot.speed,count]);
      return;
    }
    busy.current=true;
    const next=replay&&last?{...last,replay:true}:{roll:markRoll(match,simulate(shot,match.rack,powerRolls>0)),replay:false,color:colors[color]};
    setTurn(next);
    if(sound) audio.roll(next.roll.impact);
  }
  function finish(){
    if(!turn||!busy.current) return;
    busy.current=false;
    setTurn(null);
    if(turn.replay) return;
    const {left,gutter,mark}=turn.roll;
    const count=match.rack.length-left.length;
    const next=advance(match,left);
    setResult(gutter?"Gutter ball":mark==="X"?"Strike!":mark==="/"?"Spare!":count===0?"Miss":count+" pin"+(count===1?"":"s")+" down");
    setMatch(next);
    // A strike or spare already counted toward challenges, and the final ball posts the score.
    setUndo(!duel&&!next.done&&mark!=="X"&&mark!=="/"?{match,last,result}:null);
    setPowerRolls(left=>Math.max(0,left-1));
    setLast(turn);
    setShot(initial);
    if(duel){
      duel.progress(summarize(next.cards[duel.seat]).score,next.done);
      return;
    }
    const mine=match.player===0;
    const summary=summarize(next.cards[0]);
    if(mine||next.done) onRoll({
      pins:mine?count:0,strikes:mine&&mark==="X"?1:0,spares:mine&&mark==="/"?1:0,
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
    if(blocked) return;
    setMatch(newMatch(players));setShot(initial);setLast(null);setReset(false);
    setStarted(true);
    setUndo(null);setPowerRolls(0);boosts.newRun();
    setResult("Aim just off center for a strike");
    gameRef.current+=1;setSaveStatus("");
  }
  useEffect(()=>{
    if(Platform.OS!=="web")return;
    function key(e:KeyboardEvent){
      if(locked||blocked||e.altKey||e.ctrlKey||e.metaKey)return;
      // The focused in-stage actions own their keys; arrow navigation must never change aim.
      if((e.target as HTMLElement)?.closest?.("#bowling-stage-actions"))return;
      if(e.key==="ArrowLeft"||e.key==="ArrowRight")change("aim",e.key==="ArrowLeft"?-.1:.1);
      else if(e.code==="Space" && !(e.target as HTMLElement)?.closest?.('button,[role="button"]')){
        if(!e.repeat)launch();
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });

  // First Space starts solo. On the Game over screen it keeps the same number of players.
  useSpacebarStartReplay(!duel&&(waitingToStart||match.done)&&!turn&&!reset,()=>start(match.cards.length),blocked);

  const name=(p:number)=>duel?(p===duel.seat?"You":"Rival"):"Player "+(p+1);
  const outcome=scores.length===1? scores[0]+" / 300":scores[0]===scores[1]?"Tie game":name(scores[0]>scores[1]?0:1)+" wins";
  const playerLabel=duel?name(match.player):`P${match.player+1}`;
  const stageLabel=waitingToStart?"Ready to bowl":turn?.replay?"REPLAY":match.done?"FINAL":
    `${playerLabel}   ·   Frame ${card.length}   ·   Ball ${frame.length+1}`;
  return <GameFrame game="bowling" gap={14}>
    {!waitingToStart&&<View nativeID="bowling-board" style={styles.section}>
    {match.cards.map((c,p)=>{
      const values=totals(c);
      return <View key={p} style={styles.board}>
        <View pointerEvents="none" style={styles.boardSheen}/>
        <View style={styles.row}>
          <Text style={styles.txt}>{!match.done&&match.player===p?"▶  ":""}{name(p)}   ·   {scores[p]}</Text>
          <Text style={styles.gold}>{!duel&&p===0?"Best  "+best:""}</Text>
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
    </View>}
    <View nativeID="bowling-stage" onLayout={e=>{const {width:w,height:h}=e.nativeEvent.layout;setStage({width:w-6,height:h-6});}} style={[styles.stage,{height:stageHeight,minHeight:portraitMin}]}>
      <View nativeID="bowling-playfield" style={[styles.playfield,{marginRight:rail.reservedWidth}]}>
        <StagePoster source={require("../../assets/arena/strike-zone.jpg")} /><Canvas {...quality} camera={{position:[0,2.36,78.3],near:.07,far:125,fov:34}} gl={{antialias:true,alpha:false}} style={{backgroundColor:"#0b0a1c",opacity:0,zIndex:1,position:"relative"}} onCreated={({gl})=>{gl.debug.checkShaderErrors=false;gl.setClearColor("#0b0a1c",1)}}>
        <Lane shot={shot} rack={match.rack} roll={turn?.roll??null} replay={!!turn?.replay}
          color={turn?.color??colors[color]} angle={angle} paused={pauseMotion} onFinish={finish}
          onHit={()=>{if(sound&&turn)audio.hit(turn.roll.contacts.length);}}/>
        <WarmShaders /></Canvas>
      </View>
      <View pointerEvents="none" style={[styles.overlay,{right:compactCamera?112:180}]} {...({dataSet:{laneStatus:""}} as object)}>
        <Text style={styles.chip}>{stageLabel}</Text>
        <StageNote text={waitingToStart||turn||duel&&match.done?"":match.done?outcome:result} style={styles.chip}/>
      </View>
      <View pointerEvents="none" style={styles.stageRim}/>
      <CameraMenu angle={angle} onChange={setAngle} stage={stage} compact={compactCamera} blocked={blocked}/>
      <MaximizeButton />
      <View nativeID="bowling-stage-actions" pointerEvents="box-none"
        style={[styles.actionRail,{width:rail.railWidth}]}>
        {!duel&&!waitingToStart&&<>
          <StageAction icon="players" title={last?"New game":match.cards.length===1?"2 players":"Solo"}
            shortTitle={last?"New game":match.cards.length===1?"2 players":"Solo"}
            disabled={!!turn||reset} action={()=>last?setReset(true):start(match.cards.length===1?2:1)}
            compact={rail.compact} width={rail.buttonWidth}/>
          <StageAction icon="replay" title="Replay" shortTitle="Replay"
            action={()=>launch(true)} disabled={!last||!!turn||reset} compact={rail.compact} width={rail.buttonWidth}/>
        </>}
        <StageAction icon="ball" title={"Ball · "+["Violet","Ocean","Cherry"][color]}
          shortTitle={["Violet","Ocean","Cherry"][color]} ballColor={colors[color]}
          action={()=>setColor((color+1)%3)} disabled={!!turn} compact={rail.compact} width={rail.buttonWidth}/>
        {Platform.OS==="web"&&<StageAction icon="sound" title={sound?"Sound on":"Sound off"}
          shortTitle={sound?"Sound on":"Sound off"} muted={!sound}
          action={()=>{if(sound)audio.close();setSound(!sound);}} compact={rail.compact} width={rail.buttonWidth}/>}
      </View>
    </View>
    <View nativeID="bowling-controls" style={styles.section}>
    {!duel&&match.done&&!turn?<View nativeID="bowling-gameover" style={styles.gameOver}>
      <Text style={styles.gameOverTitle}>Game over</Text>
      <Text style={styles.copy}>{match.cards.length===1?scores[0]+" of 300 points":outcome+" · "+scores.join(" – ")}</Text>
      <Text style={styles.gold}>{saveStatus}</Text>
    </View>:null}
    {choosingMatch&&<View nativeID="bowling-newgame" style={styles.row}>
      <Button title={waitingToStart?"Start game":"Solo"} disabled={blocked||!!turn} action={()=>start(1)} primary/>
      <Button title="2 players" disabled={blocked||!!turn} action={()=>start(2)} primary/>
      {reset&&<Button title="Cancel" action={()=>setReset(false)}/>}
    </View>}
    {!duel&&!choosingMatch&&match.cards.length===1?<BoostBar boosts={boosts} blocked={blocked} controls={{
      retry_shot:{ready:!!undo&&!turn,apply:()=>{if(!undo)return;setMatch(undo.match);setLast(undo.last);setResult(undo.result);setShot(initial);setUndo(null);}},
      power_boost:{ready:!turn,active:powerRolls,apply:()=>setPowerRolls(2)},
    }}/>:null}
    {!choosingMatch&&<>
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
        <Button title={turn?"Rolling…":submitted===applied?"Sending…":!mine?"Rival’s turn":"Roll ball"} primary action={()=>launch()} disabled={locked}/>
        <Button title="Reset aim" action={()=>setShot(initial)} disabled={locked}/>
      </View>
    </>}
     </View>
  </GameFrame>;
}
const styles=StyleSheet.create({
  section:{gap:14},
  gameOver:{backgroundColor:"#241a33",borderRadius:14,borderWidth:1,borderColor:"#e0b066",padding:14,gap:4,alignItems:"center",
    backgroundImage:"linear-gradient(180deg, #33234a 0%, #1d1429 100%)",boxShadow:"0 10px 28px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,226,168,0.25)"},
  gameOverTitle:{color:"#ffe2a8",fontSize:22,fontWeight:"900",letterSpacing:1},
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:6},
  btn:{flex:1,minHeight:42,alignItems:"center",justifyContent:"center",borderRadius:11,paddingHorizontal:2,overflow:"hidden",
    backgroundColor:"#3a2a3c",borderWidth:1,borderColor:"rgba(255,214,160,0.22)",borderBottomWidth:3,borderBottomColor:"#1d1220",
    backgroundImage:"linear-gradient(180deg, #5a4150 0%, #3d2c3c 55%, #2c1f2e 100%)",
    boxShadow:"0 3px 8px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.12)"},
  primary:{flex:2,minHeight:48,borderColor:"#ffe3a6",borderBottomColor:"#a8641c",
    backgroundImage:"linear-gradient(180deg, #ffe0a0 0%, #ffc16b 48%, #f0a040 100%)",
    boxShadow:"0 4px 14px rgba(255,170,70,0.35), inset 0 1px 0 rgba(255,255,255,0.55)"},
  btnGloss:{position:"absolute",top:2,left:6,right:6,height:"42%",borderRadius:9,backgroundImage:"linear-gradient(180deg, rgba(255,255,255,0.16), rgba(255,255,255,0))"},
  primaryGloss:{backgroundImage:"linear-gradient(180deg, rgba(255,255,255,0.5), rgba(255,255,255,0))"},
  pressed:{transform:[{translateY:1}],borderBottomWidth:1,opacity:.92},
  disabled:{opacity:.42},
  txt:{color:"#fff5ee",fontWeight:"800",textAlign:"center",fontSize:13,letterSpacing:.2},
  primaryTxt:{color:"#2a1606",fontSize:17,fontWeight:"900",letterSpacing:.6},
  gold:{color:"#ffce84",fontSize:13,fontWeight:"800",textAlign:"center"},
  copy:{color:"#f8ecdc",lineHeight:21},
  small:{color:"#f6ecdf",fontSize:12,textAlign:"center",fontWeight:"700",letterSpacing:.4},
  board:{backgroundColor:"#221a2c",padding:8,gap:6,borderRadius:14,borderWidth:1,borderColor:"rgba(255,206,132,0.45)",overflow:"hidden",
    backgroundImage:"linear-gradient(180deg, #34263f 0%, #221a2c 45%, #1a1322 100%)",
    boxShadow:"0 8px 22px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,226,168,0.22), inset 0 0 0 3px rgba(20,12,28,0.6)"},
  boardSheen:{position:"absolute",top:0,left:0,right:0,height:2,backgroundImage:"linear-gradient(90deg, rgba(255,206,132,0) 0%, rgba(255,214,150,0.95) 50%, rgba(255,206,132,0) 100%)"},
  cell:{alignItems:"center",borderLeftWidth:1,borderColor:"rgba(255,206,132,0.18)",paddingVertical:3},
  active:{backgroundColor:"#624499",borderRadius:6,backgroundImage:"linear-gradient(180deg, #7d5cc0 0%, #563a8c 100%)",
    boxShadow:"0 0 0 1px rgba(255,214,150,0.55), 0 0 12px rgba(150,110,255,0.45)"},
  frame:{fontSize:10,color:"#ffce84",fontWeight:"800"},
  mark:{fontSize:11,fontWeight:"800",color:"#fff"},
  stage:{...gameStageFrame,backgroundColor:"#161326",
    boxShadow:"0 14px 36px rgba(0,0,0,0.5), 0 0 0 1px rgba(120,80,200,0.25)"},
  playfield:{flex:1,minWidth:0,overflow:"hidden",backgroundColor:"#0b0a1c"},
  actionRail:{position:"absolute",zIndex:4,top:actionRailTop,right:actionRailRight,flexDirection:"row",flexWrap:"wrap",gap:actionRailGap},
  stageAction:{height:actionHeight,flexDirection:"column",alignItems:"center",justifyContent:"center",gap:3,borderRadius:10,
    backgroundColor:"rgba(8,12,24,0.88)",borderWidth:1,borderColor:"rgba(255,207,107,0.55)"},
  actionIcon:{height:18,width:18,alignItems:"center",justifyContent:"center"},
  stageActionText:{color:"#ffe2a8",fontSize:11,fontWeight:"800",textAlign:"center"},
  stageActionCompactText:{fontSize:9,letterSpacing:0},
  stageRim:{position:"absolute",top:0,left:0,right:0,bottom:0,borderRadius:16,borderWidth:1,borderColor:"rgba(255,255,255,0.06)",
    boxShadow:"inset 0 0 60px rgba(5,3,16,0.55), inset 0 1px 0 rgba(255,226,168,0.25)"},
  overlay:{position:"absolute",zIndex:2,top:8,left:8,flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",gap:3},
  chip:{backgroundColor:"rgba(14,10,30,0.78)",color:"#ffebc7",fontSize:12,fontWeight:"800",paddingVertical:6,paddingHorizontal:9,borderRadius:999,
    borderWidth:1,borderColor:"rgba(255,206,132,0.35)",overflow:"hidden"},
});
