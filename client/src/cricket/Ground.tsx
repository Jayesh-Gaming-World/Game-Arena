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
    if(pitch){
      // Rolled clay: fine roller lines, dry patches and darker foot-hole wear at each end.
      const end = Math.abs(y-.5)>.32 && Math.abs(x-.5)<.23;
      const wear = end ? rand()*30+8 : 0;
      const dry = 7*Math.sin(x*9+y*3)*Math.sin(y*7.3);
      const shade = rand()*20-wear+4*Math.sin(x*140)+dry;
      const c = [196,154,98];
      data.set([c[0]+shade,c[1]+shade*.9,c[2]+shade*.7,255],4*i);
      continue;
    }
    // Stadium outfield: concentric mowing rings with alternating blade direction, fine blade noise.
    const dx=(x-.5)*135, dy=(y-.5)*135, r=Math.hypot(dx,dy);
    const ring=Math.floor(r/6.2)%2;
    const blade=(rand()-.5)*16;
    const fibre=4*Math.sin(dx*7.1+dy*2.3)*Math.sin(dy*5.7-dx*1.9);
    const stripe=ring?11:-7;
    // Slightly darker, lusher tone toward the boundary rope.
    const edge=Math.min(1,Math.max(0,(r-30)/30))*-6;
    const shade=blade+fibre+stripe+edge;
    const c=[40,116,44];
    data.set([c[0]+shade*.8,c[1]+shade,c[2]+shade*.7,255],4*i);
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

