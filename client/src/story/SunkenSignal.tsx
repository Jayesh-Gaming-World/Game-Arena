import { useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { CampaignFrame, type CampaignProps } from './CampaignFrame';
import { arrowFor, beaconCount, beginDive, canEnter, directions, diveMove, dives, positionKey, type Direction, type DiveState } from './sunkenSignal';

const ocean = '#0a2330';
const cyan = '#78d5cf';
const amber = '#ffd69a';
const arrows: Record<Direction, string> = { up: '↑', right: '→', down: '↓', left: '←' };
const titleForTile: Record<string, string> = { S:'launch', E:'extraction', B:'beacon', O:'oxygen cache', '#':'reef', '.':'water', '^':'current north', '>':'current east', v:'current south', '<':'current west' };

function DiveMap({ level, state }: { level: number; state: DiveState }) {
  const dive = dives[level], size = 58, offset = 11;
  const coordinates = (x: number, y: number) => [offset + x * size, offset + y * size];
  const [px, py] = coordinates(state.position.x, state.position.y);
  const accessibleMap = dive.rows.map((row, y) => `Row ${y+1}: ${[...row].map((tile,x) => state.position.x===x&&state.position.y===y ? 'submarine' : tile==='B'&&state.beacons.includes(`${x},${y}`) ? 'recovered beacon' : tile==='O'&&state.airUsed ? 'depleted cache' : titleForTile[tile]).join(', ')}`).join('. ');
  return <View accessibilityRole="image" accessibilityLabel={`Dive map. ${accessibleMap}.`} style={styles.map} nativeID="sunken-map">
    <Svg viewBox="0 0 370 370" width="100%" height="100%" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Defs>
        <LinearGradient id="sunkenWater" x1="0%" y1="0%" x2="100%" y2="100%">
          <Stop offset="0" stopColor="#163d4d"/><Stop offset="1" stopColor="#081923"/>
        </LinearGradient>
        <LinearGradient id="sunkenRock" x1="0%" y1="0%" x2="100%" y2="80%">
          <Stop offset="0" stopColor="#446069"/><Stop offset="1" stopColor="#20363e"/>
        </LinearGradient>
        <LinearGradient id="sunkenHull" x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop offset="0" stopColor="#fff1bc"/><Stop offset="0.5" stopColor="#e5b14b"/><Stop offset="1" stopColor="#a46b38"/>
        </LinearGradient>
      </Defs>
      <Rect width="370" height="370" rx="16" fill="url(#sunkenWater)"/>
      {Array.from({length:6}, (_, y) => Array.from({length:6}, (_, x) => {
        const tile = dive.rows[y][x], [left,top] = coordinates(x,y), cx=left+size/2,cy=top+size/2;
        const recovered = state.beacons.includes(positionKey({ x,y }));
        const adjacent = Math.abs(state.position.x-x)+Math.abs(state.position.y-y)===1 && tile!=='#';
        const current=arrowFor(tile);
        return <G key={`${x}-${y}`}>
          <Rect x={left+1} y={top+1} width={size-2} height={size-2} rx={6} fill={adjacent?'#214752':(x+y)%2?'#102d3a':'#13333f'} stroke={adjacent?'#4e8e96':'#2b4c57'} strokeWidth={adjacent?1.5:0.8}/>
          {tile==='.' ? <G opacity={0.32}><Circle cx={left+7+(x*9+y*7)%34} cy={top+10+(x*3+y*11)%33} r={1.5} fill="#9ed5d0"/><Circle cx={left+43} cy={top+45} r={0.8} fill="#9ed5d0"/></G> : null}
          {tile==='#' ? <G>
            <Path d={`M ${left+4} ${top+49} L ${left+8} ${top+16} L ${left+23} ${top+7} L ${left+33} ${top+18} L ${left+48} ${top+13} L ${left+53} ${top+48} Z`} fill="url(#sunkenRock)" stroke="#597681" strokeWidth={1}/>
            <Path d={`M ${left+10} ${top+41} L ${left+20} ${top+24} L ${left+22} ${top+12} M ${left+31} ${top+48} L ${left+31} ${top+26} L ${left+45} ${top+20}`} fill="none" stroke="#76929b" strokeWidth={1.2} opacity={0.65}/>
            <Path d={`M ${left+12} ${top+45} q -5 -16 -2 -23 M ${left+11} ${top+35} q 8 -13 12 -8 M ${left+45} ${top+47} q -10 -18 -3 -24`} fill="none" stroke="#5ca99b" strokeWidth={2} opacity={0.8}/>
          </G> : null}
          {tile==='S' ? <G opacity={0.85}>
            <Rect x={left+13} y={top+11} width={32} height={36} rx={5} fill="none" stroke="#56949e" strokeWidth={1.5} strokeDasharray="3 3"/>
            <Path d={`M ${cx-7} ${cy-5} h14 M ${cx-7} ${cy+1} h14 M ${cx-7} ${cy+7} h14`} stroke="#56949e" strokeWidth={1.5}/>
          </G> : null}
          {tile==='B' ? <G>
            <Circle cx={cx} cy={cy} r={20} fill="none" stroke={recovered?'#446b73':'#d6a751'} strokeWidth={1.2} strokeDasharray="3 4" opacity={0.9}/>
            {recovered ? <Path d={`M${cx-8} ${cy} l5 6 11 -12`} fill="none" stroke="#7eb7ad" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round"/> : <G>
              <Rect x={cx-8} y={cy-12} width={16} height={25} rx={5} fill="#d49b42" stroke="#ffe2a6" strokeWidth={1.2}/>
              <Circle cx={cx} cy={cy-5} r={4} fill="#fff1b5"/>
              <Path d={`M${cx-3} ${cy+6} h6 M${cx} ${cy-13} v-7`} stroke="#ffe8a9" strokeWidth={2} strokeLinecap="round"/>
            </G>}
          </G> : null}
          {tile==='O' ? <G opacity={state.airUsed?0.35:1}>
            <Rect x={cx-11} y={cy-15} width={22} height={31} rx={6} fill="#235743" stroke="#a8e4bd" strokeWidth={1.4}/>
            <Path d={`M${cx-4} ${cy-20} h8 v5 h-8 z`} fill="#a8e4bd"/>
            <Path d={`M${cx-6} ${cy} h12 M${cx} ${cy-6} v12`} stroke="#a8e4bd" strokeWidth={2.6} strokeLinecap="round"/>
          </G> : null}
          {tile==='E' ? <G>
            <Rect x={left+8} y={top+8} width={size-16} height={size-16} rx={8} fill={state.beacons.length===beaconCount(dive)?'#1d523c':'#493827'} stroke={state.beacons.length===beaconCount(dive)?'#a0e4ba':'#d5a36c'} strokeWidth={2.5}/>
            <Path d={`M ${cx-12} ${cy-2} h24 M ${cx-8} ${cy-6} l8 -8 8 8 M ${cx} ${cy-14} v27`} fill="none" stroke={state.beacons.length===beaconCount(dive)?'#c8f5d3':'#f7c58f'} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"/>
          </G> : null}
          {current ? <G transform={`translate(${cx},${cy}) rotate(${tile==='^'?0:tile==='>'?90:tile==='v'?180:270})`}>
            <Path d="M-13 9 V-5 L0 -17 L13 -5 V9 M-9 1 L0 -7 L9 1 M-9 11 L0 3 L9 11" fill="none" stroke="#72b5dd" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"/>
          </G> : null}
        </G>;
      }))}
      <G transform={`translate(${px+size/2},${py+size/2})`}>
        <Circle r={23} fill="#76cfc5" opacity={0.17}/>
        <Circle r={25} fill="none" stroke="#8adbd0" strokeWidth={1.2} strokeDasharray="3 4" opacity={0.9}/>
        <Path d="M-15 1 l-9 -8 v14 z" fill="#e5b14b" stroke="#ffe0a3" strokeWidth={1.2}/>
        <Rect x={-17} y={-9} width={36} height={18} rx={9} fill="url(#sunkenHull)" stroke="#ffe7ac" strokeWidth={1.6}/>
        <Rect x={-4} y={-15} width={12} height={7} rx={2} fill="#d9a34d" stroke="#ffe7ac" strokeWidth={1.2}/>
        <Path d="M2 -15 v-6 h7" fill="none" stroke="#ffe7ac" strokeWidth={1.6} strokeLinecap="round"/>
        <Circle cx={7} cy={0} r={5} fill="#124051" stroke="#f8e3a3" strokeWidth={1.5}/>
        <Circle cx={-6} cy={0} r={3.8} fill="#164b5a" stroke="#f8e3a3" strokeWidth={1.3}/>
        <Path d="M-11 8 h24" stroke="#815c37" strokeWidth={1.5}/>
        <Line x1={20} x2={24} y1={0} y2={0} stroke="#ffefb4" strokeWidth={2} strokeLinecap="round"/>
      </G>
    </Svg>
  </View>;
}

function DiveStage({ level, blocked, win, lose }: { level: number; blocked: boolean; win: () => void; lose: (reason: string) => void }) {
  const dive=dives[level];
  const [state,setState]=useState(()=>beginDive(dive));
  const latest=useRef(state);
  const move=(direction:Direction)=>{
    if(blocked) return;
    const previous=latest.current;
    const next=diveMove(dive,previous,direction);
    if(next===previous) return;
    latest.current=next;
    setState(next);
    if(next.outcome==='won') win();
    else if(next.outcome==='lost') lose(next.message);
  };
  const controlsDisabled=blocked||state.outcome!=='playing';
  const lowAir=state.oxygen<=3;
  const total=beaconCount(dive);
  const action=(direction:Direction)=>{
    const disabled=controlsDisabled||!canEnter(dive,state.position,direction);
    return <Pressable key={direction} accessibilityRole="button" accessibilityLabel={`Move ${direction}`} accessibilityState={{disabled}} disabled={disabled}
      nativeID={`sunken-move-${direction}`} onPress={()=>move(direction)} style={({pressed})=>[styles.control,disabled&&styles.controlDisabled,pressed&&styles.controlPressed]}>
      <Text style={[styles.arrow,disabled&&styles.disabledText]}>{arrows[direction]}</Text><Text style={[styles.direction,disabled&&styles.disabledText]}>{direction}</Text>
    </Pressable>;
  };
  return <View nativeID="sunken-signal-stage" style={styles.stage}>
    <View style={styles.header}>
      <View><Text style={styles.location}>{dive.location}</Text><Text style={styles.depth}>{dive.depth} m BELOW SURFACE</Text></View>
      <View style={styles.beacons}><Text style={styles.beaconValue}>{state.beacons.length}/{total}</Text><Text style={styles.depth}>BEACONS</Text></View>
    </View>
    <View style={styles.oxygenCard}>
      <View style={styles.oxygenLabel}><Text style={styles.metric}>OXYGEN</Text><Text nativeID="sunken-oxygen" style={[styles.oxygenValue,lowAir&&styles.lowAir]}>{state.oxygen} / {dive.oxygen}</Text></View>
      <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Oxygen remaining" accessibilityValue={{min:0,max:dive.oxygen,now:state.oxygen}}>
        <View style={[styles.fill,{width:`${state.oxygen/dive.oxygen*100}%`,backgroundColor:lowAir?'#e49b73':cyan}]}/>
      </View>
    </View>
    <DiveMap level={level} state={state}/>
    <View style={styles.legend}>
      <Text style={styles.legendText}><Text style={{color:amber}}>◆</Text> Beacon</Text>
      <Text style={styles.legendText}><Text style={{color:'#86d3a0'}}>⇧</Text> Extraction</Text>
      {level>=2?<Text style={styles.legendText}><Text style={{color:'#72b5dd'}}>→</Text> Current</Text>:null}
      {level>=3?<Text style={styles.legendText}><Text style={{color:'#a8e4bd'}}>✚</Text> Oxygen</Text>:null}
    </View>
    <Text style={styles.message} accessibilityLiveRegion="polite" nativeID="sunken-status">{state.message}</Text>
    <View style={styles.moveRow}>
      {(['up','left','down','right'] as const).map(action)}
    </View>
    <Text style={styles.hint}>One oxygen unit per move. Currents drift one extra square. {level>=3?'Air caches refill once. ':''}{Platform.OS==='web'?'Tab to a move and press Enter, or tap.':'Tap a direction to navigate.'}</Text>
  </View>;
}

export function SunkenSignal({ blocked, saveKey }: CampaignProps) {
  return <CampaignFrame blocked={blocked} saveKey={saveKey} id="sunken-signal" title="Sunken Signal" accent={cyan}
    chapters={dives} finale="Meridian’s entire crew is home. Nia watches the first sunrise after the rescue as the Lantern's final distress light fades into a welcome green. Every beacon mattered; every choice brought them closer to home."
    renderStage={({ level, blocked, win, lose }) => <DiveStage key={level} level={level} blocked={blocked} win={win} lose={lose}/>}/>;
}

const styles=StyleSheet.create({
  stage:{backgroundColor:'#0b202c',borderRadius:14,borderColor:'#315763',borderWidth:1,padding:8,gap:10},
  header:{flexDirection:'row',justifyContent:'space-between',alignItems:'center',paddingHorizontal:5,gap:8},
  location:{fontSize:19,color:'#ebf7f6',fontWeight:'800'},depth:{fontSize:10,color:'#a2c4c8',fontWeight:'700',letterSpacing:0.8},
  beacons:{alignItems:'flex-end'},beaconValue:{fontSize:22,fontWeight:'900',color:amber},
  oxygenCard:{backgroundColor:ocean,borderColor:'#305560',borderWidth:1,borderRadius:9,padding:8,gap:6},
  oxygenLabel:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},metric:{fontSize:11,fontWeight:'800',letterSpacing:1,color:'#9cbec4'},oxygenValue:{fontWeight:'800',fontSize:14,color:cyan},lowAir:{color:'#ffc09c'},
  track:{height:8,borderRadius:5,backgroundColor:'#1b4050',overflow:'hidden'},fill:{height:'100%',borderRadius:5},
  map:{width:'100%',maxWidth:380,aspectRatio:1,alignSelf:'center',borderRadius:14,overflow:'hidden',borderWidth:1,borderColor:'#42636b'},
  legend:{flexDirection:'row',justifyContent:'center',flexWrap:'wrap',gap:12},legendText:{color:'#bfdbdf',fontSize:11,fontWeight:'600'},
  message:{fontSize:13,lineHeight:18,minHeight:36,color:'#dbece8',textAlign:'center'},
  moveRow:{flexDirection:'row',gap:5,alignSelf:'center',width:'100%',maxWidth:380},
  control:{minWidth:44,minHeight:56,flex:1,borderRadius:10,borderWidth:1,borderColor:'#53858d',alignItems:'center',justifyContent:'center',backgroundColor:'#204653',gap:1},
  controlPressed:{backgroundColor:'#2f6570'},controlDisabled:{backgroundColor:'#112e3a',borderColor:'#284653'},
  arrow:{fontSize:24,lineHeight:28,color:cyan,fontWeight:'900'},direction:{fontSize:11,textTransform:'capitalize',color:'#d7f0ef',fontWeight:'800'},disabledText:{color:'#678991'},
  hint:{fontSize:11,lineHeight:15,color:'#9bbdc3',textAlign:'center',paddingHorizontal:4},
});
