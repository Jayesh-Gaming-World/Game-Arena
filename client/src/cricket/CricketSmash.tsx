import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { StagePoster } from "../StagePoster";
import {useEffect,useEffectEvent,useRef,useState} from "react";
import {useDuel} from "../club/arenaDuel";
import {GameTabs} from "../GameTabs";
import {Image,type GestureResponderEvent,Modal,Platform,Pressable,ScrollView,StyleSheet,Text,View,useWindowDimensions} from "react-native";
import {GameFrame,MaximizeButton,gameStageFrame} from "../GameFrame";
import {clientPlatform} from "../api";
import type {DailyChallenge,WalletState} from "../wallet";
import type {Progress} from "../challengeQueue";
import {CricketChallenges,CricketLeaderboard,CricketNotice} from "./CricketPanels";
import {cricketScore,loadCricketChallenges,loadCricketIdentity,loadCricketLeaderboard,newShotEventId,submitCricketScore,type CricketIdentity,type CricketLeaderboardEntry} from "./cricketApi";
import Svg,{Circle,Defs,G,LinearGradient,Path,Rect,Stop,Text as SvgText} from "react-native-svg";
import {Canvas} from "./Canvas";
import * as T from "three";
import {World} from "./World";
import {fielders} from "./Ground";
import {teams,opponent,lineup,type Team} from "./teams";
import {releaseEvent,strokeEvent,onlineBall,resolve,contact,variations,playerFigures,formatOvers,coverGap,decisionDelay,fieldTime,fieldPoint,type Field,shotAngle,currentRole,type Innings,bowl,computer,delivery,currentOver,release,score,sweetSpot,windup,type Overs,type Role,type Play,type Result,type Stroke,type Variation, ballsLeft} from "./match";
import { WarmShaders } from "../warmShaders";
import {useGameScene} from "../gameGateContext";
import {useGameSession,useGameSessionVisible} from "../gameSessionContext";
import {BoostBar} from "../boosts/BoostBar";
import {useBoosts} from "../boosts/useBoosts";
import {useCanvasQuality} from "../graphicsQuality";
import {useSpacebarStartReplay} from "../useSpacebarStartReplay";
import {HARDCORE_BADGE,hardcoreRun,points as scorePoints} from "../hardcore";
import {HardcoreBadge,HardcoreToggle} from "../HardcoreControls";

