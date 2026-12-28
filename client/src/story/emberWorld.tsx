import { memo, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { useStoryActive } from "./StoryStage";
import {
  cellPoint, EMBER_CELL, emberDistance, emberRoute, nextEmberRepair, stepEmber,
  type EmberLevel, type EmberRepair, type EmberState,
} from "./emberCircuit";

type Vec3=[number,number,number];
type Instance={position:Vec3;scale:Vec3;color:string;rotation?:Vec3};
const AMBER="#ffbf68", GREEN="#8de5b4";
const colors={
  harbor:{sky:"#526e89",ground:"#343d45",building:"#415264",roof:"#293746",glass:"#a7c3cd",trim:"#77818a",warm:"#eabd79"},
  tram:{sky:"#697b8f",ground:"#444953",building:"#64575b",roof:"#36434a",glass:"#b4cbd6",trim:"#9a8a7a",warm:"#efc17c"},
  hospital:{sky:"#7c8e9f",ground:"#47515b",building:"#89999e",roof:"#4c6273",glass:"#b5d7de",trim:"#adc1c3",warm:"#e1cf9e"},
  pumps:{sky:"#485f72",ground:"#343e48",building:"#56636d",roof:"#344852",glass:"#8eabc0",trim:"#6c8c95",warm:"#d8a968"},
  grid:{sky:"#353f50",ground:"#37404b",building:"#4b555e",roof:"#2d3944",glass:"#aac1cc",trim:"#887766",warm:"#f4b769"},
} as const;
const BATCH_MATRIX=new THREE.Matrix4();
const BATCH_POS=new THREE.Vector3();
const BATCH_ROT=new THREE.Quaternion();
const BATCH_EULER=new THREE.Euler();
const BATCH_SCALE=new THREE.Vector3();
const BATCH_COLOR=new THREE.Color();

// Static architecture and streets share materials and draw calls; no per-building objects.
function Batch({items,shape="box",roughness=.73,metalness=.12,emission=0,shadows=false}:{
  items:readonly Instance[];shape?:"box"|"cylinder";roughness?:number;metalness?:number;emission?:number;shadows?:boolean
}){
  const mesh=useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(()=>{
    if(!mesh.current)return;
    for(let i=0;i<items.length;i++){
      const v=items[i];
      BATCH_POS.set(...v.position);BATCH_SCALE.set(...v.scale);
      BATCH_EULER.set(...(v.rotation??[0,0,0]));BATCH_ROT.setFromEuler(BATCH_EULER);
      mesh.current.setMatrixAt(i,BATCH_MATRIX.compose(BATCH_POS,BATCH_ROT,BATCH_SCALE));
      mesh.current.setColorAt(i,BATCH_COLOR.set(v.color));
    }
    mesh.current.instanceMatrix.needsUpdate=true;
    if(mesh.current.instanceColor)mesh.current.instanceColor.needsUpdate=true;
    mesh.current.computeBoundingSphere();
  },[items]);
  if(!items.length)return null;
  return <instancedMesh ref={mesh} args={[undefined,undefined,items.length]} castShadow={shadows} receiveShadow={shadows}>
    {shape==="box"?<boxGeometry args={[1,1,1]}/>:<cylinderGeometry args={[.5,.5,1,12]}/>}
    <meshStandardMaterial color="#ffffff" roughness={roughness} metalness={metalness} emissive={emission?"#d4ad76":"#000000"} emissiveIntensity={emission}/>
  </instancedMesh>;
}

function buildCity(level:EmberLevel,detail:boolean){
  const c=colors[level.theme], w=level.rows[0].length,h=level.rows.length;
  const architecture:Instance[]=[],metal:Instance[]=[],cylinders:Instance[]=[],lighting:Instance[]=[],road:Instance[]=[],details:Instance[]=[],hazards:Instance[]=[];
  const add=(to:Instance[],position:Vec3,scale:Vec3,color:string,rotation?:Vec3)=>to.push({position,scale,color,rotation});
  const wall=(col:number,row:number)=>level.rows[row]?.[col]==="#";
  const open=(col:number,row:number)=>!!level.rows[row]?.[col]&&!wall(col,row);
  for(let row=0;row<h;row++)for(let col=0;col<w;col++){
    const {x,z}=cellPoint(level.rows,col,row),tile=level.rows[row][col],seed=(col*19+row*31)%17;
    const outer=col===0||row===0||col===w-1||row===h-1;
    if(outer){
      // An industrial fence delineates every playable edge without a camera-blocking wall.
      add(metal,[x,.45,z],[3.94,.9,.14],"#5a6269",col===0||col===w-1?[0,Math.PI/2,0]:undefined);
      if(detail){
        add(metal,[x,1.45,z],[3.9,.08,.08],"#99a5ad",col===0||col===w-1?[0,Math.PI/2,0]:undefined);
        add(metal,[x,.86,z],[.12,1.72,.12],"#7b8d99");
      }
      continue;
    }
    if(tile!=="#"){
      // Slight variation and expansion joints read as wet asphalt/slate, not a board.
      add(road,[x,-.025,z],[3.98,.045,3.98],seed%4===0?"#45505a":c.ground);
      if(tile==="!"){
        add(hazards,[x,.021,z],[3.05,.028,3.05],"#335c70");
        for(let n=-1;n<=1;n++)add(lighting,[x+n*.92,.055,z-1.6],[.12,.03,.48],"#99c9d9",[0,.5,0]);
        for(let n=0;n<4;n++){
          add(details,[x-1.25+n*.78,.032,z+1.65],[.42,.023,.15],"#c3a368",[0,.6,0]);
        }
      }else if(tile==="."&&seed%3===0){
        add(details,[x,.022,z],[.09,.026,1.5],"#a88957");
      }
      if(level.theme==="tram"&&col===6){
        for(const offset of [-.75,.75])add(metal,[x+offset,.035,z],[.12,.05,4.0],"#8797a1");
        for(const offset of [-1,1])add(details,[x,.025,z+offset],[1.9,.035,.18],"#575658");
      }
      if(level.theme==="grid"&&row%2===1){
        add(details,[x,.025,z-1.67],[3.9,.03,.10],"#b38c43");
        add(details,[x,.025,z+1.67],[3.9,.03,.10],"#b38c43");
      }
      if((col+row)%5===0&&tile==="."&&wall(col-1,row)){
        const px=x-1.78;
        add(cylinders,[px,1.6,z],[.15,3.2,.15],"#697785");
        add(metal,[px+.36,3.16,z],[.78,.13,.17],"#74818b");
        add(lighting,[px+.70,3.05,z],[.34,.11,.28],"#edc38c");
        add(details,[px,.16,z],[.5,.3,.5],"#333c46");
      }
      continue;
    }
    // Closed cells become collision-aligned scenery. High and Medium add instanced detail.
    const tall=level.theme==="hospital"?5.4+seed*.13:level.theme==="tram"?4.1+seed*.15:4.0+seed*.17;
    if(level.theme==="grid"||level.theme==="pumps"){
      const isCoil=level.theme==="grid"&&seed%3!==0;
      const py=isCoil?4.25:2.5+seed*.05;
      add(architecture,[x,.28,z],[3.8,.56,3.8],"#42515d");
      add(cylinders,[x,py/2+.45,z],[2.85,py,2.85],isCoil?"#936844":"#566a75");
      add(cylinders,[x,py+.45,z],[3.05,.32,3.05],"#a3977e");
      add(cylinders,[x,.60,z],[3.1,.28,3.1],"#77828a");
      if(detail)for(let i=0;i<(isCoil?12:5);i++)add(cylinders,[x,.83+i*(py-.4)/(isCoil?12:5),z],[isCoil?3.08:2.97,.13,isCoil?3.08:2.97],isCoil?"#b98351":"#8597a2");
      add(metal,[x-1.3,py*.5,z],[.13,py,.16],"#a4aaa9");
      add(metal,[x+1.3,py*.5,z],[.13,py,.16],"#a4aaa9");
      if(isCoil)add(lighting,[x,py+.68,z],[.5,.18,.5],"#efb477");
      if(detail){
        for(const edge of [-1,1]){
          add(metal,[x+edge*1.78,1.05,z],[.10,.13,3.8],"#c3a65d");
          add(metal,[x+edge*1.78,.53,z+1.7],[.10,1.1,.10],"#aa8a53");
          add(metal,[x+edge*1.78,.53,z-1.7],[.10,1.1,.10],"#aa8a53");
        }
      }
      continue;
    }
    add(architecture,[x,tall/2,z],[3.86,tall,3.86],seed%3===0?c.trim:c.building);
    add(metal,[x,tall+.08,z],[3.98,.17,3.98],c.roof);
    add(architecture,[x,.16,z],[3.95,.32,3.95],"#414952");
    // Detail only exposed facades; skip hidden faces between adjacent structures.
    const faces:[number,number][]=[[0,1],[0,-1],[1,0],[-1,0]];
    for(const [dx,dz] of faces){
      if(!open(col+dx,row+dz))continue;
      const fx=x+dx*1.95,fz=z+dz*1.95, facingX=dx!==0;
      const flat=(length:number,sy:number,depth=.045):Vec3=>facingX?[depth,sy,length]:[length,sy,depth];
      if(level.theme==="harbor"){
        add(metal,[fx,1.55,fz],flat(2.6,2.8),"#33424d");
        for(let stripe=0;stripe<(detail?8:3);stripe++){
          const along=-1.16+stripe*2.32/(detail?7:2);
          add(details,[fx+(facingX?dx*.03:along),1.45,fz+(facingX?along:dz*.03)],flat(.08,2.65,.025),"#6c7b86");
        }
        add(metal,[fx,2.98,fz],flat(2.65,.16,.12),"#78818c");
        add(lighting,[fx+dx*.11,3.23,fz+dz*.11],flat(.72,.18,.15),c.warm);
      }else{
        for(let y=2.4;y<tall-.45;y+=1.45){
          for(const along of detail?[-.98,0,.98]:[0]){
            const wx=fx+(facingX?dx*.02:along),wz=fz+(facingX?along:dz*.02);
            add(metal,[wx,y,wz],flat(.78,1.01,.095),c.roof);
            add(lighting,[wx+dx*.055,y,wz+dz*.055],flat(.64,.84,.025),level.theme==="hospital"?"#afc3ca":seed%3===0?c.warm:c.glass);
            if(detail)add(metal,[wx+dx*.07,y,wz+dz*.07],flat(.08,.88,.03),"#526776");
          }
        }
        add(metal,[fx,1.09,fz],flat(1.3,2.14,.08),"#334450");
        add(details,[fx+dx*.06,2.25,fz+dz*.06],flat(1.55,.21,.06),level.theme==="hospital"?"#8bc4ae":c.warm);
      }
    }
  }
  // Layered backgrounds outside the bounded route convey an actual harbor/city.
  // No scenery placed on navigable roads unless it belongs to the collision grid.
  if(level.theme==="harbor"||level.theme==="tram"||level.theme==="hospital"){
    for(let i=0;i<12;i++){
      const tall=5+(i*11)%15;
      add(architecture,[-35+i*6.3,tall/2,-34-(i%3)*5],[4.8,tall,5.0],i%2?"#536777":"#435666");
      if(detail)for(let y=1.6;y<tall-1;y+=2.0)for(const dx of [-1.3,0,1.3])
        add(lighting,[-35+i*6.3+dx,y,-31.46-(i%3)*5],[.65,.36,.045],i%3===0?"#d1b27d":"#8ba3b0");
    }
    if(level.theme==="harbor"){
      // Dock cranes: heavy steel towers, diagonal booms and suspended hooks.
      for(const [x,z] of [[-28,-9],[28,-11],[27,8]]){
        add(architecture,[x,.4,z],[4.1,.8,4.1],"#52616e");
        add(metal,[x,5,z],[.8,10,.8],"#596676");
        add(metal,[x-2.4,10.9,z],[6.6,.45,.58],"#647786",[0,0,Math.PI/7]);
        add(metal,[x-5.2,7.7,z],[.095,5.8,.095],"#d1b789");
        add(lighting,[x,10.25,z],[.42,.27,.42],"#e6aa53");
      }
      for(let i=0;i<5;i++)add(architecture,[28+i*2.7,.9,15],[2.5,1.8,5],["#52616f","#a07151","#546c77"][i%3]);
      // Light tower at the end of the story's harbor.
      add(cylinders,[3,5,-27],[1.9,10,1.9],"#76828c");
      add(cylinders,[3,10.3,-27],[2.6,.48,2.6],"#6e7880");
      add(cylinders,[3,11,-27],[1.7,1.1,1.7],"#f7d5a3");
      add(cylinders,[3,11.72,-27],[2.2,.35,2.2],"#4e5d69");
      add(lighting,[3,11,-26.1],[1.30,.82,.12],"#f1cf99");
    }
  }else{
    for(let i=0;i<6;i++){
      const x=-25+i*10;
      add(architecture,[x,5.6,-24],[.65,11.2,.8],"#566477");
      add(metal,[x,10.9,0],[.48,.55,48],"#48596c");
      add(lighting,[x,10.5,-12],[.95,.22,.32],"#e0bc8b");
      add(lighting,[x,10.5,8],[.95,.22,.32],"#e0bc8b");
    }
    add(architecture,[0,5.5,-25],[55,11,.9],level.theme==="grid"?"#343d49":"#495a67");
    for(let i=-4;i<=4;i++){
      add(metal,[i*5.6,5.7,-24.5],[.5,11,.6],"#637080");
      add(lighting,[i*5.6,8,-24.03],[3.4,3.6,.08],"#75929f");
    }
  }
  return {architecture,metal,cylinders,lighting,road,details,hazards};
}

function Rain(){
  const streaks=useRef<THREE.LineSegments>(null);
  const data=useMemo(()=>{
    const v=new Float32Array(160*6);
    for(let i=0;i<160;i++){
      const x=Math.sin(i*75.3)*27,z=Math.cos(i*31.1)*22,y=(i*5.03)%17;
      v.set([x,y,z,x+.15,y-.62,z+.02],i*6);
    }
    return v;
  },[]);
  useFrame(({clock})=>{if(streaks.current)streaks.current.position.y=-(clock.elapsedTime*5.5)%8});
  return <lineSegments ref={streaks} frustumCulled={false}>
    <bufferGeometry><bufferAttribute attach="attributes-position" args={[data,3]}/></bufferGeometry>
    <lineBasicMaterial color="#b4c7db" transparent opacity={.23} depthWrite={false}/>
  </lineSegments>;
}

const City=memo(function City({level,high,low}:{level:EmberLevel;high:boolean;low:boolean}){
  const parts=useMemo(()=>buildCity(level,!low),[level,low]);
  const c=colors[level.theme],outdoors=level.theme!=="grid";
  return <>
    <color attach="background" args={[c.sky]}/>
    <fog attach="fog" args={[c.sky,29,85]}/>
    <hemisphereLight color="#d0e4f7" groundColor="#6a5144" intensity={1.75}/>
    <ambientLight intensity={.42}/>
    <directionalLight position={[-15,28,11]} color="#d0e4ff" intensity={2.4} castShadow={high}
      shadow-mapSize-width={1024} shadow-mapSize-height={1024} shadow-camera-left={-29} shadow-camera-right={29}
      shadow-camera-top={25} shadow-camera-bottom={-25} shadow-camera-far={80} shadow-bias={-.001}/>
    <directionalLight color="#ffd7ab" intensity={1.06} position={[12,8,-15]}/>
    <mesh position={[0,-.17,0]} rotation={[-Math.PI/2,0,0]} receiveShadow={high}>
      <planeGeometry args={[120,120]}/>
      <meshStandardMaterial color={level.theme==="harbor"?"#244756":c.ground} metalness={.21} roughness={.66}/>
    </mesh>
    <Batch items={parts.road} roughness={outdoors ? .55 : .40} metalness={.24} shadows={high}/>
    <Batch items={parts.architecture} shadows={high}/>
    <Batch items={parts.metal} roughness={.5} metalness={.63} shadows={high}/>
    <Batch items={parts.cylinders} shape="cylinder" roughness={.44} metalness={.56} shadows={high}/>
    <Batch items={parts.details} roughness={.76} metalness={.17}/>
    <Batch items={parts.lighting} emission={.18} roughness={.62}/>
    <Batch items={parts.hazards} roughness={.22} metalness={.38}/>
    {high&&outdoors&&level.theme!=="hospital"?<Rain/>:null}
  </>;
});

const Engineer=memo(function Engineer({body,leftLeg,rightLeg,leftArm,rightArm,toolGlow}:{body:React.RefObject<THREE.Group|null>;leftLeg:React.RefObject<THREE.Group|null>;rightLeg:React.RefObject<THREE.Group|null>;leftArm:React.RefObject<THREE.Group|null>;rightArm:React.RefObject<THREE.Group|null>;toolGlow:React.RefObject<THREE.MeshStandardMaterial|null>}){
  const jacket="#c66c2d",pants="#3b434c",glove="#262f35",skin="#b88b68";
  return <group ref={body}>
    <mesh position={[0,.008,0]} rotation={[-Math.PI/2,0,0]}>
      <circleGeometry args={[.43,18]}/><meshBasicMaterial color="#121923" opacity={.33} transparent depthWrite={false}/>
    </mesh>
    <mesh position={[0,1.17,0]} castShadow>
      <capsuleGeometry args={[.31,.37,4,12]}/><meshStandardMaterial color={jacket} roughness={.85}/>
    </mesh>
    <mesh position={[0,.84,0]} castShadow><boxGeometry args={[.58,.25,.40]}/><meshStandardMaterial color="#4b4a42" roughness={.83}/></mesh>
    <mesh position={[0,1.48,-.01]} castShadow><cylinderGeometry args={[.104,.13,.13,10]}/><meshStandardMaterial color={skin} roughness={.8}/></mesh>
    <mesh position={[0,1.68,-.02]} scale={[.89,1.16,.93]} castShadow><sphereGeometry args={[.18,14,10]}/><meshStandardMaterial color={skin} roughness={.82}/></mesh>
    <mesh position={[0,1.74,.035]} scale={[.94,.84,.99]} castShadow><sphereGeometry args={[.185,14,10]}/><meshStandardMaterial color="#332b26" roughness={.97}/></mesh>
    <mesh position={[0,1.65,.13]}><boxGeometry args={[.24,.15,.08]}/><meshStandardMaterial color="#332b26" roughness={.95}/></mesh>
    {/* Heavy utility harness and recognizable orange electrical-repair backpack. */}
    <mesh position={[0,1.22,.28]} castShadow><boxGeometry args={[.49,.64,.21]}/><meshStandardMaterial color="#37404a" roughness={.88}/></mesh>
    <mesh position={[0,1.25,.404]} castShadow><boxGeometry args={[.41,.48,.045]}/><meshStandardMaterial color="#60605a" roughness={.9}/></mesh>
    <mesh position={[-.16,1.23,.43]}><boxGeometry args={[.046,.62,.025]}/><meshStandardMaterial color="#c0ad8f" roughness={.85}/></mesh>
    <mesh position={[.16,1.23,.43]}><boxGeometry args={[.046,.62,.025]}/><meshStandardMaterial color="#a18d76" roughness={.85}/></mesh>
    <mesh position={[0,1.42,.44]}><boxGeometry args={[.1,.12,.04]}/><meshStandardMaterial color={AMBER} emissive={AMBER} emissiveIntensity={.3}/></mesh>
    <mesh position={[.24,1.03,.38]} rotation={[0,Math.PI/4,0]}><torusGeometry args={[.13,.028,6,16]}/><meshStandardMaterial color="#d18c45" roughness={.8}/></mesh>
    {([-1,1] as const).map(side=><group key={side} ref={side===-1?leftArm:rightArm} position={[side*.32,1.41,0]}>
      <mesh position={[side*.075,-.155,0]} rotation={[0,0,side*.17]} castShadow><capsuleGeometry args={[.105,.23,3,10]}/><meshStandardMaterial color={jacket} roughness={.85}/></mesh>
      <mesh position={[side*.10,-.28,0]} rotation={[0,0,side*.17]}><cylinderGeometry args={[.110,.110,.06,10]}/><meshStandardMaterial color="#c6c7b9" roughness={.85}/></mesh>
      <mesh position={[side*.10,-.39,-.02]} castShadow><capsuleGeometry args={[.082,.16,3,10]}/><meshStandardMaterial color={jacket} roughness={.85}/></mesh>
      <mesh position={[side*.10,-.53,-.04]} scale={[.85,1.15,.82]}><sphereGeometry args={[.084,10,8]}/><meshStandardMaterial color={glove} roughness={.91}/></mesh>
      {side===1?<group position={[.09,-.56,-.16]} rotation={[.12,0,-.13]}>
        <mesh castShadow><boxGeometry args={[.15,.29,.30]}/><meshStandardMaterial color="#c46d31" roughness={.65} metalness={.25}/></mesh>
        <mesh position={[0,.14,0]}><boxGeometry args={[.11,.07,.23]}/><meshStandardMaterial color="#2e3540" roughness={.72}/></mesh>
        <mesh position={[0,-.1,-.18]}><boxGeometry args={[.10,.14,.09]}/><meshStandardMaterial color="#778b95" metalness={.7} roughness={.41}/></mesh>
        <mesh position={[.082,.045,.035]}><boxGeometry args={[.015,.06,.10]}/><meshStandardMaterial ref={toolGlow} color={AMBER} emissive={AMBER} emissiveIntensity={.3}/></mesh>
      </group>:null}
    </group>)}
    {([-1,1] as const).map(side=><group ref={side===-1?leftLeg:rightLeg} position={[side*.15,.87,0]} key={side}>
      <mesh position={[0,-.19,0]} castShadow><capsuleGeometry args={[.135,.22,3,10]}/><meshStandardMaterial color={pants} roughness={.97}/></mesh>
      <mesh position={[0,-.50,.015]} castShadow><capsuleGeometry args={[.102,.24,3,10]}/><meshStandardMaterial color="#444c54" roughness={.95}/></mesh>
      <mesh position={[0,-.73,-.065]} castShadow><boxGeometry args={[.22,.20,.38]}/><meshStandardMaterial color="#2c3135" roughness={.92}/></mesh>
    </group>)}
  </group>;
});

function Terminal({repair,done,high}:{repair:EmberRepair;done:boolean;high:boolean}){
  const marker=useRef<THREE.Group>(null);
  useFrame(({clock})=>{if(marker.current){marker.current.rotation.y=clock.elapsedTime*.65;marker.current.position.y=2.9+Math.sin(clock.elapsedTime*2)*.12}});
  return <group position={[repair.x,0,repair.z]}>
    <mesh position={[0,.14,0]} castShadow receiveShadow={high}><boxGeometry args={[1.6,.28,1.35]}/><meshStandardMaterial color="#66717b" roughness={.75}/></mesh>
    <mesh position={[0,1.02,0]} castShadow receiveShadow={high}><boxGeometry args={[1.32,1.66,1.06]}/><meshStandardMaterial color="#586570" roughness={.46} metalness={.48}/></mesh>
    <mesh position={[0,1.18,.55]} castShadow><boxGeometry args={[.94,1.0,.08]}/><meshStandardMaterial color="#343e48" roughness={.52} metalness={.3}/></mesh>
    <mesh position={[0,1.38,.60]}><boxGeometry args={[.68,.30,.04]}/><meshStandardMaterial color={done?"#5c9b88":"#1d2630"} roughness={.34}/></mesh>
    <mesh position={[-.22,1.38,.63]}><boxGeometry args={[.085,.10,.024]}/><meshStandardMaterial color={done?GREEN:"#d56c59"} emissive={done?GREEN:"#de593c"} emissiveIntensity={.66}/></mesh>
    <mesh position={[.06,1.38,.63]}><boxGeometry args={[.29,.024,.024]}/><meshStandardMaterial color={done?"#d4f5c7":"#76899a"} emissive={done?GREEN:"#000000"} emissiveIntensity={.25}/></mesh>
    <mesh position={[0,.84,.60]}><boxGeometry args={[.62,.21,.04]}/><meshStandardMaterial color="#b89b59" roughness={.75}/></mesh>
    {[-.46,-.15,.15,.46].map((x,i)=><group key={x} position={[x,1.91,0]}>
      <mesh><cylinderGeometry args={[.075,.075,.29,8]}/><meshStandardMaterial color="#282b2e" roughness={.76}/></mesh>
      {[0,1,2].map(v=><mesh key={v} position={[0,-.1+.10*v,0]}><cylinderGeometry args={[.12,.12,.05,10]}/><meshStandardMaterial color={i%2?"#a28a65":"#6c7a86"} roughness={.54} metalness={.25}/></mesh>)}
      <mesh position={[0,.17,0]}><sphereGeometry args={[.06,8,8]}/><meshStandardMaterial color="#b0adb0" metalness={.72} roughness={.4}/></mesh>
    </group>)}
    {!done?<group ref={marker} position={[0,2.9,0]}>
      <mesh><octahedronGeometry args={[.33]}/><meshBasicMaterial color={AMBER} wireframe/></mesh>
      <mesh><octahedronGeometry args={[.11]}/><meshBasicMaterial color={AMBER}/></mesh>
    </group>:<mesh position={[0,2.55,0]}><sphereGeometry args={[.10,8,8]}/><meshBasicMaterial color={GREEN}/></mesh>}
  </group>;
}

function Charger({x,z}:{x:number;z:number}){
  return <group position={[x,0,z]}>
    <mesh position={[0,.53,0]} castShadow><boxGeometry args={[1.18,1.04,.9]}/><meshStandardMaterial color="#456d60" roughness={.72}/></mesh>
    <mesh position={[0,1.1,0]}><boxGeometry args={[1.23,.14,.94]}/><meshStandardMaterial color="#789c85" roughness={.69}/></mesh>
    <mesh position={[0,.65,.46]}><boxGeometry args={[.48,.28,.03]}/><meshStandardMaterial color={GREEN} emissive={GREEN} emissiveIntensity={.45}/></mesh>
    <mesh position={[0,1.75,0]}><octahedronGeometry args={[.21]}/><meshBasicMaterial color={GREEN} wireframe/></mesh>
  </group>;
}

export const EmberWorld=memo(function EmberWorld({level,input,state,blocked,onHud,onFinish,high,low}:{
  level:EmberLevel;input:MutableRefObject<Set<string>>;state:MutableRefObject<EmberState>;blocked:boolean;
  onHud:(state:EmberState)=>void;onFinish:(state:EmberState)=>void;high:boolean;low:boolean
}){
  const visible=useStoryActive();
  const body=useRef<THREE.Group>(null),leftLeg=useRef<THREE.Group>(null),rightLeg=useRef<THREE.Group>(null),
    leftArm=useRef<THREE.Group>(null),rightArm=useRef<THREE.Group>(null),toolGlow=useRef<THREE.MeshStandardMaterial>(null);
  const crumbs=useRef<THREE.Group>(null), route=useRef<ReturnType<typeof emberRoute>>([]);
  const [completed,setCompleted]=useState<readonly number[]>([]);
  const tick=useRef(.13),stride=useRef(0),initialized=useRef(false),lastHud=useRef<EmberState|null>(null);
  const cameraPosition=useMemo(()=>new THREE.Vector3(),[]),cameraAim=useMemo(()=>new THREE.Vector3(),[]);
  useFrame(({camera},delta)=>{
    const dt=Math.max(0,Math.min(.1,delta));
    const prev=state.current;
    if(!blocked&&visible&&prev.status==="playing"){
      const keys=input.current;
      state.current=stepEmber(level,prev,{
        x:Number(keys.has("right"))-Number(keys.has("left")),z:Number(keys.has("back"))-Number(keys.has("forward")),
        sprint:keys.has("sprint"),interact:keys.has("repair"),
      },dt);
    }
    const s=state.current;
    if(body.current){
      body.current.position.set(s.x,0,s.z);
      const current=body.current.rotation.y;
      const yaw=Math.atan2(Math.sin(s.heading-current),Math.cos(s.heading-current));
      body.current.rotation.y+=yaw*(1-Math.exp(-12*dt));
      if(s.moving&&!blocked&&visible)stride.current+=dt*(s.sprinting?13:8.7);
      const gait=s.moving&&!blocked&&visible?Math.sin(stride.current)*(s.sprinting?.66:.42):0;
      if(leftLeg.current)leftLeg.current.rotation.x=THREE.MathUtils.damp(leftLeg.current.rotation.x,gait,16,dt);
      if(rightLeg.current)rightLeg.current.rotation.x=THREE.MathUtils.damp(rightLeg.current.rotation.x,-gait,16,dt);
      if(leftArm.current)leftArm.current.rotation.x=THREE.MathUtils.damp(leftArm.current.rotation.x,-gait*.6,13,dt);
      if(rightArm.current)rightArm.current.rotation.x=THREE.MathUtils.damp(rightArm.current.rotation.x,s.repairing!==null?-1.04:gait*.6,13,dt);
      if(toolGlow.current)toolGlow.current.emissiveIntensity=s.repairing!==null?.95:.22;
    }
    // A predictable over-the-shoulder view keeps forward movement aligned with W.
    // Shorten the boom around collision tiles so buildings never fill the camera.
    let boom=7.3;
    // The low perimeter fence is deliberately camera-transparent. Interior
    // scenery isn't: check the complete boom, not just the camera endpoint.
    const col=Math.round((s.x+.68)/EMBER_CELL+(level.rows[0].length-1)/2);
    for(let distance=2.2;distance<=boom;distance+=.55){
      const row=Math.round((s.z+distance)/EMBER_CELL+(level.rows.length-1)/2);
      if(row>0&&row<level.rows.length-1&&col>0&&col<level.rows[0].length-1&&level.rows[row][col]==="#"){
        boom=Math.max(2.1,distance-.6);break;
      }
    }
    cameraPosition.set(s.x+.68,4.35+(7.3-boom)*.42,s.z+boom);
    cameraAim.set(s.x,1.50,s.z-3.6);
    if(!initialized.current){camera.position.copy(cameraPosition);initialized.current=true}
    else camera.position.lerp(cameraPosition,1-Math.exp(-7*dt));
    camera.lookAt(cameraAim);
    tick.current+=dt;
    if(tick.current>=.13||s.status!==prev.status||s.repaired!==prev.repaired){
      tick.current=0;
      const last=lastHud.current;
      // At rest, do not continually render the RN HUD or map; movement, resource
      // changes and repair state publish at most eight snapshots per second.
      if(last&&s.status===last.status&&s.repaired===last.repaired&&s.notice===last.notice&&
        s.repairing===last.repairing&&Math.abs(s.repairProgress-last.repairProgress)<.012&&
        Math.abs(s.x-last.x)<.07&&Math.abs(s.z-last.z)<.07&&Math.abs(s.heading-last.heading)<.05&&
        Math.round(s.health)===Math.round(last.health)&&Math.round(s.power)===Math.round(last.power)&&
        Math.round(s.stamina)===Math.round(last.stamina))return;
      lastHud.current=s;onHud(s);
      if(s.repaired!==prev.repaired)setCompleted(s.repaired);
      const target=nextEmberRepair(level,s);
      route.current=target?emberRoute(level,s,target):[];
      if(crumbs.current)for(let i=0;i<crumbs.current.children.length;i++){
        const arrow=crumbs.current.children[i],p=route.current[i],next=route.current[i+1];
        arrow.visible=!!(p&&target&&emberDistance(p,target)>2.1);
        if(p){
          arrow.position.set(p.x,.055,p.z);
          const origin=i===0?s:route.current[i-1];
          const dir=next??p,base=next?p:origin;
          arrow.rotation.y=Math.atan2(-(dir.x-base.x),-(dir.z-base.z));
        }
      }
    }
    if(prev.status==="playing"&&s.status!=="playing")onFinish(s);
  });
  return <>
    <City level={level} high={high} low={low}/>
    {level.repairs.map(r=><Terminal key={r.id} repair={r} done={completed.includes(r.id)} high={high}/>)}
    {level.chargers.map(p=><Charger key={p.x+","+p.z} {...p}/>)}
    <group ref={crumbs}>
      {Array.from({length:4},(_,i)=><group key={i} visible={false}>
        <mesh rotation={[-Math.PI/2,0,0]}><planeGeometry args={[.12,1.1]}/><meshBasicMaterial color={AMBER} transparent opacity={.78} depthWrite={false}/></mesh>
        <mesh position={[-.21,0,-.39]} rotation={[0,-Math.PI/4,0]}><boxGeometry args={[.11,.018,.61]}/><meshBasicMaterial color={AMBER}/></mesh>
        <mesh position={[.21,0,-.39]} rotation={[0,Math.PI/4,0]}><boxGeometry args={[.11,.018,.61]}/><meshBasicMaterial color={AMBER}/></mesh>
      </group>)}
    </group>
    <Engineer body={body} leftLeg={leftLeg} rightLeg={rightLeg} leftArm={leftArm} rightArm={rightArm} toolGlow={toolGlow}/>
  </>;
});
