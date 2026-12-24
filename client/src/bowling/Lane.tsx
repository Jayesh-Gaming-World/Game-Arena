import { blend, viewFor, type Angle, type View } from "./camera";
import { Marquee } from "./Marquee";
import { memo, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import { deck, distance, hz, path, type Roll, type Shot } from "./game";

const clamp = (x:number) => Math.min(1,Math.max(0,x));
const smooth = (x:number) => clamp(x)**2*(3-2*clamp(x));
const mix = T.MathUtils.lerp;
const pinShape = [[0,0],[.145,0],[.165,.025],[.19,.13],[.24,.34],[.24,.46],[.206,.59],
  [.136,.78],[.096,.92],[.095,1.05],[.115,1.16],[.164,1.27],[.168,1.36],[.14,1.44],[.09,1.495],[0,1.52]];
const profile = new T.SplineCurve(pinShape.map(([x,y])=>new T.Vector2(x,y))).getPoints(42);
const pinGeo = new T.LatheGeometry(profile,32);
const white = new T.MeshStandardMaterial({color:0xfffaf0,roughness:.23});
const red = new T.MeshStandardMaterial({color:0xd31827,roughness:.27});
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

function Box({at,size,color,lit=false}:{at:[number,number,number];size:[number,number,number];color:string;lit?:boolean}) {
  return <mesh position={at}><boxGeometry args={size}/>{lit?<meshBasicMaterial color={color}/>:<meshStandardMaterial color={color}/>}</mesh>;
}

const Pin = memo(function Pin() {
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

const Room = memo(function Room(){
  const wood=useMemo(maple,[]);
  return <>
    <color attach="background" args={["#100f23"]}/>
    <hemisphereLight intensity={1.55} groundColor="#dfad89" color="#fff7ee"/>
    <directionalLight position={[-4,9,5]} intensity={2.05}/>
    <pointLight position={[0,5,1]} color="#fff3de" intensity={32}/>
    <Box at={[0,-.8,36]} size={[36,.4,90]} color={dark}/>
    <Box at={[0,5,-8]} size={[36,14,1]} color={dark}/>
    <Box at={[0,9,36]} size={[36,.2,90]} color="#1d1d35"/>
    {[-2,-1,0,1,2].map(n=><group key={n} position-x={n*6.25}>
      <mesh rotation-x={-Math.PI/2} position-z={36}>
        <planeGeometry args={[4.28,82]}/>
        <meshStandardMaterial map={wood} roughness={.29} color={n?"#aa91ad":"#fff4e5"}/>
      </mesh>
      <Box at={[0,0,72.6]} size={[4.28,.012,.09]} color={dark}/>
      <Box at={[0,3.73,-5.9]} size={[6.2,3,.4]} color="#30244d"/>
      {[-1,1].map(side=><group key={side}>
        <Box at={[side*2.58,-.31,36]} size={[.89,.08,82]} color="#34364a"/>
        <Box at={[side*3.03,.13,36]} size={[.17,.75,82]} color={dark}/>
        <Box at={[side*3.03,.52,36]} size={[.065,.035,82]} color={n?purple:cyan} lit/>
      </group>)}
      <Box at={[0,2.23,-5.62]} size={[6.23,.08,.09]} color={gold} lit/>
      {[0,1,2,3,4,5].map(i=><group key={i}>
        <Box at={[0,8.8,i*14]} size={[4,.08,.42]} color="#fff4df" lit/>
        <mesh rotation-x={-Math.PI/2} position={[0,.004,i*14+2]}>
          <planeGeometry args={[3.9,.58]}/><meshBasicMaterial transparent opacity={.105} color="#fff7dd" depthWrite={false}/>
        </mesh>
      </group>)}
      {n!==0 && deck.map((p,i)=><group key={i} position={[p.x,0,p.z]}><Pin/></group>)}
    </group>)}
    {[-3,-2,-1,0,1,2,3].map(i=><mesh key={i} position={[i*.52,.008,52+Math.abs(i)*1.2]} rotation-x={-Math.PI/2}>
      <circleGeometry args={[.15,3,Math.PI/2]}/><meshBasicMaterial color="#502d23"/>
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
    <Room/>
    <Marquee roll={roll} replay={replay} time={()=>clock.current.time}/>
    {deck.map((p,i)=><group key={i} ref={obj=>{pins.current[i]=obj;}} position={[p.x,0,p.z]}>
      <group><Pin/></group><Shadow radius={.33}/>
    </group>)}
    {!roll && guide.map(t=><mesh key={t} position={[path(shot,t),.035,distance*(1-t)]} scale={[1,.45,1]}>
      <sphereGeometry args={[.07+t*.06,10,6]}/><meshBasicMaterial color={Math.abs(path(shot,t))>2.14?"#ff413b":"#442590"}/>
    </mesh>)}
    <group ref={shade}><Shadow radius={.54}/></group>
    <group ref={ball}>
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
    </group>
  </>;
}
