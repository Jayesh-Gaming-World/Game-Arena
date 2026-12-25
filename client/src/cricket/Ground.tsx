import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import { FloodlightTowers, RopeModel } from "./Models";
import { useCricketTexture } from "./useCricketTexture";
import { useGraphicsQuality } from "../graphicsQuality";

type V = [number,number,number];
export function Block({at, size, color, lit=false, tilt=0}:{
  at:V; size:V; color:string; lit?:boolean; tilt?:number
}) {
  return <mesh position={at} rotation-z={tilt}>
    <boxGeometry args={size}/>
    {lit ? <meshBasicMaterial color={color}/> : <meshStandardMaterial color={color}/>}
  </mesh>;
}

// Night sky: near-black navy overhead fading to a floodlit haze at the horizon, with a few stars.
function skyTexture(){
  const w=2048,h=1024,data=new Uint8Array(w*h*4);
  const stops:[number,number[]][]=[[0,[2,4,16]],[.45,[7,16,44]],[.7,[20,38,82]],[.88,[52,70,118]],[1,[88,96,140]]];
  let seed=7;const rand=()=>(seed=seed*16807%2147483647)/2147483647;
  for(let y=0;y<h;y++){
    // The top image row maps to the bottom of the sphere, so row h/2 is the horizon.
    const t=Math.min(1,Math.max(0,(1-y/(h-1))*2));
    let k=0; while(k<stops.length-2 && t>stops[k+1][0]) k++;
    const [t0,c0]=stops[k],[t1,c1]=stops[k+1];
    const f=Math.min(1,Math.max(0,(t-t0)/(t1-t0)));
    const c=[0,1,2].map(j=>c0[j]+(c1[j]-c0[j])*f);
    for(let x=0;x<w;x++){
      const star=y>h*.56&&rand()>.9995?rand()*120:0;
      // Write the same RGBA bytes without allocating two million temporary arrays.
      const offset=(y*w+x)*4;
      data[offset]=c[0]+star;
      data[offset+1]=c[1]+star;
      data[offset+2]=c[2]+star;
      data[offset+3]=255;
    }
  }
  const tex=new T.DataTexture(data,w,h);
  tex.colorSpace=T.SRGBColorSpace;
  tex.flipY=false;
  tex.magFilter=T.LinearFilter;
  tex.needsUpdate=true;
  return tex;
}

// Soft halo for floodlight glare.
function haloTexture(){
  const size=128,data=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const d=Math.min(1,Math.hypot(x-size/2+.5,y-size/2+.5)/(size/2));
    const a=(1-d)**2.2;
    data.set([255,250,232,a*255],(y*size+x)*4);
  }
  const tex=new T.DataTexture(data,size,size);
  tex.needsUpdate=true;
  return tex;
}

// Volumetric-style glare: light shafts falling from each floodlight head toward the square.
const beamShader={
  vertexShader:"varying vec2 vUv;varying vec3 vN;varying vec3 vV;void main(){vUv=uv;vec4 mv=modelViewMatrix*vec4(position,1.0);vN=normalize(normalMatrix*normal);vV=-mv.xyz;gl_Position=projectionMatrix*mv;}",
  fragmentShader:"varying vec2 vUv;varying vec3 vN;varying vec3 vV;void main(){float edge=pow(clamp(abs(dot(normalize(vN),normalize(vV))),0.0,1.0),2.2);float fall=pow(clamp(vUv.y,0.0,1.0),2.4);gl_FragColor=vec4(vec3(.72,.82,1.0),edge*fall*.12);}",
};
function Beams(){
  const beams=useMemo(()=>Array.from({length:12},(_,i)=>{
    const a=(i+.5)*Math.PI/6;
    const from=new T.Vector3(Math.sin(a)*75.5,28,Math.cos(a)*75.5);
    const to=new T.Vector3(Math.sin(a)*34,0,Math.cos(a)*34);
    const length=from.distanceTo(to);
    return {length,middle:from.clone().add(to).multiplyScalar(.5),
      turn:new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),from.clone().sub(to).normalize())};
  }),[]);
  return <>{beams.map((beam,i)=><mesh key={i} position={beam.middle} quaternion={beam.turn}>
    <cylinderGeometry args={[2.6,11,beam.length,24,1,true]}/>
    <shaderMaterial args={[beamShader]} transparent depthWrite={false} side={T.DoubleSide} blending={T.AdditiveBlending}/>
  </mesh>)}</>;
}

