import { useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { CampaignFrame, type CampaignProps } from "./CampaignFrame";
import { cases, submitOrder } from "./echoesArchive";

const chapters = [
  {title:"The Silent Bell",briefing:"Archivist Ren finds the city's memory vault unlocked and its official record missing. Three objects on the desk are the only witnesses.",objective:"Rebuild the timeline from the clues. Tap each object in earliest-to-latest order, then submit.",success:"The letter was sent before dawn. Someone wanted Ren to follow the trail."},
  {title:"A Lantern at the Gate",briefing:"The keeper insists the west gate was never opened. Strange traces tell a different story.",objective:"Place four pieces of evidence in chronological order.",success:"The gate was opened from inside. The keeper was protecting a visitor, not hiding a theft."},
  {title:"The Counterfeit Route",briefing:"A forged map points beyond the walls. Five fragments reveal the courier's real route.",objective:"Use the anchored first clue and immediate-neighbor clues to reconstruct the route.",success:"The courier carried the archive to an old relay tower before the storm."},
  {title:"The Mirror Room",briefing:"The relay tower's hidden room holds a record of six signals. Its mirrors reflect a second, deliberately scrambled log.",objective:"Order all six signals. Directly after means the very next slot.",success:"The mirror log reveals the missing archive was a rescue copy made by the city's own engineers."},
  {title:"The Last Chronicle",briefing:"Only seven pieces of the original transmission remain. The truth will vanish at sunrise unless the final chronology is restored.",objective:"Reconstruct the full transmission with seven objects using the first, last and adjacency clues.",success:"The vault receives the restored chronicle. Ren proves the archive was saved, not stolen."},
] as const;
const icons: Record<string,string> = { Bell:"◉",Ink:"✦",Letter:"✉",Gate:"⊞",Key:"⚿",Footprint:"◇",Lantern:"◈",Clock:"◷",Map:"▧",Thread:"≈",Stamp:"▣",Receipt:"▤",Mirror:"◐",Compass:"✥",Ribbon:"⌁",Seal:"⬡",Ticket:"▥",Photograph:"▦",Journal:"▰",Beacon:"✷",Cipher:"⌘",Parcel:"□",Chime:"♢",Ledger:"▱",Pass:"◇" };
function Evidence({level,blocked,win,lose}:{level:number;blocked:boolean;win:()=>void;lose:(reason:string)=>void}) {
  const puzzle = cases[level];
  const [order,setOrder] = useState<string[]>([]);
  const [remaining,setRemaining] = useState(puzzle.attempts);
  const [message,setMessage] = useState("");
  const settled = useRef(false);
  const latest = useRef({order,remaining}); latest.current = {order,remaining};
  function select(item:string) {
    if (blocked || settled.current || latest.current.order.includes(item)) return;
    const next = [...latest.current.order,item]; latest.current.order=next; setOrder(next); setMessage("");
  }
  function undo() {
    if (blocked || settled.current) return;
    const next=latest.current.order.slice(0,-1); latest.current.order=next; setOrder(next);
  }
  function submit() {
    if (blocked || settled.current) return;
    const result=submitOrder(puzzle,latest.current.order,latest.current.remaining);
    if (result.result==="incomplete") return;
    latest.current.remaining=result.remaining; setRemaining(result.remaining);
    if(result.result==="win"){settled.current=true;win();return;}
    if(result.result==="lost"){settled.current=true;lose("The transmission expired after three incorrect chronologies. Review the clues and retry.");return;}
    setMessage("The chronology contradicts a clue. Rearrange your evidence and try again.");
  }
  return <View style={s.panel} nativeID="archive-evidence">
    <View style={s.boardHeader}><Text style={s.heading}>Evidence board</Text><Text style={s.remaining}>{remaining} attempts</Text></View>
    <View style={s.clues}>
      <Text style={s.heading}>Witness clues</Text>
      {puzzle.first ? <Text style={s.clue}>• {puzzle.first} was first.</Text> : null}
      {puzzle.last ? <Text style={s.clue}>• {puzzle.last} was last.</Text> : null}
      {puzzle.clues.map(c=><Text key={c.before+c.after} style={s.clue}>• {c.after} came {c.adjacent ? "immediately after" : "after"} {c.before}.</Text>)}
    </View>
    <Text style={s.heading}>Timeline · earliest to latest</Text>
    <View style={s.timeline}>{puzzle.items.map((_,i)=><View key={i} style={[s.slot,order[i] ? s.filled : null]}><Text style={s.slotNumber}>{i+1}</Text><Text style={s.slotText}>{order[i] ?? "Empty"}</Text></View>)}</View>
    <Text style={s.heading}>Unsorted evidence</Text>
    <View style={s.tiles}>{puzzle.items.map(item=><Pressable key={item} accessibilityRole="button" accessibilityLabel={"Add "+item} disabled={blocked||order.includes(item)} onPress={()=>select(item)} style={[s.tile,order.includes(item)&&s.dim]}><Text style={s.symbol}>{icons[item]}</Text><Text style={s.tileText}>{item}</Text></Pressable>)}</View>
    {message?<Text accessibilityRole="alert" style={s.warning}>{message}</Text>:null}
    <View style={s.actions}><Pressable accessibilityRole="button" accessibilityLabel="Undo evidence" disabled={blocked||!order.length} onPress={undo} style={[s.undo,!order.length&&s.dim]}><Text style={s.tileText}>Undo</Text></Pressable><Pressable accessibilityRole="button" accessibilityLabel="Submit chronology" disabled={blocked||order.length!==puzzle.items.length} onPress={submit} style={[s.submit,order.length!==puzzle.items.length&&s.dim]}><Text style={s.submitText}>Submit chronology</Text></Pressable></View>
  </View>;
}
export function EchoesArchive({blocked,saveKey}:CampaignProps) {
  return <CampaignFrame id="echoes-archive" title="Echoes of the Archive" blocked={blocked} saveKey={saveKey} accent="#dec083" chapters={chapters}
    finale="The restored chronicle lights every window in the city. Archivist Ren places your name beside the rescued records: Guardian of the Archive."
    renderStage={({level,blocked,win,lose})=><Evidence level={level} blocked={blocked} win={win} lose={lose}/>}/>;
}
const s=StyleSheet.create({
  panel:{backgroundColor:"#28212f",borderRadius:12,padding:10,gap:10,borderColor:"#73604b",borderWidth:1},
  boardHeader:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:4,flexWrap:"wrap"},
  heading:{color:"#ffe6b8",fontWeight:"800",fontSize:15},remaining:{color:"#e3cba0",fontWeight:"700",fontSize:13},
  clues:{padding:10,gap:4,borderRadius:8,backgroundColor:"#352b32"},clue:{color:"#f4e9cb",lineHeight:20,fontSize:14},
  timeline:{flexDirection:"row",flexWrap:"wrap",gap:5},slot:{minWidth:66,flexGrow:1,alignItems:"center",padding:5,minHeight:46,borderWidth:1,borderRadius:6,borderColor:"#6b5965",backgroundColor:"#1e1b27"},
  filled:{borderColor:"#d4ac66",backgroundColor:"#4b3b30"},slotNumber:{fontSize:11,color:"#ccb99e"},slotText:{fontSize:12,color:"#f7e4c7",fontWeight:"700"},
  tiles:{flexDirection:"row",gap:6,flexWrap:"wrap"},tile:{minWidth:72,flexGrow:1,minHeight:64,backgroundColor:"#44343c",borderColor:"#b29469",borderWidth:1,borderRadius:9,justifyContent:"center",alignItems:"center",gap:2,padding:5},
  symbol:{fontSize:23,color:"#e2c991"},tileText:{color:"#fff0d5",fontWeight:"700",fontSize:13},
  dim:{opacity:.42},warning:{color:"#f2be9b",lineHeight:20},actions:{flexDirection:"row",flexWrap:"wrap",gap:6},
  undo:{flexGrow:1,minHeight:44,backgroundColor:"#44343c",borderRadius:8,alignItems:"center",justifyContent:"center",padding:8},
  submit:{flexGrow:2,minHeight:44,backgroundColor:"#e0bc79",borderRadius:8,alignItems:"center",justifyContent:"center",padding:8},
  submitText:{fontWeight:"800",color:"#251b1b",fontSize:14}
});
