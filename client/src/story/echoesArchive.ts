// Real-time movement and evidence collection are deliberately independent of R3F.
// Coordinates are X/Z in metres; every authored route keeps a safe central passage.
export type Evidence = Readonly<{name:string;x:number;z:number;description:string}>;
export type Barrier = Readonly<{x:number;z:number;w:number;d:number}>;
export type ArchiveLevel = Readonly<{title:string;location:string;theme:"library"|"gate"|"route"|"mirror"|"vault";evidence:readonly Evidence[];barriers:readonly Barrier[];console:{x:number;z:number};briefing:string;objective:string;success:string}>;
const evidence=(name:string,x:number,z:number,description:string):Evidence=>({name,x,z,description});
const barrier=(x:number,z:number,w:number,d:number):Barrier=>({x,z,w,d});
export const archiveLevels:readonly ArchiveLevel[]=[
 {title:"The Silent Bell",location:"Memory Vault",theme:"library",briefing:"Archivist Ren discovers the city's memory vault unlocked. The official record is missing, and three objects on the desk are the only witnesses.",objective:"Search the archive, inspect every marked item, then approach the chronicle terminal.",success:"The letter was sent before dawn. Someone wanted Ren to follow the trail.",evidence:[evidence("Bell",0,10,"The bell rang before the ink was spilled."),evidence("Ink",0,4,"The fresh ink stained a letter."),evidence("Letter",0,-2,"The letter points toward the western gate.")],barriers:[barrier(-5,7,3,4),barrier(5,0,3,4)],console:{x:0,z:-8}},
 {title:"A Lantern at the Gate",location:"West Gate",theme:"gate",briefing:"The keeper insists the west gate was never opened. Strange traces tell a different story.",objective:"Find the four traces of the visitor and reconstruct the entry record.",success:"The keeper was protecting a visitor, not hiding a theft.",evidence:[evidence("Lantern",-3,11,"The lantern was lit before the gate opened."),evidence("Gate",-3,5,"The gate was opened from the inside."),evidence("Key",3,-1,"A spare key lies near the gate."),evidence("Footprint",3,-7,"The footprints belong to a courier.")],barriers:[barrier(5,8,3,5),barrier(-5,-2,3,5)],console:{x:0,z:-13}},
 {title:"The Counterfeit Route",location:"Courier Quarter",theme:"route",briefing:"A forged map points beyond the walls. Five fragments reveal the courier's real route.",objective:"Explore the abandoned courier quarter, find five clues and enter the genuine route.",success:"The courier carried the archive to a relay tower before the storm.",evidence:[evidence("Stamp",-4,12,"The stamp marks the courier's first stop."),evidence("Receipt",-4,5,"A receipt records the next delivery."),evidence("Map",4,2,"The real road bends toward the tower."),evidence("Clock",4,-4,"The tower's clock fixes the arrival time."),evidence("Thread",0,-10,"A thread matches the courier's satchel.")],barriers:[barrier(4,10,4,4),barrier(0,6,2.5,3),barrier(-4,-4,4,4)],console:{x:0,z:-15}},
 {title:"The Mirror Room",location:"Relay Tower",theme:"mirror",briefing:"The tower's hidden room holds a record of six signals. Its mirrors reflect a second, deliberately scrambled log.",objective:"Recover the six reflections and synchronize them at the relay.",success:"The mirror log reveals the archive was a rescue copy made by the city's engineers.",evidence:[evidence("Ribbon",-4,13,"A ribbon identifies the first signal."),evidence("Compass",4,10,"The compass points at the second relay."),evidence("Ticket",4,3,"A ticket records the next transmission."),evidence("Mirror",-4,0,"A mirror reflects the original log."),evidence("Photograph",-4,-7,"A photograph reveals the copying machine."),evidence("Seal",3,-12,"The engineers sealed the rescue copy.")],barriers:[barrier(0,8,2.8,4),barrier(0,-2,2.8,4),barrier(0,-10,2,2)],console:{x:0,z:-17}},
 {title:"The Last Chronicle",location:"Chronicle Engine",theme:"vault",briefing:"Seven pieces of the initial transmission remain. The truth will vanish unless Ren restores the chronicle.",objective:"Explore the memory vault, restore all seven records and activate the chronicle engine.",success:"The vault receives the restored chronicle. Ren proves the archive was saved, not stolen.",evidence:[evidence("Chime",-4,13,"The chime began the recording."),evidence("Parcel",4,10,"A parcel carried the first copy."),evidence("Pass",-4,5,"An engineer used a pass to enter."),evidence("Ledger",4,1,"The ledger lists the transmission."),evidence("Cipher",-4,-5,"The cipher unlocks the rescue copy."),evidence("Beacon",4,-10,"The beacon sent it to safety."),evidence("Journal",0,-15,"The journal records the entire truth.")],barriers:[barrier(0,8,2.8,4),barrier(0,-1,2.8,4),barrier(0,-8,2.4,3)],console:{x:0,z:-20}},
];
export type ArchiveState={x:number;z:number;yaw:number;found:readonly string[];interactHeld:boolean;status:"playing"|"won";notice:string;elapsed:number;walking:boolean};
export type ArchiveInput={x:number;z:number;sprint:boolean;interact:boolean};
export const startArchive=():ArchiveState=>({x:0,z:16,yaw:0,found:[],interactHeld:false,status:"playing",notice:"Follow the gold markers. Inspect evidence when nearby.",elapsed:0,walking:false});
const RADIUS=.45, RANGE=2.5;
export function archiveFree(level:ArchiveLevel,x:number,z:number){
  return x>=-7.7&&x<=7.7&&z>=-22.5&&z<=17.5&&!level.barriers.some(b=>Math.abs(x-b.x)<b.w/2+RADIUS&&Math.abs(z-b.z)<b.d/2+RADIUS);
}
export function nearbyEvidence(level:ArchiveLevel,state:ArchiveState){
  return level.evidence.filter(e=>!state.found.includes(e.name)&&Math.hypot(e.x-state.x,e.z-state.z)<=RANGE)
    .sort((a,b)=>Math.hypot(a.x-state.x,a.z-state.z)-Math.hypot(b.x-state.x,b.z-state.z))[0];
}
export function archiveTarget(level:ArchiveLevel,state:ArchiveState):{x:number;z:number;name:string}{
  return level.evidence.find(e=>!state.found.includes(e.name))??{...level.console,name:"Chronicle terminal"};
}
export function stepArchive(level:ArchiveLevel,state:ArchiveState,input:ArchiveInput,elapsed:number):ArchiveState{
  if(state.status!=="playing"||!Number.isFinite(elapsed)||elapsed<=0)return state;
  const dt=Math.min(.1,elapsed), dx=Number.isFinite(input.x)?Math.max(-1,Math.min(1,input.x)):0, dz=Number.isFinite(input.z)?Math.max(-1,Math.min(1,input.z)):0;
  const len=Math.hypot(dx,dz), speed=input.sprint?6.4:3.9;let x=state.x,z=state.z;
  if(len>0){const nx=x+dx/len*speed*dt,nz=z+dz/len*speed*dt;
    if(archiveFree(level,nx,z))x=nx;
    if(archiveFree(level,x,nz))z=nz;
  }
  const next:ArchiveState={...state,x,z,yaw:len?Math.atan2(-dx,-dz):state.yaw,walking:Math.hypot(x-state.x,z-state.z)>.001,elapsed:state.elapsed+dt,interactHeld:input.interact};
  if(input.interact&&!state.interactHeld){
    const clue=nearbyEvidence(level,next);
    if(clue){next.found=[...state.found,clue.name];next.notice=clue.description;}
    else if(Math.hypot(x-level.console.x,z-level.console.z)<=RANGE){
      if(next.found.length===level.evidence.length){next.status="won";next.notice=level.success;}
      else next.notice="The terminal needs every piece of evidence.";
    }else next.notice="Move closer to a marked clue.";
  }
  return next;
}
