import AsyncStorage from "@react-native-async-storage/async-storage";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { GameFrame, MaximizeButton, gameStageFrame } from "../GameFrame";
import { GameGateContext } from "../gameGateContext";
import { useGameSession } from "../gameSessionContext";
import { finishChapter, initialProgress, parseProgress, progressKey, type CampaignProgress } from "./campaignProgress";

export type CampaignProps = { blocked: boolean; saveKey: string | null };
export type Chapter = { title: string; briefing: string; objective: string; success: string };
type StageContext = { level: number; blocked: boolean; win: () => void; lose: (reason: string) => void };
type Props = CampaignProps & { id: string; title: string; accent: string; chapters: readonly Chapter[];
  finale: string; renderStage: (ctx: StageContext) => ReactNode };
type Phase = "map" | "play" | "won" | "lost";
function Action({ label, onPress, disabled, secondary = false }: { label: string; onPress: () => void; disabled?: boolean; secondary?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [s.action, secondary && s.secondary, disabled && s.disabled, pressed && s.pressed]}>
    <Text style={[s.actionText, secondary && s.secondaryText]}>{label}</Text>
  </Pressable>;
}
export function CampaignFrame(props: Props) {
  // Remount progress when user/guest changes. No cross-account checkpoint display or write.
  return <CampaignSession key={props.saveKey ?? "transient"} {...props}/>;
}
function CampaignSession({blocked, saveKey, id, title, accent, chapters, finale, renderStage}: Props) {
  const [progress, setProgress] = useState(initialProgress);
  const [loaded, setLoaded] = useState(!saveKey);
  const gate = useContext(GameGateContext);
  // The chapter map is playable after checkpoint restoration and its first paint.
  useEffect(() => {
    if (!gate || !loaded) return;
    const frame = requestAnimationFrame(() => gate.sceneReady());
    return () => cancelAnimationFrame(frame);
  }, [gate, loaded]);
  const [saveWarning, setSaveWarning] = useState("");
  const [level, setLevel] = useState(0);
  const [phase, setPhase] = useState<Phase>("map");
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState(0);
  const checkpoint = useRef<CampaignProgress>(initialProgress);
  const phaseRef = useRef<Phase>("map");
  const queue = useRef<Promise<void>>(Promise.resolve());
  const alive = useRef(true);
  const storageKey = saveKey ? progressKey(id, saveKey) : null;
  const chapter = chapters[level];
  useEffect(() => {
    alive.current = true;
    if (storageKey) void AsyncStorage.getItem(storageKey).then(raw => {
      if (!alive.current) return;
      checkpoint.current = parseProgress(raw, chapters.length);
      setProgress(checkpoint.current); setLoaded(true);
    }).catch(() => { if (alive.current) { setSaveWarning("Checkpoint unavailable. You can still play this session."); setLoaded(true); } });
    return () => { alive.current = false; };
  }, [storageKey, chapters.length]);
  function phaseTo(next: Phase) { phaseRef.current = next; setPhase(next); }
  function begin(index: number) {
    if (blocked || !loaded || index < 0 || index > checkpoint.current.unlocked || index >= chapters.length) return;
    setLevel(index); setReason(""); setAttempt(a => a + 1); phaseTo("play");
  }
  function finish() {
    if (phaseRef.current !== "play" || blocked) return;
    const next = finishChapter(checkpoint.current, level, chapters.length);
    checkpoint.current = next; setProgress(next); phaseTo("won");
    if (storageKey) {
      queue.current = queue.current.catch(() => {}).then(() => AsyncStorage.setItem(storageKey, JSON.stringify(next)))
        .catch(() => { if (alive.current) setSaveWarning("Could not save this checkpoint. Progress remains available in this session."); });
    }
  }
  function fail(message: string) {
    if (phaseRef.current !== "play" || blocked) return;
    setReason(message); phaseTo("lost");
  }
  useGameSession(phase === "play" ? "solo" : "idle", {
    runKey: attempt, summarize: () => "Chapter " + (level + 1) + " · " + chapter.title,
    quit: () => phaseTo("map"),
  });
  const complete = progress.completed ? chapters.length : progress.unlocked;
  return <GameFrame game="story" gap={12}>
    <View nativeID={"story-" + id} style={[s.frame, {borderColor: accent}]}>
      <View style={s.header}>
        <View style={{flex: 1, minWidth: 0, gap: 3}}>
          <Text style={[s.eyebrow, {color: accent}]}>STORY CAMPAIGN</Text>
          <Text accessibilityRole="header" style={s.title}>{title}</Text>
          <Text style={s.muted}>{complete} of {chapters.length} chapters completed</Text>
        </View>
        <MaximizeButton inline/>
      </View>
      <View accessibilityLabel={complete + " of " + chapters.length + " chapters completed"} style={s.progress}>
        {chapters.map((_, i) => <View key={i} style={[s.bar, {backgroundColor: i < complete ? accent : "#302f42"}]}/>)}
      </View>
      {saveWarning ? <Text accessibilityRole="alert" style={s.notice}>{saveWarning}</Text> : null}
      {!loaded ? <Text accessibilityLiveRegion="polite" style={s.copy}>Loading checkpoint…</Text> : phase === "map" ? <>
        <Text style={s.copy}>{progress.completed ? finale : chapters[progress.unlocked].briefing}</Text>
        <Action label={progress.completed ? "Replay story" : progress.unlocked ? "Continue story" : "Start story"}
          onPress={() => begin(progress.completed ? 0 : progress.unlocked)} disabled={blocked}/>
        <View style={s.chapterList}>
          {chapters.map((item, i) => {
            const locked = i > progress.unlocked, done = i < complete;
            return <Pressable key={item.title} accessibilityRole="button" accessibilityLabel={"Chapter " + (i + 1) + ": " + item.title + (locked ? " (locked)" : done ? " (completed)" : "")}
              accessibilityState={{disabled: locked || blocked}} disabled={locked || blocked} onPress={() => begin(i)}
              style={[s.chapter, locked && s.disabled]}>
              <View style={[s.number, {borderColor: done ? accent : "#6f6261"}]}><Text style={[s.numberText, done && {color: accent}]}>{done ? "✓" : i + 1}</Text></View>
              <View style={{flex: 1, minWidth: 0}}><Text style={s.chapterTitle}>{item.title}</Text><Text style={s.muted}>{locked ? "Locked" : done ? "Completed · Replay" : "Ready to play"}</Text></View>
              <Text style={s.notice}>{locked ? "—" : "›"}</Text>
            </Pressable>;
          })}
        </View>
      </> : <>
        <Text style={[s.eyebrow, {color: accent}]}>CHAPTER {level + 1} / {chapters.length}</Text>
        <Text accessibilityRole="header" style={s.chapterHeading}>{chapter.title}</Text>
        {phase === "play" ? <>
          <Text style={s.copy}>{chapter.briefing}</Text>
          <Text style={[s.objective, {borderLeftColor: accent}]}>{chapter.objective}</Text>
          <View nativeID="story-active-stage" key={attempt}>{renderStage({level, blocked, win: finish, lose: fail})}</View>
          <Action label="Restart chapter" onPress={() => begin(level)} disabled={blocked} secondary/>
          <Action label="Chapter map" onPress={() => phaseTo("map")} disabled={blocked} secondary/>
        </> : <>
          <View style={s.result}>
            <Text accessibilityRole="header" style={[s.chapterHeading, {color: phase === "won" ? accent : "#eebc9e"}]}>
              {phase === "lost" ? "Try again" : level === chapters.length - 1 ? "Story complete" : "Chapter complete"}
            </Text>
            <Text accessibilityLiveRegion="polite" style={s.copy}>{phase === "lost" ? reason : chapter.success}</Text>
            {phase === "won" && level === chapters.length - 1 ? <Text style={s.copy}>{finale}</Text> : null}
          </View>
          <Action label={phase === "lost" ? "Retry chapter" : level === chapters.length - 1 ? "Chapter map" : "Next chapter"}
            onPress={() => phase === "lost" ? begin(level) : level === chapters.length - 1 ? phaseTo("map") : begin(level + 1)} disabled={blocked}/>
          {phase === "lost" || level !== chapters.length - 1 ? <Action label="Chapter map" onPress={() => phaseTo("map")} disabled={blocked} secondary/> : null}
        </>}
      </>}
    </View>
  </GameFrame>;
}
const s = StyleSheet.create({
  frame: {...gameStageFrame, backgroundColor:"#151521", padding:12, gap:12},
  header:{flexDirection:"row", alignItems:"center", gap:8},
  eyebrow:{fontSize:11, letterSpacing:1.4, fontWeight:"800"},
  title:{fontSize:25,fontWeight:"900",color:"#fff0d4"},
  muted:{fontSize:12,color:"#c9bda9",lineHeight:17},
  progress:{flexDirection:"row",gap:4},
  bar:{height:5,flex:1,borderRadius:4},
  copy:{color:"#f1e4d4",fontSize:15,lineHeight:22},
  objective:{color:"#ffe1a2",backgroundColor:"#252333",borderLeftWidth:3,padding:10,fontSize:14,fontWeight:"700",lineHeight:20},
  notice:{color:"#eacfa1",fontSize:13,lineHeight:18},
  chapterHeading:{color:"#fff1d6",fontSize:20,fontWeight:"800"},
  chapterList:{gap:6},
  chapter:{flexDirection:"row",gap:10,alignItems:"center",minHeight:52,padding:8,borderRadius:10,borderWidth:1,borderColor:"#65536a",backgroundColor:"#26222e"},
  number:{width:32,height:32,alignItems:"center",justifyContent:"center",borderWidth:1,borderRadius:16},
  numberText:{fontSize:14,fontWeight:"800",color:"#f8dfb5"},
  chapterTitle:{fontSize:14,fontWeight:"800",color:"#fff1d6"},
  action:{minHeight:44,borderRadius:10,backgroundColor:"#efbe73",borderWidth:1,borderColor:"#ffe0ab",alignItems:"center",justifyContent:"center",padding:10},
  actionText:{color:"#2a1709",fontWeight:"800",fontSize:15},
  secondary:{backgroundColor:"#352a3a",borderColor:"#806a71"},
  secondaryText:{color:"#f6e1bf"},
  disabled:{opacity:.5}, pressed:{opacity:.8},
  result:{backgroundColor:"#262337",borderRadius:12,borderColor:"#6a5b75",borderWidth:1,padding:14,gap:9},
});