// Camera flashes popping around the stands.
function Flashes(){
  const points=useRef<T.Points>(null);
  const positions=useMemo(()=>new Float32Array(42*3),[]);
  const clock=useRef(0);
  useFrame((_,dt)=>{
    clock.current+=dt;
    if(clock.current<.11||!points.current)return;
    clock.current=0;
    const attribute=points.current.geometry.attributes.position as T.BufferAttribute;
    for(let k=0;k<4;k++){
      const i=Math.floor(Math.random()*42),row=Math.floor(Math.random()*22),a=Math.random()*Math.PI*2;
      const radius=64.4+row*.68;
      attribute.setXYZ(i,Math.sin(a)*radius,2+row*.49+Math.floor(row/8)*1.65,Math.cos(a)*radius);
    }
    attribute.needsUpdate=true;
  });
  return <points ref={points} frustumCulled={false}>
    <bufferGeometry><bufferAttribute attach="attributes-position" args={[positions,3]}/></bufferGeometry>
    <pointsMaterial color={[4,4.2,5]} size={.34} sizeAttenuation/>
  </points>;
}

function Boards(){
  const map=useCricketTexture("boards");
  useFrame((_,dt)=>{if(map)map.offset.x=(map.offset.x+dt*.018)%1;});
  return <mesh position-y={.66}>
    <cylinderGeometry args={[60.6,60.6,1.2,160,1,true]}/>
    <meshBasicMaterial key={map?1:0} map={map} color={map?[1.12,1.12,1.12]:"#12346e"} side={T.BackSide}/>
  </mesh>;
}

// Giant replay screens at both ends.
function Screens(){
  const map=useCricketTexture("screen");
  return <>{[-1,1].map(n=><group key={n} position={[0,10.6,n*63.6]} rotation-y={n>0?Math.PI:0}>
    <mesh position-z={-.25}><boxGeometry args={[14.8,7.8,.4]}/><meshStandardMaterial color="#0b1020" metalness={.6} roughness={.4}/></mesh>
    <mesh><planeGeometry args={[14,7]}/><meshBasicMaterial key={map?1:0} map={map} color={map?[1.15,1.15,1.15]:"#0c1c4a"} fog={false}/></mesh>
    {[-5,5].map(x=><mesh key={x} position={[x,-5.6,-.3]}><boxGeometry args={[.35,3.6,.35]}/><meshStandardMaterial color="#394258" metalness={.8} roughness={.4}/></mesh>)}
  </group>)}</>;
}

function Field(){
  const grass=useCricketTexture("outfield"),turfNormal=useCricketTexture("turfNormal");
  const clay=useCricketTexture("pitch"),clayNormal=useCricketTexture("pitchNormal");
  return <>
    <mesh rotation-x={-Math.PI/2} receiveShadow>
      <planeGeometry args={[135,135]}/>
      <meshStandardMaterial key={grass&&turfNormal?1:0} map={grass} normalMap={turfNormal} normalScale={[.55,.55]}
        color={grass?"#ffffff":"#35702a"} roughness={.86} envMapIntensity={.45}/>
    </mesh>
    <mesh rotation-x={-Math.PI/2} position={[0,.012,-9]} receiveShadow renderOrder={1}>
      <planeGeometry args={[3.35,23]}/>
      <meshStandardMaterial key={clay&&clayNormal?1:0} map={clay} normalMap={clayNormal} color={clay?"#ffffff":"#b8955f"}
        roughness={.8} envMapIntensity={.5} transparent={!!clay} depthWrite={false} polygonOffset polygonOffsetFactor={-2}/>
    </mesh>
  </>;
}

