import { useFrame } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as THREE from "three";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import { StoryStage, type StoryControl } from "./StoryStage";
import { useStoryActive } from "./StoryStage";
import { beginDive, dives, nextTarget, range, readyForExtraction, stepDive, targetBearing, type Dive, type DiveState } from "./sunkenSignal";

const cyan="#8ce2d9", amber="#efc46d";
const controls: readonly StoryControl[] = [
  {id:"left",label:"Turn left",keys:["KeyA","ArrowLeft"]},
  {id:"forward",label:"Forward",keys:["KeyW","ArrowUp"]},
  {id:"right",label:"Turn right",keys:["KeyD","ArrowRight"]},
  {id:"reverse",label:"Reverse",keys:["KeyS","ArrowDown"]},
  {id:"ascend",label:"Ascend",keys:["KeyE","Space"]},
  {id:"dive",label:"Dive",keys:["KeyQ"]},
  {id:"boost",label:"Boost",keys:["ShiftLeft","ShiftRight"]},
];
const palettes=[
  {fog:"#278a9c", near:8, far:72, bed:"#759884", sun:"#e5f7e5", reef:1, stone:"#527070"},
  {fog:"#1d647b", near:8, far:64, bed:"#6b8c8c", sun:"#b7e5e5", reef:.75, stone:"#4f626c"},
  {fog:"#124257", near:6, far:55, bed:"#3a6474", sun:"#80bdcf", reef:.30, stone:"#3b6272"},
  {fog:"#123a48", near:6, far:53, bed:"#496569", sun:"#a0c6cb", reef:.20, stone:"#405560"},
  {fog:"#0d2e3c", near:6, far:63, bed:"#4c6061", sun:"#a0c7cc", reef:.14, stone:"#40545b"},
] as const;
type Triple=[number,number,number];
type Instance={at:Triple; scale:Triple; turn?:Triple; color?:string};
function random(seed:number){let v=seed;return()=>{v=v*16807%2147483647;return(v-1)/2147483646;};}

