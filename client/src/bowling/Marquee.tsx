import { Platform } from "react-native";
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as T from "three";
import { hz, type Roll } from "./game";

// Five-bit rows for the arena's block lettering. No browser fonts or canvas required.
const glyph: Record<string, number[]> = {
  "0":[14,17,19,21,25,17,14], "1":[4,12,4,4,4,4,14],
  "2":[14,17,1,6,8,16,31], "3":[30,1,1,14,1,1,30],
  "4":[2,6,10,18,31,2,2], "5":[31,16,16,30,1,1,30],
  "6":[14,16,16,30,17,17,14], "7":[31,1,2,4,8,8,8],
  "8":[14,17,17,14,17,17,14], "9":[14,17,17,15,1,1,14],
  A:[14,17,17,31,17,17,17], E:[31,16,16,30,16,16,31],
  G:[14,17,16,23,17,17,14], I:[31,4,4,4,4,4,31],
  K:[17,18,20,24,20,18,17], L:[16,16,16,16,16,16,31],
  M:[17,27,21,21,17,17,17], N:[17,25,25,21,19,19,17],
  O:[14,17,17,17,17,17,14], P:[30,17,17,30,16,16,16],
  R:[30,17,17,30,20,18,17], S:[15,16,16,14,1,1,30],
  T:[31,4,4,4,4,4,4], U:[17,17,17,17,17,17,14],
  Y:[17,17,10,4,4,4,4], Z:[31,1,2,4,8,16,31],
  "!":[4,4,4,4,4,0,4], " ":[],
};
const labels = ["STRIKE ZONE","ROLLING","REPLAY","STRIKE!","SPARE!","GUTTER","MISS",
  ...Array.from({length:9},(_,i)=>i===0?"1 PIN":(i+1)+" PINS"),"01","02","04","05"];
const columns=68;

function lettering() {
  const pixels=new Uint8Array(columns*8*labels.length*4);
  labels.forEach((label,row)=>{
    const start=Math.floor((columns-label.length*6+1)/2);
    [...label].forEach((letter,i)=>glyph[letter].forEach((bits,y)=>{
      for(let x=0;x<5;x++){
        if(bits & (16>>x)) pixels.fill(255,4*((row*8+6-y)*columns+start+i*6+x),
          4*((row*8+6-y)*columns+start+i*6+x+1));
      }
    }));
  });
  const texture=new T.DataTexture(pixels,columns,labels.length*8);
  texture.needsUpdate=true;
  return texture;
}

const vertexShader = `
  varying vec2 vUv;
  void main(){
    vUv=uv;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }
`;
const fragmentShader = `
  varying vec2 vUv;
  uniform sampler2D letters;
  uniform float seconds, message, widthCells, award, reflection;
  void main(){
    float lane=floor(vUv.x*5.);
    bool center=lane==2.;
    vec2 p=vec2(fract(vUv.x*5.),vUv.y)-.5;
    float x=abs(p.x), y=abs(p.y);
    vec3 ice=vec3(.045,.85,1.);
    vec3 violet=vec3(.43,.07,1.);
    vec3 ember=vec3(1.,.25,.035);
    vec3 gold=vec3(1.,.76,.12);
    vec3 accent=mix(ice,violet,mod(lane,2.));
    if(center) accent=mix(ice,gold,award);
    float wave=.5+.5*cos(19.*vUv.x-2.4*seconds);
    vec3 rgb=vec3(.009,.006,.045)+accent*(.025+.13*wave);
    // Moving chevrons converge on the active lane.
    float along=(lane<2. ? -p.x : p.x)+.42*y;
    float stripe=fract(5.*along+seconds*.62+lane*.17);
    float mask=center ? .19*smoothstep(.24,.46,x) : smoothstep(.14,.32,x);
    rgb+=mask*mix(accent,center?ember:ice,wave)*
      (.12+.7*smoothstep(.63,.72,stripe)*(1.-smoothstep(.89,.97,stripe)));
    rgb+=accent*(.15+.65*wave)*exp(-24.*abs(y-.41));
    if(abs(y-.412)<.014) rgb=vec3(.8,.95,1.);
    if(y>.47||x>.492) rgb=vec3(.008,.007,.03);
    if(center && y<.32) rgb*=.34;
    float row=center?message:(lane<2.?16.+lane:15.+lane);
    float span=center?widthCells:12.;
    float cells=(p.x-.04*p.y)*span/(center?.89:.31)+33.5;
    float line=p.y*(center?16.:12.)+3.5;
    if(line>=0. && line<7. && cells>0. && cells<68.){
      float ink=texture2D(letters,vec2(cells/68.,(row*8.+line)/160.)).r;
      vec3 typeColor=mix(vec3(1.),gold,center?max(award,step(38.,cells)*float(message==0.)):0.);
      rgb=mix(rgb,typeColor,ink);
    }
    if(reflection>.5){
      gl_FragColor=vec4(accent,.18*vUv.y*(.28+wave*.72)*(1.-smoothstep(.24,.49,x)));
    } else {
      gl_FragColor=vec4(rgb,1.);
    }
    #include <colorspace_fragment>
  }
`;

export function Marquee({roll,replay,time,sceneTime}:{roll:Roll|null; replay:boolean; time:()=>number; sceneTime:()=>number}) {
  const atlas=useMemo(lettering,[]);
  useEffect(()=>()=>atlas.dispose(),[atlas]);
  const uniforms=useMemo(()=>({
    letters:{value:atlas},seconds:{value:0},message:{value:0},widthCells:{value:66},
    award:{value:0},reflection:{value:0}
  }),[atlas]);
  const mirror=useMemo(()=>({...uniforms,reflection:{value:1}}),[uniforms]);
  const display=useRef<T.ShaderMaterial>(null);
  const floor=useRef<T.ShaderMaterial>(null);
  const hold=useRef({until:0,label:0});
  useFrame(()=>{
    const now=sceneTime();
    if(!display.current || !floor.current) return;
    const live=display.current.uniforms;
    live.seconds.value=floor.current.uniforms.seconds.value=now;
    let label=now<hold.current.until?hold.current.label:0;
    if(roll){
      label=replay?2:1;
      const lastContact=roll.contacts[roll.contacts.length-1]??roll.impact;
      if(time()>=Math.min(lastContact+.05,(roll.samples.length-2)/hz)){
        const count=roll.pins.length-roll.left.length;
        label=roll.gutter?5:roll.mark==="X"?3:roll.mark==="/"?4:6+count;
        hold.current.until=now+2.4;
        hold.current.label=label;
      }
    }
    live.message.value=label;
    live.widthCells.value=labels[label].length*6;
    live.award.value=floor.current.uniforms.award.value=label===3||label===4?1:0;
  });
  return <>
    <mesh position={[0,3.73,-5.6]}>
      <planeGeometry args={[31.25,2.94]}/>
      <shaderMaterial ref={display} uniforms={uniforms} vertexShader={vertexShader} fragmentShader={fragmentShader}/>
    </mesh>
    {/* Native has no live lane mirror, so it keeps the painted glow. */}
    <mesh visible={Platform.OS!=="web"} position={[0,.006,.55]} rotation-x={-Math.PI/2}>
      <planeGeometry args={[31.25,10]}/>
      <shaderMaterial ref={floor} transparent depthWrite={false} blending={T.AdditiveBlending}
        uniforms={mirror} vertexShader={vertexShader} fragmentShader={fragmentShader}/>
    </mesh>
  </>;
}