// Floodlight rig: two shadow-casting keys from opposite towers, like a real night match.
function Lights(){
  const target=useMemo(()=>{const o=new T.Object3D();o.position.set(0,0,-9);o.updateMatrixWorld();return o;},[]);
  return <>
    <hemisphereLight intensity={.75} color="#cfdcff" groundColor="#3d5a34"/>
    {([[[-16,30,10],2.05,"#fff5e6",2048],[[20,26,-30],.85,"#dce8ff",1024]] as const).map(([at,power,color,map],i)=>
      <directionalLight key={i} position={at as unknown as V} target={target} intensity={power} color={color} castShadow
        shadow-mapSize={[map,map]} shadow-bias={-.0004} shadow-normalBias={.025} shadow-radius={3}
        shadow-camera-left={-16} shadow-camera-right={16} shadow-camera-top={18} shadow-camera-bottom={-18}
        shadow-camera-near={8} shadow-camera-far={75}/>)}
    <directionalLight position={[10,14,30]} intensity={.55} color="#fff1dc"/>
    <spotLight position={[0,34,44]} angle={.7} penumbra={.85} intensity={750} distance={125} color="#fff2d8"/>
  </>;
}

// Keep the crowd split into sections with separate bounds so the renderer can cull
// sections outside the camera. Medium seats 360 spectators per row instead of 600.
const sections=12;
const Crowd = memo(function Crowd({perRow}:{perRow:number}){
  return <>{Array.from({length:sections},(_,index)=><CrowdSection key={index} index={index} perRow={perRow}/>)}</>;
});

function CrowdSection({index,perRow}:{index:number;perRow:number}){
  const heads=useRef<T.InstancedMesh>(null);
  const people=useRef<T.InstancedMesh>(null);
  useLayoutEffect(()=>{
    if(!people.current||!heads.current)return;
    const transform=new T.Object3D();
    const color=new T.Color();
    // Night crowd: mostly deep tones with pockets of bright shirts and banners.
    const kit=["#1b2f5c","#23365f","#7a2634","#2d4a6e","#1f5a56","#c98a32","#a9b4c8","#b8432f","#2a2f45","#38699c"];
    const perSection=24*perRow/sections, perSlice=perRow/sections;
    for(let slot=0;slot<perSection;slot++){
      const i=Math.floor(slot/perSlice)*perRow+index*perSlice+slot%perSlice;
      const row=Math.floor(i/perRow), angle=(i%perRow+.5*(row%2))*Math.PI*2/perRow;
      const radius=65+row*.68;
      transform.position.set(Math.sin(angle)*radius,1.43+row*.49+Math.floor(row/8)*1.65,Math.cos(angle)*radius);
      transform.rotation.y=angle;
      const height=.51+Math.random()*.2;
      transform.scale.set(.47,height,.32);
      transform.updateMatrix();
      people.current.setMatrixAt(slot,transform.matrix);
      transform.position.y+=height*.5+.1;
      transform.scale.setScalar(.133);
      transform.updateMatrix();
      heads.current.setMatrixAt(slot,transform.matrix);
      heads.current.setColorAt(slot,color.set(["#3d2119","#a8815f","#5e3a26","#8a5a3a"][i%4]));
      people.current.setColorAt(slot,color.set(kit[Math.floor(Math.random()*kit.length)]));
    }
    heads.current.instanceMatrix.needsUpdate=true;
    if(heads.current.instanceColor) heads.current.instanceColor.needsUpdate=true;
    people.current.instanceMatrix.needsUpdate=true;
    if(people.current.instanceColor) people.current.instanceColor.needsUpdate=true;
  },[index,perRow]);
  return <>
  <instancedMesh ref={heads} args={[undefined,undefined,24*perRow/sections]}>
    <octahedronGeometry/><meshStandardMaterial/>
  </instancedMesh>
  <instancedMesh ref={people} args={[undefined,undefined,24*perRow/sections]}>
    <cylinderGeometry args={[.57,.41,1,6]}/><meshStandardMaterial/>
  </instancedMesh></>;
}

