import React, { useState } from "react";
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Modal,
  ScrollView,
} from "react-native";
import { PanelHeader, PanelBackdrop } from "../PanelHeader";
import { useOnlineSession } from "../hyperpuck/onlineStore";
import { pending, useQueues } from "./duel";

export function QueueBadge({ title }: { title: (game: string) => string }) {
  const [open, setOpen] = useState(false);
  const all = useQueues(),
    waiting = all.filter(pending);
  const ready = waiting.filter((q) => q.phase !== "waiting" && !q.error);
  const hp = useOnlineSession();
  const playing =
    all.some((q) => !pending(q) && q.phase !== "end") ||
    !["idle", "over"].includes(hp.phase);
  const [hidden, hide] = useState("");
  const signature = ready.map((q) => q.game + q.phase).join();
  // A new invitation must expand even if the last one was dismissed.
  const [lastSignature, setLastSignature] = useState(signature);
  if (signature !== lastSignature) {
    setLastSignature(signature);
    hide("");
  }
  if (!waiting.length) return null;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Queues, ${waiting.length - ready.length} waiting, ${ready.length} ready`}
        onPress={() => setOpen(true)}
        style={s.bar}
      >
        <Text style={s.barText}>Queues</Text>
        <Text style={[s.count, { color: "#ff787f" }]}>
          {waiting.length - ready.length}
        </Text>
        <Text style={s.copy}>waiting</Text>
        <Text style={[s.count, { color: "#6cf5ae" }]}>{ready.length}</Text>
        <Text style={s.copy}>ready</Text>
      </Pressable>
      {!!ready.length && (
        <View style={s.stack}>
          {hidden === signature ? (
            <Pressable
              accessibilityRole="button"
              style={s.toggle}
              onPress={() => hide("")}
            >
              <Text style={s.barText}>Show invitations ▾</Text>
            </Pressable>
          ) : (
            <>
              <ScrollView style={{ maxHeight: 200 }}>
                {ready.map((q) => (
                  <View key={q.game} style={s.invite}>
                    <Text style={[s.barText, { flex: 1 }]}>
                      {title(q.game)}
                    </Text>
                    {q.phase === "accepted" ? (
                      <Text style={s.copy}>Confirming…</Text>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={"Join " + title(q.game)}
                        style={s.btn}
                        onPress={q.accept}
                      >
                        <Text style={s.label}>
                          {playing ? "Switch & join" : "Join"}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                ))}
              </ScrollView>
              <Pressable
                accessibilityRole="button"
                style={s.toggle}
                onPress={() => hide(signature)}
              >
                <Text style={s.barText}>Hide invitations ▴</Text>
              </Pressable>
            </>
          )}
        </View>
      )}
      <Modal transparent visible={open} onRequestClose={() => setOpen(false)}>
        <View style={s.shade}>
          <PanelBackdrop onClose={() => setOpen(false)} />
          <View style={s.box}>
            <PanelHeader label="Close queues" onClose={() => setOpen(false)}>
              <Text style={s.title}>Game queues</Text>
            </PanelHeader>
            <Text style={s.copy}>
              {playing
                ? "Joining another match will leave your current game once the other player confirms."
                : "Choose a game. Both players must join. If a spot fills, you stay in line."}
            </Text>
            <ScrollView>
              {waiting.map((q) => (
                <View key={q.game} style={s.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={s.title}>{title(q.game)}</Text>
                    <Text style={s.copy}>
                      {q.error ||
                        (q.phase === "ready"
                          ? "Opponent available"
                          : q.phase === "accepted"
                            ? "Waiting for confirmation"
                            : "Searching…")}
                    </Text>
                  </View>
                  {q.phase === "ready" && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={"Join " + title(q.game)}
                      style={s.btn}
                      onPress={() => {
                        q.accept();
                        setOpen(false);
                      }}
                    >
                      <Text style={s.label}>Join</Text>
                    </Pressable>
                  )}
                  <Pressable
                    accessibilityLabel={"Cancel " + title(q.game)}
                    accessibilityRole="button"
                    style={{ padding: 13 }}
                    onPress={() => {
                      if (waiting.length === 1) setOpen(false);
                      q.cancel();
                    }}
                  >
                    <Text style={s.copy}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
const s = StyleSheet.create({
  bar: {
    backgroundColor: "#09182e",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 23,
    paddingHorizontal: 13,
    height: 38,
    borderWidth: 1,
    borderColor: "#65799b",
  },
  count: { fontSize: 18, fontWeight: "900", fontVariant: ["tabular-nums"] },
  barText: { color: "white", fontSize: 14, fontWeight: "800" },
  stack: {
    position: "absolute",
    top: 40,
    width: 304,
    maxWidth: "97%",
    backgroundColor: "#0b1c33",
    borderRadius: 14,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "#5ce3b2",
  },
  invite: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderColor: "#27435b",
  },
  toggle: { alignSelf: "center", padding: 9 },
  btn: {
    backgroundColor: "#96ffcc",
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: 20,
  },
  label: { fontWeight: "900", fontSize: 13, color: "#0a2234" },
  title: { color: "#fff", fontWeight: "800", fontSize: 17 },
  copy: { color: "#c4d3e3", fontSize: 14, lineHeight: 20 },
  shade: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#010918bf",
    padding: 14,
  },
  box: {
    padding: 18,
    borderRadius: 20,
    width: "100%",
    maxWidth: 460,
    maxHeight: "85%",
    gap: 10,
    backgroundColor: "#102236",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderColor: "#405368",
    paddingVertical: 12,
  },
});
