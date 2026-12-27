import { memo, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import type { Team as Country } from "./teams";
import { Ground } from "./Ground";
import { Effects } from "./Effects";
import { BallModel, BatModel, Part, PlayerParts, useStadiumEnvironment, WicketModel } from "./Models";
import { advanceDelivery, catchAngle, decisionDelay, contact, fieldTime, runnerMotion, incoming, position, resolve, swingTime, windup, type Field, type Play, type Result } from "./match";
import { useGraphicsQuality } from "../graphicsQuality";

const clamp=(t:number)=>Math.max(0,Math.min(1,t));
const ease=(t:number)=>clamp(t)**2*(3-2*clamp(t));

const tones=["#a9683f","#8a5232","#c4875c","#6e3f26","#b57449"];
let shadowMap:T.DataTexture|null=null;
// Soft contact shadow under everyone's boots, on top of the floodlight shadow maps.
function contactShadow(){
  if(shadowMap)return shadowMap;
  const size=64,data=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const r=Math.min(1,Math.hypot(x-31.5,y-31.5)/32);
    data.set([8,14,8,255*(1-r*r)**1.7],(y*size+x)*4);
  }
  shadowMap=new T.DataTexture(data,size,size);
  shadowMap.magFilter=T.LinearFilter;
  shadowMap.needsUpdate=true;
  return shadowMap;
}
function Shadow({width=.48}:{width?:number}){
  return <mesh position-y={.033} rotation-x={-Math.PI/2} scale={[width,width*.7,1]} renderOrder={2}>
    <circleGeometry args={[1,28]}/><meshBasicMaterial map={contactShadow()} transparent opacity={.62} depthWrite={false}/>
  </mesh>;
}
/** A head with its cap or helmet, centred at head height. */
function Head({skin,helmet=false,kit,trim}:{skin:string;helmet?:boolean;kit:string;trim:string}){
  return <><Part name="Head" skin={skin}/><Part name={helmet?"Helmet":"Cap"} trim={trim} kit={kit}/></>;
}
function Fielder({play,x,z,index,gold,trim}:{play:Play;x:number;z:number;index:number;gold:string;trim:string}){
  const skin=tones[index%tones.length];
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
      {[-1,1].map(side=><group key={side} position-x={side*.12}>
        <Part name="Leg" kit={gold} trim={trim}/>
        <group position={[0,-.8,.01]}><Part name="Shoe" trim={trim}/></group>
      </group>)}
    </group>
    <group ref={torso}>
      <group position-y={-.88}><Part name="Torso" kit={gold} trim={trim} skin={skin}/></group>
      <group position-y={.8}><Head skin={skin} kit={gold} trim={trim}/></group>
      <group ref={arms} position-y={.55}>
        {[-1,1].map(side=><group key={side} position-x={side*.29}>
          <group scale={[1,.93,1]} rotation-y={side>0?Math.PI:0}><Part name="Arm" kit={gold} trim={trim} skin={skin}/></group>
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
      <Part name="Torso" kit="#d8325c" trim="#141a30" pants="#161b2e" skin={tones[2]}/>
      <group position-y={1.68}><Part name="Head" skin={tones[2]}/><Part name="Cap" trim="#ffffff"/></group>
      <group position-y={1.75} scale={[1.45,.18,1.45]}><Part name="Cap" trim="#d8325c"/></group>
      {[-1,1].map(s=><group key={s}>
        <group position={[s*.12,.9,0]} scale={[1,1.04,1]}>
          <Part name="Leg" kit="#161b2e" trim="#2a3252"/>
          <group position={[0,-.81,.01]}><Part name="Shoe" trim="#161b2e"/></group>
        </group>
        <group ref={s===1?signal:undefined} position={[s*.29,1.45,0]} rotation-z={s*.07}>
          <group rotation-y={s>0?Math.PI:0}><Part name="Arm" kit="#d8325c" trim="#141a30" skin={tones[2]}/></group>
        </group>
      </group>)}
    </group>
  </>;
});

const UP=new T.Vector3(0,-1,0),SHOULDER=new T.Vector3(),HAND=new T.Vector3(),ELBOW=new T.Vector3(),DIR=new T.Vector3(),SIDE=new T.Vector3(),MID=new T.Vector3();
/** Stretch a unit-length limb segment between two points. */
function span(node:T.Object3D,from:T.Vector3,to:T.Vector3){
  DIR.subVectors(to,from);
  const length=Math.max(.01,DIR.length());
  node.position.copy(from);
  node.quaternion.setFromUnitVectors(UP,DIR.divideScalar(length));
  node.scale.set(1,length,1);
}

function Player({bat=false,reserve=false,play,country}:{bat?:boolean;reserve?:boolean;play:Play;country:Country}){
  const kit=country.color;
  const body=useRef<T.Group>(null);
  const arm=useRef<T.Group>(null);
  const legs=useRef<T.Group>(null);
  const held=useRef<T.Group>(null);
  const limbs=useRef<(T.Group|null)[]>([]);

  // Two-bone arms that keep both gloves on the handle wherever the bat swings.
  function grip(){
    const blade=arm.current!;
    const yaw=Math.PI+(reserve?0:-.55);
    // The torso's local +X shoulder ends up on the far side once it has turned.
    for(const i of [0,1]){
      const upper=limbs.current[i*3],fore=limbs.current[i*3+1],glove=limbs.current[i*3+2];
      if(!upper||!fore||!glove)continue;
      const side=i?-1:1;
      HAND.set(0,i?-.215:-.085,0).applyQuaternion(blade.quaternion).add(blade.position);
      SHOULDER.set(Math.cos(yaw)*-side*.235,1.45,-Math.sin(yaw)*-side*.235);
      DIR.subVectors(HAND,SHOULDER);
      const reach=DIR.length();
      MID.copy(SHOULDER).addScaledVector(DIR,.5);
      SIDE.set(side*-.6,-.75,.35).normalize();
      const bend=Math.sqrt(Math.max(0,.32*.32-reach*reach/4));
      ELBOW.copy(MID).addScaledVector(SIDE,bend);
      span(upper,SHOULDER,ELBOW);
      span(fore,ELBOW,HAND);
      glove.position.copy(HAND);
      glove.quaternion.copy(blade.quaternion);
    }
  }
  useFrame(()=>{
    if(!body.current||!arm.current||!legs.current)return;
    if(held.current)held.current.visible=play.time<windup;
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
        grip();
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
      grip();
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
  const skin=bat?tones[reserve?1:0]:tones[3];
  // The striker stands side-on; everyone else is square to the pitch.
  const yaw=bat?Math.PI+(reserve?0:-.55):0;
  return <group ref={body} position={bat?[-.34,0,.28]:[.88,0,-22]}>
    <Shadow/>
    <group ref={legs} position-y={.88}>
      {[-1,1].map(s=><group key={s} position={[s*.135,0,bat?s*.15:0]}>
        <Part name="Leg" kit={kit} trim={country.trim}/>
        {bat&&<group position={[0,-.54,-.075]} rotation-y={Math.PI}><Part name="Pad" trim={country.trim}/></group>}
        <group position={[0,-.8,bat?-.02:.02]} rotation-y={bat?Math.PI+s*.18:0}><Part name="Shoe" trim={country.trim}/></group>
      </group>)}
    </group>
    <group rotation-y={yaw}><Part name="Torso" kit={kit} trim={country.trim} skin={skin}/></group>
    <group position-y={1.68} rotation-y={bat?Math.PI+(reserve?0:-.18):0}>
      <Head skin={skin} helmet={bat} kit={kit} trim={country.trim}/>
    </group>
    {bat?<group>
      <group ref={arm} position={[.32,1.01,-.16]}>
        <BatModel/>
      </group>
      {[0,1].map(i=><group key={i}>
        <group ref={node=>{limbs.current[i*3]=node;}}><Part name="Upper" kit={kit} trim={country.trim}/></group>
        <group ref={node=>{limbs.current[i*3+1]=node;}}><Part name="Fore" skin={skin}/></group>
        <group ref={node=>{limbs.current[i*3+2]=node;}}><group rotation-y={i?Math.PI*.9:Math.PI*.75}><Part name="Glove" trim={country.trim}/></group></group>
      </group>)}
    </group>:<>
      <group position={[.27,1.45,0]} rotation-z={.2}>
        <group rotation-y={Math.PI}><Part name="Arm" kit={kit} trim={country.trim} skin={skin}/></group>
      </group>
      <group ref={arm} position={[-.27,1.45,0]}>
        <group scale={[1,1.04,1]}><Part name="Arm" kit={kit} trim={country.trim} skin={skin}/></group>
        <group ref={held} position={[0,-.79,0]} scale={.8}><BallModel/></group>
      </group>
    </>}
  </group>;
}

function Stumps({play,far=false}:{play:Play;far?:boolean}){
  const modelBails=useRef<T.Object3D|null>(null);
  const bindBails=useMemo(()=>(node:T.Object3D|null)=>{modelBails.current=node;},[]);
  useFrame(()=>{
    const led=modelBails.current;
    if(!led)return;
    const c=play.result?.chase;
    const broken=play.result?.out && !play.result.caught && far===(c?.end===-19);
    const t=broken?Math.max(0,(fieldTime(play)-(c?.arrival??.1))/1.65):0;
    // The Blender bails already sit at their resting height, so they fly from the origin.
    led.position.set(t,Math.max(-.73,3*t-6*t*t),t);
    led.rotation.z=t*12;
  });
  return <group position-z={far?-19:1}>
    <WicketModel onBails={bindBails}/>
  </group>;
}

// A short red streak behind a ball struck off the bat.
function Trail({play}:{play:Play}){
  const beads=useRef<(T.Mesh|null)[]>([]);
  useFrame(()=>{
    const struck=play.result?.pace&&play.time>contact(play.delivery)&&play.time<contact(play.delivery)+play.result.duration;
    beads.current.forEach((bead,i)=>{
      if(!bead)return;
      const time=play.time-(i+1)*.022;
      bead.visible=!!struck&&time>contact(play.delivery);
      if(!bead.visible)return;
      const p=position({...play,time});
      bead.position.set(p.x,p.y,p.z);
    });
  });
  return <>{Array.from({length:9},(_,i)=><mesh key={i} visible={false} ref={node=>{beads.current[i]=node;}} scale={.075*(1-i/11)}>
    <sphereGeometry args={[1,10,8]}/><meshBasicMaterial color="#ff3b3b" transparent opacity={.5*(1-i/9)} depthWrite={false} blending={T.AdditiveBlending}/>
  </mesh>)}</>;
}

export function World({play,behind,running,paused=false,releasedSoloBowling=false,waitAt,onTick,onResult,batKit,bowlKit,fielders}:{waitAt?:number;fielders:Field;batKit:Country;bowlKit:Country;play:Play;behind:boolean;running:boolean;paused?:boolean;releasedSoloBowling?:boolean;
  onTick:(t:number)=>void;onResult:(r:Result)=>void}){
  const { high } = useGraphicsQuality();
  const gloves=useRef<T.Group>(null);
  const keeper=useRef<T.Group>(null);
  const keeperArms=useRef<(T.Group|null)[]>([]);
  const ball=useRef<T.Group>(null);
  const shadow=useRef<T.Group>(null);
  const finished=useRef<Play|null>(null);
  const d=play.delivery;
  const mark=incoming(d,windup+(contact(d)-windup)*d.bounce);
  useStadiumEnvironment();
  useFrame(({camera,size},dt)=>{
    if(!ball.current||!shadow.current)return;
    // A blocking modal freezes the delivery: no clock, no result, no wicket.
    if(running&&!paused&&finished.current!==play){
      play.time=advanceDelivery(play.time,dt,paused,releasedSoloBowling&&waitAt===undefined);
      // Online the bowler waits at release, the batter at contact. Only
      // paired inputs can resolve the ball, even if a packet arrives late.
      if(waitAt!==undefined)play.time=Math.min(play.time,waitAt);
      onTick(play.time);
      if(waitAt===undefined&&play.time>=contact(d)&&!play.result)play.result=resolve(d,play.swing,fielders);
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
    const fov=Math.max(behind?38:37,2*Math.atan(.41*size.height/size.width)*180/Math.PI);
    if(lens.fov!==fov){lens.fov=fov;lens.updateProjectionMatrix();}
    const hit=play.result?.pace?ease((play.time-contact(d))/.42):0;
    const origin=behind?[1.08,3.65,7.25]:[-.75,7.35,-33.8];
    const aim=behind?[0,.95,-5.8]:[0,.27,-13.35];
    // Cut across the pitch on contact without passing through the players.
    const c=play.result?.chase;
    const clock=fieldTime(play);
    if(keeper.current)keeper.current.position.set(0,0,3.6-(c?.end===1?2.2*ease(clock/.95):0));
    if(gloves.current){
      const reach=c?.end===1?ease((clock-c.arrival+.45)/.45):0;
      gloves.current.position.set(0,.8+.32*reach,-.34-.17*reach);
      gloves.current.scale.x=1-.58*reach;
      for(const i of [0,1]){
        const upper=keeperArms.current[i*2],fore=keeperArms.current[i*2+1];
        if(!upper||!fore)continue;
        const side=i?1:-1;
        SHOULDER.set(side*.22,1.35,-.26);
        HAND.copy(gloves.current.position);
        HAND.x+=side*.13*gloves.current.scale.x;
        HAND.y-=.1;HAND.z+=.06;
        ELBOW.addVectors(SHOULDER,HAND).multiplyScalar(.5);
        ELBOW.x+=side*.14;ELBOW.z-=.02;ELBOW.y-=.04;
        span(upper,SHOULDER,ELBOW);
        span(fore,ELBOW,HAND);
      }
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
  return <PlayerParts>
    <Ground/><Team play={play} fielders={fielders} gold={bowlKit.color} trim={bowlKit.trim}/>
    <Stumps play={play}/><Stumps play={play} far/>
    <Player play={play} bat reserve country={batKit}/>
    <group ref={keeper} scale={[1,.8,1]}>
      <Shadow/>
      <group position={[0,-.06,.02]} rotation={[-.2,Math.PI,0]}><Part name="Torso" kit={bowlKit.color} trim={bowlKit.trim} skin={tones[4]}/></group>
      <group position={[0,1.63,-.2]} rotation-y={Math.PI}><Part name="Head" skin={tones[4]}/><Part name="Helmet" trim={bowlKit.trim}/></group>
      {[0,1].map(i=><group key={i}>
        <group ref={node=>{keeperArms.current[i*2]=node;}}><Part name="Upper" kit={bowlKit.color} trim={bowlKit.trim}/></group>
        <group ref={node=>{keeperArms.current[i*2+1]=node;}}><Part name="Fore" skin={tones[4]}/></group>
      </group>)}
      <group ref={gloves}>
        {[-1,1].map(n=><group key={n} position-x={.13*n} rotation={[0,Math.PI,-.25*n]} scale={[n,1,1]}><Part name="KeeperGlove" trim={bowlKit.trim}/></group>)}
      </group>
      {[-1,1].map(n=><group key={n} position={[.19*n,.9,0]} rotation-z={.1*n}>
        <Part name="Leg" kit={bowlKit.color} trim={bowlKit.trim}/>
        <group position={[0,-.54,-.075]} rotation-y={Math.PI}><Part name="Pad" trim={bowlKit.trim}/></group>
        <group position={[0,-.82,-.03]} rotation-y={Math.PI}><Part name="Shoe" trim={bowlKit.trim}/></group>
      </group>)}
    </group>
    <Player play={play} bat country={batKit}/><Player play={play} country={bowlKit}/>
    <group ref={ball}>
      <BallModel/>
    </group>
    <group ref={shadow}><Shadow width={.14}/></group>
    {!play.result&&<mesh position={[mark.x,.045,mark.z]} rotation-x={-Math.PI/2}>
      <ringGeometry args={[.31,.39,48]}/><meshBasicMaterial color={[0,2.1,1.7]} transparent opacity={.9} depthWrite={false}/>
    </mesh>}
    <Trail play={play}/>
    {high?<Effects/>:null}
  </PlayerParts>;
}
