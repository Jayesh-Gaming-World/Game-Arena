import { memo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import type { Team as Country } from "./teams";
import { Block, Ground } from "./Ground";
import { catchAngle, decisionDelay, contact, fieldTime, runnerMotion, incoming, position, resolve, swingTime, windup, type Field, type Play, type Result } from "./match";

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
function Fielder({play,x,z,index,gold,trim}:{play:Play;x:number;z:number;index:number;gold:string;trim:string}){
  const root=useRef<T.Group>(null),torso=useRef<T.Group>(null);
  const arms=useRef<T.Group>(null),legs=useRef<T.Group>(null);
  useFrame(()=>{
    if(!root.current||!torso.current||!arms.current||!legs.current)return;
    const c=play.result?.fielder===index+1?play.result.chase:undefined;
    const t=fieldTime(play);
    const caught=play.result?.fielder===index+1?play.result.caught:undefined;
    const dest=caught??c;
    const u=dest?clamp((t-.22)/((caught?.at??c!.pickup)-.22)):0;
    const stride=dest&&u>0&&u<1?Math.sin(t*16)*.72:0;
    const bend=c?ease((t-c.pickup+.3)/.3)*(1-ease((t-c.pickup)/.29)):0;
    const throwAngle=c?ease((t-c.pickup)/.32)*3.45-ease((t-c.release+.15)/.31)*3.05:0;
    const heading=dest?Math.atan2(dest.x-x,dest.z-z):0;
    const target=c?Math.atan2(-c.x,c.end-c.z):0;
    const turn=c?ease((t-c.pickup)/.24):0;
    root.current.rotation.y=c?heading+Math.atan2(Math.sin(target-heading),Math.cos(target-heading))*turn:Math.atan2(-x,-z);
    if(caught)root.current.rotation.y=-play.result!.direction;
    root.current.position.set(dest?x+(dest.x-x)*u:x,0,dest?z+(dest.z-z)*u:z);
    torso.current.position.y=.88-.39*bend+Math.abs(stride)*.08;
    torso.current.rotation.x=bend*.85+Math.abs(stride)*.22;
    legs.current.scale.y=1-.44*bend;
    legs.current.position.y=.88*legs.current.scale.y;
    legs.current.children.forEach((leg,i)=>leg.rotation.x=(i?1:-1)*stride);
    const ready=caught?ease((t-caught.at+.35)/.35):0;
    arms.current.children.forEach((arm,i)=>{
      arm.position.x=(i?1:-1)*(.29-.2*ready);
      arm.rotation.x=caught?-catchAngle(t-caught.at)*ready+(i?-1:1)*stride*(1-ready)
        :(i?-1:1)*stride+(i?throwAngle:0)-bend*.92;
    });
  });
  return <group ref={root}>
    <Shadow/>
    <group ref={legs}>
      {[-1,1].map(side=><group key={side} position-x={side*.14}>
        <Block at={[0,-.43,0]} size={[.16,.86,.2]} color={navy}/>
        <Oval y={-.79} z={.06} w={.1} h={.08} d={.17} c="white"/>
      </group>)}
    </group>
    <group ref={torso}>
      <Block at={[0,.29,0]} size={[.46,.65,.28]} color={gold}/>
      <Block at={[0,.51,0]} size={[.48,.09,.3]} color={trim}/>
      <Oval y={.77} w={.14} h={.18} c={skin}/>
      <Oval y={.91} w={.16} h={.08} c={navy}/>
      <group ref={arms} position-y={.55}>
        {[-1,1].map(side=><group key={side} position-x={side*.29}>
          <Block at={[0,-.35,0]} size={[.13,.71,.15]} color={skin}/>
          <Oval y={-.73} w={.09} h={.1} c={skin}/>
        </group>)}
      </group>
    </group>
  </group>;
}

const Team=memo(function Team({gold,trim,fielders,play}:{play:Play;fielders:Field;gold:string;trim:string}){
  const signal=useRef<T.Group>(null);
  useFrame(()=>{
    const caught=play.result?.caught;
    if(signal.current)signal.current.rotation.z=caught?
      Math.PI*ease((fieldTime(play)-caught.at-decisionDelay)/.52):0;
  });
  return <>
    {fielders.map(([x,z],i)=><Fielder key={i} index={i} play={play} x={x} z={z} gold={gold} trim={trim}/>)}
    <group position={[0,0,-21]}>
      <Shadow/>
      <Block at={[0,1.16,0]} size={[.48,.72,.3]} color="#ee386a"/>
      <Oval y={1.67} w={.15} h={.18} c={skin}/>
      <Oval y={1.8} w={.29} h={.04} c="white"/>
      <Oval y={1.86} w={.17} h={.1} c="white"/>
      {[-1,1].map(s=><group key={s}>
        <Block at={[s*.12,.48,0]} size={[.19,.92,.23]} color="#12162a"/>
        <group ref={s===1?signal:undefined} position={[s*.31,1.48,0]}>
          <Block at={[0,-.29,0]} size={[.14,.58,.17]} color="#ee386a"/>
          <Oval y={-.64} w={.085} h={.105} c={skin}/>
          <Block at={[0,-.78,0]} size={[.044,.15,.045]} color={skin}/>
        </group>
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
    const c=play.result?.chase;
    const clock=fieldTime(play);
    const t=reserve?0:play.time;
    if(bat){
      body.current.position.set(reserve?-1.45:-.34,0,reserve?-17.9:.28);
      legs.current.children.forEach(leg=>leg.rotation.x=0);
      const motion=runnerMotion(play,reserve);
      if(motion){
        const {progress:fraction,returning,t:now}=motion;
        const stride=fraction>0&&fraction<1?Math.sin(now*15)*.67:0;
        const lane=ease(fraction/.19);
        body.current.position.set(reserve?-1.45:-.34+1.79*lane,.1*Math.abs(stride),
          reserve?-17.78+17.56*fraction:-.22-17.56*fraction);
        body.current.rotation.y=returning!==reserve?Math.PI:0;
        legs.current.children.forEach((leg,i)=>leg.rotation.x=(i?1:-1)*stride);
        arm.current.rotation.x=.8+stride*.36;
        return;
      }
    }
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
      body.current.rotation.y=reserve?Math.PI:.15-.26*swing;
    } else {
      const step=clamp(t/windup);
      const run=Math.sin(step*Math.PI);
      body.current.position.z=-22+4*step+1.2*ease((t-windup)/.5);
      const covering=c?.end===-19?ease(clock/.9):0;
      body.current.position.z-=2.22*covering;
      body.current.position.x=.88-.3*covering;
      body.current.position.y=Math.abs(Math.sin(step*10))*.09*run;
      arm.current.rotation.x=1.38*step+Math.PI*.56*ease((step-.53)/.47)+2.3*ease((t-windup)/.36);
      if(c?.end===-19){
        const reach=ease((clock-c.arrival+.45)/.45);
        arm.current.rotation.x=T.MathUtils.lerp(arm.current.rotation.x,2*Math.PI-.35*reach,covering);
        arm.current.rotation.z=-.51*reach;
      }else arm.current.rotation.z=0;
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
    if(!bails.current)return;
    const c=play.result?.chase;
    const broken=play.result?.out && !play.result.caught && far===(c?.end===-19);
    const t=broken?Math.max(0,(fieldTime(play)-(c?.arrival??.1))/1.65):0;
    bails.current.position.set(t,.78+Math.max(-.73,3*t-6*t*t),t);
    bails.current.rotation.z=t*12;
  });
  return <group position-z={far?-19:1}>
    {[-.105,0,.105].map(x=><Block key={x} at={[x,.39,0]} size={[.041,.76,.041]} color="#fff3bc"/>)}
    <group ref={bails} position-y={.78}><Block at={[0,0,0]} size={[.27,.04,.04]} color="#ff5632"/></group>
  </group>;
}

export function World({play,behind,running,onTick,onResult,batKit,bowlKit,fielders}:{fielders:Field;batKit:Country;bowlKit:Country;play:Play;behind:boolean;running:boolean;
  onTick:(t:number)=>void;onResult:(r:Result)=>void}){
  const gloves=useRef<T.Group>(null);
  const keeper=useRef<T.Group>(null);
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
      if(play.time>=contact(d)&&!play.result)play.result=resolve(d,play.swing,fielders);
      if(play.result&&play.time>=contact(d)+play.result.duration){
        finished.current=play;
        onResult(play.result);
      }
    }
    const p=position(play);
    // Keep the keeper clear of the near camera by looking over the off side.

    const before=play.time<windup;
    ball.current.visible=!before&&(!!play.result?.pace||p.z<1.5);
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
    const c=play.result?.chase;
    const clock=fieldTime(play);
    if(keeper.current)keeper.current.position.set(0,0,3.6-(c?.end===1?2.2*ease(clock/.95):0));
    if(gloves.current){
      const reach=c?.end===1?ease((clock-c.arrival+.45)/.45):0;
      gloves.current.position.set(0,.8+.32*reach,-.14-.37*reach);
      gloves.current.scale.x=1-.58*reach;
    }
    const caught=play.result?.caught;
    if(caught && clock>=caught.at+decisionDelay-.26){
      camera.position.set(.72,1.58,-17.4);
      camera.lookAt(0,1.42,-21);
    }else if(caught && clock>=caught.at-.37){
      const angle=-play.result!.direction+.42;
      camera.position.set(caught.x+5*Math.sin(angle),2.25,caught.z+5*Math.cos(angle));
      camera.lookAt(caught.x,Math.max(1.12,p.y-.35),caught.z);
    }else if(c?.attempts&&clock>.35&&clock<Math.min(1.85,c.pickup-.38)){
      // Show both runners crossing before cutting to the pickup.
      const distance=12/Math.tan(fov*Math.PI/360)/lens.aspect;
      camera.position.set(Math.max(13,distance),9,-9);
      camera.lookAt(0,.55,-9);
    }else if(c&&clock>=c.pickup-.38){
      // Follow the return from the side, keeping the destination crease in view.
      const zoom=ease((clock-c.release)/Math.max(.01,c.arrival-c.release));
      camera.position.set(p.x+7+zoom*3,p.y+4+zoom*2,p.z+7);
      camera.lookAt(p.x,.6+p.y*.55,p.z+(c.end===1?-2:2)*zoom);
    }else if(hit>0&&!behind){
      camera.position.set(5+p.x*.68,5+p.y*.58,8+p.z*.68);
      camera.lookAt(p.x,p.y,p.z);
    }else{
      camera.position.set(origin[0]+hit*(p.x*.68+3),origin[1]+hit*(1.8+p.y*.58),origin[2]+hit*p.z*.68);
      camera.lookAt(T.MathUtils.lerp(aim[0],p.x,hit),T.MathUtils.lerp(aim[1],p.y,hit),T.MathUtils.lerp(aim[2],p.z,hit));
    }
    ball.current.scale.setScalar(Math.max(1,camera.position.distanceTo(ball.current.position)*.095));
  });
  return <>
    <Ground/><Team play={play} fielders={fielders} gold={bowlKit.color} trim={bowlKit.trim}/>
    <Stumps play={play}/><Stumps play={play} far/>
    <Player play={play} bat reserve country={batKit}/>
    <group ref={keeper} scale={[1,.78,1]}>
      <Shadow/>
      <Oval y={1.09} w={.285} h={.46} c={bowlKit.color}/>
      <Oval y={1.68} w={.16} h={.2} c={skin}/>
      <Oval y={1.81} w={.18} h={.125} c={bowlKit.trim}/>
      <group ref={gloves}>
        {[-1,1].map(n=><Oval key={n} x={.24*n} y={0} w={.13} h={.15} c="white"/>)}
      </group>
      {[-1,1].map(n=><group key={n}>
        <Block at={[.19*n,.45,0]} size={[.16,.85,.2]} color={bowlKit.color} tilt={.15*n}/>
        <Oval x={.24*n} y={.9} z={-.14} w={.09} h={.35} c={bowlKit.color}/>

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