function Key({text,go,on=false,disabled=false,accent=false}:{text:string;go:()=>void;on?:boolean;disabled?:boolean;accent?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityState={{selected:on}} disabled={disabled} onPress={go}
    style={({pressed})=>[s.key,on&&s.selected,accent&&s.accent,pressed&&s.keyPressed,disabled&&s.keyDisabled]}>
    <View pointerEvents="none" style={[s.keyGloss,(on||accent)&&s.keyGlossBright]}/>
    <Text style={[s.label,(on||accent)&&{color:"#071b2e"},accent&&s.accentLabel]}>{text}</Text>
  </Pressable>;
}

// Painted dusk-stadium backdrop used behind the match setup card.
function SetupBackdrop(){
  return <View pointerEvents="none" style={s.setupBackdrop}>
    <Svg width="100%" height="100%" viewBox="0 0 800 260" preserveAspectRatio="xMidYMid slice">
      <Defs>
        <LinearGradient id="cs-setup-sky" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#0a1d45"/>
          <Stop offset="0.55" stopColor="#1d3f7a"/>
          <Stop offset="1" stopColor="#0b2447"/>
        </LinearGradient>
        <LinearGradient id="cs-setup-beam" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#fff7dc" stopOpacity="0.34"/>
          <Stop offset="1" stopColor="#fff7dc" stopOpacity="0"/>
        </LinearGradient>
        <LinearGradient id="cs-setup-grass" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#1f7a45"/>
          <Stop offset="1" stopColor="#0d3d27"/>
        </LinearGradient>
      </Defs>
      <Rect width="800" height="260" fill="url(#cs-setup-sky)"/>
      <Path d="M120 0 L20 260 L250 260 Z" fill="url(#cs-setup-beam)"/>
      <Path d="M680 0 L550 260 L780 260 Z" fill="url(#cs-setup-beam)"/>
      <Path d="M0 118 Q400 70 800 118 L800 170 Q400 128 0 170 Z" fill="#0d2246"/>
      <Path d="M0 124 Q400 78 800 124" stroke="#4fd2ff" strokeWidth="2" fill="none" opacity="0.7"/>
      {Array.from({length:160},(_,i)=>{
        const x=(i*53)%800, y=96+((i*29)%52)-Math.sin((x/800)*Math.PI)*22;
        const c=["#ffd166","#ff6b6b","#f8f9fa","#4dabf7","#63e6be","#f783ac"][i%6];
        return <Circle key={i} cx={x} cy={y} r={2.2} fill={c} opacity={0.85}/>;
      })}
      <Path d="M0 170 Q400 128 800 170 L800 260 L0 260 Z" fill="url(#cs-setup-grass)"/>
      {[0,1,2,3].map(i=><Path key={i} d={"M0 "+(176+i*22)+" Q400 "+(134+i*22)+" 800 "+(176+i*22)} stroke="#ffffff" strokeWidth="10" fill="none" opacity={i%2?0.05:0.09}/>)}
      {[[60,34],[740,34]].map(([x,y])=><G key={x}>
        <Rect x={x-3} y={y} width="6" height="80" fill="#23395f"/>
        <Rect x={x-26} y={y-14} width="52" height="22" rx="3" fill="#fffbe8"/>
        <Circle cx={x} cy={y-3} r="30" fill="#fff4c2" opacity="0.18"/>
      </G>)}
    </Svg>
  </View>;
}

function Shirt({team}:{team:Team}){
  return <Svg width={42} height={42} viewBox="0 0 48 48">
    <Path d="M16 4 Q24 11 32 4 L44 11 39 23 34 20 34 43 14 43 14 20 9 23 4 11Z" fill={team.color} stroke="#ffffff66"/>
    <Path d="M16 4 L24 13 32 4 M6 17 L12 20 M36 20 L42 17 M14 25 L34 17" stroke={team.trim} strokeWidth={4} fill="none"/>
  </Svg>;
}
function FieldEditor({initial,behind,close}:{initial:Field;behind:boolean;close:(field?:Field)=>void}){
  const [draft,setDraft]=useState(initial);
  const [selected,select]=useState(0);
  const drag=useRef(0);
  const {width,height}=useWindowDimensions();
  const size=Math.min(440,width-56,Math.max(180,height-216));
  const sign=behind?1:-1;
  function point({nativeEvent:e}:GestureResponderEvent){
    return [(e.locationX/size-.5)*132*sign,(e.locationY/size-.5)*132*sign];
  }
  function place([x,z]:number[]){
    setDraft(old=>old.map((pos,i)=>i===drag.current?fieldPoint(x,z):pos));
  }
  function start(e:GestureResponderEvent){
    const [x,z]=point(e);
    const distances=draft.map(([a,b])=>Math.hypot(a-x,b-z));
    const nearest=Math.min(...distances);
    if(nearest<7){
      drag.current=distances.indexOf(nearest);
      select(drag.current);
    }else{
      drag.current=selected;
      place([x,z]);
    }
  }
  return <Modal transparent visible onRequestClose={()=>close()}>
    <View style={{flex:1,justifyContent:"center",alignItems:"center",padding:12,backgroundColor:"#031222ed"}}>
      <PanelBackdrop onClose={()=>close()} />
      <View style={[s.panel,s.modalPanel,{width:Math.min(width-24,480),maxHeight:"100%"}]}>
        <PanelHeader label="Close field placement" onClose={()=>close()}>
          <Text style={s.kicker}>FIELD PLACEMENT</Text>
          <Text style={s.title}>Set field · #{selected+1}</Text>
        </PanelHeader>
        <ScrollView contentContainerStyle={{gap:10}}>
          <Text style={s.copy}>Drag a fielder or select one and tap the grass. Cover gaps to stop ground shots.</Text>
          <View style={{alignSelf:"center",width:size,height:size,...Platform.select({web:{touchAction:"none"}})}}
            onStartShouldSetResponder={()=>true} onResponderGrant={start}
            onResponderMove={e=>place(point(e))} onResponderTerminationRequest={()=>false}>
            <View pointerEvents="none">
              <Svg width={size} height={size} viewBox="-66 -66 132 132">
                <Defs>
                  <LinearGradient id="cs-field-grass" x1="0" y1="0" x2="0" y2="1">
                    <Stop offset="0" stopColor="#1c8a5e"/>
                    <Stop offset="1" stopColor="#0c5238"/>
                  </LinearGradient>
                </Defs>
                <Circle r={64} fill="#071a2e" stroke="#ffcf53" strokeOpacity={0.35} strokeWidth={.6}/>
                {[58,50,42,34].map(r=><Circle key={r} r={r} fill="none" stroke="#ffffff" strokeOpacity={0.05} strokeWidth={4}/>)}
                <Circle r={58} fill="url(#cs-field-grass)" stroke="#ffcf53" strokeWidth={1.4}/>
                <Circle r={57} fill="none" stroke="#fff4c2" strokeOpacity={0.35} strokeWidth={.4}/>
                <Circle r={27} fill="#ffffff" fillOpacity={0.07} stroke="#c4ffe0" strokeOpacity={0.7} strokeDasharray="2 2" strokeWidth={.6}/>
                <Rect x={-2.2} y={-19.5} width={4.4} height={21} rx={.6} fill="#d8b27a" stroke="#f1d7a6" strokeWidth={.3}/>
                <Path d={`M0 0V${-18*sign}`} stroke="#dbba81" strokeWidth={4}/>
                <Circle r={2} fill="white"/>
                <Circle cy={-18*sign} r={2} fill="#fa7272"/>
                {draft.map(([x,z],i)=><Circle key={i} cx={sign*x} cy={sign*z} r={5}
                  fill={selected===i?"#ffcf53":"#09233d"} stroke={selected===i?"#fff6d6":"white"} strokeWidth={selected===i?1.2:.6}/>)}
                {draft.map(([x,z],i)=>selected===i?<Circle key={"sel"+i} cx={sign*x} cy={sign*z} r={7.4} fill="none" stroke="#ffcf53" strokeOpacity={0.55} strokeWidth={.8}/>:null)}
                {draft.map(([x,z],i)=><SvgText key={i} x={sign*x} y={sign*z+2} fontSize={6} fontWeight="bold"
                  textAnchor="middle" fill={selected===i?"#09233d":"white"}>{i+1}</SvgText>)}
              </Svg>
            </View>
          </View>
          <Text style={s.copy}>White · Batter     Red · Bowler</Text>
          <View style={s.row}>
            <Key text="Reset" go={()=>setDraft(fielders)}/>
            <Key text="Cancel" go={()=>close()}/>
            <Key accent text="Apply" go={()=>close(draft)}/>
          </View>
        </ScrollView>
      </View>
    </View>
  </Modal>;
}

function Radar({behind,fielders,paused}:{behind:boolean;fielders:Field;paused:boolean}){
  const previous=useRef(fielders);
  const pausedRef=useRef(paused);
  pausedRef.current=paused;
  const [from,setFrom]=useState(fielders);
  const [progress,setProgress]=useState(1);
  useEffect(()=>{
    if(previous.current===fielders)return;
    setFrom(previous.current);
    previous.current=fielders;
    setProgress(0);
    let frame:number, elapsed=0, previousFrame=performance.now();
    function animate(now:number){
      if(!pausedRef.current)elapsed+=Math.max(0,now-previousFrame);
      previousFrame=now;
      const t=Math.min(1,elapsed/1250);
      if(!pausedRef.current)setProgress(t*t*(3-2*t));
      if(t<1)frame=requestAnimationFrame(animate);
    }
    frame=requestAnimationFrame(animate);
    return ()=>cancelAnimationFrame(frame);
  },[fielders]);
  const sign=behind?1:-1;
  const moving=progress<1;
  const size=moving?104:82;
  return <View pointerEvents="none" style={{position:"absolute",zIndex:2,top:9,right:Platform.OS==="web"?56:9,alignItems:"center"}}>
    <Svg width={size} height={size} viewBox="-62 -62 124 124">
      <Circle r={59} fill="#03203cd9" stroke={moving?"#ffcf53":"#ffffffaa"} strokeWidth={2}/>
      <Circle r={27} stroke="#ffffff66" fill="none"/>
      <Path d={`M0 0V${-18*sign}`} stroke="#ffdb89" strokeWidth={6}/>
      {moving&&fielders.map(([x,z],i)=>{
        const [a,b]=from[i];
        if(x===a&&z===b)return null;
        return <Path key={i} d={`M${sign*a} ${sign*b}L${sign*x} ${sign*z}`}
          stroke="#ffcf53" strokeWidth={2.5} strokeDasharray="4 3"/>;
      })}
      {fielders.map(([x,z],i)=>{
        const [a,b]=from[i];
        const highlight=moving&&(x!==a||z!==b);
        return <Circle key={i} cx={sign*(a+(x-a)*progress)} cy={sign*(b+(z-b)*progress)}
          r={highlight?6:3.6} fill={highlight?"#ffcf53":"white"}/>;
      })}
    </Svg>
    {moving&&<Text style={{color:"#ffcf53",backgroundColor:"#03203c",fontSize:11,fontWeight:"800",paddingHorizontal:5}}>FIELD SHIFT</Text>}
  </View>;
}
function ShotStick({aim,behind,onAim,disabled}:{
  aim?:number; behind:boolean; onAim:(angle?:number)=>void; disabled:boolean;
}){
  const angle=(aim??0)+(behind?0:Math.PI);
  const x=aim===undefined?0:32*Math.sin(angle);
  const y=aim===undefined?0:-32*Math.cos(angle);
  function move({nativeEvent:{locationX,locationY}}:GestureResponderEvent){
    if(!disabled)onAim(shotAngle(locationX-52,locationY-52,behind));
  }
  return <View nativeID="cricket-aim" style={{position:"absolute",zIndex:2,left:10,bottom:8,opacity:disabled ? .5 : 1}}>
    <View accessibilityLabel="Shot direction. Drag to aim, tap center for automatic."
      style={{width:104,height:104,...Platform.select({web:{touchAction:"none"}})}}
      onStartShouldSetResponder={()=>!disabled} onResponderGrant={move}
      onResponderMove={move} onResponderTerminationRequest={()=>false}>
      <View pointerEvents="none">
        <Svg width={104} height={104} viewBox="-52 -52 104 104">
          <Circle r={50} fill="#061930cc" stroke="#a4ede4" strokeWidth={2}/>
          <Circle r={32} stroke="#ffffff55" fill="none"/>
          <Path d="M0 -47V-38 M0 38V47 M-47 0H-38 M38 0H47" stroke="white" strokeWidth={3}/>
          <Path d={`M0 0L${x} ${y}`} stroke="#ffcf53" strokeWidth={5}/>
          <Circle r={5} fill="white"/>
          <Circle cx={x} cy={y} r={13} stroke="white" strokeWidth={2} fill="#ffcf53"/>
        </Svg>
      </View>
    </View>
    <Text pointerEvents="none" style={{alignSelf:"center",backgroundColor:"#061930dd",color:"white",fontSize:11,fontWeight:"800",paddingHorizontal:7,borderRadius:5}}>
      {aim===undefined?"DRAG TO AIM":"AIM SET"}
    </Text>
  </View>;
}

function TimingBar({meter,locked,bowling,status}:{meter:number;locked:boolean;bowling:boolean;status:string}){
  const x=24+Math.max(0,Math.min(100,meter))*9.52;
  return <View nativeID="cricket-meter" style={{width:"100%"}}>
    <Svg width="100%" viewBox="0 0 1000 104">
      <Defs>
        <LinearGradient id="cricket-meter-track" x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor="#d63a35"/>
          <Stop offset="0.27" stopColor="#f08a2c"/>
          <Stop offset="0.43" stopColor="#f6cf4a"/>
          <Stop offset="0.5" stopColor="#f9e27a"/>
          <Stop offset="0.57" stopColor="#f6cf4a"/>
          <Stop offset="0.73" stopColor="#f08a2c"/>
          <Stop offset="1" stopColor="#d63a35"/>
        </LinearGradient>
        <LinearGradient id="cricket-meter-sweet" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#b6ffc4"/>
          <Stop offset="0.5" stopColor="#46d86a"/>
          <Stop offset="1" stopColor="#1d9c48"/>
        </LinearGradient>
        <LinearGradient id="cricket-meter-gloss" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#ffffff" stopOpacity="0.45"/>
          <Stop offset="0.5" stopColor="#ffffff" stopOpacity="0.06"/>
          <Stop offset="1" stopColor="#000000" stopOpacity="0.3"/>
        </LinearGradient>
      </Defs>
      <Rect x="2" y="2" width="996" height="100" rx="22" fill="rgba(8, 12, 24, 0.86)" stroke="rgba(255, 207, 107, 0.75)" strokeWidth="1.5"/>
      <SvgText x="28" y="29" fill="#ffe2a8" fontSize="17" fontWeight="900" letterSpacing="2.5">{bowling?"RELEASE TIMING":"SHOT TIMING"}</SvgText>
      <SvgText x="972" y="29" fill={locked?"#8ff0a4":"#b8c8ee"} fontSize="16" fontWeight="700" textAnchor="end">{status}</SvgText>
      <Rect x="16" y="44" width="968" height="42" rx="21" fill="#05070f" stroke="rgba(255, 255, 255, 0.18)"/>
      <Rect x="24" y="50" width="952" height="30" rx="15" fill="url(#cricket-meter-track)"/>
      {[0.125,0.25,0.375,0.625,0.75,0.875].map(mark=><Rect key={mark} x={24+mark*952-1} y="57" width="2" height="16" fill="rgba(20, 8, 0, 0.45)"/>)}
      <Rect x={24+0.71*952} y="46" width={0.08*952} height="38" rx="8" fill="url(#cricket-meter-sweet)" stroke="#eafff0" strokeWidth="1.5"/>
      <Rect x={24+0.75*952-1} y="51" width="2" height="28" fill="rgba(4, 50, 20, 0.75)"/>
      <Rect x="24" y="50" width="952" height="30" rx="15" fill="url(#cricket-meter-gloss)"/>
      <G transform={"translate("+x+" 0)"}>
        <Rect x="-10" y="40" width="20" height="50" rx="10" fill="rgba(255, 255, 255, 0.22)"/>
        <Rect x="-4.5" y="42" width="9" height="46" rx="4.5" fill="#ffffff" stroke="#2a1a05" strokeWidth="1.5"/>
        <Path d="M-10 33 L10 33 L0 45 Z" fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2"/>
        <Path d="M-10 97 L10 97 L0 85 Z" fill="#ffd86b" stroke="#2a1a05" strokeWidth="1.2"/>
      </G>
    </Svg>
  </View>;
}
function fresh():Play{return {delivery:delivery(0),time:0};}
type BattingCard=Innings & {team:Team; card:ReturnType<typeof playerFigures>["card"]};

function Scoreboard({current,first,close}:{current:BattingCard;first:BattingCard|null;close:()=>void}){
  const [previous,setPrevious]=useState(false);
  const innings=previous&&first?first:current;
  const {team,card,runs,lost,deliveries}=innings;
  return <Modal transparent visible onRequestClose={close}>
    <View style={{flex:1,justifyContent:"center",alignItems:"center",padding:12,backgroundColor:"#031222ed"}}>
      <PanelBackdrop onClose={close} />
      <View style={[s.panel,s.modalPanel,{width:"100%",maxWidth:570,maxHeight:"94%",borderTopWidth:5,borderColor:team.color}]}>
        <View style={s.row}>
          <Shirt team={team}/>
          <View style={{flex:1}}>
            <Text style={s.kicker}>SCOREBOARD</Text>
            <Text style={s.title}>{team.name}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={close} style={({pressed})=>[s.closePill,pressed&&{opacity:.6}]}>
            <Text style={s.label}>Close</Text>
          </Pressable>
        </View>
        {first&&<View style={s.row}>
          <Key text={"1st · "+first.team.code} on={previous} go={()=>setPrevious(true)}/>
          <Key text={"2nd · "+current.team.code} on={!previous} go={()=>setPrevious(false)}/>
        </View>}
        <View style={[s.row,{paddingHorizontal:9}]}>
          <Text style={[s.kicker,{flex:1}]}>BATTER</Text>
          <Text style={s.column}>Runs</Text><Text style={s.column}>Balls</Text>
        </View>
        <ScrollView style={{flexShrink:1}} contentContainerStyle={{gap:3}}>
          {card.map((entry,i)=>{
            const unused=entry.status==="Did not bat";
            return <View key={i} style={[s.row,{padding:8,borderRadius:6,backgroundColor:i%2?"#0e243d":"#173453",borderLeftWidth:3,borderLeftColor:unused?"transparent":entry.status==="Not out"?"#6fead4":"#ff7b7d"}]}>
              <Text style={[s.small,{width:17}]}>{i+1}</Text>
              <View style={{flex:1}}>
                <Text style={[s.label,{textAlign:"left"}]}>{team.players[i][0]}</Text>
                <Text style={[s.small,{textAlign:"left",color:unused?"#a9c4dd":entry.status==="Not out"?"#80e9df":"#ffadae"}]}>{entry.status}</Text>
              </View>
              <Text style={[s.column,s.figures]}>{unused?"–":entry.runs}</Text>
              <Text style={s.column}>{unused?"–":entry.balls}</Text>
            </View>;
          })}
        </ScrollView>
        <View style={[s.row,s.totalRow]}>
          <Text style={s.label}>{formatOvers(deliveries)} overs</Text>
          <Text style={s.big}>Total {runs}/{lost}</Text>
        </View>
      </View>
    </View>
  </Modal>;
}

type Props={name:string;blocked:boolean;onExit:()=>void;onSettings:()=>void;onFeedback:()=>void;reportProgress:(report:Progress)=>boolean;progressWallet?:WalletState};
export function CricketSmash(props:Props){
  const duel=useDuel("cricket");
  return <CricketMatch key={duel?.room??"solo"} {...props} duel={duel}/>;
}

function CricketMatch({name,blocked,onExit,onSettings,onFeedback,duel,reportProgress,progressWallet}:Props & {duel:ReturnType<typeof useDuel>}){
  const visible=useGameSessionVisible();
  const quality=useCanvasQuality("percentage");
  const [firstRole,setRole]=useState<Role>(duel?.seat===1?"Bowling":"Batting");
  const [opening,setOpening]=useState<BattingCard|null>(null);
  const [showCard,setShowCard]=useState(false);
  const role=currentRole(firstRole,opening);
  const [overs,setOvers]=useState<Overs>(2);
  // The switch arms the next match; runHardcore is locked in when that match starts.
  const [armed,setArmed]=useState(false);
  const [runHardcore,setRunHardcore]=useState(false);
  const [home,setHome]=useState(teams[duel?.seat??0]);
  const [away,setAway]=useState(()=>duel?teams[1-duel.seat]:opponent(teams[0]));
  const [random,setRandom]=useState(true);
  const [picker,setPicker]=useState<"home"|"away"|null>(null);
  const [showXI,setShowXI]=useState(false);
  const [phase,setPhase]=useState<"setup"|"ready"|"running"|"playback"|"result">(duel?"ready":"setup");
  const [results,setResults]=useState<Result[]>([]);
  const [play,setPlay]=useState<Play>(fresh);
  const [variation,setVariation]=useState<Variation>("Pace");
  const [line,setLine]=useState(0);
  const [field,setField]=useState(fielders);
  const [editing,setEditing]=useState(false);
  const [aim,setAim]=useState<number>();
  const [behind,setBehind]=useState(duel?.seat===0);
  const [help,setHelp]=useState(false);
  const [meter,setMeter]=useState(0);
  const [locked,setLocked]=useState(false);
  const [previous,setPrevious]=useState("");
  const [streak,setStreak]=useState(0);
  const [feedback,setFeedback]=useState("");
  // Leaderboard and daily challenges, kept inside Cricket Smash.
  const identity=useRef<Promise<CricketIdentity>|null>(null);
  const openingResults=useRef<Result[]>([]);
  const reported=useRef(false);
  const [boardOpen,setBoardOpen]=useState(false);
  const [board,setBoard]=useState<CricketLeaderboardEntry[]>([]);
  const [boardLoading,setBoardLoading]=useState(false);
  const [boardError,setBoardError]=useState(false);
  const [challengesOpen,setChallengesOpen]=useState(false);
  const [challenges,setChallenges]=useState<DailyChallenge[]>([]);
  const [challengesLoading,setChallengesLoading]=useState(false);
  const [challengesError,setChallengesError]=useState(false);
  const [saveStatus,setSaveStatus]=useState("");
  const [notice,setNotice]=useState("");
  function who(){if(!identity.current)identity.current=loadCricketIdentity();return identity.current;}
  useEffect(()=>{void refreshChallenges();},[]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(""),4000);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    if(!progressWallet)return;
    setChallenges(progressWallet.challenges??[]);setChallengesError(false);
  },[progressWallet]);
  async function refreshChallenges(){
    setChallengesLoading(true);
    try{
      const id=await who();
      if(!id.token&&!id.guestId)return;
      applyChallenges(await loadCricketChallenges(id));
    }catch{
      setChallengesError(true);
    }finally{setChallengesLoading(false);}
  }
  function applyChallenges(next:WalletState){
    setChallenges(next.challenges??[]);setChallengesError(false);
    const completed=next.newly_completed??[];
    if(completed.length===1)setNotice(completed[0].name+" challenge complete · +"+completed[0].reward_ac);
    else if(completed.length>1)setNotice(completed.map(c=>c.name).join(", ")+" complete · +"+completed.reduce((n,c)=>n+c.reward_ac,0));
  }
  async function refreshBoard(){
    setBoardLoading(true);
    try{setBoard(await loadCricketLeaderboard(await who()));setBoardError(false);}
    catch{setBoardError(true);}
    finally{setBoardLoading(false);}
  }
  function openBoard(){setBoardOpen(true);void refreshBoard();}
  function openChallenges(){setChallengesOpen(true);void refreshChallenges();}
  // A finished match: save the leaderboard score and count it toward today's challenges.
  async function reportMatch(played:Result[],updated:ReturnType<typeof score>,first:Innings){
    const battingFirst=firstRole==="Batting";
    const batting=battingFirst?openingResults.current:played;
    const totals={
      runs:battingFirst?first.runs:updated.runs,
      sixes:batting.filter(r=>!r.out&&r.runs===6).length,
      fours:batting.filter(r=>!r.out&&r.runs===4).length,
      wickets:battingFirst?updated.lost:first.lost,
    };
    const points=scorePoints(cricketScore({...totals,overs,won:updated.won,tied:updated.tie,lost:0,battedFirst:battingFirst}),hardcore);
    reportProgress({game:"cricket",data:{event_id:newShotEventId(),...totals,
      won:updated.won,tied:updated.tie,overs,batted_first:battingFirst,score:points}});
    setSaveStatus("Saving score…");
    try{
      const id=await who();
      await submitCricketScore(id,{player_name:name,score:points,platform:clientPlatform(),...totals,overs,
        result:updated.won?"won":updated.tie?"tied":"lost",batted_first:battingFirst});
      setSaveStatus("Score saved to the Cricket Smash leaderboard · "+points+" pts"+(hardcore?" (2× Hardcore)":""));
    }catch{setSaveStatus("Could not save score. You can still play again.");}

  }
  const {width,height}=useWindowDimensions();
  const bowling=role==="Bowling", running=phase==="running"||phase==="playback", setup=phase==="setup";
  // Feedback, Settings and other app modals arrive as blocked; Cricket's own overlays hold play too.
  const boosts=useBoosts("cricket_smash");
  const [powerBalls,setPowerBalls]=useState(0);
  const held=blocked||help||boardOpen||challengesOpen||showCard||editing||!!duel?.pauseState||!!boosts.pending;
  function retryBall(){
    setResults(results.slice(0,-1));setPlay(fresh());setFeedback("");setLocked(false);setMeter(0);setPhase("ready");
  }
  useGameScene(!setup);
  useEffect(()=>{if(duel&&!blocked)duel.ready();},[duel,blocked]);
  const xi=duel?home.players:lineup(home,name,firstRole==="Bowling");
  const batting=bowling?away:home, fielding=bowling?home:away;
  const batters=bowling?away.players:xi, bowlers=bowling?xi:away.players;
  const matchOvers=duel?1:overs;
  const hardcore=hardcoreRun(runHardcore,!!duel);
  const game=score(results,matchOvers,role,opening,hardcore);
  // Your leaderboard points so far for the Hardcore badge. The win or tie bonus lands when the match ends.
  const myBalls=(firstRole==="Batting")===!opening?results:opening?openingResults.current:[];
  const myPoints=scorePoints(cricketScore({runs:myBalls.reduce((n,r)=>n+r.runs,0),sixes:myBalls.filter(r=>!r.out&&r.runs===6).length,
    won:game.complete&&game.won,tied:game.complete&&game.tie,fours:0,lost:0,wickets:0,overs,battedFirst:firstRole==="Batting"}),hardcore);
  useGameSession(duel?(duel.live?"online":"idle"):!setup&&!game.complete?"solo":"idle",{
    summarize:()=>`${hardcore?HARDCORE_BADGE+" · ":""}${game.runs}/${game.lost} · ${formatOvers(results.length)} overs`,
  });
  const eventIndex=((opening?6:0)+results.length)*2;
  const events=duel?.events;
  const waitAt=duel&&phase==="running"?(bowling?windup:contact(play.delivery)):undefined;
  const over=currentOver(results,game.done);
  const last=results[results.length-1];
  const suggested=bowling&&phase==="result"?coverGap(field,results):field;
  const attack=bowlers.map((p,i)=>({category:p[2],i}))
    .filter(p=>p.category==="Bowl"||p.category==="All")
    .sort((a,b)=>Number(b.category==="Bowl")-Number(a.category==="Bowl"))
    .map(p=>p.i);
  const bowlerForOver=(over:number)=>duel?attack[0]:bowling&&over%2===0?0:attack[(bowling?Math.floor(over/2):over)%Math.max(2,attack.length)]??10;
  function battingCard(played:Result[],totals:ReturnType<typeof score>):BattingCard{
    return {team:{...batting,players:batters},runs:totals.runs,lost:totals.lost,
      deliveries:played.length,card:playerFigures(played,bowlerForOver,true).card};
  }
  const {striker,other,bowler,bat,figures}=playerFigures(results,bowlerForOver,phase==="result");
  const action=useRef(false);
  const repetition=previous===variation+line?streak+1:0;
  function choose(t:Team){
    if(picker==="home"){
      setHome(t);
      if(random||t===away)setAway(opponent(t));
    }else{setAway(t);setRandom(false);}
    setPicker(null);
  }
  function begin(){boosts.newRun();setPowerBalls(0);openingResults.current=[];reported.current=false;setSaveStatus("");setRunHardcore(hardcoreRun(armed,!!duel));startInnings(null);}
  function startInnings(first:BattingCard|null){
    setField(fielders);setAim(undefined);setOpening(first);setLine(0);setVariation("Pace");action.current=false;
    setBehind(currentRole(firstRole,first)==="Batting");setResults([]);setPrevious("");setStreak(0);setPlay(fresh());setMeter(0);
    setFeedback("");setLocked(false);setPhase("ready");setShowXI(false);setPicker(null);
  }
  function next(){
    if(held||game.done||running)return;
    if(duel&&(!duel.live||!bowling||duel.events.length!==eventIndex))return;
    const d=bowling?bowl(variation,line,release):delivery(results.length);
    setPlay({delivery:d,time:0});setMeter(0);setLocked(false);action.current=false;
    setFeedback("");setPhase("running");
  }
  function act(stroke:Stroke){
    if(held||!running||action.current||play.result)return;
    if(duel&&(!duel.live||phase==="playback"))return;
    action.current=true;setLocked(true);
    const at=play.time;
    if(duel){
      if(bowling){
        const event=releaseEvent(variation,line,at);
        play.delivery=onlineBall(event).delivery;
        duel.play(event);
        setFeedback("Waiting for the batter…");
      }else{
        const event=at>=contact(play.delivery)?strokeEvent():strokeEvent(stroke,at,aim);
        play.swing=onlineBall(duel.events[eventIndex].data,event).swing;
        duel.play(event);
        setFeedback(event[0]?"Shot played":"No shot");
      }
      return;
    }
    if(bowling){
      play.delivery=bowl(variation,line,at);
      play.swing=computer(play.delivery,at,repetition);
      setPrevious(variation+line);setStreak(repetition);
      setFeedback(at>=windup?"Auto release":Math.abs(at-release)<.06?"Perfect release":at<release?"Early release":"Late release");
    }else{
      play.swing={stroke,at,aim,power:powerBalls>0};
      setPowerBalls(left=>Math.max(0,left-1));
    }
  }
  function tick(t:number){
    const caught=play.result?.caught;
    if(caught && fieldTime(play)>=caught.at){
      setFeedback(fieldTime(play)-caught.at<decisionDelay?"Howzat!":"OUT · Caught");
    }
    if(action.current)return;
    if(bowling&&t>=windup){act("Drive");return;}
    if(duel&&!bowling&&t>=contact(play.delivery)){act("Drive");return;}
    const target=bowling?release:sweetSpot(play.delivery);
    setMeter(Math.min(100,Math.round(75*t/target)));
  }
  function finish(r:Result){
    const played=[...results,r];
    const updated=score(played,matchOvers,role,opening,hardcore);
    if(duel)duel.progress(bowling?(opening?.runs??0):updated.runs,updated.complete);
    if(updated.done && !opening){
      openingResults.current=played;
      if(hardcore&&!bowling&&updated.lost>=updated.wickets)setNotice("Your only wicket fell. Now defend your total.");
      startInnings(battingCard(played,updated));
      return;
    }
    if(!duel && updated.complete && opening && !reported.current){
      reported.current=true;
      void reportMatch(played,updated,opening);
    }
    if(!duel&&!bowling&&!updated.done)setField(coverGap(field,played));
    setResults(played);setPhase("result");
  }
  // The bowler chooses the ball first. The batter plays that exact
  // delivery locally, so network latency never moves the timing window.
  const sent=duel?.live&&!held&&!game.complete&&phase!=="playback"?events?.[eventIndex]:undefined;
  const reply=events?.[eventIndex+1];
  const syncBall=useEffectEvent(()=>{
    if(!sent)return;
    const ball=onlineBall(sent.data,reply?.data);
    if(reply){
      if(!running){
        // Rejoin from the event history without replaying prior animations.
        finish(resolve(ball.delivery,ball.swing,fielders));
        return;
      }
      action.current=true;
      setLocked(true);
      setPlay({...ball,time:play.time});
      setPhase("playback");
      if(bowling)setFeedback(ball.swing?.stroke??"No shot");
    }else if(!running){
      action.current=bowling;
      setLocked(bowling);
      setFeedback(bowling?"Waiting for the batter…":"");
      setMeter(0);
      setPlay({...ball,time:bowling?windup:0});
      setPhase("running");
    }
  });
  // Apply network updates at a frame boundary with the latest delivery clock.
  useEffect(()=>{
    if(!sent||(running&&!reply))return;
    const frame=requestAnimationFrame(()=>syncBall());
    return ()=>cancelAnimationFrame(frame);
  },[sent,reply,running]);
  useEffect(()=>{
    if(Platform.OS!=="web"||setup||held)return;
    function key(e:KeyboardEvent){
      if(e.repeat||e.ctrlKey||e.metaKey||e.altKey)return;
      if(e.code==="KeyD")act("Drive");
      if(e.code==="KeyL"&&!bowling)act("Loft");
      if(e.code==="Space"&&!(e.target as HTMLElement)?.closest?.('button,[role="button"]')){
        e.preventDefault();
        if(running)act("Drive");else if(!game.done)next();
      }
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });
  // Space starts the match from Match setup and plays a rematch once the match is complete.
  // Between balls Space keeps its normal job (next ball / drive).
  useSpacebarStartReplay(!duel&&(setup||game.complete),begin,held);
  return <GameFrame game="cricket" gap={10}><View nativeID="cricket-base" style={s.base}>
    <CricketNotice text={notice}/>
    <GameTabs
      id="cricket-topbar"
      title="Cricket Smash"
      onArena={onExit}
      onLeaderboard={openBoard}
      onFeedback={onFeedback}
      onChallenges={openChallenges}
      onSettings={onSettings}
      onHowToPlay={()=>setHelp(true)}
      extra={duel||setup?null:{label:"Match setup",onPress:()=>{setOpening(null);setPhase("setup");setPlay(fresh());setResults([]);}}}
    />
    <CricketChallenges open={visible&&challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={()=>setChallengesOpen(false)}/>
    {visible&&boardOpen?<Modal visible transparent animationType="fade" onRequestClose={()=>setBoardOpen(false)}>
      <View style={s.backdrop}>
        <PanelBackdrop onClose={()=>setBoardOpen(false)} />
        <CricketLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={()=>setBoardOpen(false)}/>
      </View>
    </Modal>:null}
    {visible&&help?<Modal visible transparent animationType="fade" onRequestClose={()=>setHelp(false)}>
      <View style={s.backdrop}>
        <PanelBackdrop onClose={()=>setHelp(false)} />
        <View style={[s.panel,{width:"100%",maxWidth:620,maxHeight:"90%",borderWidth:1,borderColor:"rgba(255, 207, 107, 0.45)"}]}>
          <Text style={s.kicker}>HOW TO PLAY</Text>
          <PanelHeader label="Close how to play" onClose={() => setHelp(false)}>
            <Text style={s.title}>How to play Cricket Smash</Text>
          </PanelHeader>
          <ScrollView style={{flexShrink:1}}>{duel?<Text style={s.copy}>Each side bats for six balls. Pick a delivery and line, start your run-up and tap Release in the green. When batting, aim before your opponent releases, then tap Drive or Loft in the green. Both players see the same ball and field. The higher score wins after both overs.</Text>:
          <Text style={[s.copy,{textAlign:"left"}]}>Choose who bats first. Both teams play six balls per over unless ten wickets fall. After the first innings, teams swap roles automatically. The higher score wins. Drag the joystick to aim anywhere, even behind you. Release to keep your aim across balls. Tap the center for automatic direction. Time your tap when the marker reaches green. Drive (D) gives more room for error. Loft (L) can clear the rope for six. A fielder who catches it before the first bounce can appeal for a wicket. A missed ball that hits the stumps costs a wicket. Both teams run automatically. Fielders chase ground shots and throw to the end where they have the best chance of a run-out. Only completed runs count on a run-out. After a boundary or three runs in the same area within six balls, watch the radar for a field change. When bowling, tap Close gap to accept the suggested move or Set field to place players yourself. Vary the line and delivery. Tap Release (D) in green for accuracy. Repeating a delivery helps the batter anticipate it. Ten wickets end the innings. Solo Hardcore: switch it on in Match setup to bat with a single wicket and score double leaderboard points. The computer still has ten.</Text>}</ScrollView>
          <View style={s.row}><Key accent text="Close" go={()=>setHelp(false)}/></View>
        </View>
      </View>
    </Modal>:null}
    {setup?<View nativeID="cricket-panel" style={[s.panel,s.setupPanel]}>
      <SetupBackdrop/>
      <MaximizeButton/>
      <View style={s.setupHeading}>
        <Text style={s.kicker}>MATCH SETUP</Text>
        <Text style={s.setupTitle}>Choose your sides</Text>
      </View>
      <View style={s.row}>
        {([home,away]).map((team,i)=><Pressable key={i} accessibilityRole="button" accessibilityLabel={i?"Choose opponent":"Choose your country"}
          style={({pressed})=>[s.team,{borderTopColor:team.color},picker===(i?"away":"home")&&s.teamOpen,pressed&&{opacity:.85}]} onPress={()=>setPicker(picker===(i?"away":"home")?null:i?"away":"home")}>
          <Shirt team={team}/>
          <Text style={s.small}>{i?"OPPONENT":"YOUR TEAM"}</Text>
          <Text style={s.label}>{team.name} ▾</Text>
        </Pressable>)}
        <View pointerEvents="none" style={s.vsBadge}><Text style={s.vsText}>VS</Text></View>
      </View>
      {picker&&<ScrollView style={{maxHeight:215}} nestedScrollEnabled>
        <View style={s.grid}>{teams.filter(t=>picker==="home"||t!==home).map(t=>
          <Pressable accessibilityRole="button" key={t.code} style={[s.option,{borderLeftColor:t.color}]} onPress={()=>choose(t)}>
            <Text style={s.label}>{t.name}</Text>
          </Pressable>)}</View>
      </ScrollView>}
      <View style={s.row}>
        <Key text={random?"Shuffle opponent":"Random opponent"} go={()=>{setRandom(true);setPicker(null);const pool=teams.filter(t=>t!==home&&t!==away);setAway(pool[Math.floor(Math.random()*pool.length)]);}}/>
        <Key text={showXI?"Hide teams":"Playing XI"} on={showXI} go={()=>setShowXI(!showXI)}/>
      </View>
      <Text style={s.copy}>Playing as {xi[0][0]}  ·  {home.code}</Text>
      {showXI&&<>
        <View style={[s.row,{alignItems:"flex-start"}]}>{[xi,away.players].map((list,i)=><View style={{flex:1,gap:6}} key={i}>
          <Text style={s.kicker}>{i?away.code:home.code}</Text>
          {list.map(([n,points,cat])=><View key={n}>
            <Text style={s.label}>{n}</Text><Text style={s.small}>{cat}{points?" · "+points:""}</Text>
          </View>)}
        </View>)}</View>
        <Text style={s.copy}>Men’s T20I points by category · Dec 2026. Bat and All updated Dec 22, Bowl Dec 15. Squad indicates an unrated World Cup selection. These are game lineups.</Text>
      </>}
      <View style={s.row}>{(["Batting","Bowling"] as const).map(r=><Key key={r} text={r==="Batting"?"Bat first":"Bowl first"} on={firstRole===r} go={()=>setRole(r)}/>)}</View>
      <View style={s.row}>{([2,4,6] as const).map(n=><Key key={n} text={n+" overs"} on={overs===n} go={()=>setOvers(n)}/>)}</View>
      <Text style={s.copy}>{bowling?away.code:home.code} bat first · {overs} overs ({overs*6} balls) per team</Text>
      <View style={s.row}><Key accent text="Start match" go={begin}/></View>
      {!duel&&<HardcoreToggle value={armed} onChange={setArmed}/>}
    </View>:<>
      <View nativeID="cricket-ground" style={[s.field,{height:Math.max(225,Math.min(520,height*.47,(width-40)*.86))}]}>
        <StagePoster source={require("../../assets/arena/cricket-smash.jpg")} /><Canvas {...quality} camera={{position:[0,8,-30],near:.05,far:220,fov:34}} gl={{antialias:true,alpha:false,toneMapping:T.ACESFilmicToneMapping,toneMappingExposure:1.02}} style={{backgroundColor:"#16345a",opacity:0,zIndex:1,position:"relative"}} onCreated={({gl})=>{gl.debug.checkShaderErrors=false;gl.setClearColor("#14213f",1)}}>
          <World fielders={field} play={play} behind={behind} running={running&&(!duel||duel.live)} paused={held} releasedSoloBowling={!duel&&bowling&&locked} waitAt={waitAt} batKit={batting} bowlKit={fielding} onTick={tick} onResult={finish}/>
        <WarmShaders /></Canvas>
        <Radar key={role} fielders={field} behind={behind} paused={held}/>
        <MaximizeButton/>
        {hardcore&&<View pointerEvents="none" style={s.hardcoreDock}><HardcoreBadge id="cricket-hardcore-badge" detail={myPoints+" PTS"}/></View>}
        {!bowling&&!game.done&&<ShotStick behind={behind} aim={aim} onAim={setAim} disabled={(running&&locked)||!!(duel&&!duel.live)}/>}
        <Text style={[s.speed,phase!=="ready"&&s.speedLive]}>{phase==="ready"?role.toUpperCase():play.delivery.speed+" km/h"}</Text>
        {running&&play.result?.caught&&fieldTime(play)>=play.result.caught.at&&feedback&&<Text accessibilityLiveRegion="polite"
          style={[s.speed,{top:undefined,bottom:12,right:12,left:undefined,color:"#ffcf53",fontSize:18}]}>{feedback}</Text>}
        {phase==="result"&&last&&<View pointerEvents="none" style={s.banner}>
          <Text style={s.big}>{game.done?(game.tie?"MATCH TIED":game.won?"YOU WIN":"YOU LOSE"):last.out?(last.caught?"CAUGHT!":last.chase?"RUN OUT!":"BOWLED!"):last.runs===6?"SIX!":last.runs===4?"FOUR!":last.runs===0?"DOT BALL":last.runs===1?"1 RUN":"2 RUNS"}</Text>
          <Text style={s.label}>{last.caught?`Caught by #${last.fielder}`:last.chase?`#${last.fielder} → ${last.chase.end===1?"Keeper":"Bowler"} · ${last.out?(batters[last.chase.reserve?other:striker]?.[0]??"Run out"):"Safe"}`:bowling?feedback:last.timing} · {last.out&&!last.chase?"Wicket":last.runs+(last.runs===1?" run":" runs")}</Text>
        </View>}
      </View>
      <View nativeID="cricket-actions" style={{gap:10}}>
      {/* Delivery timing and the action that begins a delivery belong immediately beside the pitch.
          Score details and boosts are secondary; they must never push a timed target below the fold. */}
      {running&&<>
        <TimingBar meter={meter} locked={locked} bowling={bowling} status={locked?(feedback||(bowling?"Released":"Shot played")):(bowling?"Release in the green":"Stop it in the green")}/>
        <View style={s.row}><Key accent text={bowling?"Release":"Drive"} disabled={locked||!!(duel&&!duel.live)} go={()=>act("Drive")}/>
          {!bowling&&<Key text="Loft" disabled={locked||!!(duel&&!duel.live)} go={()=>act("Loft")}/>}</View>
      </>}
      {!running&&!game.done&&<>
        {duel&&!bowling?<Text style={s.copy}>You bat · Aim now. The delivery starts when your opponent releases.</Text>:
          <View style={s.row}><Key accent disabled={!!duel&&!duel.live} text={results.length>0&&results.length%6===0?"Start over "+over.number:bowling?"Start run-up":results.length?"Next ball":"Face first ball"} go={next}/></View>}
      </>}
      <View nativeID="cricket-panel" style={[s.panel,{borderLeftColor:batting.color,borderRightColor:fielding.color,borderLeftWidth:6,borderRightWidth:6}]}>
        <View style={s.row}>
          <View style={{flex:1}}><Text style={s.kicker}>{batting.code}   BAT</Text><Text style={s.label}>{batters[striker]?.[0]} <Text style={s.figures}>{bat.runs} ({bat.balls})</Text></Text></View>
          <View style={{alignItems:"center"}}><Text style={s.big}>{game.runs}/{game.lost}</Text><Text style={s.label}>{formatOvers(results.length)} / {matchOvers} ov</Text></View>
          <View style={{flex:1,alignItems:"flex-end"}}><Text style={s.kicker}>{fielding.code}   BOWL</Text><Text style={[s.label,{textAlign:"right"}]}>{bowlers[bowler][0]} <Text style={s.figures}>{formatOvers(figures.balls)} ov · {figures.wickets} W</Text></Text></View>
        </View>
        {opening&&<Text style={s.copy}>1st innings · {fielding.code} {opening.runs}/{opening.lost} in {formatOvers(opening.deliveries)} overs</Text>}
        <Text accessibilityLiveRegion="polite" style={s.copy}>
          {game.target===null
            ? "1st innings · "+batting.code+" batting · "+ballsLeft(game.remaining)
            : game.complete
              ? game.tie?"Scores level":(game.won?home.code:away.code)+" win by "+Math.abs(game.runs-game.target+1)+(Math.abs(game.runs-game.target+1)===1?" run":" runs")
              : "2nd innings · "+(bowling?"You bowl":"You bat")+" · "+batting.code+" "+(game.runs>=game.target?"lead by "+(game.runs-game.target+1)+" · "+ballsLeft(game.remaining):"need "+(game.target-game.runs)+" off "+game.remaining)+" · Target "+game.target}
        </Text>
        <View nativeID="cricket-over" style={s.row}>
          <Text style={s.kicker}>Over {over.number}</Text>
          {over.balls.map((r,i)=>(
            <Text key={i} style={[s.dot,r&&{backgroundColor:r.out?"#bd2943":r.runs>=4?"#126756":"#285079"},
              !game.done&&i===results.length%6&&{backgroundColor:"#276578"}]}>
              {r?r.out?"W":r.runs:"–"}
            </Text>
          ))}
        </View>
      </View>
      {!duel&&!setup&&!game.done&&<BoostBar boosts={boosts} blocked={blocked} controls={{
        retry_shot:{ready:!running&&phase==="result"&&results.length>0,apply:retryBall},
        ...(bowling?{}:{power_boost:{ready:!running,active:powerBalls,apply:()=>setPowerBalls(3)}}),
      }}/>}
      {!running&&!game.done&&<>
        {bowling&&<>
          {visible&&editing&&<FieldEditor initial={field} behind={behind} close={updated=>{
            if(updated)setField(updated);
            setEditing(false);
          }}/>}
          {!duel&&<View style={s.row}>
            <Key text="Set field" go={()=>setEditing(true)}/>
            {suggested!==field&&<Key text="Close gap" go={()=>setField(suggested)}/>}
          </View>}
          <View style={s.row}>{variations.map(v=><Key key={v} text={v} on={v===variation} go={()=>setVariation(v)}/>)}</View>
          <View style={s.row}>{["Left","Middle","Right"].map((v,i)=><Key key={v} text={v} on={line===i-1} go={()=>setLine(i-1)}/>)}</View>
        </>}
      </>}
      {hardcore&&game.complete&&<View style={s.hardcoreResult}><HardcoreBadge id="cricket-result-badge" detail={myPoints+" PTS"}/></View>}
      {game.complete&&saveStatus?<Text accessibilityLiveRegion="polite" style={s.copy}>{saveStatus}</Text>:null}
      {visible&&showCard&&<Scoreboard current={battingCard(results,game)} first={opening} close={()=>setShowCard(false)}/>}
      <View style={s.row}>
        {!running&&<Key text="Scoreboard" go={()=>setShowCard(true)}/>}
        {!duel&&game.complete&&<Key accent text="Rematch" go={begin}/>}
        <Key text={behind?"View from bowler":"View from batter"} go={()=>setBehind(!behind)}/></View>
      {!duel&&game.complete&&<HardcoreToggle value={armed} onChange={setArmed}/>}
      </View>
    </>}
  </View></GameFrame>;
}
const s=StyleSheet.create({
  hardcoreDock:{position:"absolute",zIndex:2,left:9,top:42},
  hardcoreResult:{flexDirection:"row",justifyContent:"center"},
  column:{width:43,textAlign:"right",color:"white",fontWeight:"700",fontVariant:["tabular-nums"]},
  figures:{color:"#ffcf53",fontWeight:"800",fontVariant:["tabular-nums"]},
  base:{gap:10,backgroundColor:"#08192c",padding:10,borderRadius:18,borderWidth:1,borderColor:"rgba(255, 207, 107, 0.16)",
    backgroundImage:"linear-gradient(180deg, #0c2340 0%, #071628 100%)",boxShadow:"0 18px 48px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.05)"},
  panel:{backgroundColor:"#102842",padding:12,gap:10,borderRadius:14,borderWidth:1,borderColor:"rgba(140, 190, 240, 0.14)",
    backgroundImage:"linear-gradient(180deg, #153254 0%, #0e243d 100%)",boxShadow:"inset 0 1px 0 rgba(255,255,255,0.06)"},
  modalPanel:{borderColor:"rgba(255, 207, 107, 0.45)",boxShadow:"0 24px 60px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,207,107,0.12), inset 0 1px 0 rgba(255,255,255,0.08)"},
  setupPanel:{...gameStageFrame,padding:10,paddingTop:16,paddingBottom:14,boxShadow:"0 18px 44px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,226,168,0.18)"},
  setupBackdrop:{position:"absolute",top:0,left:0,right:0,bottom:0,opacity:.55},
  setupHeading:{alignItems:"center",gap:2},
  setupTitle:{color:"#fff4dc",fontSize:24,fontWeight:"900",letterSpacing:.4,textShadowColor:"rgba(0,0,0,0.55)",textShadowOffset:{width:0,height:2},textShadowRadius:8},
  teamOpen:{borderColor:"#ffcf53",boxShadow:"0 0 0 2px rgba(255,207,83,0.45), 0 10px 26px rgba(0,0,0,0.45)"},
  vsBadge:{position:"absolute",left:"50%",marginLeft:-17,top:"50%",marginTop:-17,width:34,height:34,borderRadius:17,alignItems:"center",justifyContent:"center",
    backgroundColor:"#ffcf53",borderWidth:2,borderColor:"#fff1c2",backgroundImage:"linear-gradient(180deg, #ffe49a 0%, #f2b63c 100%)",boxShadow:"0 4px 14px rgba(0,0,0,0.5)"},
  vsText:{color:"#1b1204",fontWeight:"900",fontSize:12,letterSpacing:.5},
  closePill:{paddingVertical:8,paddingHorizontal:14,borderRadius:999,borderWidth:1,borderColor:"rgba(255,207,107,0.45)",backgroundColor:"rgba(8,20,38,0.7)"},
  totalRow:{padding:10,borderRadius:10,backgroundColor:"#08192c",borderWidth:1,borderColor:"rgba(255,207,107,0.3)",backgroundImage:"linear-gradient(90deg, #08192c 0%, #123055 50%, #08192c 100%)"},
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:7},
  key:{flex:1,minHeight:44,justifyContent:"center",alignItems:"center",borderRadius:11,backgroundColor:"#234465",padding:5,overflow:"hidden",
    borderWidth:1,borderColor:"rgba(170, 210, 255, 0.22)",borderBottomWidth:3,borderBottomColor:"#0c2238",
    backgroundImage:"linear-gradient(180deg, #33597f 0%, #234465 55%, #1b3856 100%)",
    boxShadow:"0 3px 8px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.12)"},
  keyGloss:{position:"absolute",top:2,left:6,right:6,height:"42%",borderRadius:8,backgroundImage:"linear-gradient(180deg, rgba(255,255,255,0.14), rgba(255,255,255,0))"},
  keyGlossBright:{backgroundImage:"linear-gradient(180deg, rgba(255,255,255,0.45), rgba(255,255,255,0))"},
  keyPressed:{transform:[{translateY:1}],borderBottomWidth:1,opacity:.92},
  keyDisabled:{opacity:.5},
  selected:{backgroundColor:"#6fead4",borderColor:"#c9fff4",borderBottomColor:"#1f8f7c",
    backgroundImage:"linear-gradient(180deg, #9df5e6 0%, #6fead4 55%, #45cdb6 100%)",boxShadow:"0 3px 12px rgba(80,230,205,0.35), inset 0 1px 0 rgba(255,255,255,0.55)"},
  accent:{backgroundColor:"#ffcf53",borderColor:"#ffe9a8",borderBottomColor:"#b07a14",
    backgroundImage:"linear-gradient(180deg, #ffe39a 0%, #ffcf53 52%, #f2b234 100%)",boxShadow:"0 4px 16px rgba(255,190,70,0.38), inset 0 1px 0 rgba(255,255,255,0.6)"},
  accentLabel:{fontWeight:"900",letterSpacing:.4},
  label:{color:"#fff",fontWeight:"700",fontSize:13,textAlign:"center"},
  copy:{color:"#cfdfed",fontSize:13,lineHeight:19,textAlign:"center"},
  title:{color:"white",fontSize:20,fontWeight:"900",fontStyle:"italic"},
  kicker:{color:"#80e9df",fontSize:12,letterSpacing:1.4,fontWeight:"800"},
  small:{color:"#a9c4dd",fontSize:11,textAlign:"center"},
  big:{fontSize:23,fontWeight:"900",color:"#ffdb72"},
  team:{flex:1,borderTopWidth:5,borderWidth:1,borderColor:"rgba(160,200,240,0.16)",backgroundColor:"#081a30",borderRadius:14,alignItems:"center",padding:12,gap:6,
    backgroundImage:"linear-gradient(180deg, rgba(16, 44, 78, 0.92) 0%, rgba(6, 20, 38, 0.92) 100%)",boxShadow:"0 8px 22px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.08)"},
  grid:{flexDirection:"row",flexWrap:"wrap",gap:5},
  option:{width:"48%",borderLeftWidth:5,padding:10,backgroundColor:"#1b3855",borderRadius:8,borderWidth:1,borderColor:"rgba(160,200,240,0.14)",
    backgroundImage:"linear-gradient(180deg, #24476b 0%, #18324e 100%)"},
  field:{...gameStageFrame,backgroundColor:"#16345a",boxShadow:"0 12px 30px rgba(0,0,0,0.45)"},
  backdrop:{flex:1,backgroundColor:"rgba(20, 10, 6, 0.72)",justifyContent:"center",alignItems:"center",padding:20},
  speed:{position:"absolute",zIndex:2,left:9,top:9,fontWeight:"800",color:"#eaf6ff",backgroundColor:"rgba(4, 14, 30, 0.78)",paddingVertical:6,paddingHorizontal:10,borderRadius:999,
    borderWidth:1,borderColor:"rgba(160, 220, 255, 0.35)",overflow:"hidden",letterSpacing:.8,fontSize:12},
  speedLive:{color:"#ffe2a8",borderColor:"rgba(255, 207, 107, 0.55)"},
  banner:{position:"absolute",zIndex:3,bottom:10,alignSelf:"center",backgroundColor:"rgba(4, 14, 30, 0.9)",paddingVertical:8,paddingHorizontal:26,alignItems:"center",borderRadius:14,
    borderWidth:1,borderColor:"rgba(255, 207, 107, 0.55)",boxShadow:"0 10px 26px rgba(0,0,0,0.5)"},
  dot:{flex:1,textAlign:"center",backgroundColor:"#081d34",color:"white",paddingVertical:5,borderRadius:8,fontWeight:"800",borderWidth:1,borderColor:"rgba(160,200,240,0.12)"},
  track:{height:13,borderRadius:8,backgroundColor:"#7d4760",marginHorizontal:4},
  green:{position:"absolute",height:13,left:"71%",width:"8%",backgroundColor:"#30ec95"},
  marker:{position:"absolute",backgroundColor:"white",height:21,width:4,top:-4,marginLeft:-2},
});
