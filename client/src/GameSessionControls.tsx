import { useEffect, useRef, useState } from "react";
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { PanelBackdrop, PanelHeader } from "./PanelHeader";

export const RESUME_ROW_HEIGHT = 58;
export const RESUME_ROW_GAP = 6;

type OpponentStatus = "ready" | "paused";

export type PausedGame = {
  id: string;
  title: string;
  image: ImageSourcePropType;
  summary: string;
  onlineRoom?: string;
  opponentStatus?: OpponentStatus;
};

const opponentStatusLabels = { ready: "Opponent ready", paused: "Opponent paused" };

function OpponentStatusPill({ id, status }: { id: string; status: OpponentStatus }) {
  const previousStatus = useRef(status);
  const [showShimmer, setShowShimmer] = useState(false);
  const ready = status === "ready";

  useEffect(() => {
    setShowShimmer(Platform.OS === "web" && status === "ready" && previousStatus.current === "paused");
    previousStatus.current = status;
  }, [status]);

  return (
    <View nativeID={`arena-opponent-status-${id}`} style={[styles.statusPill, ready && styles.statusPillReady]}>
      <Text aria-hidden style={[styles.statusIcon, ready && styles.statusIconReady]}>{ready ? "✓" : "‖"}</Text>
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.statusLabel, ready && styles.statusLabelReady]}>
        {opponentStatusLabels[status]}
      </Text>
      {ready && showShimmer ? (
        <View nativeID={`arena-opponent-status-shimmer-${id}`} aria-hidden style={StyleSheet.absoluteFill} />
      ) : null}
    </View>
  );
}

function SoloPauseSummary({ id, summary }: { id: string; summary: string }) {
  const [score, progress] = summary.split(" · ", 2);
  return (
    <View style={styles.soloSummary}>
      <View style={styles.statusPill}>
        <Text nativeID={`arena-solo-paused-${id}`} style={styles.statusLabel}>Paused</Text>
      </View>
      {score ? (
        <Text style={[styles.summary, styles.soloScoreLine]} numberOfLines={1}>
          <Text nativeID={`arena-solo-score-${id}`} style={styles.soloScore}>{score}</Text>
          {progress ? ` · ${progress}` : null}
        </Text>
      ) : null}
    </View>
  );
}

export function ResumeGames({ games, onResume, height, cardWidth }: {
  games: PausedGame[]; onResume: (id: string) => void; height: number;
  /** Lays the paused games out in one horizontally scrolling row of cards this wide. */
  cardWidth?: number;
}) {
  return (
    <ScrollView
      nativeID="arena-resume-stack"
      accessibilityLabel="Paused games"
      keyboardShouldPersistTaps="handled"
      horizontal={!!cardWidth}
      showsHorizontalScrollIndicator={false}
      style={{ height, flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={[styles.stack, !!cardWidth && styles.row]}
    >
      {games.map(game => (
        <Pressable
          key={game.id}
          accessibilityRole="button"
          accessibilityLabel={`Resume ${game.title}`}
          accessibilityHint={game.onlineRoom
            ? (game.opponentStatus ? opponentStatusLabels[game.opponentStatus] : game.summary || undefined)
            : (game.summary ? `Paused. ${game.summary}` : "Paused")}
          onPress={() => onResume(game.id)}
          style={({ pressed }) => [styles.resume, !!cardWidth && { width: cardWidth }, pressed && styles.pressed]}
        >
          <Image source={game.image} accessible={false} style={styles.thumbnail} />
          <View style={styles.resumeText}>
            <Text style={[styles.resumeLabel, !game.onlineRoom && styles.soloTitle]} numberOfLines={2}>Resume {game.title}</Text>
            {game.opponentStatus ? (
              <OpponentStatusPill key={game.onlineRoom} id={game.id} status={game.opponentStatus} />
            ) : !game.onlineRoom ? (
              <SoloPauseSummary id={game.id} summary={game.summary} />
            ) : game.summary ? (
              <Text accessibilityLiveRegion={game.onlineRoom ? "polite" : undefined} style={styles.summary} numberOfLines={1}>
                {game.summary}
              </Text>
            ) : null}
          </View>
          {game.onlineRoom ? (
            <Text accessible={false} style={styles.play}>▶</Text>
          ) : (
            <View nativeID={`arena-solo-action-${game.id}`} aria-hidden style={styles.soloAction}>
              <Text style={styles.soloActionIcon}>▶</Text>
            </View>
          )}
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
              : canPause ? "Pause to pick up here later. Quit to end this run." : "Quit to end this run."}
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
  row: { flexDirection: "row" },
  resume: {
    flexDirection: "row", alignItems: "center", gap: 6, height: RESUME_ROW_HEIGHT, padding: 5,
    borderRadius: 9, borderWidth: 1, borderColor: "#ffe0a0", backgroundColor: "#f6cf82",
  },
  thumbnail: { width: 27, height: 31, borderRadius: 4 },
  resumeText: { flex: 1, minWidth: 0 },
  resumeLabel: { color: "#292014", fontSize: 13, lineHeight: 15, fontWeight: "800" },
  summary: { color: "#4e361f", fontSize: 11, lineHeight: 13 },
  soloTitle: { marginRight: 27 },
  soloSummary: { flexDirection: "row", alignItems: "center", gap: 4 },
  soloScoreLine: { flexShrink: 1, minWidth: 0 },
  soloScore: { color: "#292014", fontWeight: "800", fontVariant: ["tabular-nums"] },
  soloAction: {
    position: "absolute", top: 5, right: 5, width: 22, height: 22,
    alignItems: "center", justifyContent: "center",
    borderRadius: 7, backgroundColor: "#583a1b",
  },
  soloActionIcon: { color: "#fff1d7", fontSize: 11, lineHeight: 13, marginLeft: 1 },
  statusPill: {
    alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%",
    height: 15, paddingHorizontal: 5, overflow: "hidden", borderRadius: 8, backgroundColor: "#fbe6b6",
  },
  statusPillReady: { backgroundColor: "#245c3d" },
  statusLabel: { flexShrink: 1, color: "#583a1b", fontSize: 11, lineHeight: 13, fontWeight: "800" },
  statusLabelReady: { color: "#f5ffe8" },
  statusIcon: { color: "#583a1b", fontSize: 10, lineHeight: 13, fontWeight: "800" },
  statusIconReady: { color: "#d9ffb1" },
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
