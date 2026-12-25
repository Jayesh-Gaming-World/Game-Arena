import { blend, viewFor, type Angle, type View } from "./camera";
import { Marquee } from "./Marquee";
import { memo, useEffect, useMemo, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import { deck, distance, hz, path, type Roll, type Shot } from "./game";
import { useModel } from "../ArenaLights";

const pinModel = require("../../assets/models/strike-zone-pin.glb") as number;
const ballModel = require("../../assets/models/strike-zone-ball.glb") as number;
const alleyModel = require("../../assets/models/strike-zone-alley.glb") as number;

const clamp = (x:number) => Math.min(1,Math.max(0,x));
const smooth = (x:number) => clamp(x)**2*(3-2*clamp(x));
const mix = T.MathUtils.lerp;
const pinShape = [[0,0],[.145,0],[.165,.025],[.19,.13],[.24,.34],[.24,.46],[.206,.59],
  [.136,.78],[.096,.92],[.095,1.05],[.115,1.16],[.164,1.27],[.168,1.36],[.14,1.44],[.09,1.495],[0,1.52]];
const profile = new T.SplineCurve(pinShape.map(([x,y])=>new T.Vector2(x,y))).getPoints(42);
const pinGeo = new T.LatheGeometry(profile,32);
const white = new T.MeshPhysicalMaterial({color:0xfffaf0,roughness:.2,clearcoat:1,clearcoatRoughness:.08});
const red = new T.MeshPhysicalMaterial({color:0xd31827,roughness:.24,clearcoat:.8,clearcoatRoughness:.1});
const dark = "#15162b";
const gold = "#ffbc60";
const cyan = "#58edff";
const purple = "#b99aff";

function maple() {
  const w=512,h=1024, pixels=new Uint8Array(w*h*4);
  let seed=78;
  const random=()=> (seed=seed*16807%2147483647)/2147483647;
  for(let i=0;i<32;i++) {
    let tone=0;
    const offset=Math.floor(random()*320);
    for(let y=0;y<h;y++) {
      const seam=(y+offset)%341===0;
      if(!y||seam) tone=random()*28;
      for(let x=0;x<16;x++){
        const grain=5*Math.sin(x*2.7+Math.sin(y*.026+i)*1.7)+random()*6;
        const light=tone+grain-(x===0?30:seam?18:0);
        pixels.set([202+light,136+light,66+light,255],(y*w+i*16+x)*4);
      }
    }
  }
  const tex=new T.DataTexture(pixels,w,h);
  tex.colorSpace=T.SRGBColorSpace;
  tex.wrapT=T.RepeatWrapping;
  tex.repeat.y=6;
  tex.generateMipmaps=true;
  tex.minFilter=T.LinearMipmapLinearFilter;
  tex.magFilter=T.LinearFilter;
  tex.anisotropy=8;
  tex.needsUpdate=true;
  return tex;
}

// Soft radial glow sprite used for pin-deck pools, lamp halos and neon bloom.
function glowTexture(inner:string, outer:string) {
  const size=128, pixels=new Uint8Array(size*size*4);
  const a=new T.Color(inner), b=new T.Color(outer);
  for(let y=0;y<size;y++) for(let x=0;x<size;x++){
    const d=Math.min(1,Math.hypot(x-size/2+.5,y-size/2+.5)/(size/2));
    const f=(1-d)**2;
    const c=a.clone().lerp(b,d);
    pixels.set([c.r*255,c.g*255,c.b*255,f*255],(y*size+x)*4);
  }
  const tex=new T.DataTexture(pixels,size,size);
  tex.needsUpdate=true;
  return tex;
}

// Polished-lane reflection: a faint mirror of the overhead strip lights stretching down the lane.
function reflectionTexture() {
  const w=64,h=512,pixels=new Uint8Array(w*h*4);
  for(let y=0;y<h;y++){
    const v=y/h;
    for(let x=0;x<w;x++){
      const u=Math.abs(x/w-.5)*2;
      const core=Math.exp(-u*u*5.5);
      const fade=Math.sin(Math.PI*v)**.6;
      const shimmer=.82+.18*Math.sin(v*90+u*4);
      const a=core*fade*shimmer;
      pixels.set([255,244,222,a*255],(y*w+x)*4);
    }
  }
  const tex=new T.DataTexture(pixels,w,h);
  tex.needsUpdate=true;
  return tex;
}

function LaneEnvironment(){
  const gl=useThree(state=>state.gl);
  const scene=useThree(state=>state.scene);
  useEffect(()=>{
    let target:T.WebGLRenderTarget|null=null;
    const prevTone=gl.toneMapping, prevExposure=gl.toneMappingExposure;
    gl.toneMapping=T.ACESFilmicToneMapping;
    gl.toneMappingExposure=1.0;
    try{
      const generator=new T.PMREMGenerator(gl);
      target=generator.fromScene(new RoomEnvironment(),.04);
      scene.environment=target.texture;
      scene.environmentIntensity=.42;
      generator.dispose();
    }catch{
      // Reflections are optional on devices without float render targets.
    }
    return ()=>{
      scene.environment=null;
      target?.dispose();
      gl.toneMapping=prevTone;
      gl.toneMappingExposure=prevExposure;
    };
  },[gl,scene]);
  return null;
}

function Box({at,size,color,lit=false}:{at:[number,number,number];size:[number,number,number];color:string;lit?:boolean}) {
  return <mesh position={at}><boxGeometry args={size}/>{lit?<meshBasicMaterial color={color}/>:<meshStandardMaterial color={color}/>}</mesh>;
}

const Pin = memo(function Pin({model}:{model?:T.Group|null}) {
  const sculpted=useMemo(()=>{
    if(!model) return null;
    const copy=model.clone(true);
    copy.traverse(o=>{
      const mesh=o as T.Mesh;
      if(!mesh.isMesh) return;
      const mats=Array.isArray(mesh.material)?mesh.material:[mesh.material];
      mesh.material=mats.map(m=>{
        const c=m.clone() as T.MeshPhysicalMaterial;
        c.envMapIntensity=1.15;
        return c;
      });
      if(mats.length===1) mesh.material=(mesh.material as T.Material[])[0];
    });
    return copy;
  },[model]);
  if(sculpted) return <primitive object={sculpted}/>;
  return <>
    <mesh geometry={pinGeo} material={white}/>
    {[.94,1.04].map(y=><mesh key={y} position-y={y} material={red}><cylinderGeometry args={[.101,.101,.055,32]}/></mesh>)}
  </>;
});

function Shadow({radius}:{radius:number}) {
  return <group scale={[radius,1,radius*1.4]}>
    {[1,.7,.45].map(r=><mesh key={r} rotation-x={-Math.PI/2} position-y={.009}>
      <circleGeometry args={[r,20]}/><meshBasicMaterial color="#271020" transparent opacity={.19} depthWrite={false}/>
    </mesh>)}
  </group>;
}

const Room = memo(function Room({alley,pin}:{alley:T.Group|null;pin:T.Group|null}){
  const wood=useMemo(maple,[]);
  const glow=useMemo(()=>glowTexture("#fff1d2","#ff9a4a"),[]);
  const neon=useMemo(()=>glowTexture("#bff8ff","#3a6bff"),[]);
  const violetGlow=useMemo(()=>glowTexture("#e6d4ff","#7a3cff"),[]);
  const mirror=useMemo(reflectionTexture,[]);
  const lanes=[-2,-1,0,1,2];
  return <>
    <LaneEnvironment/>
    <color attach="background" args={["#0b0a1c"]}/>
    <fog attach="fog" args={["#0d0b20",46,120]}/>
    <hemisphereLight intensity={1.05} groundColor="#c99a78" color="#fff4ea"/>
    <directionalLight position={[-4,9,5]} intensity={1.35} color="#fff1e0"/>
    <pointLight position={[0,5,1]} color="#fff3de" intensity={22}/>
    {/* Warm key light over the pin deck so the pins read bright against the dark pit. */}
    <spotLight position={[0,7.6,7]} angle={.62} penumbra={.7} intensity={260} distance={26} color="#fff0d6"
      target-position={[0,0,-1]}/>
    <pointLight position={[0,3.2,-3.2]} color="#ffd9a8" intensity={18} distance={14}/>
    {/* Cool neon wash from the side walls. */}
    <pointLight position={[-13,2.4,30]} color="#5a7dff" intensity={40} distance={30}/>
    <pointLight position={[13,2.4,30]} color="#b35cff" intensity={40} distance={30}/>

    <Box at={[0,-.8,36]} size={[36,.4,90]} color="#0e0d1d"/>
    {/* Back wall with layered panels and a neon cove. */}
    <Box at={[0,5,-8]} size={[36,14,1]} color="#12102a"/>
    <Box at={[0,6.9,-7.45]} size={[36,.06,.04]} color="#7d5cff" lit/>
    <Box at={[0,.9,-7.45]} size={[36,.05,.04]} color="#3fd8ff" lit/>
    {/* Ceiling: deep coffered panels with warm downlight strips. */}
    <Box at={[0,9,36]} size={[36,.2,90]} color="#14132a"/>
    {Array.from({length:9},(_,i)=><Box key={i} at={[0,8.86,-4+i*9.5]} size={[36,.12,.5]} color="#1d1b38"/>)}
    {[-15,-9,9,15].map(x=><Box key={x} at={[x,8.86,36]} size={[.4,.1,90]} color="#1d1b38"/>)}
    {/* Mood cove lighting: warm centre spine with cool neon edges running the length of the hall. */}
    <Box at={[0,8.84,36]} size={[.22,.05,90]} color="#ffd7a0" lit/>
    {[-1,1].map(side=><group key={side}>
      <Box at={[side*5.2,8.84,36]} size={[.09,.05,90]} color={side<0?"#58edff":"#c08bff"} lit/>
      <mesh rotation-x={Math.PI/2} position={[side*5.2,8.78,30]}>
        <planeGeometry args={[3.2,90]}/>
        <meshBasicMaterial map={side<0?neon:violetGlow} transparent opacity={.2} depthWrite={false} blending={T.AdditiveBlending}/>
      </mesh>
    </group>)}
    {/* Soft haze of coloured light hanging over the far end of the lanes. */}
    <mesh position={[0,6.2,-4.6]}>
      <planeGeometry args={[34,6]}/>
      <meshBasicMaterial map={violetGlow} transparent opacity={.22} depthWrite={false} blending={T.AdditiveBlending}/>
    </mesh>
    {/* Side walls: dark acoustic panels framed by neon lines. */}
    {[-1,1].map(side=><group key={side}>
      <Box at={[side*16.4,4,36]} size={[.4,10,90]} color="#15132c"/>
      {Array.from({length:12},(_,i)=><Box key={i} at={[side*16.15,4,-2+i*7]} size={[.08,9,.12]} color="#221d42"/>)}
      <Box at={[side*16.1,6.6,36]} size={[.05,.07,90]} color={side<0?"#58edff":"#c08bff"} lit/>
      <Box at={[side*16.1,1.4,36]} size={[.05,.05,90]} color="#ffb45c" lit/>
      <mesh position={[side*15.9,4.2,24]} rotation-y={side<0?Math.PI/2:-Math.PI/2}>
        <planeGeometry args={[60,7]}/>
        <meshBasicMaterial map={side<0?neon:violetGlow} transparent opacity={.16} depthWrite={false} blending={T.AdditiveBlending}/>
      </mesh>
    </group>)}

    {lanes.map(n=><group key={n} position-x={n*6.25}>
      <mesh rotation-x={-Math.PI/2} position-z={36}>
        <planeGeometry args={[4.28,82]}/>
        <meshPhysicalMaterial map={wood} roughness={n?.34:.27} clearcoat={1} clearcoatRoughness={n?.16:.09}
          envMapIntensity={n?.7:1} color={n?"#ad95b0":"#fff1dc"}/>
      </mesh>
      {/* Mirror streaks of the ceiling lights on the polished boards. */}
      {[0,1,2,3,4,5].map(i=><mesh key={i} rotation-x={-Math.PI/2} position={[0,.006,i*14+7]}>
        <planeGeometry args={[1.5,12]}/>
        <meshBasicMaterial map={mirror} transparent opacity={n?.07:.13} depthWrite={false} blending={T.AdditiveBlending}/>
      </mesh>)}
      <Box at={[0,0,72.6]} size={[4.28,.012,.09]} color={dark}/>
      {/* Masking unit above the pins with a gold frame. */}
      <Box at={[0,3.73,-5.9]} size={[6.2,3,.4]} color="#2a1f45"/>
      <Box at={[0,2.2,-5.66]} size={[6.23,.1,.1]} color={gold} lit/>
      <Box at={[0,5.24,-5.66]} size={[6.23,.06,.08]} color={n?"#8f6bff":"#58edff"} lit/>
      {[-1,1].map(side=><group key={side}>
        {/* Gutters: recessed channel with a dark base and a lit outer lip. */}
        <Box at={[side*2.58,-.31,36]} size={[.89,.08,82]} color="#1b1c2c"/>
        <Box at={[side*2.2,-.14,36]} size={[.05,.3,82]} color="#26273a"/>
        <Box at={[side*3.03,.13,36]} size={[.17,.75,82]} color="#121124"/>
        <Box at={[side*3.03,.52,36]} size={[.065,.035,82]} color={n?purple:cyan} lit/>
      </group>)}
      {/* Overhead fixtures: housing, glowing tube and halo. */}
      {[0,1,2,3,4,5].map(i=><group key={i}>
        <Box at={[0,8.98,i*14]} size={[4.3,.12,.7]} color="#23213d"/>
        <Box at={[0,8.8,i*14]} size={[4,.08,.42]} color="#fff4df" lit/>
        <mesh rotation-x={Math.PI/2} position={[0,8.74,i*14]}>
          <planeGeometry args={[6,2.2]}/>
          <meshBasicMaterial map={glow} transparent opacity={.32} depthWrite={false} blending={T.AdditiveBlending}/>
        </mesh>
        <mesh rotation-x={-Math.PI/2} position={[0,.004,i*14+2]}>
          <planeGeometry args={[3.9,.58]}/><meshBasicMaterial transparent opacity={.07} color="#fff7dd" depthWrite={false}/>
        </mesh>
      </group>)}
      {/* Pin deck: warm pool of light and a soft glow behind the rack. */}
      <mesh rotation-x={-Math.PI/2} position={[0,.005,-1.4]}>
        <planeGeometry args={[5.2,6.4]}/>
        <meshBasicMaterial map={glow} transparent opacity={n?.26:.46} depthWrite={false} blending={T.AdditiveBlending}/>
      </mesh>
      <Box at={[0,.012,-4.55]} size={[4.28,.01,.05]} color="#ffe2ad" lit/>
      {n!==0 && deck.map((p,i)=><group key={i} position={[p.x,0,p.z]}><Pin model={pin}/></group>)}
    </group>)}
    {alley && <primitive object={alley}/>}
    {/* Approach dots and arrows */}
    {[-3,-2,-1,0,1,2,3].map(i=><mesh key={i} position={[i*.52,.008,52+Math.abs(i)*1.2]} rotation-x={-Math.PI/2}>
      <circleGeometry args={[.15,3,Math.PI/2]}/><meshBasicMaterial color="#5a3326"/>
    </mesh>)}
  </>;
});

export type SceneProps = {
  shot:Shot; rack:number[]; roll:Roll|null; replay:boolean; angle:Angle;
  color:string; onFinish:()=>void; onHit:()=>void;
};

export function Lane({shot,rack,roll,replay,angle,color,onFinish,onHit}:SceneProps){
  const transition=useRef<{angle:Angle; from:View; current:View; elapsed:number}|null>(null);
  const ball=useRef<T.Group>(null);
  const shade=useRef<T.Group>(null);
  const pins=useRef<(T.Group|null)[]>([]);
  const clock=useRef({roll,time:0,hit:false,done:false});
  const guide=useMemo(()=>Array.from({length:36},(_,i)=>(i+1)/36),[]);
  const pin=useModel(pinModel);
  const ballModelGroup=useModel(ballModel);
  const alleySource=useModel(alleyModel);
  const alley=useMemo(()=>{
    if(!alleySource) return null;
    const copy=alleySource.clone(true);
    copy.traverse(o=>{
      const mesh=o as T.Mesh;
      if(!mesh.isMesh) return;
      const m=mesh.material as T.MeshStandardMaterial;
      m.envMapIntensity=1.1;
    });
    return copy;
  },[alleySource]);
  const sculptedBall=useMemo(()=>{
    if(!ballModelGroup) return null;
    const copy=ballModelGroup.clone(true);
    copy.traverse(o=>{
      const mesh=o as T.Mesh;
      if(!mesh.isMesh) return;
      const mats=(Array.isArray(mesh.material)?mesh.material:[mesh.material]).map(m=>m.clone());
      mesh.material=Array.isArray(mesh.material)?mats:mats[0];
    });
    return copy;
  },[ballModelGroup]);
  useEffect(()=>{
    sculptedBall?.traverse(o=>{
      const mesh=o as T.Mesh;
      if(!mesh.isMesh) return;
      for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
        if(m.name==="BallShell"){
          const p=m as T.MeshPhysicalMaterial;
          p.color.set(color);
          p.envMapIntensity=1.35;
        }
      }
    });
  },[sculptedBall,color]);
  useFrame(({camera,size},dt)=>{
    if(!ball.current || !shade.current) return;
    if(clock.current.roll!==roll) clock.current={roll,time:0,hit:false,done:false};
    const state=clock.current;
    let x=shot.start,z=distance,y=.435,travel=0;
    if(roll){
      const slow=smooth((state.time-roll.impact+.28)/.25)*(1-smooth((state.time-roll.impact-.34)/.4));
      state.time+=Math.min(dt,.055)*(1-slow*(replay?.76:.48));
      const at=Math.min(state.time*hz,roll.samples.length-1);
      const i=Math.floor(at), a=roll.samples[i], b=roll.samples[Math.min(i+1,roll.samples.length-1)];
      x=mix(a.x,b.x,at-i); z=mix(a.z,b.z,at-i);
      travel=distance-z;
      if(a.gutter) y-=.28*smooth((Math.abs(x)-2.13)/.43);

      roll.pins.forEach((pin,k)=>{
        const obj=pins.current[pin.id];
        if(!obj) return;
        const age=pin.fall<0?0:Math.max(0,state.time-pin.fall);
        const tilt=Math.min(1,age/.23);
        const bounce=Math.abs(Math.sin(age*13.66))*Math.exp(-age*4);
        const px=mix(a.pins[k].x,b.pins[k].x,at-i), pz=mix(a.pins[k].z,b.pins[k].z,at-i);
        obj.position.set(px,pz< -5 ? -2 : 0,pz);
        obj.rotation.y=pin.angle+age*.65;
        const body=obj.children[0];
        body.rotation.x=tilt*Math.PI/2-bounce*.24;
        body.position.y=.22*tilt+.31*bounce;
        obj.visible=pz> -5.4;
      });
      if(!state.hit && state.time>=roll.contacts[0]) {state.hit=true;onHit();}
      if(!state.done && at===roll.samples.length-1) {state.done=true;onFinish();}
    } else {
      deck.forEach((p,i)=>{
        const obj=pins.current[i];
        if(!obj) return;
        obj.visible=rack.includes(i);
        obj.position.set(p.x,0,p.z);
        obj.rotation.y=0;
        obj.children[0].rotation.x=0;
        obj.children[0].position.y=0;
      });
    }
    ball.current.position.set(x,y,z);
    ball.current.rotation.x=-travel/.435;
    ball.current.visible=shade.current.visible=z> -5;
    shade.current.position.set(x,0,z);
    const desired=viewFor(angle,shot.start,x,z,replay);
    if(!transition.current || transition.current.angle!==angle){
      const prior=transition.current?.current??desired;
      transition.current={angle,from:prior,current:prior,elapsed:0};
    }
    const move=transition.current;
    move.elapsed+=dt;
    const view=move.current=move.elapsed<.32
      ? blend(move.from,desired,smooth(move.elapsed/.32)) : desired;
    const lens=camera as T.PerspectiveCamera;
    const fov=Math.max(view.fov,2*Math.atan(.38*size.height/size.width)*180/Math.PI);
    if(lens.fov!==fov){lens.fov=fov;lens.updateProjectionMatrix();}
    camera.position.set(view.x,view.y,view.z);
    camera.lookAt(view.tx,view.ty,view.tz);
  });
  return <>
    <Room alley={alley} pin={pin}/>
    <Marquee roll={roll} replay={replay} time={()=>clock.current.time}/>
    {deck.map((p,i)=><group key={i} ref={obj=>{pins.current[i]=obj;}} position={[p.x,0,p.z]}>
      <group><Pin model={pin}/></group><Shadow radius={.33}/>
    </group>)}
    {!roll && guide.map(t=><mesh key={t} position={[path(shot,t),.035,distance*(1-t)]} scale={[1,.45,1]}>
      <sphereGeometry args={[.07+t*.06,10,6]}/><meshBasicMaterial color={Math.abs(path(shot,t))>2.14?"#ff413b":"#442590"}/>
    </mesh>)}
    <group ref={shade}><Shadow radius={.54}/></group>
    <group ref={ball}>
      {sculptedBall ? <primitive object={sculptedBall}/> : <>
      <mesh><sphereGeometry args={[.435,48,32]}/><meshPhysicalMaterial color={color} roughness={.21} clearcoat={1} metalness={.16}/></mesh>
      {[-1,1].map(s=><group key={s} rotation={[.45,.57,0]}>
        <mesh position-z={s*.15}>
          <torusGeometry args={[Math.sqrt(.435**2-.15**2),.006,8,80]}/>
          <meshStandardMaterial color={gold}/>
        </mesh>
      </group>)}
      {[[-.12,.19],[.04,.22],[.03,.015]].map(([x,y],i)=><mesh key={i} position={[x,y,Math.sqrt(.42**2-x*x-y*y)]}>
        <sphereGeometry args={[i===2?.062:.047,16,12]}/><meshStandardMaterial color="#100c1a"/>
      </mesh>)}
      </>}
    </group>
  </>;
}
