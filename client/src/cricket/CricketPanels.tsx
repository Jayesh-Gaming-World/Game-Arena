import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ArenaCoin } from "../ArenaCoin";
import { CURRENCY_CODE, CURRENCY_NAME, type DailyChallenge } from "../wallet";
import type { CricketLeaderboardEntry } from "./cricketApi";

// Leaderboard and Challenges panels for Cricket Smash, styled like Fast Hoops's.

function Pill({ text, go, label }: { text: string; go: () => void; label?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label ?? text} onPress={go}
      style={({ pressed }) => [p.pill, pressed && { opacity: 0.6 }]}>
      <Text style={p.pillLabel}>{text}</Text>
    </Pressable>
  );
}

export function CricketActions({ onLeaderboard, onChallenges }: { onLeaderboard: () => void; onChallenges: () => void }) {
  return (
    <View style={p.actions}>
      <Pill text="Leaderboard" go={onLeaderboard} />
      <Pill text="Challenges" label="Challenges" go={onChallenges} />
    </View>
  );
}

export function CricketLeaderboard({ entries, loading, error, onBack }: {
  entries: CricketLeaderboardEntry[]; loading: boolean; error: boolean; onBack: () => void;
}) {
  const empty = !loading && !error && entries.length === 0;
  return (
    <View style={p.board}>
      <PanelHeader label="Close leaderboard" onClose={onBack}>
        <Text style={p.cardTitle}>Cricket Smash Leaderboard</Text>
      </PanelHeader>
      <ScrollView contentContainerStyle={p.boardBody}>
        {loading ? <Text style={p.copy}>Loading leaderboard…</Text> : null}
        {!loading && error ? <Text style={p.copy}>Leaderboard unavailable.</Text> : null}
        {empty ? <Text style={p.copy}>No scores yet. Be the first.</Text> : null}
        {!loading && !error
          ? entries.map((entry) => (
              <Text key={`${entry.rank}-${entry.player_name}-${entry.created_at}`} style={p.boardRow}>
                {entry.rank}. {entry.player_name} — {entry.score} ({entry.platform})
                {entry.overs ? `  ·  ${entry.overs} ov` : ""}
                {entry.result ? `  ·  ${entry.result === "won" ? "Won" : entry.result === "tied" ? "Tied" : "Lost"}` : ""}
              </Text>
            ))
          : null}
        <Text style={p.hint}>Scores come from the FastAPI leaderboard. Your score is your batting runs, plus 2 per six, plus 10 for a win (5 for a tie). Hardcore matches count double.</Text>
        <View style={{ alignSelf: "flex-start" }}>
          <Pill text="Back" go={onBack} />
        </View>
      </ScrollView>
    </View>
  );
}

