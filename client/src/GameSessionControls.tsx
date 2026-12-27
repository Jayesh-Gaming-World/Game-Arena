import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { PanelBackdrop, PanelHeader } from "./PanelHeader";

export const RESUME_ROW_HEIGHT = 58;
export const RESUME_ROW_GAP = 6;

export type PausedGame = {
  id: string;
  title: string;
  image: ImageSourcePropType;
  summary: string;
  onlineRoom?: string;
};

export function ResumeGames({ games, onResume, height }: {
  games: PausedGame[]; onResume: (id: string) => void; height: number;
}) {
  return (
    <ScrollView
      nativeID="arena-resume-stack"
      accessibilityLabel="Paused games"
      keyboardShouldPersistTaps="handled"
      style={{ height, flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={styles.stack}
    >
      {games.map(game => (
        <Pressable
          key={game.id}
          accessibilityRole="button"
          accessibilityLabel={`Resume ${game.title}`}
          accessibilityHint={game.summary || undefined}
          onPress={() => onResume(game.id)}
          style={({ pressed }) => [styles.resume, pressed && styles.pressed]}
        >
          <Image source={game.image} accessible={false} style={styles.thumbnail} />
          <View style={styles.resumeText}>
            <Text style={styles.resumeLabel} numberOfLines={2}>Resume {game.title}</Text>
            {game.summary ? (
              <Text accessibilityLiveRegion={game.onlineRoom ? "polite" : undefined} style={styles.summary} numberOfLines={1}>
                {game.summary}
              </Text>
            ) : null}
          </View>
          <Text accessible={false} style={styles.play}>▶</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export function LeaveGameDialog({ title, canPause, online, busy, error, onStay, onPause, onQuit }: {
  title: string; canPause: boolean; online?: boolean; busy?: boolean; error?: string; onStay: () => void; onPause: () => void; onQuit: () => void;
}) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onStay}>
      <View style={styles.backdrop}>
        <PanelBackdrop onClose={onStay} />
        <View nativeID="leave-game-dialog" accessibilityViewIsModal style={styles.dialog}>
          <PanelHeader label="Close leave game dialog" onClose={onStay}>
            <Text accessibilityRole="header" style={styles.title}>Leave {title}?</Text>
          </PanelHeader>
          <Text style={styles.copy}>
            {online
              ? canPause ? "Pause freezes the match for both players. Quitting gives your opponent the win." : "Quitting gives your opponent the win."
              : "Pause to pick up here later. Quit to end this run."}
          </Text>
          {error ? <Text accessibilityRole="alert" style={styles.quitText}>{error}</Text> : null}
          <View style={styles.actions}>
            {canPause ? (
              <Pressable accessibilityRole="button" disabled={busy} style={[styles.action, styles.gold, busy && styles.pressed]} onPress={onPause}>
                <Text style={styles.resumeLabel}>Pause game</Text>
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" disabled={busy} style={[styles.action, styles.quit, busy && styles.pressed]} onPress={onQuit}>
              <Text style={styles.quitText}>{online ? "Quit match" : "Quit game"}</Text>
            </Pressable>
          </View>
          <Pressable accessibilityRole="button" disabled={busy} style={[styles.action, styles.stay, busy && styles.pressed]} onPress={onStay}>
            <Text style={styles.copy}>Keep playing</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  stack: { gap: RESUME_ROW_GAP },
  resume: {
    flexDirection: "row", alignItems: "center", gap: 6, height: RESUME_ROW_HEIGHT, padding: 5,
    borderRadius: 9, borderWidth: 1, borderColor: "#ffe0a0", backgroundColor: "#f6cf82",
  },
  thumbnail: { width: 27, height: 31, borderRadius: 4 },
  resumeText: { flex: 1, minWidth: 0 },
  resumeLabel: { color: "#292014", fontSize: 13, lineHeight: 15, fontWeight: "800" },
  summary: { color: "#4e361f", fontSize: 11, lineHeight: 13 },
  play: { color: "#292014", fontSize: 12, marginRight: 2 },
  pressed: { opacity: 0.76 },
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", padding: 12, backgroundColor: "rgba(7, 11, 18, 0.72)" },
  dialog: { width: "100%", maxWidth: 392, borderRadius: 15, borderWidth: 1, borderColor: "#c79854", backgroundColor: "#24211c", padding: 14, gap: 10 },
  title: { fontSize: 22, color: "#fff1d7", fontWeight: "800", flexShrink: 1 },
  copy: { fontSize: 14, lineHeight: 20, color: "#f0dfc4" },
  actions: { flexDirection: "row", gap: 8 },
  action: { minHeight: 44, flexGrow: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 8, borderWidth: 1, borderRadius: 8 },
  gold: { borderColor: "#f4d495", backgroundColor: "#f6cf82" },
  quit: { borderColor: "#b9756b", backgroundColor: "#482829" },
  quitText: { fontSize: 13, color: "#ffe1da", fontWeight: "800" },
  stay: { borderColor: "#786545", backgroundColor: "#302b21" },
});