/** Large scenic rocks, vegetation, and stationary fish share geometry and materials. */
function Batch({ geometry, material, instances }: {geometry:THREE.BufferGeometry; material:THREE.Material; instances:readonly Instance[]}) {
  const ref=useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(()=>{
    const mesh=ref.current;
    if(!mesh)return;
    const dummy=new THREE.Object3D();
    for(let i=0;i<instances.length;i++){
      const o=instances[i];
      dummy.position.set(...o.at);dummy.rotation.set(...(o.turn??[0,0,0]));dummy.scale.set(...o.scale);dummy.updateMatrix();
      mesh.setMatrixAt(i,dummy.matrix);
      if(o.color)mesh.setColorAt(i,new THREE.Color(o.color));
    }
    mesh.instanceMatrix.needsUpdate=true;
    if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
    mesh.computeBoundingSphere();
  },[instances]);
  if(!instances.length)return null;
  return <instancedMesh ref={ref} args={[geometry,material,instances.length]}/>;
}
function ReefBed({dive}:{dive:Dive}){
  const {geo,tex,mat}=useMemo(()=>{
    const geo=new THREE.PlaneGeometry(66,dive.length+32,58,Math.ceil(dive.length/1.8));
    geo.rotateX(-Math.PI/2);geo.translate(0,0,-dive.length/2+3);
    const pos=geo.getAttribute("position");
    const colors:number[]=[];
    const light=new THREE.Color(palettes[dive.palette].bed);
    for(let i=0;i<pos.count;i++){
      const x=pos.getX(i),z=pos.getZ(i);
      const h=.27*Math.sin(x*.32+z*.18)+.20*Math.cos(x*.72-z*.15)+.09*Math.sin(z*1.8+x*.85);
      pos.setY(i,h);
      const c=light.clone().multiplyScalar(.84+.15*Math.sin(x*2+z*.45)+.06*Math.cos(x*.1-z*.22));
      colors.push(c.r,c.g,c.b);
    }
    geo.setAttribute("color",new THREE.Float32BufferAttribute(colors,3));geo.computeVertexNormals();
    // Repeating water caustics and sandy grain generated directly, no image fetch or texture asset.
    const size=128, data=new Uint8Array(size*size*4);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const u=x/size*2*Math.PI,v=y/size*2*Math.PI;
      const wave=Math.abs(Math.sin(u*2+Math.sin(v*3)*.85)+.37*Math.cos(v*4+u));
      const cross=Math.abs(Math.sin(v*3+Math.cos(u*3)));
      const line=Math.exp(-wave*wave*23)*Math.exp(-cross*cross*2.5);
      const speckle=((x*17+y*47+x*y*13)%19)/19*.10;
      const glow=.69+line*.30+speckle;
      const i=(y*size+x)*4;data[i]=Math.min(255,glow*255);data[i+1]=Math.min(255,(glow+.025)*255);data[i+2]=Math.min(255,(glow+.04)*255);data[i+3]=255;
    }
    const tex=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
    tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
    tex.repeat.set(6,dive.length/11);tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps=true;tex.colorSpace=THREE.SRGBColorSpace;tex.needsUpdate=true;
    const mat=new THREE.MeshStandardMaterial({map:tex,vertexColors:true,roughness:.96,metalness:0});
    return {geo,tex,mat};
  },[dive]);
  useEffect(()=>()=>{geo.dispose();tex.dispose();mat.dispose();},[geo,tex,mat]);
  return <mesh geometry={geo} material={mat}/>;
}
function ReefScenery({dive}:{dive:Dive}){
  const data=useMemo(()=>{
    const rng=random(451+dive.palette*129), palette=palettes[dive.palette];
    const rocks:Instance[]=dive.rocks.map((r,i)=>({at:[r.x,r.height*.40,r.z],scale:[r.radius,r.height*.64,r.radius],turn:[0,i*.97,0],color:palette.stone}));
    const stems:Instance[]=[],tips:Instance[]=[],grasses:Instance[]=[];
    const coralColors=["#de8b66","#d0a978","#ac7fba","#80c4ab","#b5a565"];
    // Cliff banks remain beyond the mission's navigable boundary.
    for(let side=-1;side<=1;side+=2)for(let i=0;i<Math.ceil(dive.length/7);i++){
      const z=9-i*7-rng()*3,x=side*(27+rng()*2),height=3+rng()*8+dive.palette*.7,radius=4+rng()*3.5;
      rocks.push({at:[x,height*.36,z],scale:[radius,height*.74,radius*1.5],turn:[.1,rng()*6.28,.15*side],color:palette.stone});
      const count=Math.floor(3*palette.reef)+1;
      for(let n=0;n<count;n++){
        // Coral rises from natural outcrops, safely beside the play corridor.
        const cx=side*(20+rng()*5),cz=z+(rng()-.5)*5,y=.25;
        const stemHeight=.45+rng()*1.25,color=coralColors[Math.floor(rng()*coralColors.length)];
        stems.push({at:[cx,y+stemHeight/2,cz],scale:[.12,stemHeight,.12],turn:[0,0,(rng()-.5)*.28],color});
        tips.push({at:[cx,y+stemHeight,cz],scale:[.2,.28,.22],color});
        for(let m=0;m<3;m++){
          const phi=m*2.1+rng()*.4,dx=Math.sin(phi)*.43,dz=Math.cos(phi)*.4;
          stems.push({at:[cx+dx*.5,y+stemHeight*.65,cz+dz*.5],scale:[.10,stemHeight*.52,.1],turn:[dz*.9,0,-dx*.9],color});
          tips.push({at:[cx+dx,y+stemHeight*.90,cz+dz],scale:[.15,.23,.17],color});
        }
      }
      grasses.push({at:[side*(18+rng()*5),.62,z],scale:[.22,1.5+rng(),.18],turn:[.2,0,.2*side],color:"#4c967b"});
    }
    for(const rock of dive.rocks){
      // Larger rocks have a fractured secondary shape, not an obvious smooth primitive.
      rocks.push({at:[rock.x+rock.radius*.3,rock.height*.25,rock.z+rock.radius*.18],scale:[rock.radius*.72,rock.height*.48,rock.radius*.75],turn:[.2,rng()*6.28,.24],color:"#405b61"});
      if(palette.reef>.25)for(let k=0;k<3;k++){
        const cx=rock.x+(rng()-.5)*rock.radius*.56,cz=rock.z+(rng()-.5)*rock.radius*.56,y=rock.height*.82;
        const h=.3+rng()*.56,c=coralColors[Math.floor(rng()*coralColors.length)];
        stems.push({at:[cx,y+h/2,cz],scale:[.10,h,.11],color:c,turn:[.08,0,(rng()-.5)*.5]});
        tips.push({at:[cx,y+h,cz],scale:[.19,.24,.20],color:c});
      }
    }
    return {rocks,stems,tips,grasses};
  },[dive]);
  const meshes=useMemo(()=>({
    rockGeo:new THREE.IcosahedronGeometry(1,2), stemGeo:new THREE.CylinderGeometry(.75,1,1,6),
    tipGeo:new THREE.IcosahedronGeometry(1,1), grassGeo:new THREE.ConeGeometry(1,1,5),
    rockMat:new THREE.MeshStandardMaterial({color:"#b8c7c4",roughness:.94,flatShading:true}),
    stemMat:new THREE.MeshStandardMaterial({color:"#ffffff",roughness:.82}),
    grassMat:new THREE.MeshStandardMaterial({color:"#b6e7b3",roughness:.85}),
  }),[]);
  useEffect(()=>()=>{Object.values(meshes).forEach(m=>m.dispose());},[meshes]);
  return <>
    <Batch geometry={meshes.rockGeo} material={meshes.rockMat} instances={data.rocks}/>
    <Batch geometry={meshes.stemGeo} material={meshes.stemMat} instances={data.stems}/>
    <Batch geometry={meshes.tipGeo} material={meshes.stemMat} instances={data.tips}/>
    <Batch geometry={meshes.grassGeo} material={meshes.grassMat} instances={data.grasses}/>
  </>;
}
function FishShoals({dive}:{dive:Dive}){
  const ref=useRef<THREE.Group>(null), drift=useRef(0);
  const data=useMemo(()=>{
    const rng=random(735+dive.palette),count=Math.floor(palettes[dive.palette].reef*45)+9;
    const body:Instance[]=[],tails:Instance[]=[];
    for(let i=0;i<count;i++){
      const group=i%3,x=(group-1)*13+(rng()-.5)*6,y=6+rng()*3.8,z=-12-group*(dive.length*.24)+(rng()-.5)*7;
      const size=.22+rng()*.25,color=i%4===0?"#d89b5c":i%3===0?"#a5dfb8":"#7faeaf";
      body.push({at:[x,y,z],scale:[size,size*.32,size*.36],color});
      tails.push({at:[x-size*.91,y,z],scale:[size*.33,size*.72,size*.33],turn:[0,0,-Math.PI/2],color});
    }
    return {body,tails};
  },[dive]);
  const meshes=useMemo(()=>({body:new THREE.SphereGeometry(1,8,5),tail:new THREE.ConeGeometry(1,1,3),mat:new THREE.MeshStandardMaterial({color:"#fffde5",roughness:.46,metalness:.04})}),[]);
  useEffect(()=>()=>{Object.values(meshes).forEach(m=>m.dispose());},[meshes]);
  useFrame((_,delta)=>{
    drift.current+=Math.min(delta,.05);
    if(ref.current){ref.current.position.x=Math.sin(drift.current*.25)*3;ref.current.position.y=Math.sin(drift.current*.6)*.2;}
  });
  return <group ref={ref}>
    <Batch geometry={meshes.body} material={meshes.mat} instances={data.body}/>
    <Batch geometry={meshes.tail} material={meshes.mat} instances={data.tails}/>
  </group>;
}
function Particles({dive}:{dive:Dive}){
  const ref=useRef<THREE.Points>(null);
  const geo=useMemo(()=>{
    const rng=random(841+dive.palette),points:number[]=[];
    for(let i=0;i<220;i++)points.push((rng()-.5)*48,1+rng()*13,10-rng()*(dive.length+20));
    return new THREE.BufferGeometry().setAttribute("position",new THREE.Float32BufferAttribute(points,3));
  },[dive]);
  useEffect(()=>()=>geo.dispose(),[geo]);
  useFrame(({clock})=>{if(ref.current)ref.current.position.x=Math.sin(clock.elapsedTime*.5)*.6;});
  return <points geometry={geo} ref={ref}><pointsMaterial color="#b2ded1" size={.045} transparent opacity={.42} sizeAttenuation depthWrite={false}/></points>;
}

