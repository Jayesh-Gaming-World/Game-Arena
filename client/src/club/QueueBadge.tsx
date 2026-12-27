import React, { useState } from "react";
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Modal,
  ScrollView,
  useWindowDimensions,
} from "react-native";
import { PanelHeader, PanelBackdrop } from "../PanelHeader";
import { useOnlineSession } from "../hyperpuck/onlineStore";
import { pending, useQueues } from "./duel";
import { useBelowHeader } from "./belowHeader";

type Props = {
  title: (game: string) => string;
  open: boolean;
  setOpen: (open: boolean) => void;
  includesGame?: (game: string) => boolean;
};

export function QueueBadge({ title, open, setOpen, includesGame = () => true }: Props) {
  const { height } = useWindowDimensions();
  const short = height < 440;
  const all = useQueues().filter(q => includesGame(q.game)),
    waiting = all.filter(pending);
  const ready = waiting.filter((q) => q.phase !== "waiting" && !q.error);
  const hp = useOnlineSession();
  const room =
    all.find((q) => !pending(q) && q.phase !== "end")?.room ||
    (includesGame("hyper_puck") && !["idle", "over"].includes(hp.phase) ? hp.matchId || "hyper" : "");
  const playing = !!room;
  const invitations = ready.map((q) => q.game);
  const [previous, remember] = useState({ room, invitations });
  const [hidden, hide] = useState(false);
  // Keep other queues available in the badge without covering the opening
  // shot. A fresh invitation (including a returning opponent) expands it.
  if (
    room !== previous.room ||
    invitations.join() !== previous.invitations.join()
  ) {
    remember({ room, invitations });
    if (invitations.some((game) => !previous.invitations.includes(game)))
      hide(false);
    else if (room !== previous.room) hide(playing);
  }
  const inviting = !!ready.length && !hidden && !open && !playing;
  // Keep the game header's title and buttons clear of the invitation.
  const [stack, top] = useBelowHeader(inviting);
  if (!waiting.length) return null;
  // During a duel, stack fresh arrivals inside the existing header. Tapping
  // it opens the full list without moving the field under a player's finger.
  const inline = playing && !hidden && ready.length > 0;
  const names = ready.slice(0, 2).map((q) => title(q.game));
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          `Queues, ${waiting.length - ready.length} waiting, ${ready.length} ready` +
          (inline ? ", " + names.join(", ") : "")
        }
        onPress={() => setOpen(true)}
        style={[s.bar, ready.length > 0 && s.available]}
      >
        {!inline && <Text style={s.barText}>Queues</Text>}
        <Text style={[s.count, { color: "#ff787f" }]}>
          {waiting.length - ready.length}
        </Text>
        {!inline && <Text style={s.copy}>waiting</Text>}
        <Text style={[s.count, { color: "#6cf5ae" }]}>{ready.length}</Text>
        {inline ? (
          <View style={s.names}>
            {names.map((name) => (
              <Text key={name} numberOfLines={1} style={s.arrival}>
                {name}
              </Text>
            ))}
          </View>
        ) : (
          <Text style={s.copy}>ready</Text>
        )}
        {!!ready.length && <Text style={s.hint}>▾</Text>}
      </Pressable>
      {inviting && (
        <View ref={stack} style={[s.stack, { top }]}>
          <ScrollView
            style={{ maxHeight: Math.min(200, Math.max(58, height * 0.32)) }}
          >
            {ready.map((q) => (
              <View key={q.game} style={s.invite}>
                <Text numberOfLines={2} style={[s.barText, { flex: 1 }]}>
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
                    <Text style={s.label}>Join</Text>
                  </Pressable>
                )}
              </View>
            ))}
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            style={s.toggle}
            onPress={() => hide(true)}
          >
            <Text style={s.barText}>Hide invitations ▴</Text>
          </Pressable>
        </View>
      )}
      <Modal transparent visible={open} onRequestClose={() => setOpen(false)}>
        <View style={s.shade}>
          <PanelBackdrop onClose={() => setOpen(false)} />
          <View style={[s.box, short && s.shortBox]}>
            <PanelHeader label="Close queues" onClose={() => setOpen(false)}>
              <Text style={s.title}>Game queues</Text>
            </PanelHeader>
            <ScrollView style={{ flexShrink: 1 }}>
              <Text style={s.copy}>
                {playing
                  ? "Joining another match will leave your current game once the other player confirms."
                  : "Choose a game. Both players must join. If a spot fills, you stay in line."}
              </Text>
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
                  {q.phase === "ready" && !q.error && (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={"Join " + title(q.game)}
                      style={s.btn}
                      onPress={() => {
                        q.accept();
                        setOpen(false);
                      }}
                    >
                      <Text style={s.label}>
                        {playing ? "Switch & join" : "Join"}
                      </Text>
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
  names: { maxWidth: 145 },
  arrival: {
    color: "#adffd6",
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "800",
  },
  hint: { color: "#6cf5ae", fontSize: 14, fontWeight: "900" },
  available: { borderColor: "#6cf5ae", backgroundColor: "#0a2b31" },
  count: { fontSize: 18, fontWeight: "900", fontVariant: ["tabular-nums"] },
  barText: { color: "white", fontSize: 14, fontWeight: "800" },
  stack: {
    position: "absolute",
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
  toggle: { alignItems: "center", justifyContent: "center", minHeight: 40 },
  btn: {
    backgroundColor: "#96ffcc",
    paddingHorizontal: 13,
    paddingVertical: 10,
    minHeight: 40,
    justifyContent: "center",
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
  shortBox: { padding: 10, gap: 5, maxHeight: "100%" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: 1,
    borderColor: "#405368",
    paddingVertical: 12,
  },
});
