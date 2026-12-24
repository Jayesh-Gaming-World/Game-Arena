import { memo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import type { Team as Country } from "./teams";
import { Block, fielders, Ground } from "./Ground";
import { contact, incoming, position, resolve, swingTime, windup, type Play, type Result } from "./match";

const skin="#ae6842", navy="#102144";
const clamp=(t:number)=>Math.max(0,Math.min(1,t));
const ease=(t:number)=>clamp(t)**2*(3-2*clamp(t));

function Oval({x=0,y,z=0,w,h,d=w,c}:{x?:number;y:number;z?:number;w:number;h:number;d?:number;c:string}){
  return <mesh position={[x,y,z]} scale={[w,h,d]}>
    <sphereGeometry args={[1,16,12]}/><meshStandardMaterial color={c}/>
  </mesh>;
}
function Shadow({width=.48}:{width?:number}){
  return <mesh position-y={.039} rotation-x={-Math.PI/2} scale={[width,width*.52,1]}>
    <circleGeometry args={[1,20]}/><meshBasicMaterial color="#2c1b14" transparent opacity={.33} depthWrite={false}/>
  </mesh>;
}
const Team=memo(function Team({gold,trim}:{gold:string;trim:string}){
  return <>
    {fielders.map(([x,z],i)=><group key={i} position={[x,0,z]} rotation-y={Math.atan2(-x,-z)}>
      <Shadow/>
      <Block at={[0,1.17,0]} size={[.46,.65,.28]} color={gold}/>
      <Block at={[0,1.39,0]} size={[.48,.09,.3]} color={trim}/>
      <Oval y={1.65} w={.14} h={.18} c={skin}/>
      <Oval y={1.79} w={.16} h={.08} c={navy}/>
      {[-1,1].map(s=><group key={s}>
        <Block at={[s*.15,.49,0]} size={[.16,.9,.2]} color={navy} tilt={s*.09}/>
        <Block at={[s*.3,1.16,.06]} size={[.12,.58,.14]} color={skin} tilt={s*.21}/>
      </group>)}
    </group>)}
    <group position={[0,0,-21]}>
      <Shadow/>
      <Block at={[0,1.16,0]} size={[.48,.72,.3]} color="#ee386a"/>
      <Oval y={1.67} w={.15} h={.18} c={skin}/>
      <Oval y={1.8} w={.29} h={.04} c="white"/>
      <Oval y={1.86} w={.17} h={.1} c="white"/>
      {[-1,1].map(s=><group key={s}>
        <Block at={[s*.12,.48,0]} size={[.19,.92,.23]} color="#12162a"/>
        <Block at={[s*.29,1.16,0]} size={[.13,.68,.17]} color="#ee386a"/>
      </group>)}
    </group>
  </>;
});

function Player({bat=false,reserve=false,play,country}:{bat?:boolean;reserve?:boolean;play:Play;country:Country}){
  const kit=country.color;
  const body=useRef<T.Group>(null);
  const arm=useRef<T.Group>(null);
  const legs=useRef<T.Group>(null);

  useFrame(()=>{
    if(!body.current||!arm.current||!legs.current)return;
    const t=reserve?0:play.time;
    if(bat){
      const elapsed=!reserve&&play.swing?t-play.swing.at:-1;
      const swing=ease(elapsed/(2*swingTime));
      const load=ease((t-windup*.5)/.45);
      const angle=-.16-1.06*load;
      const finish=play.swing?.stroke==="Loft"?-2.34:-1.53;
      arm.current.rotation.x=elapsed<0?angle:elapsed<swingTime?
        angle+(0.24-angle)*ease(elapsed/swingTime):.24-finish*ease((elapsed-swingTime)/.31);
      arm.current.position.x=.32+play.delivery.line*load;
      arm.current.rotation.z=-.1+swing*.32;
      body.current.rotation.y=.15-.26*swing;
    } else {
      const step=clamp(t/windup);
      const run=Math.sin(step*Math.PI);
      body.current.position.z=-22+4*step+1.2*ease((t-windup)/.5);
      body.current.position.y=Math.abs(Math.sin(step*10))*.09*run;
      arm.current.rotation.x=1.38*step+Math.PI*.56*ease((step-.53)/.47)+2.3*ease((t-windup)/.36);
      legs.current.children.forEach((leg,i)=>{leg.rotation.x=(i?1:-1)*run*Math.sin(step*11)*.72;});
    }
  });
  return <group ref={body} position={bat?[-.34,0,.28]:[.88,0,-22]}>
    <Shadow/>
    <group ref={legs} position-y={.88}>
      {[-1,1].map(s=><group key={s} position={[s*.13,0,bat?s*.15:0]}>
        <Oval y={-.23} w={.124} h={.295} c={kit}/>
        <Oval y={-.62} w={.098} h={.26} c={kit}/>
        {bat&&<Block at={[0,-.56,-.095]} size={[.177,.5,.089]} color="#f2f8ff"/>}
        <Oval y={-.8} z={bat?-.05:.05} w={.11} h={.08} d={.19} c="white"/>
      </group>)}
    </group>
    <mesh position-y={1.18}><cylinderGeometry args={[.265,.195,.65,12]}/><meshStandardMaterial color={kit}/></mesh>
    <Oval y={1.46} w={.3} h={.13} d={.19} c={kit}/>
    <mesh position-y={1.4}><cylinderGeometry args={[.26,.255,.077,16]}/><meshStandardMaterial color={country.trim}/></mesh>
    {[-1,1].map(side=><Block key={side} at={[side*.19,1.51,0]} size={[.16,.055,.29]} color={country.trim} tilt={-side*.24}/>)}
    <Oval y={1.68} w={.143} h={.19} c={skin}/>
    <Oval y={1.79} w={.17} h={.139} c={navy}/>
    <Block at={[0,1.75,bat?-.14:.14]} size={[.31,.034,.19]} color={navy}/>
    <Block at={[0,1.16,bat?.24:-.24]} size={[.055,.25,.028]} color="white" tilt={-.14}/>
    <Block at={[.095,1.16,bat?.22:-.22]} size={[.055,.25,.028]} color="white" tilt={-.14}/>
    <group position={[.26,1.45,0]} rotation-z={.24}>
      <Oval y={-.115} w={.102} h={.2} c={kit}/>
      <Oval y={-.37} w={.074} h={.185} c={skin}/>
    </group>
    {bat?<group>
      <group rotation-x={.58} rotation-z={.78} position={[-.21,1.44,0]}>
        <Oval y={-.15} w={.1} h={.21} c={kit}/><Oval y={-.43} w={.078} h={.22} c={skin}/>
      </group>
      <group ref={arm} position={[.32,1.01,-.16]}>
        <Block at={[0,-.15,0]} size={[.054,.49,.052]} color="#c92631"/>
        <Oval y={0} w={.092} h={.13} c="white"/>
        <Block at={[0,-.623,0]} size={[.16,.63,.085]} color="#f4cd8b"/>
        <Block at={[0,-.46,0]} size={[.13,.16,.09]} color="#f73535"/>
      </group>
    </group>:<group ref={arm} position={[-.25,1.45,0]}>
      <Oval y={-.15} w={.1} h={.215} c={kit}/>
      <Oval y={-.48} w={.07} h={.235} c={skin}/>
      <Oval y={-.71} w={.075} h={.089} c={skin}/>
    </group>}
  </group>;
}

function Stumps({play,far=false}:{play:Play;far?:boolean}){
  const bails=useRef<T.Group>(null);
  useFrame(()=>{
    if(!bails.current||far)return;
    const t=play.result?.out?Math.max(0,play.time-contact(play.delivery)-.06):0;
    bails.current.position.set(t,.78+Math.max(-.73,3*t-6*t*t),t);
    bails.current.rotation.z=t*12;
  });
  return <group position-z={far?-19:1}>
    {[-.105,0,.105].map(x=><Block key={x} at={[x,.39,0]} size={[.041,.76,.041]} color="#fff3bc"/>)}
    <group ref={bails} position-y={.78}><Block at={[0,0,0]} size={[.27,.04,.04]} color="#ff5632"/></group>
  </group>;
}

export function World({play,behind,running,onTick,onResult,batKit,bowlKit}:{batKit:Country;bowlKit:Country;play:Play;behind:boolean;running:boolean;
  onTick:(t:number)=>void;onResult:(r:Result)=>void}){
  const ball=useRef<T.Group>(null);
  const shadow=useRef<T.Group>(null);
  const finished=useRef<Play|null>(null);
  const d=play.delivery;
  const mark=incoming(d,windup+(contact(d)-windup)*d.bounce);
  useFrame(({camera,size},dt)=>{
    if(!ball.current||!shadow.current)return;
    if(running&&finished.current!==play){
      play.time+=Math.min(.05,dt);
      onTick(play.time);
      if(play.time>=contact(d)&&!play.result)play.result=resolve(d,play.swing);
      if(play.result&&play.time>=contact(d)+play.result.duration){
        finished.current=play;
        onResult(play.result);
      }
    }
    const p=position(play);
    // Keep the keeper clear of the near camera by looking over the off side.

    const before=play.time<windup;
    ball.current.visible=!before&&p.z<1.5;
    shadow.current.visible=ball.current.visible;
    ball.current.position.set(p.x,p.y,p.z);
    ball.current.rotation.x=play.time*14;
    shadow.current.position.set(p.x,0,p.z);
    const lens=camera as T.PerspectiveCamera;
    const fov=Math.max(behind?34:37,2*Math.atan(.41*size.height/size.width)*180/Math.PI);
    if(lens.fov!==fov){lens.fov=fov;lens.updateProjectionMatrix();}
    const hit=play.result?.pace?ease((play.time-contact(d))/.42):0;
    const origin=behind?[1.08,3.65,7.25]:[-.75,7.35,-33.8];
    const aim=behind?[0,.66,-5.8]:[0,.27,-13.35];
    // Cut across the pitch on contact without passing through the players.
    if(hit>0&&!behind){
      camera.position.set(5+p.x*.68,5+p.y*.58,8+p.z*.68);
      camera.lookAt(p.x,p.y,p.z);
    }else{
      camera.position.set(origin[0]+hit*(p.x*.68+3),origin[1]+hit*(1.8+p.y*.58),origin[2]+hit*p.z*.68);
      camera.lookAt(T.MathUtils.lerp(aim[0],p.x,hit),T.MathUtils.lerp(aim[1],p.y,hit),T.MathUtils.lerp(aim[2],p.z,hit));
    }
    ball.current.scale.setScalar(Math.max(1,camera.position.distanceTo(ball.current.position)*.095));
  });
  return <>
    <Ground/><Team gold={bowlKit.color} trim={bowlKit.trim}/>
    <Stumps play={play}/><Stumps play={play} far/>
    <group position={[-1.45,0,-17.9]} rotation-y={Math.PI}>
      <Player play={play} bat reserve country={batKit}/>
    </group>
    <group position={[0,0,3.6]} scale={[1,.78,1]}>
      <Shadow/>
      <Oval y={1.09} w={.285} h={.46} c={bowlKit.color}/>
      <Oval y={1.68} w={.16} h={.2} c={skin}/>
      <Oval y={1.81} w={.18} h={.125} c={bowlKit.trim}/>
      {[-1,1].map(n=><group key={n}>
        <Block at={[.19*n,.45,0]} size={[.16,.85,.2]} color={bowlKit.color} tilt={.15*n}/>
        <Oval x={.24*n} y={.9} z={-.14} w={.09} h={.35} c={bowlKit.color}/>
        <Oval x={.23*n} y={.63} z={-.21} w={.105} h={.13} c="white"/>
      </group>)}
    </group>
    <Player play={play} bat country={batKit}/><Player play={play} country={bowlKit}/>
    <group ref={ball}>
      <mesh><sphereGeometry args={[.084,24,16]}/><meshStandardMaterial color="#ed142c" roughness={.25}/></mesh>
      <mesh><torusGeometry args={[.084,.006,6,32]}/><meshBasicMaterial color="white"/></mesh>
    </group>
    <group ref={shadow}><Shadow width={.14}/></group>
    {!play.result&&<mesh position={[mark.x,.045,mark.z]} rotation-x={-Math.PI/2}>
      <ringGeometry args={[.31,.39,36]}/><meshBasicMaterial color="#00ffdd"/>
    </mesh>}
  </>;
}