function HullBlock({at,size,color="#405b65"}:{at:Triple;size:Triple;color?:string}){
  return <mesh position={at}><boxGeometry args={size}/><meshStandardMaterial color={color} roughness={.80} metalness={.16}/></mesh>;
}
function Wreck({position,debris=false}:{position:Triple;debris?:boolean}){
  return <group position={position} rotation={[0,-.18,-.22]}>
    <mesh position={[0,2,0]} scale={[4.7,2.7,11]}><sphereGeometry args={[1,18,12]}/><meshStandardMaterial color="#475a5b" roughness={.80} metalness={.15}/></mesh>
    <HullBlock at={[0,4,0]} size={[8.5,1.2,19]} color="#657a79"/>
    <HullBlock at={[0,5.5,-4]} size={[5.8,2.9,6.7]}/>
    <HullBlock at={[0,7.3,-4.1]} size={[6.5,.35,7.2]} color="#788988"/>
    <mesh position={[.7,8.5,-3.8]}><cylinderGeometry args={[.11,.18,3.7,7]}/><meshStandardMaterial color="#596d72"/></mesh>
    <mesh position={[.7,9.1,-3.8]} rotation={[0,0,Math.PI/2]}><cylinderGeometry args={[.07,.07,2.3,5]}/><meshStandardMaterial color="#72838a"/></mesh>
    {[-5.9,-4.2,-2.5].map(z=><HullBlock key={z} at={[-2.94,5.8,z]} size={[.1,.85,1.25]} color="#173743"/>)}
    {[-7,-4,-1,2,5,8].map(z=><mesh key={z} position={[-4.18,2.55,z]} rotation={[0,Math.PI/2,0]}><torusGeometry args={[.39,.10,6,12]}/><meshStandardMaterial color="#bd9a78" metalness={.4} roughness={.7}/></mesh>)}
    {debris&&[-1,1].map(side=><group key={side} position={[side*5,.5,4]} rotation={[0,.35*side,-.2*side]}><HullBlock at={[0,.6,0]} size={[2.3,2.1,3.2]} color="#696754"/><HullBlock at={[0,1.76,0]} size={[2.5,.23,3.4]}/></group>)}
  </group>;
}
function SupportPillars({position}:{position:Triple}){
  return <group position={position}>
    {[-7,7].map(x=><mesh key={x} position={[x,4,0]}><cylinderGeometry args={[.6,.9,8,8]}/><meshStandardMaterial color="#526b70" metalness={.12} roughness={.9}/></mesh>)}
    <HullBlock at={[0,8,0]} size={[15,.7,3.6]}/>
  </group>;
}
function Observatory({position,station}:{position:Triple;station:boolean}){
  return <group position={position}>
    <mesh position={[0,2.2,-8]}><cylinderGeometry args={[station?6.3:9,station?6.3:9,4.3,32]}/><meshStandardMaterial color="#52696c" metalness={.32} roughness={.62}/></mesh>
    <mesh position={[0,4.3,-8]}><sphereGeometry args={[station?6.3:9,24,12,0,Math.PI*2,0,Math.PI*.5]}/><meshStandardMaterial color="#5b8186" roughness={.40} metalness={.54}/></mesh>
    <mesh position={[0,4.35,-8]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[station?6.3:9,.12,7,36]}/><meshStandardMaterial color="#95b2a6" metalness={.6} roughness={.52}/></mesh>
    {Array.from({length:12},(_,i)=>{
      const a=i*Math.PI/6,r=station?6.28:8.98;
      return <group key={i} position={[Math.sin(a)*r,2.7,-8+Math.cos(a)*r]} rotation={[0,a,0]}>
        <HullBlock at={[0,0,.05]} size={[1.25,.95,.14]} color="#2c4548"/>
        <mesh position={[0,.01,.15]}><boxGeometry args={[1.03,.75,.10]}/><meshStandardMaterial color="#f2ce8f" emissive="#8e6635" emissiveIntensity={.52}/></mesh>
      </group>;
    })}
    <group position={[station?6:10,6,-10]} rotation={[.48,0,-.4]}>
      <mesh rotation={[.4,0,0]}><sphereGeometry args={[2.5,16,10,0,Math.PI*2,0,Math.PI*.32]}/><meshStandardMaterial side={THREE.DoubleSide} color="#95b0b1" metalness={.5} roughness={.55}/></mesh>
      <mesh position={[0,-1.1,0]}><cylinderGeometry args={[.18,.26,2.1,8]}/><meshStandardMaterial color="#788f91"/></mesh>
    </group>
    {station?<SupportPillars position={[0,0,-3]}/>:<HullBlock at={[9,2,-1]} size={[5,3.8,5.4]} color="#647375"/>}
  </group>;
}
function RescueCapsule({position,state}:{position:Triple;state:MutableRefObject<DiveState>}){
  const capsule=useRef<THREE.Group>(null),target=useMemo(()=>new THREE.Vector3(),[]);
  useFrame((_,delta)=>{
    if(state.current.capsuleAttached && capsule.current){
      const p=state.current.position;
      target.set(p.x-Math.sin(state.current.heading)*3.0,p.y+.3,p.z+Math.cos(state.current.heading)*3.0);
      capsule.current.position.lerp(target,1-Math.exp(-Math.min(delta,.1)*3.8));
      capsule.current.rotation.y=-state.current.heading;
    }
  });
  return <group position={position} ref={capsule}>
    <mesh rotation={[0,0,.12]} scale={[1.5,.85,1.25]}><sphereGeometry args={[1,16,10]}/><meshStandardMaterial color="#a6b7b3" roughness={.50} metalness={.22}/></mesh>
    {[-1,1].map(x=><mesh key={x} position={[x*.7,-.1,.78]} rotation={[Math.PI/2,0,0]}><cylinderGeometry args={[.35,.4,.30,12]}/><meshStandardMaterial color="#efac72" emissive="#cd7634" emissiveIntensity={.46}/></mesh>)}
    <mesh position={[0,.32,.9]}><boxGeometry args={[.85,.36,.15]}/><meshStandardMaterial color="#124257" roughness={.26} metalness={.2}/></mesh>
  </group>;
}
function Landmark({dive,state}:{dive:Dive;state:MutableRefObject<DiveState>}){
  if(dive.landmark==="wreck")return <Wreck position={[26,0,-40]}/>;
  if(dive.landmark==="debris")return <><Wreck position={[-26,0,-38]} debris/><SupportPillars position={[25,0,-77]}/></>;
  if(dive.landmark==="trench")return <SupportPillars position={[0,0,-63]}/>;
  if(dive.landmark==="station")return <Observatory position={[27,0,-83]} station/>;
  return <><Observatory position={[11,0,dive.exit.z-7]} station={false}/>{dive.capsule?<RescueCapsule position={[dive.capsule.x,dive.capsule.y,dive.capsule.z]} state={state}/>:null}</>;
}

