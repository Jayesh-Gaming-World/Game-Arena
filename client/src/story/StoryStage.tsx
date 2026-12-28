import { createContext, useContext, useCallback, useState, useEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import { View, Text, Pressable, Platform, StyleSheet, useWindowDimensions } from "react-native";
import { useGameSessionVisible } from "../gameSessionContext";
import { StoryCanvas } from "./StoryCanvas";

const StoryActiveContext=createContext(false);
export const useStoryActive=()=>useContext(StoryActiveContext);
export type StoryControl = {id:string;label:string;keys:readonly string[]};
export type StoryCamera = {position:[number,number,number];fov?:number;near?:number;far?:number};
const defaultCamera:StoryCamera={position:[0,5,10],fov:52,near:0.1,far:300};
const interactive = (target: EventTarget | null) => target instanceof Element &&
  Boolean(target.closest('input,textarea,select,button,[role="button"],[contenteditable="true"]'));
// A distinct set for keyboard and per-control touch holds prevents releasing one input
// from cancelling another. Clear all held input on focus loss/parking/blocked transitions.
export function StoryStage({id,blocked,controls,input,hud,children,background,camera=defaultCamera}:{
  id:string;blocked:boolean;controls:readonly StoryControl[];input:MutableRefObject<Set<string>>;
  hud:ReactNode;children:ReactNode;background:string;camera?:StoryCamera;
}) {
  const visible=useGameSessionVisible();
  const {width,height}=useWindowDimensions();
  const heldKeys=useRef(new Set<string>()), heldTouch=useRef(new Set<string>()), pointers=useRef(new Map<number,string>()), focusedControls=useRef(new Set<string>());
  const [foreground,setForeground]=useState(()=>Platform.OS!=="web"||typeof document==="undefined"||!document.hidden);
  const [ready,setReady]=useState(false);
  const onReady=useCallback(()=>setReady(true),[]);
  const active=visible&&!blocked&&foreground&&ready;
  const live=useRef(active);live.current=active;
  const controlRef=useRef(controls);controlRef.current=controls;
  function update(){
    const output=input.current;
    output.clear();
    if(!live.current)return;
    for(const key of heldKeys.current)for(const c of controlRef.current)if(c.keys.includes(key))output.add(c.id);
    for(const id of heldTouch.current)output.add(id);
    for(const id of pointers.current.values())output.add(id);
    for(const id of focusedControls.current)output.add(id);
  }
  function release(){heldKeys.current.clear();heldTouch.current.clear();pointers.current.clear();focusedControls.current.clear();update();}
  useEffect(()=>{
    if(!active)release();
    return release;
  },[active]);
  useEffect(()=>{
    if(Platform.OS!=="web")return;
    function keyDown(event:KeyboardEvent){
      if(!live.current || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey)return;
      const ownControl=event.target instanceof Element&&event.target.closest('[id*="-control-"]')?.id.startsWith(id+"-control-");
      if(interactive(event.target)&&(!ownControl||["Space","Enter"].includes(event.code)))return;
      if(!controlRef.current.some(c=>c.keys.includes(event.code)))return;
      event.preventDefault();heldKeys.current.add(event.code);update();
    }
    function keyUp(event:KeyboardEvent){if(heldKeys.current.delete(event.code))update();}
    function visibility(){setForeground(!document.hidden);if(document.hidden)release();}
    window.addEventListener("keydown",keyDown);window.addEventListener("keyup",keyUp);
    window.addEventListener("blur",release);document.addEventListener("visibilitychange",visibility);
    return ()=>{window.removeEventListener("keydown",keyDown);window.removeEventListener("keyup",keyUp);window.removeEventListener("blur",release);document.removeEventListener("visibilitychange",visibility);release();};
  },[]);
  // Responsive landscape canvas: the HUD overlays only its top edge, while touch
  // controls are in a separate row and cannot obstruct the scene.
  const worldHeight=Math.min(580,Math.max(245,Math.min(width*0.58,height*0.64)));
  function press(control:string,down:boolean){
    if(down&&live.current)heldTouch.current.add(control);
    else heldTouch.current.delete(control);
    update();
  }
  function lift(event:{nativeEvent:{pointerId:number}}){
    pointers.current.delete(event.nativeEvent.pointerId);update();
  }
  return <View nativeID={id} style={styles.stage}>
    <View style={[styles.world,{height:worldHeight,backgroundColor:background}]} nativeID={id+"-viewport"}>
      <StoryCanvas background={background} camera={camera} blocked={!active} foreground={foreground&&visible} onReady={onReady}><StoryActiveContext.Provider value={active}>{children}</StoryActiveContext.Provider></StoryCanvas>
      <View style={styles.hud} pointerEvents="box-none">{hud}</View>
    </View>
    <View style={styles.controls} accessibilityLabel="Game controls">
      {controls.map(c=><Pressable key={c.id} disabled={!active} accessibilityRole="button" accessibilityLabel={c.label}
        nativeID={id+"-control-"+c.id}
        {...(Platform.OS==="web"?{
          onPointerDown:(event:{nativeEvent:PointerEvent;currentTarget:HTMLElement})=>{
            if(!live.current||event.nativeEvent.button!==0)return;
            const pointerId=event.nativeEvent.pointerId;
            event.currentTarget.setPointerCapture(pointerId);pointers.current.set(pointerId,c.id);update();
          },
          onPointerUp:lift,onPointerCancel:lift,onLostPointerCapture:lift,
          onKeyDown:(event:{nativeEvent:KeyboardEvent;preventDefault:()=>void;stopPropagation:()=>void})=>{
            if(!live.current||!["Space","Enter"].includes(event.nativeEvent.code))return;
            event.preventDefault();event.stopPropagation();focusedControls.current.add(c.id);update();
          },
          onKeyUp:(event:{nativeEvent:KeyboardEvent;preventDefault:()=>void;stopPropagation:()=>void})=>{
            if(!["Space","Enter"].includes(event.nativeEvent.code))return;
            event.preventDefault();event.stopPropagation();focusedControls.current.delete(c.id);update();
          },
          onBlur:()=>{focusedControls.current.delete(c.id);update();},
        } as object:{onPressIn:()=>press(c.id,true),onPressOut:()=>press(c.id,false)})}
        style={({pressed})=>[styles.control,pressed&&styles.pressed,!active&&styles.disabled]}>
        <Text style={styles.controlLabel}>{c.label}</Text>
        {Platform.OS==="web"?<Text style={styles.keys}>{c.keys.map(k=>k.replace(/^Key/,"").replace(/^Arrow/,"").replace("ShiftLeft","Shift").replace("ShiftRight","Shift")).slice(0,2).join(" / ")}</Text>:null}
      </Pressable>)}
    </View>
  </View>;
}
const styles=StyleSheet.create({
  stage:{borderRadius:12,overflow:"hidden",backgroundColor:"#111824",borderWidth:1,borderColor:"#675c4b"},
  world:{position:"relative",overflow:"hidden"},hud:{position:"absolute",top:8,left:8,right:8,zIndex:2},
  controls:{flexDirection:"row",flexWrap:"wrap",justifyContent:"center",gap:6,padding:8,backgroundColor:"#19212d"},
  control:{minHeight:48,minWidth:72,flexGrow:1,paddingHorizontal:8,paddingVertical:6,justifyContent:"center",alignItems:"center",backgroundColor:"#283440",borderWidth:1,borderColor:"#9b875a",borderRadius:8,...(Platform.OS==="web"?{touchAction:"none"}:{})},
  pressed:{backgroundColor:"#4b4730",borderColor:"#ffd481"},disabled:{opacity:0.5},
  controlLabel:{color:"#fff0d4",fontSize:13,fontWeight:"800",textAlign:"center"},keys:{color:"#b9c4c9",fontSize:10,marginTop:2}
});
