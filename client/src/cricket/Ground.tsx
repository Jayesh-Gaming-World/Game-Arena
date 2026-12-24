import { memo, useLayoutEffect, useMemo, useRef } from "react";
import * as T from "three";
import { rope } from "./match";

type V = [number,number,number];
export function Block({at, size, color, lit=false, tilt=0}:{
  at:V; size:V; color:string; lit?:boolean; tilt?:number
}) {
  return <mesh position={at} rotation-z={tilt}>
    <boxGeometry args={size}/>
    {lit ? <meshBasicMaterial color={color}/> : <meshStandardMaterial color={color}/>}
  </mesh>;
}

function turf(pitch:boolean) {
  let seed = 159;
  const rand = () => (seed=seed*16807%2147483647)/2147483647;
  const data = new Uint8Array(512*512*4);
  for(let i=0;i<512*512;i++){
    const x = (i%512)/512, y = Math.floor(i/512)/512;
    const wear = Math.abs(y-.5)>.32 && Math.abs(x-.5)<.23 ? rand()*36 : 0;
    const shade = pitch ? rand()*26-wear+5*Math.sin(x*120) :
      rand()*19+Math.floor(y*18)%2*13+Math.floor(x*18)%2*5;
    const c = pitch ? [188,146,94] : [45,113,38];
    data.set([c[0]+shade,c[1]+shade,c[2]+shade,255],4*i);
  }
  const texture = new T.DataTexture(data,512,512);
  texture.colorSpace=T.SRGBColorSpace;
  texture.magFilter=T.LinearFilter;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;
  texture.anisotropy=8;
  texture.needsUpdate=true;
  return texture;
}

const Crowd = memo(function Crowd(){
  const heads=useRef<T.InstancedMesh>(null);
  const people=useRef<T.InstancedMesh>(null);
  useLayoutEffect(()=>{
    if(!people.current||!heads.current)return;
    const transform=new T.Object3D();
    const color=new T.Color();
    const kit=["#ffc86b","#ff765f","#f5ece6","#64ccff","#15589e","#fefbdb","#27a59a","#d3446b"];
    for(let i=0;i<14400;i++){
      const row=Math.floor(i/600), angle=(i%600+.5*(row%2))*Math.PI/300;
      const radius=65+row*.68;
      transform.position.set(Math.sin(angle)*radius,1.43+row*.49+Math.floor(row/8)*1.65,Math.cos(angle)*radius);
      transform.rotation.y=angle;
      const height=.51+Math.random()*.2;
      transform.scale.set(.47,height,.32);
      transform.updateMatrix();
      people.current.setMatrixAt(i,transform.matrix);
      transform.position.y+=height*.5+.1;
      transform.scale.setScalar(.133);
      transform.updateMatrix();
      heads.current.setMatrixAt(i,transform.matrix);
      heads.current.setColorAt(i,color.set(["#552e22","#e8b990","#875337","#c88151"][i%4]));
      people.current.setColorAt(i,color.set(kit[Math.floor(Math.random()*kit.length)]));
    }
    heads.current.instanceMatrix.needsUpdate=true;
    if(heads.current.instanceColor) heads.current.instanceColor.needsUpdate=true;
    people.current.instanceMatrix.needsUpdate=true;
    if(people.current.instanceColor) people.current.instanceColor.needsUpdate=true;
  },[]);
  return <>
  <instancedMesh ref={heads} args={[undefined,undefined,14400]}>
    <octahedronGeometry/><meshStandardMaterial/>
  </instancedMesh>
  <instancedMesh ref={people} args={[undefined,undefined,14400]}>
    <cylinderGeometry args={[.57,.41,1,6]}/><meshStandardMaterial/>
  </instancedMesh></>;
});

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
  const grass=useMemo(()=>turf(false),[]);
  const clay=useMemo(()=>turf(true),[]);
  return <>
    <color attach="background" args={["#193867"]}/>
    <fog attach="fog" args={["#6b90b8",55,178]}/>
    <hemisphereLight intensity={1.73} color="#fffbf6" groundColor="#9eafb9"/>
    <directionalLight position={[-12,24,8]} intensity={1.95}/>
    <mesh rotation-x={-Math.PI/2}><planeGeometry args={[135,135]}/><meshStandardMaterial map={grass}/></mesh>
    <mesh rotation-x={-Math.PI/2} position={[0,.009,-9]}><planeGeometry args={[3.35,23]}/><meshStandardMaterial map={clay}/></mesh>
    {[-19,1].map(z=><group key={z} position-z={z} rotation-y={z===1?0:Math.PI}>
      <Block at={[0,.022,0]} size={[2.7,.015,.044]} color="white"/>
      <Block at={[0,.022,-1.22]} size={[3.9,.015,.05]} color="white"/>
      {[-1,1].map(n=><Block key={n} at={[n*1.31,.022,.08]} size={[.04,.015,2.65]} color="white"/>)}
    </group>)}
    {[27,rope].map(r=><mesh key={r} rotation-x={-Math.PI/2} position-y={.027}>
      <ringGeometry args={[r-.14,r,128]}/><meshBasicMaterial color={r===rope?"#ffdf69":"#d6eacc"}/>
    </mesh>)}
    <Crowd/>
    <Band r={64} y={.5} h={1} color="#0a547e"/>
    {[0,1,2].map(i=><group key={i}>
      <Band r={65+i*5.44} y={.6+i*5.57} h={1.4} color="#132952"/>
      <Band r={64.9+i*5.44} y={1.1+i*5.57} h={.23} color={i===1?"#ff653a":"#51d4ff"} lit/>
      <mesh position-y={2.6+i*5.57}>
        <cylinderGeometry args={[71+i*5.44,65+i*5.44,4.4,96,1,true]}/>
        <meshStandardMaterial side={T.DoubleSide} color="#162c47"/>
      </mesh>
    </group>)}
    <Band r={79} y={16.9} h={1.3} color="#101d36"/>
    <Band r={78.9} y={16.3} h={.16} color="#f1fcff" lit/>
    {Array.from({length:12},(_,i)=><group key={i} rotation-y={(i+.5)*Math.PI/6}>
      <Block at={[0,19,76]} size={[.45,13,.45]} color="#152d49"/>
      <Block at={[0,25,76]} size={[9,4,.5]} color="#112039"/>
      {[0,1,2].map(j=><Block key={j} at={[0,24+j,75.6]} size={[8,.78,.2]} color="#fffdfa" lit/>)}
    </group>)}
    {[-1,1].map(n=><Block key={n} at={[0,3,n*62]} size={[12,6,.25]} color="#0e2133"/>)}
  </>;
});
