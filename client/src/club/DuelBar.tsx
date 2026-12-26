import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { RULES, type OriginalGame } from "./arenaDuel";
import type { Queue } from "./duel";

type Props = {
  q: Queue;
  confirming: boolean;
  onConfirm: (open: boolean) => void;
  exit: () => void;
};
export function DuelBar({ q, confirming, onConfirm, exit }: Props) {
  const ended = q.phase === "end",
    counting = q.phase === "countdown";
  const score = "You " + q.score + "   –   " + q.rival + " Rival";
  const remaining = Math.max(0, Math.ceil(q.seconds));
  const clock =
    Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0");
  const result = q.cancelled
    ? "Match timed out"
    : q.left
      ? "Disconnected"
      : q.gone
        ? "Opponent left"
        : q.score === q.rival
          ? "Draw"
          : q.score > q.rival
            ? "Victory"
            : "Defeat";
  const status =
    q.error ||
    (ended
      ? "Final"
      : counting
        ? q.waitingForLoad
          ? "Waiting for both players…"
          : "Starting in " + remaining
        : q.finished
          ? "Waiting for rival"
          : q.rivalFinished
            ? "Rival finished"
            : clock);
  return (
    <>
      <View nativeID="duel-score" style={s.row}>
        <Text style={s.versus} numberOfLines={1}>
          {counting ? "1v1" : score}
        </Text>
        <Text numberOfLines={1} style={s.status}>
          {status}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Leave match"
          onPress={() => onConfirm(true)}
          style={s.leave}
        >
          <Text style={s.link}>Leave</Text>
        </Pressable>
      </View>
      {(ended || confirming || counting) && (
        <Modal
          transparent
          visible
          onRequestClose={() => {
            if (ended) exit();
            else onConfirm(!confirming);
          }}
        >
          <View style={s.shade}>
            <ScrollView style={s.modal} contentContainerStyle={s.content}>
              <Text style={s.kicker}>ONLINE · UNRANKED</Text>
              <Text style={s.title}>
                {ended ? result : confirming ? "Leave this match?" : status}
              </Text>
              <Text style={s.detail}>
                {ended
                  ? q.cancelled
                    ? "Both screens must load within a minute."
                    : score
                  : confirming
                    ? "Leaving gives your rival the win."
                    : RULES[q.game as OriginalGame]}
              </Text>
              {!ended && confirming && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onConfirm(false)}
                  style={s.primary}
                >
                  <Text style={s.dark}>Keep playing</Text>
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                onPress={ended || confirming ? exit : () => onConfirm(true)}
                style={s.secondary}
              >
                <Text style={s.versus}>
                  {ended
                    ? "Back to lobby"
                    : confirming
                      ? "Leave match"
                      : "Cancel"}
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
}
const s = StyleSheet.create({
  row: {
    height: 40,
    zIndex: 1100,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    maxWidth: "100%",
    flexShrink: 1,
    minWidth: 0,
    borderRadius: 18,
    paddingLeft: 13,
    gap: 12,
    backgroundColor: "#0b2038",
    borderWidth: 1,
    borderColor: "#325878",
  },
  versus: { flexShrink: 1, color: "#eeffff", fontSize: 14, fontWeight: "800" },
  status: {
    flexShrink: 2,
    color: "#72f6c9",
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  link: { color: "#ffdcac", fontSize: 13, fontWeight: "800" },
  leave: { padding: 10 },
  shade: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 18,
    backgroundColor: "#02081abf",
  },
  modal: {
    width: "100%",
    maxWidth: 350,
    borderRadius: 22,
    maxHeight: "100%",
    flexGrow: 0,
    backgroundColor: "#10223a",
    borderColor: "#365470",
    borderWidth: 1,
  },
  content: { padding: 18, gap: 12 },
  kicker: {
    color: "#83edd8",
    fontWeight: "800",
    fontSize: 12,
    letterSpacing: 1.5,
    textAlign: "center",
  },
  title: {
    textAlign: "center",
    fontSize: 24,
    color: "#fff1ce",
    fontWeight: "900",
  },
  detail: { textAlign: "center", fontSize: 16, color: "#e9f4ff" },
  primary: {
    padding: 13,
    backgroundColor: "#8cffd3",
    borderRadius: 18,
    alignItems: "center",
  },
  dark: { color: "#0b2038", fontSize: 15, fontWeight: "800" },
  secondary: {
    padding: 13,
    borderWidth: 1,
    borderColor: "#597188",
    borderRadius: 18,
    alignItems: "center",
  },
});