function Beacon({position,refill=false,showRef,index}:{position:Triple;refill?:boolean;showRef:MutableRefObject<DiveState>;index:number}){
  const group=useRef<THREE.Group>(null),ring=useRef<THREE.Mesh>(null);
  const tone=refill?"#8ce2bd":"#efd18a";
  useFrame(({clock})=>{
    if(group.current)group.current.visible=refill?!showRef.current.airUsed:!showRef.current.beacons.includes(index);
    if(ring.current){ring.current.rotation.z=clock.elapsedTime*.25;ring.current.scale.setScalar(1+.05*Math.sin(clock.elapsedTime*2));}
  });
  return <group position={position} ref={group}>
    <mesh ref={ring}><torusGeometry args={[2.25,.055,7,36]}/><meshStandardMaterial color={tone} emissive={tone} emissiveIntensity={.32} roughness={.7}/></mesh>
    <mesh><cylinderGeometry args={[.31,.47,1.3,12]}/><meshStandardMaterial color={refill?"#507c69":"#ab793d"} metalness={.42} roughness={.42}/></mesh>
    <mesh position={[0,.32,0]}><sphereGeometry args={[.34,12,8]}/><meshStandardMaterial color={tone} emissive={tone} emissiveIntensity={.55}/></mesh>
    <mesh position={[0,.88,0]}><cylinderGeometry args={[.06,.06,.5,6]}/><meshStandardMaterial color="#b6baa4" metalness={.42}/></mesh>
    <mesh position={[0,-.77,0]}><cylinderGeometry args={[.58,.73,.22,10]}/><meshStandardMaterial color="#2d4148" roughness={.8}/></mesh>
  </group>;
}
function Extraction({dive,state}:{dive:Dive;state:MutableRefObject<DiveState>}){
  const lightMat=useRef<THREE.MeshStandardMaterial>(null);
  useFrame(()=>{
    if(lightMat.current){
      const color=readyForExtraction(dive,state.current)?"#8ce7b1":"#efc46d";
      lightMat.current.color.set(color);lightMat.current.emissive.set(color);
    }
  });
  return <group position={[dive.exit.x,dive.exit.y,dive.exit.z]}>
    <mesh><torusGeometry args={[3.35,.35,9,32]}/><meshStandardMaterial color="#6a7978" roughness={.62} metalness={.46}/></mesh>
    <mesh position={[0,0,.23]}><torusGeometry args={[3.33,.07,7,36]}/><meshStandardMaterial ref={lightMat} color="#efc46d" emissive="#efc46d" emissiveIntensity={.48}/></mesh>
    {[-3.1,3.1].map(x=><HullBlock key={x} at={[x,-1.6,0]} size={[.65,3.7,1.2]} color="#586f73"/>)}
    <HullBlock at={[0,3.9,0]} size={[2.8,.7,.6]} color="#58747b"/>
    <mesh position={[0,4.05,.38]}><boxGeometry args={[1.55,.13,.09]}/><meshStandardMaterial color="#efc46d" emissive="#d8a65f" emissiveIntensity={.37}/></mesh>
  </group>;
}
function Propwash({state}:{state:MutableRefObject<DiveState>}) {
  const ref=useRef<THREE.InstancedMesh>(null);
  const dummy=useMemo(()=>new THREE.Object3D(),[]);
  const tick=useRef(0);
  useFrame((_,delta)=>{
    tick.current+=Math.min(delta,.08)*(1+Math.abs(state.current.speed)*.14);
    const mesh=ref.current;if(!mesh)return;
    // Small gas bubbles rise behind each of the twin nacelles. One instanced draw.
    for (let i=0;i<28;i++) {
      const u=(tick.current*.55+(i%14)/14)%1,side=i<14?-1:1;
      const size=Math.max(.025,.09*(1-u))*(Math.abs(state.current.speed)>.2?1:.21);
      dummy.position.set(side*(.98+.12*Math.sin(i*9+u*4)),u*u*.9,u*3.7+1);
      dummy.rotation.set(0,0,0);dummy.scale.setScalar(size);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate=true;
  });
  return <instancedMesh ref={ref} args={[undefined,undefined,28]} frustumCulled={false}>
    <sphereGeometry args={[1,6,4]}/><meshBasicMaterial color="#c8e8d9" transparent opacity={.46} depthWrite={false}/>
  </instancedMesh>;
}
function Lantern({sub,prop,state}:{sub:MutableRefObject<THREE.Group|null>;prop:MutableRefObject<THREE.Group|null>;state:MutableRefObject<DiveState>}){
  return <group ref={sub}>
    {/* The silhouette is a custom compact rescue sub: amber hull, glass canopy, rear thrusters, fins. */}
    <mesh scale={[1.12,.68,1.78]}><sphereGeometry args={[1,24,14]}/><meshStandardMaterial color="#d4a54d" roughness={.36} metalness={.37}/></mesh>
    <mesh position={[0,.14,-.12]} scale={[.96,.68,1.06]}><sphereGeometry args={[1,24,14]}/><meshStandardMaterial color="#dcb85d" roughness={.42} metalness={.3}/></mesh>
    <mesh position={[0,.56,-.42]} scale={[.68,.59,.91]}><sphereGeometry args={[1,20,12]}/><meshStandardMaterial color="#315665" metalness={.56} roughness={.23}/></mesh>
    <mesh position={[0,.65,-.40]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[.65,.07,8,24]}/><meshStandardMaterial color="#c9b17a" metalness={.65} roughness={.40}/></mesh>
    <HullBlock at={[0,-.31,.1]} size={[.85,.43,2.3]} color="#3d4748"/>
    <HullBlock at={[0,1.14,-.1]} size={[.23,.18,.28]} color="#bfb299"/>
    {[-1,1].map(side=><group key={side} position={[side*.97,-.08,.35]}>
      <mesh rotation={[Math.PI/2,0,0]}><cylinderGeometry args={[.37,.44,1.33,18]}/><meshStandardMaterial color="#b08033" metalness={.42} roughness={.42}/></mesh>
      <mesh position={[0,0,.72]} rotation={[Math.PI/2,0,0]}><torusGeometry args={[.31,.08,8,18]}/><meshStandardMaterial color="#5f6257" roughness={.42} metalness={.65}/></mesh>
      <mesh position={[0,0,.77]} rotation={[Math.PI/2,0,0]}><circleGeometry args={[.22,18]}/><meshStandardMaterial color="#fae0a0" emissive="#e6aa55" emissiveIntensity={.65} side={THREE.DoubleSide}/></mesh>
      <mesh position={[0,.08,-.73]}><sphereGeometry args={[.21,14,8]}/><meshStandardMaterial color="#fff1c4" emissive="#ffe0a0" emissiveIntensity={.59}/></mesh>
      <HullBlock at={[side*.39,-.14,-.4]} size={[.66,.12,.92]} color="#9e7e48"/>
    </group>)}
    <group ref={prop} position={[0,-.03,1.86]}>
      <mesh rotation={[Math.PI/2,0,0]}><cylinderGeometry args={[.19,.24,.28,10]}/><meshStandardMaterial color="#757a72" metalness={.67} roughness={.35}/></mesh>
      {Array.from({length:3},(_,i)=><group key={i} rotation={[0,0,i*Math.PI*2/3]}><HullBlock at={[0,.34,.03]} size={[.16,.54,.14]} color="#a9a58d"/></group>)}
    </group>
    <mesh position={[0,.42,1.18]}><boxGeometry args={[.56,.14,.22]}/><meshStandardMaterial color="#343f3d" metalness={.26} roughness={.54}/></mesh>
    <mesh position={[0,.43,1.3]}><boxGeometry args={[.26,.045,.02]}/><meshStandardMaterial color="#efdbab" emissive="#b8a46b" emissiveIntensity={.2}/></mesh>
    <Propwash state={state}/>
  </group>;
}
function DiveWorld({dive,input,live,blocked,onUpdate,win,lose}:{dive:Dive;input:MutableRefObject<Set<string>>;live:MutableRefObject<DiveState>;blocked:boolean;onUpdate:(s:DiveState)=>void;win:()=>void;lose:(reason:string)=>void}){
  const sub=useRef<THREE.Group>(null),prop=useRef<THREE.Group>(null),cameraReady=useRef(false),lastHud=useRef(0),eye=useMemo(()=>new THREE.Vector3(),[]),look=useMemo(()=>new THREE.Vector3(),[]);
  const visible=useStoryActive();
  const palette=palettes[dive.palette];
  useFrame(({camera},delta)=>{
    const dt=Math.min(delta,.12),previous=live.current;
    let next=previous;
    if(visible&&!blocked&&previous.outcome==="playing"){
      const keys=input.current;
      next=stepDive(dive,previous,{throttle:Number(keys.has("forward"))-Number(keys.has("reverse")), steer:Number(keys.has("right"))-Number(keys.has("left")), vertical:Number(keys.has("ascend"))-Number(keys.has("dive")),boost:keys.has("boost")},dt);
      live.current=next;
      lastHud.current+=dt;
      if(lastHud.current>.12||next.outcome!==previous.outcome||next.beacons.length!==previous.beacons.length||next.hull!==previous.hull||next.airUsed!==previous.airUsed||next.capsuleAttached!==previous.capsuleAttached){
        lastHud.current=0;onUpdate(next);
      }
      if(next.outcome==="won")win();
      else if(next.outcome==="lost")lose(next.message);
    }
    if(sub.current){
      sub.current.position.set(next.position.x,next.position.y,next.position.z);
      // Forward is -Z; a positive model heading steers right (+X).
      sub.current.rotation.set(Math.atan2(next.verticalSpeed,Math.max(5,Math.abs(next.speed)))*.34,-next.heading,
        (input.current.has("left")?1:input.current.has("right")?-1:0)*.18);
      if(prop.current)prop.current.rotation.z+=Math.min(dt,.05)*Math.abs(next.speed)*3;
    }
    eye.set(next.position.x-Math.sin(next.heading)*8.4,next.position.y+3.1,next.position.z+Math.cos(next.heading)*8.4);
    look.set(next.position.x+Math.sin(next.heading)*4.0,next.position.y+.1,next.position.z-Math.cos(next.heading)*4.0);
    if(!cameraReady.current){camera.position.copy(eye);cameraReady.current=true;}
    else camera.position.lerp(eye,1-Math.exp(-dt*6));
    camera.lookAt(look);
  });
  return <>
    <color attach="background" args={[palette.fog]}/>
    <fog attach="fog" args={[palette.fog,palette.near,palette.far]}/>
    <hemisphereLight args={[palette.sun,"#29434d",1.55]}/>
    <directionalLight position={[5,18,5]} color={palette.sun} intensity={dive.palette===0?2.15:1.35}/>
    <directionalLight position={[-10,5,-20]} color="#99d7cb" intensity={.58}/>
    <ReefBed dive={dive}/><ReefScenery dive={dive}/><FishShoals dive={dive}/><Particles dive={dive}/><Landmark dive={dive} state={live}/>
    {dive.beacons.map((b,i)=><Beacon key={i} position={[b.x,b.y,b.z]} showRef={live} index={i}/>)}
    {dive.refill?<Beacon position={[dive.refill.x,dive.refill.y,dive.refill.z]} refill showRef={live} index={-1}/>:null}
    <Extraction dive={dive} state={live}/>
    <Lantern sub={sub} prop={prop} state={live}/>
  </>;
}

function DiveHUD({dive,state}:{dive:Dive;state:DiveState}){
  const t=nextTarget(dive,state),bearing=targetBearing(dive,state),degrees=Math.round((state.heading*180/Math.PI+360)%360),air=Math.round(state.oxygen/dive.oxygen*100);
  const direction=Math.abs(bearing)>.4?bearing<0?"← TURN LEFT":"TURN RIGHT →":"↑ AHEAD";
  const vertical=t.y-state.position.y >1.5?" · ASCEND":t.y-state.position.y< -1.5?" · DIVE":"";
  return <View style={s.hud}>
    <View style={s.hudTop}>
      <View style={s.metricCard}><Text style={s.caption}>{dive.location.toUpperCase()}</Text><Text style={s.value}>{Math.round(dive.depth+(3.6-state.position.y)*2)} m <Text style={s.caption}>DEPTH</Text></Text></View>
      <View style={s.metricCard}><Text style={s.caption}>BEACONS</Text><Text style={s.value}>{state.beacons.length} / {dive.beacons.length}</Text></View>
      <View style={s.metricCard}><Text style={s.caption}>HEADING</Text><Text style={s.value}>{degrees}°</Text></View>
    </View>
    <View style={s.lifeRow}>
      <View style={s.life}><View style={s.labelRow}><Text style={s.caption}>O₂</Text><Text nativeID="sunken-oxygen" style={[s.smallValue,air<25&&s.warning]}>{air}%</Text></View>
        <View style={s.track}><View style={[s.trackFill,{width:`${air}%`,backgroundColor:air<25?"#f3ad82":cyan}]}/></View>
      </View>
      <View style={s.life}><View style={s.labelRow}><Text style={s.caption}>HULL</Text><Text style={s.smallValue}>{state.hull}%</Text></View>
        <View style={s.track}><View style={[s.trackFill,{width:`${state.hull}%`,backgroundColor:state.hull<40?"#f3ad82":"#95cfac"}]}/></View>
      </View>
    </View>
    <View style={s.target}><Text style={s.targetText}>{direction}{vertical} · {Math.round(range(state.position,t))} m · {t===dive.refill?"OXYGEN CACHE":t===dive.capsule?"RESCUE CAPSULE":t===dive.exit?"EXTRACTION":"BEACON"}</Text></View>
  </View>;
}
function DiveStage({level,blocked,win,lose}:{level:number;blocked:boolean;win:()=>void;lose:(reason:string)=>void}){
  const dive=dives[level];
  const [state,setState]=useState(()=>beginDive(dive));
  const live=useRef(state),input=useRef(new Set<string>());
  return <View style={s.frame}>
    <StoryStage id="sunken-signal-stage" blocked={blocked} input={input} controls={controls}
      hud={<DiveHUD dive={dive} state={state}/>} background={palettes[dive.palette].fog} camera={{position:[0,6.7,12.4],fov:62,near:.15,far:150}}>
      <DiveWorld dive={dive} live={live} input={input} blocked={blocked} onUpdate={setState} win={win} lose={lose}/>
    </StoryStage>
    <Text nativeID="sunken-status" accessibilityLiveRegion="polite" style={s.status}>{state.message}</Text>
    <Text style={s.hint}>Hold forward and turn to steer. Ascend / dive to reach beacons at different heights. Boost consumes more air. {dive.current>.5?"Tidal drift pushes across the trench. ":""}{dive.refill?"Green cache refills oxygen once.":""}</Text>
  </View>;
}
export function SunkenSignal({blocked,saveKey}:CampaignProps){
  return <CampaignFrame blocked={blocked} saveKey={saveKey} id="sunken-signal" title="Sunken Signal" accent={cyan}
    chapters={dives} finale="Meridian’s entire crew is home. Nia watches the first sunrise after the rescue as the Lantern's final distress light fades into a welcome green. Every beacon mattered; every choice brought them closer to home."
    renderStage={({level,blocked,win,lose})=><DiveStage key={level} level={level} blocked={blocked} win={win} lose={lose}/>}/>;
}
const s=StyleSheet.create({
  frame:{gap:6},
  hud:{gap:4},
  hudTop:{flexDirection:"row",gap:4,alignItems:"stretch"},
  metricCard:{flex:1,backgroundColor:"rgba(10,29,39,.90)",borderWidth:1,borderColor:"#527e82",borderRadius:7,paddingHorizontal:7,paddingVertical:4},
  caption:{color:"#afd7d7",fontSize:10,fontWeight:"700",lineHeight:13},
  value:{color:"#f4e7c9",fontSize:15,fontWeight:"800"},
  lifeRow:{flexDirection:"row",gap:5},
  life:{flex:1,backgroundColor:"rgba(10,29,39,.90)",borderRadius:6,borderWidth:1,borderColor:"#527e82",paddingHorizontal:7,paddingVertical:4,gap:3},
  labelRow:{flexDirection:"row",justifyContent:"space-between",gap:4},
  smallValue:{color:"#d4eee4",fontWeight:"800",fontSize:11},
  warning:{color:"#f3ad82"},
  track:{height:5,borderRadius:8,backgroundColor:"#254553",overflow:"hidden"},
  trackFill:{height:5,borderRadius:8},
  target:{alignSelf:"center",backgroundColor:"rgba(10,29,39,.86)",paddingHorizontal:8,paddingVertical:4,borderRadius:7,borderColor:"#9c8d73",borderWidth:1},
  targetText:{color:amber,fontSize:11,fontWeight:"800",textAlign:"center"},
  status:{color:"#e6e3d5",fontSize:13,lineHeight:18},
  hint:{color:"#a5c6cb",fontSize:12,lineHeight:17}
});