// Evening-match sky: deep blue zenith fading to a warm glow at the horizon.
function skyTexture(){
  const w=4,h=256,data=new Uint8Array(w*h*4);
  const stops:[number,number[]][]=[[0,[8,16,44]],[.42,[20,44,96]],[.72,[62,96,150]],[.9,[150,150,170]],[1,[214,160,120]]];
  for(let y=0;y<h;y++){
    const t=1-y/(h-1);
    let k=0; while(k<stops.length-2 && t>stops[k+1][0]) k++;
    const [t0,c0]=stops[k],[t1,c1]=stops[k+1];
    const f=Math.min(1,Math.max(0,(t-t0)/(t1-t0)));
    for(let x=0;x<w;x++) data.set([0,1,2].map(j=>c0[j]+(c1[j]-c0[j])*f).concat([255]),(y*w+x)*4);
  }
  const tex=new T.DataTexture(data,w,h);
  tex.colorSpace=T.SRGBColorSpace;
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

// LED advertising hoarding: dark panels with bright brand-colour blocks and a thin top highlight.
function hoardingTexture(){
  const w=1024,h=64,data=new Uint8Array(w*h*4);
  const palette=[[18,52,110],[196,42,58],[240,176,40],[20,120,96],[96,40,150],[230,230,236],[24,84,160],[214,92,36]];
  let seed=91; const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  const panel=64;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const idx=Math.floor(x/panel);
    const c=palette[(idx*3+Math.floor(rand()*0))%palette.length];
    const edge=x%panel<2||y<3||y>h-4;
    const gloss=y<h*.45?14:-8;
    const stripe=((x%panel)>panel*.62&&(x%panel)<panel*.7)?28:0;
    const col=edge?[6,12,26]:[c[0]+gloss+stripe,c[1]+gloss+stripe,c[2]+gloss+stripe];
    data.set([Math.min(255,col[0]),Math.min(255,col[1]),Math.min(255,col[2]),255],(y*w+x)*4);
  }
  const tex=new T.DataTexture(data,w,h);
  tex.colorSpace=T.SRGBColorSpace;
  tex.wrapS=T.RepeatWrapping;
  tex.needsUpdate=true;
  return tex;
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
  const sky=useMemo(skyTexture,[]);
  const halo=useMemo(haloTexture,[]);
  const hoarding=useMemo(hoardingTexture,[]);
  return <>
    <mesh>
      <sphereGeometry args={[205,32,20]}/>
      <meshBasicMaterial map={sky} side={T.BackSide} fog={false} depthWrite={false}/>
    </mesh>
    <fog attach="fog" args={["#7f9cc0",70,200]}/>
    <hemisphereLight intensity={1.55} color="#f4f7ff" groundColor="#7fa06a"/>
    <directionalLight position={[-12,24,8]} intensity={1.7} color="#fff4e2"/>
    <directionalLight position={[18,20,-14]} intensity={.55} color="#d6e4ff"/>
    {/* Warm floodlight spill across the square. */}
    <spotLight position={[0,30,40]} angle={.7} penumbra={.8} intensity={900} distance={120} color="#fff6e0"/>
    <mesh rotation-x={-Math.PI/2}><planeGeometry args={[135,135]}/><meshStandardMaterial map={grass} roughness={.92}/></mesh>
    {/* Pitch: clay strip with a slightly raised edge shadow. */}
    <mesh rotation-x={-Math.PI/2} position={[0,.004,-9]}><planeGeometry args={[3.75,23.4]}/><meshBasicMaterial color="#6e5230" transparent opacity={.35}/></mesh>
    <mesh rotation-x={-Math.PI/2} position={[0,.009,-9]}><planeGeometry args={[3.35,23]}/><meshStandardMaterial map={clay} roughness={.85}/></mesh>
    {[-19,1].map(z=><group key={z} position-z={z} rotation-y={z===1?0:Math.PI}>
      <Block at={[0,.022,0]} size={[2.7,.015,.044]} color="white"/>
      <Block at={[0,.022,-1.22]} size={[3.9,.015,.05]} color="white"/>
      {[-1,1].map(n=><Block key={n} at={[n*1.31,.022,.08]} size={[.04,.015,2.65]} color="white"/>)}
    </group>)}
    {[27,rope].map(r=><mesh key={r} rotation-x={-Math.PI/2} position-y={.027}>
      <ringGeometry args={[r-.14,r,128]}/><meshBasicMaterial color={r===rope?"#fff0a8":"#e2f2d8"}/>
    </mesh>)}
    {/* Boundary rope shadow line for depth. */}
    <mesh rotation-x={-Math.PI/2} position-y={.02}>
      <ringGeometry args={[rope,rope+.5,128]}/><meshBasicMaterial color="#1d4a1c" transparent opacity={.35}/>
    </mesh>
    {/* LED advertising hoardings ringing the boundary. */}
    <mesh position-y={.62}>
      <cylinderGeometry args={[60.6,60.6,1.15,128,1,true]}/>
      <meshBasicMaterial map={hoarding} side={T.BackSide}/>
    </mesh>
    <mesh position-y={1.23}>
      <cylinderGeometry args={[60.7,60.7,.08,128,1,true]}/>
      <meshBasicMaterial color="#f4fbff" side={T.DoubleSide}/>
    </mesh>
    <Crowd/>
    <Band r={64} y={.5} h={1} color="#0a3f66"/>
    {[0,1,2].map(i=><group key={i}>
      <Band r={65+i*5.44} y={.6+i*5.57} h={1.4} color="#132952"/>
      <Band r={64.9+i*5.44} y={1.1+i*5.57} h={.23} color={i===1?"#ff653a":"#51d4ff"} lit/>
      <mesh position-y={2.6+i*5.57}>
        <cylinderGeometry args={[71+i*5.44,65+i*5.44,4.4,96,1,true]}/>
        <meshStandardMaterial side={T.DoubleSide} color="#162c47"/>
      </mesh>
      {/* Tier front rail highlight. */}
      <Band r={64.85+i*5.44} y={1.34+i*5.57} h={.06} color="#dfeeff" lit/>
    </group>)}
    <Band r={79} y={16.9} h={1.3} color="#101d36"/>
    <Band r={78.9} y={16.3} h={.16} color="#f1fcff" lit/>
    {/* Cantilever roof canopy over the top tier. */}
    <mesh position-y={18.6}>
      <cylinderGeometry args={[70.5,80.5,1.1,96,1,true]}/>
      <meshStandardMaterial side={T.DoubleSide} color="#1b2c4a"/>
    </mesh>
    <mesh position-y={18.05}>
      <cylinderGeometry args={[70.6,70.6,.22,96,1,true]}/>
      <meshBasicMaterial color="#9fd8ff" side={T.DoubleSide}/>
    </mesh>
    {Array.from({length:12},(_,i)=><group key={i} rotation-y={(i+.5)*Math.PI/6}>
      <Block at={[0,21.5,76]} size={[.55,14,.55]} color="#1b3354"/>
      <Block at={[0,28.2,76]} size={[9.4,4.6,.6]} color="#0f1d36"/>
      <Block at={[0,30.7,75.9]} size={[9.6,.18,.7]} color="#2c4670"/>
      {[0,1,2,3].map(j=><group key={j}>
        <Block at={[0,27.1+j*.78,75.6]} size={[8.4,.6,.2]} color="#fffdf4" lit/>
      </group>)}
      {[-3,-1.5,0,1.5,3].map(x=><Block key={x} at={[x,28.2,75.45]} size={[.08,3.4,.05]} color="#8d99ad"/>)}
      {/* Floodlight glare halos. */}
      <sprite position={[0,28.2,74.6]} scale={[13,7,1]}>
        <spriteMaterial map={halo} transparent opacity={.55} depthWrite={false} blending={T.AdditiveBlending}/>
      </sprite>
    </group>)}
    {/* Sight screens behind each bowling end. */}
    {[-1,1].map(n=><group key={n} position-z={n*62}>
      <Block at={[0,3.4,0]} size={[13,6.6,.3]} color="#f3f1ea"/>
      <Block at={[0,6.8,0]} size={[13.4,.25,.4]} color="#1d3558"/>
      <Block at={[0,.2,0]} size={[13.4,.3,.4]} color="#1d3558"/>
      {[-6.6,6.6].map(x=><Block key={x} at={[x,3.4,0]} size={[.25,6.8,.4]} color="#1d3558"/>)}
    </group>)}
  </>;
});
