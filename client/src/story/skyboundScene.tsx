// Render-only scene. All flight physics / collisions live in skyboundCourier.ts.
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { FlightHazard, FlightLevel, FlightState } from "./skyboundCourier";
import { arrivalDistance, routeHazards } from "./skyboundCourier";

const palettes = {
  harbor:{ sky:"#90c7db",fog:"#a9c4c5",shore:"#556e48",rock:"#655b4c",peak:"#b9b7ad",water:"#246c8b",light:"#fff0bf",sun:"#ffe9ac" },
  ridge:{ sky:"#8eafc2",fog:"#abbec2",shore:"#4a633e",rock:"#666d60",peak:"#b8b8aa",water:"#396c76",light:"#ffe4bd",sun:"#f9e7bd" },
  snow:{ sky:"#a6bcd0",fog:"#bdcad6",shore:"#879aa6",rock:"#626f86",peak:"#e3e7ed",water:"#4f839d",light:"#e7f1ff",sun:"#fff5d9" },
  storm:{ sky:"#566278",fog:"#66758b",shore:"#3b5356",rock:"#48526a",peak:"#9ca5bc",water:"#345268",light:"#c5d0e5",sun:"#d0dbeb" },
  dawn:{ sky:"#d3a9a4",fog:"#d2b3a9",shore:"#7d8790",rock:"#5b6575",peak:"#e3ddd9",water:"#648595",light:"#ffe0ad",sun:"#ffe8b4" },
} as const;
export const flightPalette=(level:FlightLevel)=>palettes[level.theme];
const rng=(n:number)=>{const v=Math.sin(n*127.1+31.19)*43758.5453;return v-Math.floor(v);};
function terrainHeight(x:number,distance:number,level:FlightLevel){
  const t=Math.abs(x)-47;
  if(t<0)return 0;
  const sign=x<0?1.89:4.7;
  const peaks=(.5+.5*Math.sin(distance*.018+sign))*(.62+.38*Math.sin(distance*.043+sign));
  const rise=Math.min(1,t/32);
  const jagged=Math.sin(x*.17+distance*.12)*1.7+Math.cos(distance*.19-x*.22)*1.3;
  const snow=level.theme==="snow"||level.theme==="dawn";
  return Math.max(0.2,2+rise*(12+(snow?40:29)*peaks+Math.min(20,t*.16)+jagged));
}
type Point=[number,number,number];
// Vertex colored corrugated terrain; one indexed mesh per ridge with a
// deterministic height field and just ~14k triangles for the largest mission.
function makeRidge(level:FlightLevel,sign:number){
  const p=flightPalette(level),positions:number[]=[],colors:number[]=[],indices:number[]=[];
  const depth=arrivalDistance(level)+180, cols=18, rows=Math.ceil(depth/12), step=depth/rows;
  const shore=new THREE.Color(p.shore),rock=new THREE.Color(p.rock),peak=new THREE.Color(p.peak);
  const color=new THREE.Color();
  for(let z=0;z<=rows;z++)for(let x=0;x<=cols;x++){
    const distance=z*step-70, lateral=sign*(47+x*7);
    const y=terrainHeight(lateral,distance,level);
    positions.push(lateral,y,-distance);
    color.copy(shore).lerp(rock,THREE.MathUtils.clamp((y-7)/24,0,1)).lerp(peak,THREE.MathUtils.clamp((y-29)/20,0,1));
    color.multiplyScalar(.88+rng(x*691+z*59+sign)*.20);colors.push(color.r,color.g,color.b);
    if(z<rows&&x<cols){const a=z*(cols+1)+x,b=a+1,c=a+cols+1,d=c+1;indices.push(...(sign>0?[a,b,c,b,d,c]:[a,c,b,b,c,d]));}
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));
  geometry.setIndex(indices);geometry.computeVertexNormals();return geometry;
}
function Ridge({level,sign}:{level:FlightLevel;sign:number}){
  const geometry=useMemo(()=>makeRidge(level,sign),[level,sign]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <mesh geometry={geometry} receiveShadow><meshStandardMaterial vertexColors roughness={.94} side={THREE.DoubleSide}/></mesh>;
}
// Instancing keeps several hundred evergreen silhouettes inexpensive. The
// snow routes use frosted layers rather than clipping trees through the runway.
function Trees({level}:{level:FlightLevel}){
  const p=flightPalette(level), stems=useRef<THREE.InstancedMesh>(null),needles=useRef<THREE.InstancedMesh>(null);
  const count=level.theme==="storm"?120:200;
  useEffect(()=>{
    if(!stems.current||!needles.current)return;
    const dummy=new THREE.Object3D(), color=new THREE.Color();
    for(let i=0;i<count;i++){
      const sign=i%2?1:-1,distance=rng(i*21.57+72)*(arrivalDistance(level)+30);
      const x=sign*(50+rng(i*61+9)*56),y=terrainHeight(x,distance,level),h=1.7+rng(i*89)*3.5;
      dummy.position.set(x,y+h*.26,-distance);dummy.scale.set(h*.12,h*.52,h*.12);dummy.rotation.set(0,0,0);dummy.updateMatrix();stems.current.setMatrixAt(i,dummy.matrix);
      dummy.position.y=y+h*.68;dummy.scale.set(h*.31,h*.82,h*.31);dummy.rotation.y=i*2.39;dummy.updateMatrix();needles.current.setMatrixAt(i,dummy.matrix);
      color.set(level.theme==="snow"||level.theme==="dawn"?"#9caaa7":"#2a503f").multiplyScalar(.78+rng(i*86)*.35);
      needles.current.setColorAt(i,color);
    }
    stems.current.instanceMatrix.needsUpdate=true;needles.current.instanceMatrix.needsUpdate=true;if(needles.current.instanceColor)needles.current.instanceColor.needsUpdate=true;
  },[level,count,p]);
  return <group>
    <instancedMesh ref={stems} args={[undefined,undefined,count]}><cylinderGeometry args={[.5,.65,1,5]}/><meshStandardMaterial color="#645b4d" roughness={1}/></instancedMesh>
    <instancedMesh ref={needles} args={[undefined,undefined,count]}><coneGeometry args={[1,1,6]}/><meshStandardMaterial color="#fff" roughness={1}/></instancedMesh>
  </group>;
}
function Water({level}:{level:FlightLevel}){
  const p=flightPalette(level);
  const geometry=useMemo(()=>{
    const depth=arrivalDistance(level)+180,geo=new THREE.PlaneGeometry(220,depth,44,Math.ceil(depth/7));
    geo.rotateX(-Math.PI/2);geo.translate(0,-.18,-depth/2+70);
    const pos=geo.getAttribute("position"),color=new THREE.Color(),base=new THREE.Color(p.water),colors:number[]=[];
    for(let i=0;i<pos.count;i++){
      const x=pos.getX(i), z=pos.getZ(i),wave=Math.sin(z*.21+x*.26)*.10+Math.sin(z*.14-x*.33)*.07;
      pos.setY(i,-.18+wave);
      color.copy(base).multiplyScalar(.92+wave*.55+rng(i*32)*.12);colors.push(color.r,color.g,color.b);
    }
    geo.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));geo.computeVertexNormals();return geo;
  },[level,p]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <mesh geometry={geometry} receiveShadow><meshStandardMaterial vertexColors roughness={level.theme==="snow"?.65:.31} metalness={.14}/></mesh>;
}
function Clouds({level}:{level:FlightLevel}){
  const count=level.theme==="storm"?18:11;
  const cloudColor=level.theme==="storm"?"#74859f":level.theme==="dawn"?"#f1d3c4":"#e8e7e3";
  return <group>
    {Array.from({length:count},(_,i)=>{
      const side=i%2===0?1:-1, distance=10+rng(i*47+19)*arrivalDistance(level), x=side*(48+rng(i*41+4)*64),y=35+rng(i*21+8)*13;
      return <group key={i} position={[x,y,-distance]}>
        {[[-7,0,3],[0,2,0],[7,-.8,2]].map((v,j)=><mesh key={j} position={v as Point} scale={[10+j*2,3.2+j*.4,7]}>
          <sphereGeometry args={[1,9,7]}/><meshStandardMaterial color={cloudColor} roughness={1} transparent opacity={.66} depthWrite={false}/>
        </mesh>)}
      </group>;
    })}
  </group>;
}
// A single lightweight weather mesh follows the aircraft in the cold/storm
// routes. No screen flashes or heavy transparent particle layers.
function FlightWeather({level,live}:{level:FlightLevel;live:MutableRefObject<FlightState>}){
  const snow=level.theme==="snow"||level.theme==="dawn",storm=level.theme==="storm";
  const mesh=useRef<THREE.Points>(null),geometry=useMemo(()=>{
    const coords:number[]=[];
    if(snow||storm)for(let i=0;i<150;i++)coords.push((rng(i*51+8)-.5)*56,(rng(i*79+3)-.5)*29,(rng(i*17+16)-.5)*60);
    const geo=new THREE.BufferGeometry();geo.setAttribute("position",new THREE.Float32BufferAttribute(coords,3));return geo;
  },[snow,storm]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  useFrame((_,dt)=>{
    if(!mesh.current||(!snow&&!storm))return;
    const p=live.current,positions=geometry.getAttribute("position");
    mesh.current.position.set(p.x,p.y,-p.distance-8);
    for(let i=0;i<positions.count;i++){
      let x=positions.getX(i)+(storm?1.5:.4)*dt,y=positions.getY(i)-(storm?14:1.6)*dt,z=positions.getZ(i)+p.speed*.35*dt;
      if(y<-14.5)y+=29;if(z>30)z-=60;if(x>28)x-=56;
      positions.setXYZ(i,x,y,z);
    }
    positions.needsUpdate=true;
  });
  if(!snow&&!storm)return null;
  return <points ref={mesh} geometry={geometry} frustumCulled={false}>
    <pointsMaterial color={storm?"#b6ccd1":"#f0e9e2"} size={storm?.14:.18} transparent opacity={storm?.30:.56} depthWrite={false}/>
  </points>;
}
function Hazard({hazard:h}:{hazard:FlightHazard}){
  const metal=h.kind==="crane"?"#b47c38":"#67727c";
  if(h.kind==="spire")return <group position={[h.x,0,-h.distance]}>
    <mesh position={[0,h.height/2,0]} scale={[h.width/1.8,h.height/2,h.depth/1.7]} rotation={[0,.4,0]}>
      <dodecahedronGeometry args={[1,0]}/><meshStandardMaterial color="#7e95ae" roughness={.9} flatShading/>
    </mesh>
    <mesh position={[0,h.height*.81,0]} scale={[h.width*.35,h.height*.22,h.depth*.35]}>
      <coneGeometry args={[1,2,5]}/><meshStandardMaterial color="#d9e3eb" roughness={.8}/>
    </mesh>
  </group>;
  return <group position={[h.x,0,-h.distance]}>
    <mesh position={[0,.6,0]}><boxGeometry args={[h.width,1.2,h.depth]}/><meshStandardMaterial color="#555e68" roughness={.92}/></mesh>
    {[-1,1].map(s=><group key={s}>
      <mesh position={[s*h.width*.35,h.height/2,0]}><boxGeometry args={[.33,h.height,.34]}/><meshStandardMaterial color={metal} roughness={.6} metalness={.15}/></mesh>
      {Array.from({length:5},(_,i)=><mesh key={i} position={[0,2+i*(h.height-3)/5,0]} rotation={[0,0,(i%2?1:-1)*.3]}><boxGeometry args={[h.width*.85,.22,.30]}/><meshStandardMaterial color={metal} roughness={.58}/></mesh>)}
    </group>)}
    <mesh position={[0,h.height-.6,0]}><boxGeometry args={[h.width,1.2,h.depth*.52]}/><meshStandardMaterial color={metal} roughness={.62}/></mesh>
    <mesh position={[0,h.height+.1,0]}><sphereGeometry args={[.28,7,5]}/><meshBasicMaterial color="#f3af58"/></mesh>
  </group>;
}
function AirportBuilding({level,x,z}:{level:FlightLevel;x:number;z:number}){
  const height=level.theme==="dawn"?9.5:6, width=level.theme==="dawn"?14:11;
  const buildingColor=level.theme==="harbor"?"#a09b84":"#b6bac0";
  return <group position={[x,level.runway.elevation,-z]}>
    <mesh position={[0,height/2,0]} castShadow><boxGeometry args={[width,height,10]}/><meshStandardMaterial color={buildingColor} roughness={.76}/></mesh>
    <mesh position={[0,height+.25,0]}><boxGeometry args={[width+.6,.5,10.6]}/><meshStandardMaterial color="#425260" roughness={.8}/></mesh>
    <mesh position={[0,height+2,-2]}><boxGeometry args={[4,4,4]}/><meshStandardMaterial color="#5d7887" roughness={.36}/></mesh>
    {Array.from({length:level.theme==="dawn"?3:2},(_,row)=>Array.from({length:5},(_,i)=><mesh key={row*5+i} position={[-width*.37+i*width*.185,1.7+row*2.65,5.01]}>
      <boxGeometry args={[1.5,1.05,.04]}/><meshStandardMaterial color="#726a50" emissive="#f8b75f" emissiveIntensity={.45}/>
    </mesh>))}
    {level.theme==="dawn"?<group position={[0,height-1.3,5.07]}>
      <mesh><boxGeometry args={[2.8,1,.08]}/><meshBasicMaterial color="#e35d57"/></mesh><mesh><boxGeometry args={[1,2.8,.08]}/><meshBasicMaterial color="#e35d57"/></mesh>
    </group>:<mesh position={[0,height+4,-2]}><sphereGeometry args={[.4,9,7]}/><meshBasicMaterial color="#f4b660"/></mesh>}
  </group>;
}
function Runway({level}:{level:FlightLevel}){
  const r=level.runway, center=r.distance+r.length/2;
  return <group position={[r.x,r.elevation,-center]}>
    <mesh position={[0,-r.elevation/2,0]} receiveShadow><boxGeometry args={[r.width+5,r.elevation,r.length+7]}/><meshStandardMaterial color="#777e7d" roughness={.93}/></mesh>
    <mesh position={[0,.025,0]} receiveShadow><boxGeometry args={[r.width,.08,r.length]}/><meshStandardMaterial color="#343e48" roughness={.87}/></mesh>
    {[-1,1].map(s=><group key={s}>
      <mesh position={[s*(r.width/2-.55),.08,0]}><boxGeometry args={[.16,.035,r.length-1]}/><meshBasicMaterial color="#efdfb9"/></mesh>
      {Array.from({length:9},(_,i)=><mesh key={i} position={[s*(r.width/2+.2),.25,-r.length/2+i*r.length/8]}><boxGeometry args={[.25,.35,.25]}/><meshBasicMaterial color="#f3c67b"/></mesh>)}
    </group>)}
    {Array.from({length:10},(_,i)=><mesh key={i} position={[0,.09,-r.length/2+5+i*(r.length-10)/9]}><boxGeometry args={[.30,.03,3.5]}/><meshBasicMaterial color="#d5dbe1"/></mesh>)}
    {Array.from({length:6},(_,i)=><mesh key={i} position={[(i-2.5)*r.width/8,.10,r.length*.43]}><boxGeometry args={[.72,.03,4]}/><meshBasicMaterial color="#f4f3e3"/></mesh>)}
  </group>;
}
function HarborDetails({level}:{level:FlightLevel}){
  if(level.theme!=="harbor")return null;
  return <group>
    {[0,1,2].map(i=><group key={i} position={[-34,0,-45-i*53]}>
      <mesh position={[0,.35,0]}><boxGeometry args={[11,1.5,22]}/><meshStandardMaterial color="#786e59" roughness={.91}/></mesh>
      <mesh position={[-2,2.3,-4]}><boxGeometry args={[6,3,8]}/><meshStandardMaterial color="#988b69"/></mesh>
      <mesh position={[-2,4.0,-4]} rotation={[0,0,Math.PI/4]}><boxGeometry args={[4.8,4.8,8.8]}/><meshStandardMaterial color="#523f36"/></mesh>
      {[0,1,2].map(j=><mesh key={j} position={[3,1.05,-6+j*5]}><boxGeometry args={[1.7,1.4,2]}/><meshStandardMaterial color={["#b36c43","#66888c","#d1b780"][j]}/></mesh>)}
      <mesh position={[8,.38,3]}><boxGeometry args={[3.6,.75,10]}/><meshStandardMaterial color="#d2b598"/></mesh>
      <mesh position={[8,1.6,2]}><boxGeometry args={[1.8,1.6,4]}/><meshStandardMaterial color="#e8e0ce"/></mesh>
    </group>)}
    <group position={[34,0,-65]}>
      <mesh position={[0,5,0]}><cylinderGeometry args={[1.05,1.9,10,14]}/><meshStandardMaterial color="#d8d0bb" roughness={.9}/></mesh>
      <mesh position={[0,2.5,0]}><cylinderGeometry args={[1.7,1.83,1.5,14]}/><meshStandardMaterial color="#a45741"/></mesh>
      <mesh position={[0,9.3,0]}><cylinderGeometry args={[1.35,1.35,1.2,14]}/><meshStandardMaterial color="#aa5b45"/></mesh>
      <mesh position={[0,10.1,0]}><cylinderGeometry args={[.9,.9,1.2,12]}/><meshBasicMaterial color="#ffe8ad"/></mesh>
      <mesh position={[0,11.2,0]}><coneGeometry args={[1.45,1.3,14]}/><meshStandardMaterial color="#974f3d"/></mesh>
    </group>
  </group>;
}
function FlightGateVisual({gate,index,live}:{gate:FlightLevel["gates"][number];index:number;live:MutableRefObject<FlightState>}){
  const material=useRef<THREE.MeshBasicMaterial>(null),marker=useRef<THREE.MeshBasicMaterial>(null);
  useFrame(()=>{
    const current=live.current.checkpoint===index,done=live.current.checkpoint>index;
    const color=done?"#91b4a6":current?"#ffd999":"#967b50";
    material.current?.color.set(color);marker.current?.color.set(color);
  });
  return <group position={[gate.x,gate.y,-gate.distance]}>
    <mesh scale={[gate.width/2,gate.height/2,1]}>
      <torusGeometry args={[1,.021,6,44]}/><meshBasicMaterial ref={material} color="#efd096" transparent opacity={.86}/>
    </mesh>
    {[-1,1].map(s=><mesh key={s} position={[s*gate.width*.49,.05,0]}><sphereGeometry args={[.38,8,5]}/><meshBasicMaterial color="#f2baa3"/></mesh>)}
    <mesh position={[0,gate.height/2+1.2,0]} rotation={[0,0,Math.PI/4]}><boxGeometry args={[.78,.78,.22]}/><meshBasicMaterial ref={marker} color="#ffd999"/></mesh>
  </group>;
}

// Original twin-engine cargo aircraft: tapered fuselage, cambered wing planform,
// contrasting orange controls, twin nacelles and spinning propellers.
const cream="#efe3cf",orange="#ce6f36",glass="#315768",trim="#444c51";
function Wing({tail=false}:{tail?:boolean}){
  const geometry=useMemo(()=>{
    const shape=new THREE.Shape(),length=tail?2.0:4.5,chord=tail?.72:1.36;
    shape.moveTo(-length,-.26);shape.lineTo(-length*.94,chord*.45);shape.lineTo(-.4,chord*.70);
    shape.lineTo(.4,chord*.70);shape.lineTo(length*.94,chord*.45);shape.lineTo(length,-.26);
    shape.lineTo(length*.85,-chord*.48);shape.lineTo(-length*.85,-chord*.48);shape.closePath();
    return new THREE.ExtrudeGeometry(shape,{depth:.10,bevelEnabled:true,bevelThickness:.055,bevelSize:.055,bevelSegments:1,steps:1});
  },[tail]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <group position={[0,tail?.33:.22,tail?2.31:.14]}>
    <mesh geometry={geometry} rotation={[-Math.PI/2,0,0]}><meshStandardMaterial color={cream} roughness={.58} metalness={.12}/></mesh>
    {[-1,1].map(s=><group key={s}>
      <mesh position={[s*(tail?1.81:4.04),.105,-.04]}><boxGeometry args={[tail?.38:.82,.12,tail?.68:.91]}/><meshStandardMaterial color={orange} roughness={.60}/></mesh>
      <mesh position={[s*(tail?.91:2.74),.13,tail?.27:.53]}><boxGeometry args={[tail?1.07:2.25,.075,tail?.22:.30]}/><meshStandardMaterial color={orange} roughness={.56}/></mesh>
      {!tail?<mesh position={[s*4.42,.12,.10]}><sphereGeometry args={[.105,8,5]}/><meshBasicMaterial color={s===1?"#77d6a7":"#ed6857"}/></mesh>:null}
    </group>)}
  </group>;
}
export function CourierAircraft({live}:{live:MutableRefObject<FlightState>}){
  const group=useRef<THREE.Group>(null),left=useRef<THREE.Group>(null),right=useRef<THREE.Group>(null);
  useFrame((_,delta)=>{
    const p=live.current;
    group.current?.position.set(p.x,p.y,-p.distance);
    group.current?.rotation.set(p.tilt,0,p.bank);
    for(const rotor of [left.current,right.current])if(rotor)rotor.rotation.z+=delta*(12+p.speed*.7);
  });
  return <group ref={group} position={[live.current.x,live.current.y,-live.current.distance]}>
    <mesh rotation={[Math.PI/2,0,0]} castShadow><capsuleGeometry args={[.54,3.6,7,14]}/><meshStandardMaterial color={cream} roughness={.48} metalness={.13}/></mesh>
    <mesh position={[0,-.16,.24]} rotation={[Math.PI/2,0,0]}><capsuleGeometry args={[.48,2.85,6,13]}/><meshStandardMaterial color={orange} roughness={.56}/></mesh>
    <mesh position={[0,.38,-1.55]} scale={[.46,.23,.52]}><sphereGeometry args={[1,12,8]}/><meshStandardMaterial color={glass} roughness={.17} metalness={.36}/></mesh>
    <mesh position={[0,-.03,-2]} rotation={[-Math.PI/2,0,0]}><coneGeometry args={[.48,.74,14]}/><meshStandardMaterial color={orange} roughness={.49}/></mesh>
    <Wing/><Wing tail/>
    <mesh position={[0,.86,2.13]} rotation={[.19,0,0]}><boxGeometry args={[.12,1.12,.98]}/><meshStandardMaterial color={orange} roughness={.58}/></mesh>
    <mesh position={[0,1.42,2.24]}><boxGeometry args={[.13,.17,.70]}/><meshStandardMaterial color={cream}/></mesh>
    {[-1,1].map(s=><group key={s}>
      {[-.95,-.51,-.07].map((z,i)=><mesh key={i} position={[s*.51,.14,z]}><boxGeometry args={[.08,.18,.23]}/><meshStandardMaterial color={glass} roughness={.24} metalness={.12}/></mesh>)}
      <mesh position={[s*1.65,.14,-.36]} rotation={[Math.PI/2,0,0]}><capsuleGeometry args={[.34,.76,6,12]}/><meshStandardMaterial color={orange} roughness={.43}/></mesh>
      <mesh position={[s*1.65,.14,-1.05]} rotation={[Math.PI/2,0,0]}><cylinderGeometry args={[.31,.31,.17,13]}/><meshStandardMaterial color={trim} metalness={.22}/></mesh>
      <group ref={s<0?left:right} position={[s*1.65,.14,-1.22]}>
        {[0,1,2].map(i=><mesh key={i} rotation={[0,0,i*Math.PI*2/3]} position={[Math.sin(-i*Math.PI*2/3)*.51,Math.cos(i*Math.PI*2/3)*.51,0]}><boxGeometry args={[.12,.9,.045]}/><meshStandardMaterial color="#55545a" roughness={.65}/></mesh>)}
        <mesh><sphereGeometry args={[.13,9,6]}/><meshStandardMaterial color={cream} roughness={.5}/></mesh>
      </group>
      <mesh position={[s*1.27,-.46,.35]}><cylinderGeometry args={[.065,.065,.63,7]}/><meshStandardMaterial color={trim}/></mesh>
      <mesh position={[s*1.27,-.77,.35]} rotation={[0,0,Math.PI/2]}><cylinderGeometry args={[.25,.25,.17,12]}/><meshStandardMaterial color="#262c30" roughness={.9}/></mesh>
    </group>)}
    <mesh position={[0,-.47,-1.31]} rotation={[0,0,Math.PI/2]}><cylinderGeometry args={[.17,.17,.15,10]}/><meshStandardMaterial color="#2d3335"/></mesh>
  </group>;
}
export function FlightEnvironment({level,live}:{level:FlightLevel;live:MutableRefObject<FlightState>}){
  const p=flightPalette(level);
  return <>
    <fog attach="fog" args={[p.fog,62,230]}/>
    <ambientLight intensity={.66}/>
    <hemisphereLight color={p.sky} groundColor="#53616c" intensity={1.35}/>
    <directionalLight position={[-48,75,-45]} color={p.light} intensity={2.1}/>
    <mesh position={[-112,73,-182]}><sphereGeometry args={[8.5,14,10]}/><meshBasicMaterial color={p.sun} fog={false}/></mesh>
    <Water level={level}/><Ridge level={level} sign={-1}/><Ridge level={level} sign={1}/><Trees level={level}/><Clouds level={level}/><FlightWeather level={level} live={live}/>
    <HarborDetails level={level}/>
    {routeHazards(level).map((hazard,i)=><Hazard key={i} hazard={hazard}/>)}
    {level.gates.map((gate,i)=><FlightGateVisual key={i} gate={gate} index={i} live={live}/>)}
    <Runway level={level}/>
    <AirportBuilding level={level} x={level.runway.x+level.runway.width/2+10} z={level.runway.distance+level.runway.length*.68}/>
    {level.theme==="dawn"?<AirportBuilding level={level} x={level.runway.x-level.runway.width/2-10} z={level.runway.distance+level.runway.length*.8}/>:null}
  </>;
}