function resetLabel(challenge: DailyChallenge): string {
  const reset = new Date(challenge.resets_at);
  if (Number.isNaN(reset.getTime())) {
    return "Resets daily at midnight Pacific time.";
  }
  const time = reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Resets daily at midnight Pacific time (next reset ${time} your time). New challenges are picked each day.`;
}

export function CricketChallenges({ open, challenges, loading, error, onClose }: {
  open: boolean; challenges: DailyChallenge[]; loading: boolean; error: boolean; onClose: () => void;
}) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={p.modalBackdrop}>
        <PanelBackdrop onClose={onClose} />
        <View style={[p.card, p.feedbackCard]}>
          <PanelHeader label="Close challenges" onClose={onClose}>
            <Text style={p.cardTitle}>Today&apos;s Cricket Smash Challenges</Text>
          </PanelHeader>
          <ScrollView contentContainerStyle={p.modalBody}>
            <View style={p.copyRow}>
              <ArenaCoin size={18} />
              <Text style={[p.copy, { flex: 1 }]}>
                Complete today&apos;s Cricket Smash challenges to earn {CURRENCY_NAME} ({CURRENCY_CODE}). Progress counts across your Cricket Smash matches today.
              </Text>
            </View>
            {loading && challenges.length === 0 ? <Text style={p.copy}>Loading challenges…</Text> : null}
            {error && challenges.length === 0 ? <Text style={p.copy}>Challenges unavailable.</Text> : null}
            {challenges.length > 0 ? (
              <>
                {challenges.map((challenge) => (
                  <View key={challenge.id} style={p.item}>
                    <Text style={p.itemMeta}>Today&apos;s challenge</Text>
                    <View style={p.copyRow}>
                      <Text style={p.itemMeta}>
                        {challenge.name} ·{" "}
                        {challenge.claimed ? "Completed" : `${challenge.progress} / ${challenge.target}`} ·{" "}
                        {challenge.claimed ? "Earned" : "Reward"} +{challenge.reward_ac}
                      </Text>
                      <ArenaCoin size={16} />
                      <Text style={p.itemMeta}>{CURRENCY_CODE}</Text>
                    </View>
                    <Text style={p.copy}>{challenge.description}</Text>
                    <View style={p.track}>
                      <View
                        style={[
                          p.fill,
                          {
                            width: `${Math.min(100, Math.round((challenge.progress / Math.max(1, challenge.target)) * 100))}%`,
                          },
                        ]}
                      />
                    </View>
                  </View>
                ))}
                <Text style={p.copy}>{resetLabel(challenges[0])}</Text>
              </>
            ) : !loading && !error ? (
              <Text style={p.copy}>Today&apos;s challenges load when you are signed in or playing as a guest.</Text>
            ) : null}
            <View style={{ alignSelf: "flex-start" }}>
              <Pill text="Close" go={onClose} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

export function CricketNotice({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View nativeID="badge-notice" pointerEvents="none" style={p.noticeDock}>
      <View style={p.noticeRow}>
        <Text style={p.notice}>{text}</Text>
        <ArenaCoin size={16} />
      </View>
    </View>
  );
}

const p = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" },
  pill: { backgroundColor: "rgba(34, 44, 71, 0.95)", borderColor: "rgba(255, 207, 107, 0.35)", borderWidth: 1, borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 },
  pillLabel: { color: "#f6efe6", fontWeight: "700" },
  boardBody: { gap: 8 },
  board: { width: "100%", maxWidth: 560, maxHeight: "90%", backgroundColor: "#151c30", borderColor: "#384a75", borderWidth: 1, borderRadius: 16, padding: 18, gap: 8 },
  boardRow: { color: "#f6efe6" },
  card: { backgroundColor: "#151c30", borderColor: "#384a75", borderWidth: 1, borderRadius: 16, padding: 18, gap: 10 },
  cardTitle: { color: "#f6efe6", fontSize: 22, fontWeight: "700" },
  copy: { color: "#d9c9b8", lineHeight: 20 },
  hint: { color: "#cbb8a4", marginTop: 8 },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(20, 10, 6, 0.72)", justifyContent: "center", alignItems: "center", padding: 20 },
  feedbackCard: { width: "100%", maxWidth: 440, maxHeight: "90%" },
  modalBody: { gap: 10 },
  copyRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  item: { gap: 4, paddingVertical: 6, borderTopColor: "#384a75", borderTopWidth: 1 },
  itemMeta: { color: "#e8772e", fontWeight: "700" },
  track: { height: 10, borderRadius: 5, backgroundColor: "rgba(255,255,255,0.18)", overflow: "hidden", marginVertical: 6 },
  fill: { height: 10, borderRadius: 5, backgroundColor: "#f5b942" },
  noticeDock: { position: "absolute", top: 56, left: 0, right: 0, zIndex: 30, alignItems: "center" },
  noticeRow: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: "rgba(27, 18, 12, 0.88)", borderRadius: 10, paddingVertical: 6, paddingHorizontal: 10 },
  notice: { color: "#f6efe6" },
});