function Band({r,y,h,color,lit=false}:{r:number;y:number;h:number;color:string;lit?:boolean}){
  return <mesh position-y={y}>
    <cylinderGeometry args={[r,r,h,96,1,true]}/>
    {lit?<meshBasicMaterial color={color} side={T.DoubleSide}/>:<meshStandardMaterial color={color} side={T.DoubleSide}/>}
  </mesh>;
}
export const fielders: [number,number][] = [
  [-13,-9],[16,-16],[-26,-28],[27,-33],[2,-49],[-19,12],[19,18],[-34,30],[41,5],
];

export const Ground=memo(function Ground(){
  const {low,medium}=useGraphicsQuality();
  const sky=useMemo(skyTexture,[]);
  const halo=useMemo(haloTexture,[]);
  return <>
    <mesh>
      <sphereGeometry args={[188,48,32]}/>
      <meshBasicMaterial map={sky} side={T.BackSide} fog={false} depthWrite={false}/>
    </mesh>
    <fog attach="fog" args={["#33477a",85,230]}/>
    <Lights/>
    <Field/>
    <RopeModel/>
    <Boards/>
    <mesh position-y={1.29}>
      <cylinderGeometry args={[60.7,60.7,.07,160,1,true]}/>
      <meshBasicMaterial color={[1.5,1.6,1.8]} side={T.DoubleSide}/>
    </mesh>
    {low?null:<><Crowd key={medium?"half":"full"} perRow={medium?360:600}/><Flashes/></>}
    <Band r={64} y={.5} h={1} color="#0a2c4c"/>
    {[0,1,2].map(i=><group key={i}>
      <Band r={65+i*5.44} y={.6+i*5.57} h={1.4} color="#111f42"/>
      <Band r={64.9+i*5.44} y={1.1+i*5.57} h={.2} color={i===1?"#ff6a3d":"#3fc4ff"} lit/>
      <mesh position-y={2.6+i*5.57}>
        <cylinderGeometry args={[71+i*5.44,65+i*5.44,4.4,96,1,true]}/>
        <meshStandardMaterial side={T.DoubleSide} color="#131f36"/>
      </mesh>
      {/* Tier front rail highlight. */}
      <Band r={64.85+i*5.44} y={1.34+i*5.57} h={.05} color="#cfe2ff" lit/>
    </group>)}
    <Band r={79} y={16.9} h={1.3} color="#0c1630"/>
    <Band r={78.9} y={16.3} h={.16} color="#f1fcff" lit/>
    {/* Cantilever roof canopy over the top tier. */}
    <mesh position-y={18.6}>
      <cylinderGeometry args={[70.5,80.5,1.1,96,1,true]}/>
      <meshStandardMaterial side={T.DoubleSide} color="#1b2c4a" metalness={.5} roughness={.5}/>
    </mesh>
    <mesh position-y={18.05}>
      <cylinderGeometry args={[70.6,70.6,.22,96,1,true]}/>
      <meshBasicMaterial color={[.9,1.7,2.4]} side={T.DoubleSide}/>
    </mesh>
    <FloodlightTowers/>
    <Beams/>
    {Array.from({length:12},(_,i)=><sprite key={i} position={[Math.sin((i+.5)*Math.PI/6)*75,28.4,Math.cos((i+.5)*Math.PI/6)*75]} scale={[17,10,1]}>
      <spriteMaterial map={halo} transparent opacity={.68} fog={false} depthWrite={false} blending={T.AdditiveBlending}/>
    </sprite>)}
    <Screens/>
    {/* Slatted sight screens behind each bowling end. */}
    {[-1,1].map(n=><group key={n} position-z={n*62}>
      {Array.from({length:10},(_,i)=><Block key={i} at={[0,.55+i*.6,0]} size={[13,.52,.14]} color="#dfe3ea"/>)}
      <Block at={[0,6.55,0]} size={[13.4,.25,.4]} color="#1d3558"/>
      <Block at={[0,.2,0]} size={[13.4,.3,.4]} color="#1d3558"/>
      {[-6.6,0,6.6].map(x=><Block key={x} at={[x,3.35,-.12]} size={[.22,6.6,.26]} color="#1d3558"/>)}
    </group>)}
  </>;
});
