import {useEffect,useRef,useState} from "react";
import {SettingsButton} from "../SettingsPanel";
import {Modal,Platform,Pressable,ScrollView,StyleSheet,Text,View,useWindowDimensions} from "react-native";
import {GameFrame,MaximizeButton} from "../GameFrame";
import {clientPlatform} from "../api";
import type {DailyChallenge,WalletState} from "../wallet";
import {CricketActions,CricketChallenges,CricketLeaderboard,CricketNotice} from "./CricketPanels";
import {cricketScore,loadCricketChallenges,loadCricketIdentity,loadCricketLeaderboard,newShotEventId,recordCricketProgress,submitCricketScore,type CricketIdentity,type CricketLeaderboardEntry} from "./cricketApi";
import Svg,{Circle,Path} from "react-native-svg";
import {Canvas} from "./Canvas";
import {World} from "./World";
import {fielders} from "./Ground";
import {teams,opponent,lineup,type Team} from "./teams";
import {currentRole,type Innings,bowl,computer,delivery,overRows,release,score,sweetSpot,windup,type Overs,type Role,type Play,type Result,type Stroke,type Variation} from "./match";

function Key({text,go,on=false,disabled=false,accent=false}:{text:string;go:()=>void;on?:boolean;disabled?:boolean;accent?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityState={{selected:on}} disabled={disabled} onPress={go}
    style={({pressed})=>[s.key,on&&s.selected,accent&&s.accent,(pressed||disabled)&&{opacity:.52}]}>
    <Text style={[s.label,(on||accent)&&{color:"#071b2e"}]}>{text}</Text>
  </Pressable>;
}

function Shirt({team}:{team:Team}){
  return <Svg width={42} height={42} viewBox="0 0 48 48">
    <Path d="M16 4 Q24 11 32 4 L44 11 39 23 34 20 34 43 14 43 14 20 9 23 4 11Z" fill={team.color} stroke="#ffffff66"/>
    <Path d="M16 4 L24 13 32 4 M6 17 L12 20 M36 20 L42 17 M14 25 L34 17" stroke={team.trim} strokeWidth={4} fill="none"/>
  </Svg>;
}
function Radar({behind}:{behind:boolean}){
  return <View pointerEvents="none" style={{position:"absolute",top:9,right:Platform.OS==="web"?56:9}}>
    <Svg width={66} height={66} viewBox="-62 -62 124 124">
      <Circle r={59} fill="#03203caa" stroke="#ffffffaa" strokeWidth={2}/>
      <Circle r={27} stroke="#ffffff66" fill="none"/>
      <Path d="M0 -15 V15" stroke="#ffdb89" strokeWidth={6}/>
      {fielders.map(([x,z],i)=><Circle key={i} cx={behind?x:-x} cy={behind?z:-z} r={3.6} fill="white"/>)}
    </Svg>
  </View>;
}
function fresh():Play{return {delivery:delivery(0),time:0};}
export function CricketSmash({name,onExit,onSettings}:{name:string;onExit:()=>void;onSettings?:()=>void}){
  const [firstRole,setRole]=useState<Role>("Batting");
  const [opening,setOpening]=useState<Innings|null>(null);
  const role=currentRole(firstRole,opening);
  const [overs,setOvers]=useState<Overs>(2);
  const [home,setHome]=useState(teams[0]);
  const [away,setAway]=useState(()=>opponent(teams[0]));
  const [random,setRandom]=useState(true);
  const [picker,setPicker]=useState<"home"|"away"|null>(null);
  const [showXI,setShowXI]=useState(false);
  const [phase,setPhase]=useState<"setup"|"ready"|"running"|"result">("setup");
  const [results,setResults]=useState<Result[]>([]);
  const [play,setPlay]=useState<Play>(fresh);
  const [variation,setVariation]=useState<Variation>("Pace");
  const [line,setLine]=useState(0);
  const [behind,setBehind]=useState(false);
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
    const points=cricketScore({...totals,overs,won:updated.won,tied:updated.tie,lost:0,battedFirst:battingFirst});
    const id=await who();
    setSaveStatus("Saving score…");
    try{
      await submitCricketScore(id,{player_name:name,score:points,platform:clientPlatform(),...totals,overs,
        result:updated.won?"won":updated.tie?"tied":"lost",batted_first:battingFirst});
      setSaveStatus("Score saved to the Cricket Smash leaderboard · "+points+" pts");
    }catch{setSaveStatus("Could not save score. You can still play again.");}
    if(!id.token&&!id.guestId)return;
    try{
      applyChallenges(await recordCricketProgress(id,{event_id:newShotEventId(),...totals,
        won:updated.won,tied:updated.tie,overs,batted_first:battingFirst,score:points}));
    }catch{
      // Challenge progress is best effort; the match result still stands.
    }
  }
  const {width,height}=useWindowDimensions();
  const bowling=role==="Bowling", running=phase==="running", setup=phase==="setup";
  const xi=lineup(home,name,firstRole==="Bowling");
  const batting=bowling?away:home, fielding=bowling?home:away;
  const batters=bowling?away.players:xi, bowlers=bowling?xi:away.players;
  const game=score(results,overs,role,opening);
  const last=results[results.length-1];
  const current=results.length-(phase==="result"?1:0);
  let striker=0,other=1,unused=2;
  results.slice(0,current).forEach((r,i)=>{
    if(r.out)striker=unused++;
    if(r.runs%2)[striker,other]=[other,striker];
    if((i+1)%6===0)[striker,other]=[other,striker];
  });
  const over=Math.floor(current/6);
  const attack=bowlers.map((p,i)=>({category:p[2],i}))
    .filter(p=>p.category==="Bowl"||p.category==="All")
    .sort((a,b)=>Number(b.category==="Bowl")-Number(a.category==="Bowl"))
    .map(p=>p.i);
  const bowler=bowling&&over%2===0?0:attack[(bowling?Math.floor(over/2):over)%Math.max(2,attack.length)]??10;
  const action=useRef(false);
  const repetition=previous===variation+line?streak+1:0;
  function choose(t:Team){
    if(picker==="home"){
      setHome(t);
      if(random||t===away)setAway(opponent(t));
    }else{setAway(t);setRandom(false);}
    setPicker(null);
  }
  function begin(){openingResults.current=[];reported.current=false;setSaveStatus("");startInnings(null);}
  function startInnings(first:Innings|null){
    setOpening(first);setLine(0);setVariation("Pace");action.current=false;
    setBehind(currentRole(firstRole,first)==="Batting");setResults([]);setPrevious("");setStreak(0);setPlay(fresh());setMeter(0);
    setFeedback("");setLocked(false);setPhase("ready");setShowXI(false);setPicker(null);
  }
  function next(){
    const d=bowling?bowl(variation,line,release):delivery(results.length);
    setPlay({delivery:d,time:0});setMeter(0);setLocked(false);action.current=false;
    setFeedback("");setPhase("running");
  }
  function act(stroke:Stroke){
    if(!running||action.current||play.result)return;
    action.current=true;setLocked(true);
    const at=play.time;
    if(bowling){
      play.delivery=bowl(variation,line,at);
      play.swing=computer(play.delivery,at,repetition);
      setPrevious(variation+line);setStreak(repetition);
      setFeedback(at>=windup?"Auto release":Math.abs(at-release)<.06?"Perfect release":at<release?"Early release":"Late release");
    }else play.swing={stroke,at};
  }
  function tick(t:number){
    if(action.current)return;
    if(bowling&&t>=windup){act("Drive");return;}
    const target=bowling?release:sweetSpot(play.delivery);
    setMeter(Math.min(100,Math.round(75*t/target)));
  }
  function finish(r:Result){
    const played=[...results,r];
    const updated=score(played,overs,role,opening);
    if(updated.done && !opening){
      openingResults.current=played;
      startInnings({runs:updated.runs,lost:updated.lost,deliveries:played.length});
      return;
    }
    if(updated.complete && opening && !reported.current){
      reported.current=true;
      void reportMatch(played,updated,opening);
    }
    setResults(played);setPhase("result");
  }
  useEffect(()=>{
    if(Platform.OS!=="web"||setup)return;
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
  return <GameFrame game="cricket" gap={10}><View nativeID="cricket-base" style={s.base}>
    <CricketNotice text={notice}/>
    <View style={s.row}>
      <Key text={setup?"‹ Arena":"‹ Setup"} go={()=>{if(setup)onExit();else{setOpening(null);setPhase("setup");setPlay(fresh());setResults([]);}}}/>
      <Text style={s.title}>Cricket Smash</Text>
      <View style={s.row}><Key text={help?"Close":"How to play"} go={()=>setHelp(!help)}/>{onSettings?<SettingsButton compact iconOnly={width<520} onPress={onSettings}/>:null}</View>
    </View>
    <CricketActions onLeaderboard={openBoard} onChallenges={openChallenges}/>
    <CricketChallenges open={challengesOpen} challenges={challenges} loading={challengesLoading} error={challengesError} onClose={()=>setChallengesOpen(false)}/>
    {boardOpen?<Modal visible transparent animationType="fade" onRequestClose={()=>setBoardOpen(false)}>
      <View style={s.backdrop}>
        <ScrollView style={{width:"100%",maxWidth:560,maxHeight:"90%"}} contentContainerStyle={{flexGrow:1,justifyContent:"center"}}>
          <CricketLeaderboard entries={board} loading={boardLoading} error={boardError} onBack={()=>setBoardOpen(false)}/>
        </ScrollView>
      </View>
    </Modal>:null}
    {help&&<Text style={s.copy}>Choose who bats first. Both teams play six balls per over unless ten wickets fall. After the first innings, teams swap roles automatically. The higher score wins. Time your tap when the marker reaches green. Drive (D) gives more room for error. Loft (L) can clear the rope for six. A missed ball that hits the stumps costs a wicket. When bowling, vary the line and delivery. Tap Release (D) in green for accuracy. Repeating a delivery helps the batter anticipate it. Ten wickets end the innings.</Text>}
    {setup?<View nativeID="cricket-panel" style={s.panel}>
      <MaximizeButton/>
      <Text style={s.kicker}>MATCH SETUP</Text>
      <View style={s.row}>
        {([home,away]).map((team,i)=><Pressable key={i} accessibilityRole="button" accessibilityLabel={i?"Choose opponent":"Choose your country"}
          style={[s.team,{borderTopColor:team.color}]} onPress={()=>setPicker(picker===(i?"away":"home")?null:i?"away":"home")}>
          <Shirt team={team}/>
          <Text style={s.small}>{i?"OPPONENT":"YOUR TEAM"}</Text>
          <Text style={s.label}>{team.name} ▾</Text>
        </Pressable>)}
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
    </View>:<>
      <View nativeID="cricket-ground" style={[s.field,{height:Math.max(225,Math.min(520,height*.47,(width-40)*.86))}]}>
        <Canvas camera={{position:[0,8,-30],near:.05,far:220,fov:34}} gl={{antialias:true,alpha:false}}>
          <World play={play} behind={behind} running={running} batKit={batting} bowlKit={fielding} onTick={tick} onResult={finish}/>
        </Canvas>
        <Radar behind={behind}/>
        <MaximizeButton/>
        <Text style={s.speed}>{phase==="ready"?role:play.delivery.speed+" km/h"}</Text>
        {phase==="result"&&last&&<View pointerEvents="none" style={s.banner}>
          <Text style={s.big}>{game.done?(game.tie?"MATCH TIED":game.won?"YOU WIN":"YOU LOSE"):last.out?"BOWLED!":last.runs===6?"SIX!":last.runs===4?"FOUR!":last.runs===0?"DOT BALL":last.runs===1?"1 RUN":"2 RUNS"}</Text>
          <Text style={s.label}>{bowling?feedback:last.timing} · {last.out?"Wicket":last.runs+" runs"}</Text>
        </View>}
      </View>
      <View nativeID="cricket-panel" style={[s.panel,{borderLeftColor:batting.color,borderRightColor:fielding.color,borderLeftWidth:6,borderRightWidth:6}]}>
        <View style={s.row}>
          <View style={{flex:1}}><Text style={s.kicker}>{batting.code}   BAT</Text><Text style={s.label}>{batters[striker]?.[0]}</Text></View>
          <View style={{alignItems:"center"}}><Text style={s.big}>{game.runs}/{game.lost}</Text><Text style={s.label}>{Math.floor(results.length/6)}.{results.length%6} / {overs} ov</Text></View>
          <View style={{flex:1,alignItems:"flex-end"}}><Text style={s.kicker}>{fielding.code}   BOWL</Text><Text style={s.label}>{bowlers[bowler][0]}</Text></View>
        </View>
        {opening&&<Text style={s.copy}>1st innings · {fielding.code} {opening.runs}/{opening.lost} in {Math.floor(opening.deliveries/6)}.{opening.deliveries%6} overs</Text>}
        <Text accessibilityLiveRegion="polite" style={s.copy}>
          {game.target===null
            ? "1st innings · "+batting.code+" batting · "+game.remaining+" balls left"
            : game.complete
              ? game.tie?"Scores level":(game.won?home.code:away.code)+" win by "+Math.abs(game.runs-game.target+1)+(Math.abs(game.runs-game.target+1)===1?" run":" runs")
              : "2nd innings · "+(bowling?"You bowl":"You bat")+" · "+batting.code+" "+(game.runs>=game.target?"lead by "+(game.runs-game.target+1)+" · "+game.remaining+" balls left":"need "+(game.target-game.runs)+" off "+game.remaining)+" · Target "+game.target}
        </Text>
        {overRows(results,overs).map((row,index)=>(
          <View key={index} nativeID="cricket-over" style={s.row}>
            <Text style={index===over?s.kicker:s.small}>Over {index+1}</Text>
            {row.map((r,i)=>(
              <Text key={i} style={[s.dot,r&&{backgroundColor:r.out?"#bd2943":r.runs>=4?"#126756":"#285079"},
                !game.done&&index*6+i===results.length&&{backgroundColor:"#276578"}]}>
                {r?r.out?"W":r.runs:"–"}
              </Text>
            ))}
          </View>
        ))}
      </View>
      {running&&<>
        <Text style={s.copy}>{locked?(feedback||"Shot played"):bowling?"Release in the green zone":"Tap Drive or Loft in the green zone"}</Text>
        <View style={s.track}><View style={s.green}/><View style={[s.marker,{left:meter+"%" as `${number}%`}]}/></View>
        <View style={s.row}><Key accent text={bowling?"Release":"Drive"} disabled={locked} go={()=>act("Drive")}/>
          {!bowling&&<Key text="Loft" disabled={locked} go={()=>act("Loft")}/>}</View>
      </>}
      {!running&&!game.done&&<>
        {bowling&&<>
          <View style={s.row}>{(["Pace","Yorker","Spin"] as const).map(v=><Key key={v} text={v} on={v===variation} go={()=>setVariation(v)}/>)}</View>
          <View style={s.row}>{["Left","Middle","Right"].map((v,i)=><Key key={v} text={v} on={line===i-1} go={()=>setLine(i-1)}/>)}</View>
        </>}
        <View style={s.row}><Key accent text={results.length>0&&results.length%6===0?"Start over "+(results.length/6+1):bowling?"Start run-up":results.length?"Next ball":"Face first ball"} go={next}/></View>
      </>}
      {game.complete&&saveStatus?<Text accessibilityLiveRegion="polite" style={s.copy}>{saveStatus}</Text>:null}
      <View style={s.row}>{game.complete&&<Key accent text="Rematch" go={begin}/>}
        <Key text={behind?"View from bowler":"View from batter"} go={()=>setBehind(!behind)}/></View>
    </>}
  </View></GameFrame>;
}
const s=StyleSheet.create({
  base:{gap:10,backgroundColor:"#08192c",padding:10,borderRadius:16},
  panel:{backgroundColor:"#102842",padding:12,gap:10,borderRadius:12},
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:7},
  key:{flex:1,minHeight:44,justifyContent:"center",alignItems:"center",borderRadius:8,backgroundColor:"#234465",padding:5},
  selected:{backgroundColor:"#6fead4"},accent:{backgroundColor:"#ffcf53"},
  label:{color:"#fff",fontWeight:"700",fontSize:13,textAlign:"center"},
  copy:{color:"#cfdfed",fontSize:13,lineHeight:19,textAlign:"center"},
  title:{color:"white",fontSize:20,fontWeight:"900",fontStyle:"italic"},
  kicker:{color:"#80e9df",fontSize:12,letterSpacing:1.4,fontWeight:"800"},
  small:{color:"#a9c4dd",fontSize:11,textAlign:"center"},
  big:{fontSize:23,fontWeight:"900",color:"#ffdb72"},
  team:{flex:1,borderTopWidth:5,backgroundColor:"#081a30",borderRadius:10,alignItems:"center",padding:12,gap:6},
  grid:{flexDirection:"row",flexWrap:"wrap",gap:5},
  option:{width:"48%",borderLeftWidth:5,padding:10,backgroundColor:"#1b3855",borderRadius:4},
  field:{borderRadius:10,overflow:"hidden",backgroundColor:"#16345a"},
  backdrop:{flex:1,backgroundColor:"rgba(20, 10, 6, 0.72)",justifyContent:"center",alignItems:"center",padding:20},
  speed:{position:"absolute",left:9,top:9,fontWeight:"700",color:"white",backgroundColor:"#061630cc",padding:7,borderRadius:6},
  banner:{position:"absolute",bottom:10,alignSelf:"center",backgroundColor:"#061630ea",paddingVertical:7,paddingHorizontal:24,alignItems:"center",borderRadius:8},
  dot:{flex:1,textAlign:"center",backgroundColor:"#081d34",color:"white",paddingVertical:5,borderRadius:6,fontWeight:"700"},
  track:{height:13,borderRadius:8,backgroundColor:"#7d4760",marginHorizontal:4},
  green:{position:"absolute",height:13,left:"71%",width:"8%",backgroundColor:"#30ec95"},
  marker:{position:"absolute",backgroundColor:"white",height:21,width:4,top:-4,marginLeft:-2},
});
