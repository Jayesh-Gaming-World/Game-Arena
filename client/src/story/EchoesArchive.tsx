import { useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import { StoryStage, type StoryControl } from "./StoryStage";
import { archiveLevels, archiveTarget, nearbyEvidence, startArchive, stepArchive, type ArchiveLevel, type ArchiveState } from "./echoesArchive";
import { useStoryActive } from "./StoryStage";

const controls:readonly StoryControl[]=[
 {id:"forward",label:"Move forward",keys:["KeyW","ArrowUp"]},{id:"left",label:"Move left",keys:["KeyA","ArrowLeft"]},
 {id:"back",label:"Move back",keys:["KeyS","ArrowDown"]},{id:"right",label:"Move right",keys:["KeyD","ArrowRight"]},
 {id:"sprint",label:"Sprint",keys:["ShiftLeft","ShiftRight"]},{id:"inspect",label:"Inspect",keys:["KeyE","KeyF","Space"]},
];
const colors={stone:"#6c625a",wood:"#543723",gold:"#d8aa60",brass:"#b08a48",leather:"#604329",coat:"#405746"};
function Box({p,s,c,metal=0,rough=.85}:{p:[number,number,number];s:[number,number,number];c:string;metal?:number;rough?:number}){
 return <mesh position={p}><boxGeometry args={s}/><meshStandardMaterial color={c} roughness={rough} metalness={metal}/></mesh>;
}
function Column({x,z}:{x:number;z:number}) {
 return <group position={[x,0,z]}>
  <Box p={[0,.2,0]} s={[1.55,.4,1.55]} c="#514b49"/>
  <mesh position={[0,3.1,0]}><cylinderGeometry args={[.55,.65,5.5,8]}/><meshStandardMaterial color={colors.stone} roughness={.92}/></mesh>
  <Box p={[0,5.85,0]} s={[1.6,.55,1.6]} c="#81766b"/>
 </group>;
}
function Lamp({x,z}:{x:number;z:number}){
 return <group position={[x,0,z]}><mesh position={[0,3.4,0]}><cylinderGeometry args={[.25,.25,.5,8]}/><meshStandardMaterial color="#e4ad63" emissive="#d78c3f" emissiveIntensity={.65}/></mesh><Box p={[0,3.7,0]} s={[.65,.12,.65]} c={colors.brass}/></group>;
}
const bookColors=["#7d483b","#334b50","#546443","#956d40","#544455","#a48b66"];
function Shelf({x,z,rot=0}:{x:number;z:number;rot?:number}){
 const books=useRef<THREE.InstancedMesh>(null);
 useLayoutEffect(()=>{
  const mesh=books.current;if(!mesh)return;
  const matrix=new THREE.Matrix4(),pos=new THREE.Vector3(),size=new THREE.Vector3(),q=new THREE.Quaternion();
  for(let i=0;i<4;i++)for(let j=0;j<9;j++){
   const h=.46+((i*5+j*3)%5)*.072,index=i*9+j;
   pos.set(-1.32+j*.29,i+.4+h/2,-.12);size.set(.22,h,.55);
   matrix.compose(pos,q,size);mesh.setMatrixAt(index,matrix);mesh.setColorAt(index,new THREE.Color(bookColors[(j+i)%bookColors.length]));
  }
  mesh.instanceMatrix.needsUpdate=true;if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;mesh.computeBoundingSphere();
 },[]);
 return <group position={[x,0,z]} rotation={[0,rot,0]}>
  <Box p={[0,2.15,.4]} s={[3.2,4.3,.17]} c="#39291f"/>
  <Box p={[-1.55,2.15,0]} s={[.18,4.3,1]} c={colors.wood}/><Box p={[1.55,2.15,0]} s={[.18,4.3,1]} c={colors.wood}/>
  {Array.from({length:4},(_,i)=><Box key={i} p={[0,i+.3,0]} s={[3.15,.16,1.03]} c={colors.wood}/>)}
  <instancedMesh ref={books} args={[undefined,undefined,36]}><boxGeometry args={[1,1,1]}/><meshStandardMaterial color="#ffffff" roughness={.9}/></instancedMesh>
  <Box p={[0,4.32,0]} s={[3.35,.24,1.04]} c={colors.wood}/>
 </group>;
}
function Desk({x,z,w=2.4,d=1.5}:{x:number;z:number;w?:number;d?:number}){
 return <group position={[x,0,z]}><Box p={[0,1,0]} s={[w,.2,d]} c="#765039"/>{[-1,1].flatMap(a=>[-1,1].map(b=><Box key={a+":"+b} p={[a*(w/2-.18),.45,b*(d/2-.16)]} s={[.16,.9,.16]} c="#523823"/>))}<Box p={[0,.62,d/2-.08]} s={[w-.35,.35,.12]} c="#453020"/></group>;
}
function ArchiveRoom({level}:{level:ArchiveLevel}){
 const vault=level.theme==="vault"||level.theme==="mirror",outside=level.theme==="gate"||level.theme==="route";
 return <>
  <color attach="background" args={[outside?"#293d50":"#161c26"]}/>
  <fog attach="fog" args={[outside?"#354c5b":"#1b202a",24,75]}/>
  <ambientLight intensity={outside?.78:.62} color="#d9e0ee"/>
  <hemisphereLight args={[outside?"#c6dff8":"#b8cbdc","#59432c",.68]}/>
  <directionalLight position={[-5,12,8]} intensity={1.75} color="#ffe0ac"/>
  <pointLight position={[0,4,-12]} intensity={16} distance={24} color="#ffbe75" decay={1.4}/>
  <Box p={[0,-.18,-2.5]} s={[17,.35,43]} c={outside?"#686c66":"#554c43"}/>
  {Array.from({length:20},(_,i)=><group key={i}><Box p={[0,.006,17-i*2.1]} s={[16.4,.012,.025]} c="#3a3b3d"/>{i%2===0?<Box p={[0,.012,16-i*2.1]} s={[.025,.012,2]} c="#41413e"/>:null}</group>)}
  {[-1,1].map(side=><group key={side}>
   <Box p={[side*8.5,outside?2:5.5,-2.5]} s={[.7,outside?4:11,43]} c={outside?"#646760":"#61554b"}/>
   <Box p={[side*7.98,.22,-2.5]} s={[.25,.44,42]} c="#8b765a"/>
   {[14,5,-4,-13,-21].map(z=><group key={z}><Column x={side*7.1} z={z}/><Lamp x={side*7.2} z={z+.7}/></group>)}
   {(!outside&&!vault?[10,-1,-12]:vault?[10,-10]:[]).map(z=><Shelf key={z} x={side*7.35} z={z} rot={side*Math.PI/2}/>)}
   {outside?[11,0,-11].map(z=><group key={z}><Box p={[side*6.7,1,z]} s={[1.6,2,2]} c="#594a36"/><Box p={[side*6.7,2.06,z]} s={[1.7,.15,2.1]} c="#967b51"/></group>):null}
  </group>)}
  <Box p={[0,outside?3:5.5,-24]} s={[17,outside?7:11,.6]} c="#5b5248"/>
  {!outside?<group>
   <Box p={[0,11.4,-2.5]} s={[17,.35,43]} c="#403b39"/>
   {[14,5,-4,-13,-21].map(z=><group key={z}>
     <mesh position={[0,4.95,z]}><torusGeometry args={[6.65,.2,6,30,Math.PI]}/><meshStandardMaterial color="#8a7c6b" roughness={.93}/></mesh>
     <mesh position={[0,6.6,z]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[.83,.07,6,22]}/><meshStandardMaterial color="#a97d41" metalness={.55} roughness={.55}/></mesh>
     <mesh position={[0,7.5,z]}><cylinderGeometry args={[.037,.037,1.7,6]}/><meshStandardMaterial color="#9b7b4a" metalness={.7}/></mesh>
     {[0,1,2,3,4,5].map(i=><mesh key={i} position={[Math.cos(i*Math.PI/3)*.83,6.82,z+Math.sin(i*Math.PI/3)*.83]}><cylinderGeometry args={[.048,.048,.32,6]}/><meshStandardMaterial color="#ffddb2" emissive="#cf8a37" emissiveIntensity={.48}/></mesh>)}
   </group>)}
   <Box p={[0,.023,-4]} s={[3.5,.03,33]} c={vault?"#3b4753":"#554239"}/>
   {[-1.63,1.63].map(x=><Box key={x} p={[x,.044,-4]} s={[.065,.012,32.7]} c="#8c7453"/>)}
  </group>:null}
  {outside? <group position={[0,0,-23]}><Box p={[-3.4,2.4,0]} s={[1.3,4.8,1]} c="#777068"/><Box p={[3.4,2.4,0]} s={[1.3,4.8,1]} c="#777068"/><Box p={[0,4.9,0]} s={[8,1,.9]} c="#8b8270"/>{Array.from({length:9},(_,i)=><Box key={i} p={[-2.8+i*.7,2.2,.35]} s={[.1,4.4,.12]} c="#373e45" metal={.5}/>)}</group>:
  <group position={[0,3.1,-23.65]}><mesh><planeGeometry args={[5.4,4.8]}/><meshStandardMaterial color="#56758a" emissive="#38536c" emissiveIntensity={.55}/></mesh>{[-1.65,0,1.65].map(x=><Box key={x} p={[x,0,.05]} s={[.13,4.8,.14]} c="#757f83"/>)}{[-1.6,0,1.6].map(y=><Box key={y} p={[0,y,.05]} s={[5.4,.12,.14]} c="#757f83"/>)}</group>}
  {level.barriers.map((b,i)=>vault?<group key={i} position={[b.x,0,b.z]}><Box p={[0,.45,0]} s={[b.w,.9,b.d]} c="#544b40"/><mesh position={[0,1.5,0]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[.85,.12,8,24]}/><meshStandardMaterial color={colors.brass} metalness={.66} roughness={.4}/></mesh><mesh position={[0,1.5,-.04]}><sphereGeometry args={[.69,16,12]}/><meshStandardMaterial color="#899a9c" metalness={.6} roughness={.3}/></mesh></group>:<Desk key={i} x={b.x} z={b.z} w={b.w} d={b.d}/>)}
 </>;
}
function Marker({x,z,active,kind}:{x:number;z:number;active:boolean;kind:"evidence"|"console"}){
 const ref=useRef<THREE.Group>(null);useFrame(({clock})=>{if(ref.current){ref.current.rotation.y=clock.elapsedTime*.65;ref.current.position.y=1.7+Math.sin(clock.elapsedTime*2)*.08;}});
 return <group position={[x,0,z]}>
  <mesh rotation={[-Math.PI/2,0,0]} position={[0,.025,0]}><ringGeometry args={[.65,.77,28]}/><meshBasicMaterial color={active?"#ffd388":"#93794f"} side={THREE.DoubleSide}/></mesh>
  {kind==="evidence"?<group><Box p={[0,.28,0]} s={[.85,.55,.72]} c="#5b402b"/><Box p={[0,.59,0]} s={[.96,.13,.78]} c="#9c8259"/><Box p={[0,.71,0]} s={[.58,.1,.35]} c="#e3c892"/></group>:
   <group><mesh position={[0,.65,0]}><cylinderGeometry args={[.73,1.15,1.3,8]}/><meshStandardMaterial color="#504943" metalness={.42}/></mesh><mesh position={[0,1.4,0]} rotation={[-Math.PI/2,0,0]}><torusGeometry args={[.66,.08,8,24]}/><meshStandardMaterial color={colors.gold} metalness={.55} emissive="#8a622b" emissiveIntensity={.25}/></mesh></group>}
  <group ref={ref} position={[0,1.7,0]}><mesh rotation={[0,0,Math.PI/4]}><torusGeometry args={[.28,.04,5,4]}/><meshBasicMaterial color={active?"#ffdc8b":"#9e8a64"}/></mesh></group>
 </group>;
}
function Ren({body,left,right,leftArm,rightArm}:{body:React.RefObject<THREE.Group|null>;left:React.RefObject<THREE.Group|null>;right:React.RefObject<THREE.Group|null>;leftArm:React.RefObject<THREE.Group|null>;rightArm:React.RefObject<THREE.Group|null>}){
 return <group ref={body}>
  <mesh position={[0,1.3,0]}><capsuleGeometry args={[.29,.57,5,12]}/><meshStandardMaterial color={colors.coat} roughness={.95}/></mesh>
  <mesh position={[0,2.04,0]}><sphereGeometry args={[.22,14,10]}/><meshStandardMaterial color="#bc9277"/></mesh>
  <mesh position={[0,2.13,.025]}><sphereGeometry args={[.232,14,9,0,Math.PI*2,0,Math.PI*.62]}/><meshStandardMaterial color="#302922"/></mesh>
  <Box p={[0,1.34,.27]} s={[.43,.58,.23]} c={colors.leather}/><Box p={[0,1.25,.41]} s={[.35,.13,.08]} c="#8a6947"/>
  <Box p={[0,1.01,0]} s={[.48,.13,.37]} c="#2a2928"/>
  {[[left,-.14],[right,.14]].map(([ref,x],i)=><group key={i} ref={ref as React.RefObject<THREE.Group|null>} position={[x as number,.94,0]}><mesh position={[0,-.32,0]}><capsuleGeometry args={[.1,.44,4,8]}/><meshStandardMaterial color="#343c43"/></mesh><Box p={[0,-.72,-.045]} s={[.23,.21,.41]} c="#302820"/></group>)}
  {[[leftArm,-.35],[rightArm,.35]].map(([ref,x],i)=><group ref={ref as React.RefObject<THREE.Group|null>} key={i} position={[x as number,1.63,0]}><mesh position={[0,-.31,0]}><capsuleGeometry args={[.09,.42,4,8]}/><meshStandardMaterial color={colors.coat}/></mesh><mesh position={[0,-.62,0]}><sphereGeometry args={[.085,8,8]}/><meshStandardMaterial color="#bc9277"/></mesh>{i===1?<group position={[0,-.83,-.04]}><mesh><cylinderGeometry args={[.105,.14,.24,8]}/><meshStandardMaterial color="#f2c477" emissive="#f4a347" emissiveIntensity={.6}/></mesh><Box p={[0,.15,0]} s={[.3,.06,.3]} c={colors.brass}/><Box p={[0,-.13,0]} s={[.3,.06,.3]} c={colors.brass}/></group>:null}</group>)}
 </group>;
}
function ArchiveWorld({level,state,input,blocked,onUpdate,onWin}:{level:ArchiveLevel;state:React.MutableRefObject<ArchiveState>;input:React.MutableRefObject<Set<string>>;blocked:boolean;onUpdate:(s:ArchiveState)=>void;onWin:()=>void}){
 const body=useRef<THREE.Group>(null),left=useRef<THREE.Group>(null),right=useRef<THREE.Group>(null),leftArm=useRef<THREE.Group>(null),rightArm=useRef<THREE.Group>(null);
 const updateTimer=useRef(0),camTarget=useRef(new THREE.Vector3()),look=useRef(new THREE.Vector3(0,1.2,12)),lookTarget=useRef(new THREE.Vector3());const visible=useStoryActive();
 const [found,setFound]=useState<readonly string[]>([]);
 useFrame(({camera},delta)=>{
   const old=state.current;
   const keys=input.current;
   const next=blocked||!visible?old:stepArchive(level,old,{x:+keys.has("right")- +keys.has("left"),z:+keys.has("back")- +keys.has("forward"),sprint:keys.has("sprint"),interact:keys.has("inspect")},delta);
   state.current=next;
   const dt=Math.min(delta,.1);
   if(body.current){body.current.position.set(next.x,0,next.z);body.current.rotation.y=next.yaw;}
   const swing=next.walking?Math.sin(next.elapsed*11)*.43:0;
   if(left.current)left.current.rotation.x=swing;if(right.current)right.current.rotation.x=-swing;
   if(leftArm.current)leftArm.current.rotation.x=-swing*.65;if(rightArm.current)rightArm.current.rotation.x=swing*.35;
   camTarget.current.set(next.x+.65,3.6,next.z+5.6);camera.position.lerp(camTarget.current,Math.min(1,dt*8));
   lookTarget.current.set(next.x,1.15,next.z-3);look.current.lerp(lookTarget.current,Math.min(1,dt*8));camera.lookAt(look.current);
   updateTimer.current+=dt;
   if(next.found!==old.found){setFound(next.found);onUpdate(next);updateTimer.current=0;}
   else if(updateTimer.current>=.12||next.notice!==old.notice){updateTimer.current=0;onUpdate(next);}
   if(old.status==="playing"&&next.status==="won")onWin();
 });
 const active=level.evidence.find(e=>!found.includes(e.name));
 return <><ArchiveRoom level={level}/><Ren body={body} left={left} right={right} leftArm={leftArm} rightArm={rightArm}/>
 {level.evidence.filter(e=>!found.includes(e.name)).map(e=><Marker key={e.name} x={e.x} z={e.z} active={e===active} kind="evidence"/>)}
 <Marker x={level.console.x} z={level.console.z} active={!active} kind="console"/></>;
}
function ArchiveStage({level,blocked,win}:{level:number;blocked:boolean;win:()=>void}){
 const map=archiveLevels[level],sim=useRef(startArchive()),input=useRef(new Set<string>());
 const [hud,setHud]=useState(sim.current);
 const target=archiveTarget(map,hud),distance=Math.hypot(target.x-hud.x,target.z-hud.z),near=nearbyEvidence(map,hud);
 return <StoryStage id="archive-evidence" background="#171e29" blocked={blocked} controls={controls} input={input} camera={{position:[.65,3.6,21.6],fov:57,near:.15,far:95}}
  hud={<View pointerEvents="none" style={styles.hud}><View style={styles.row}><Text style={styles.location}>{map.location.toUpperCase()}</Text><Text style={styles.gold}>EVIDENCE {hud.found.length}/{map.evidence.length}</Text></View>
   <Text style={styles.gold}>{near?"INSPECT · "+near.name:"◆ "+target.name+" · "+Math.ceil(distance)+" m"}</Text><Text style={styles.notice}>{hud.notice}</Text></View>}>
  <ArchiveWorld level={map} state={sim} input={input} blocked={blocked} onUpdate={setHud} onWin={win}/>
 </StoryStage>;
}
export function EchoesArchive({blocked,saveKey}:CampaignProps){
 return <CampaignFrame id="echoes-archive" title="Echoes of the Archive" accent="#dec083" blocked={blocked} saveKey={saveKey} chapters={archiveLevels}
  finale="The restored chronicle lights every window in the city. Archivist Ren places your name beside the rescued records: Guardian of the Archive."
  renderStage={({level,blocked,win})=><ArchiveStage key={level} level={level} blocked={blocked} win={win}/>}/>;
}
const styles=StyleSheet.create({hud:{alignSelf:"stretch",padding:8,gap:3,borderRadius:8,backgroundColor:"rgba(15,19,28,.85)",borderColor:"#ac8e58",borderWidth:1},row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:4},location:{color:"#fff1d5",fontSize:12,fontWeight:"900"},gold:{color:"#ffdb91",fontWeight:"700",fontSize:12},notice:{color:"#e9e3d4",fontSize:11,lineHeight:15}});
