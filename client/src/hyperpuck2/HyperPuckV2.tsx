import { View, Text } from "react-native";
import { GameTabs } from "../GameTabs";
import type { HyperPuckV2Props } from "./types";

// Hyper Puck V2 draws on an HTML canvas, so it plays on the web; see HyperPuckV2.web.tsx.
export function HyperPuckV2({ onExit, onSettings, onFeedback }: HyperPuckV2Props) {
  return (
    <View style={{ gap: 12 }}>
      <GameTabs title="Hyper Puck V2" onArena={onExit} onLeaderboard={() => {}} onFeedback={onFeedback}
        onChallenges={() => {}} onSettings={onSettings} onHowToPlay={() => {}} />
      <Text style={{ color: "#ffe2a8", textAlign: "center", padding: 24 }}>Play Hyper Puck V2 in your web browser.</Text>
    </View>
  );
}
