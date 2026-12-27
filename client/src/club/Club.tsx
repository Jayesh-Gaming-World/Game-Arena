import React, { useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  Platform,
  type GestureResponderEvent,
} from "react-native";
import { GameFrame, MaximizeButton, gameStageFrame } from "../GameFrame";
import { BoostBar } from "../boosts/BoostBar";
import { useBoosts } from "../boosts/useBoosts";
import { GameTabs } from "../GameTabs";
import { PanelBackdrop, PanelHeader } from "../PanelHeader";
import { apiRequest, clientPlatform } from "../api";
import { newShotEventId, type WalletState } from "../wallet";
import { hyperPuckSounds } from "../hyperpuck/sound";

import { useClubPerformance } from "./useClubPerformance";
import { useGameSession, useGameSessionOwnsOnline, useGameSessionVisible } from "../gameSessionContext";
import { Field } from "./Field";
import { clubLayout } from "./layout";
import { Match, dt, type Kind } from "./match";
import { poolMessage } from "./turnMessage";
import { rivalClock } from "./rivalClock";
import { useQueues, join, leave, pending } from "./duel";

const info = {
  pool: {
    accent: "#66f2c2",
    place: "The Emerald Room",
    tag: "Call the angles. Own the table.",
    options: ["Classic", "Sharp CPU"],
    action: "Shoot",
    hint: "Tap to aim. Set power, then shoot.",
    rules:
      "Alternate shots with the CPU. Clear solids (1–7), then hit the black 8 first and sink it to win. Stripes belong to the CPU. Either player can sink your balls. A scratch resets the cue. Side spin changes cushion rebounds. Score 100 per solid and 400 for a clean finish.",
    online:
      "Play on one shared table. Clear your group, then sink the 8. Legal pots keep your turn. Miss, scratch, hit the wrong group first or run out of time and your opponent shoots. Each shot has a 40-second clock.",
  },
  spin: {
    accent: "#ff927b",
    place: "Midnight Stadium",
    tag: "Read the bounce. Rip the return.",
    options: ["First to 5", "First to 11"],
    action: "Serve",
    hint: "Slide to return. Smash when the paddle glows.",
    rules:
      "Drag the red paddle left and right. It returns automatically on contact. Aim off center to change direction. Tap Smash when the ball is close or swipe upward to accelerate the return. Earn 15 per return, 35 per smash and 100 per point.",
    online:
      "Face a live opponent across the net. First to 5 wins. Serve changes every two points. Slide to return, add spin to curve the ball, and smash when your paddle glows.",
  },
  arrow: {
    accent: "#ffcf72",
    place: "Summit Pass",
    tag: "Trust the wind. Find the gold.",
    options: ["6 arrows", "12 arrows"],
    action: "Release",
    hint: "Aim above the center and into the wind.",
    rules:
      "Tap or drag the sight. The arrow drops 12 units and drifts 7 per m/s of wind. Each ring spans 9 units. Lead moving targets by about half a second. Gold is worth up to 10 points.",
    online: "Six arrows with the same wind sequence.",
  },
  golf: {
    accent: "#bcf77b",
    place: "Coconut Coast",
    tag: "Bank the shot. Chase an ace.",
    options: ["3 holes", "18 holes"],
    action: "Putt",
    hint: "Tap to aim. Dots show your stopping distance.",
    rules:
      "Set power to stop in the cup. Fast shots skip over it. Sand slows the ball, blue tunnels carry it forward and moving rails change the angle. Finish in seven strokes. Par earns 120, with 30 more for each stroke saved, up to 200.",
    online: "Three holes. Score more by finishing under par.",
  },
};
type Props = {
  kind: Kind;
  card: { title: string; slug: string; image: number; thumb: number };
  name: string;
  headers: Record<string, string>;
  apiBase: string;
  blocked: boolean;
  onExit: () => void;
  onSettings: () => void;
  onFeedback: () => void;
  refresh: () => void;
};
type Board = { player_name: string; score: number; rank: number };
type Panel =
  "How to play" | "Challenges" | "Leaderboard" | "Leave duel?" | "Pause";
function snapshot(m: Match) {
  return Object.assign(Object.create(Match.prototype) as Match, m, {
    balls: m.balls.map((b) => ({ ...b })),
  });
}
class ReplayTape {
  private frames: Match[] = [];
  clear() {
    this.frames = [];
  }
  record(m: Match) {
    this.frames.push(snapshot(m));
    if (this.frames.length > 180) this.frames.shift();
  }
  get available() {
    return this.frames.length > 0;
  }
  first() {
    return this.frames[0] ?? null;
  }
  next(m: Match) {
    return this.frames[this.frames.indexOf(m) + 1] ?? null;
  }
}
export function Club(p: Props) {
  const [audio] = useState(hyperPuckSounds);
  const visible = useGameSessionVisible();
  const ownsOnline = useGameSessionOwnsOnline();
  const { width, height } = useWindowDimensions();
  const game = p.card.slug.replace(/-/g, "_"),
    kind = p.kind;
  const shared = kind === "pool" || kind === "spin";
  const meta = info[kind],
    accent = meta.accent;
  const [choice, choose] = useState(0),
    [hard, setHard] = useState(false),
    [solo, setSolo] = useState<Match | null>(null);
  const queues = useQueues();
  const queue = ownsOnline ? queues.find((q) => q.game === game) : undefined,
    duel = queue && !pending(queue) ? queue : null,
    m = duel ? duel.round : solo;
  const [panel, setPanel] = useState<Panel | null>(null),
    [rows, setRows] = useState<string[]>([]),
    [notice, setNotice] = useState("");
  function show(next: Panel | null) {
    if (next === "Challenges" || next === "Leaderboard") setRows(["Loading…"]);
    setPanel(next);
  }
  const [, render] = useState(0),
    draw = () => render((i) => i + 1);
  const [tape] = useState(() => new ReplayTape()),
    [replay, setReplay] = useState<Match | null>(null);
  const boosts = useBoosts((p.kind === "pool" ? "pool_masters" : p.kind === "spin" ? "spin_clash" : p.kind === "arrow" ? "arrow_legends" : "mini_golf_paradise"));
  const started = useRef(0),
    saved = useRef<Match | null>(null);
  const simulation = useRef<{ match: Match; remainder: number } | null>(null);
  const [full, setFull] = useState(false);
  const { wide, compact, fieldWidth, tight } = clubLayout(
    width,
    height,
    full,
    queues.some(pending),
    kind,
  );

  const table = duel?.table,
    frame = table?.frame;
  const ended = duel ? duel.phase === "end" : m?.phase === "end",
    locked =
      p.blocked || !!panel || !!replay || !!boosts.pending || (!!duel && (duel.phase !== "live" || !!duel.pauseState));
  useGameSession(duel ? (ended ? "idle" : "online") : m && !ended ? "solo" : "idle", {
    summarize: () => `${m?.score ?? 0} points`,
    quit: () => leave(game),
  });
  useClubPerformance(
    !!m &&
      !locked &&
      !ended &&
      !frame?.paused &&
      !duel?.error &&
      m.phase === "flight",
  );
  const path = "/api/wallet/club/" + game;
  function start() {
    setReplay(null);
    tape.clear();
    setNotice("");
    show(null);
    boosts.newRun();
    setSolo(
      new Match(
        kind,
        kind !== "pool" && !!choice,
        kind === "pool" ? !!choice : hard,
      ),
    );
  }
  function reset() {
    setFull(false);
    if (duel) leave(game);
    setSolo(null);
    setReplay(null);
    show(null);
    setNotice("");
  }
  function act() {
    if (!m || locked || m.cpu) return;
    if (m.phase === "ready") {
      tape.clear();
      audio.unlock();
    }
    if (table) duel?.sendInput?.(true);
    else m.fire();
    draw();
  }
  function adjust(x: number, y: number) {
    if (!m || locked || m.cpu || (table && !table.canAim)) return;
    if (kind === "arrow") m.aim(m.ax + x * 3, m.ay + y * 3);
    else if (kind === "spin") m.aim(m.paddle + x * 14, 0);
    else if (m.phase === "ready") {
      m.adjustCue(x, y);
    }
    duel?.sendInput?.();
    draw();
  }
  useEffect(() => () => audio.close(), [audio]);
  useEffect(() => {
    if (!m || locked || m.phase === "end") return;
    let frame = 0;
    let then = performance.now();
    if (simulation.current?.match !== m) simulation.current = { match: m, remainder: 0 };
    const clock = simulation.current;
    const loop = (now: number) => {
      if (!table) clock.remainder += Math.min(0.08, Math.max(0, (now - then) / 1000));
      then = now;
      const active = table
        ? table.paint(now)
        : m.phase === "flight" ||
          m.cpu ||
          kind === "arrow" ||
          (kind === "golf" && m.hole > 0);
      while (!table && clock.remainder >= dt) {
        m.tick();
        clock.remainder -= dt;
      }
      if (m.sound) {
        if (m.sound === 3 && kind === "spin" && m.phase === "flight")
          audio.hit(11);
        else if (m.sound === 3) audio.goal(true);
        else audio.hit(m.sound === 1 ? 8 : 3);
        m.sound = 0;
      }
      if (m.phase === "flight" && !duel && now - started.current > 32) {
        started.current = now;
        tape.record(m);
      }
      if (active) draw();
      if (m.phase !== "end") frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [m, locked, kind, table, tape, duel, audio]);
  useEffect(() => {
    if (!replay || p.blocked || panel) return;
    const id = setTimeout(() => setReplay(tape.next(replay)), 48);
    return () => clearTimeout(id);
  }, [replay, tape, p.blocked, panel]);
  useEffect(() => {
    if (!m || !ended) {
      saved.current = null;
      return;
    }
    if (duel || saved.current === m) return;
    saved.current = m;
    const post = (body: object) => ({
      method: "POST",
      headers: { ...p.headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    void Promise.allSettled([
      apiRequest(
        p.apiBase,
        "/api/scores",
        post({
          game,
          player_name: p.name,
          platform: clientPlatform(),
          score: m.score,
        }),
      ),
      apiRequest<WalletState>(
        p.apiBase,
        path,
        post({ event_id: newShotEventId(), score: m.score }),
      ),
    ]).then(([a, b]) => {
      if (saved.current !== m) return;
      const ac =
        b.status === "fulfilled"
          ? b.value.newly_completed?.reduce((n, c) => n + c.reward_ac, 0)
          : 0;
      if (b.status === "fulfilled") p.refresh();
      setNotice(
        [
          a.status === "fulfilled" ? "Score saved" : "Score offline",
          b.status === "rejected"
            ? "Challenges offline"
            : ac
              ? "+" + ac + " AC"
              : "",
        ]
          .filter(Boolean)
          .join("  ·  "),
      );
    });
  }, [m, ended, duel, game, path, p]);
  useEffect(() => {
    if (!panel) return;
    let alive = true;
    const result =
      panel === "Leaderboard"
        ? apiRequest<Board[]>(p.apiBase, "/api/leaderboard?game=" + game).then(
            (list) =>
              list.map(
                (b) =>
                  "#" + b.rank + "    " + b.player_name + "    ·    " + b.score,
              ),
          )
        : panel === "Challenges"
          ? apiRequest<WalletState>(p.apiBase, path, {
              headers: p.headers,
            }).then((w) =>
              w.challenges?.map(
                (c) =>
                  c.name +
                  "    " +
                  c.progress +
                  "/" +
                  c.target +
                  "    ·    " +
                  (c.completed ? "✓ " : "") +
                  c.reward_ac +
                  " AC\n" +
                  c.description,
              ),
            )
          : null;
    result
      ?.then((list) => {
        if (alive)
          setRows(list?.length ? list : ["Be the first to finish a round."]);
      })
      .catch(() => {
        if (alive)
          setRows(["Unavailable. Check your connection and try again."]);
      });
    return () => {
      alive = false;
    };
  }, [panel]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const key = (e: KeyboardEvent) => {
      if (p.blocked) return;
      if (e.key === "Escape") {
        if (!full || panel)
          show(panel ? null : m ? (duel ? "Leave duel?" : "Pause") : null);
        return;
      }
      if (!m || locked || ended) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) act();
      }
      if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        adjust(
          Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft"),
          Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp"),
        );
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [m, locked, ended, p.blocked, full, panel, duel]);
  const finger = useRef(0);
  function aim(e: GestureResponderEvent, down = false) {
    if (!m || locked || (table && !table.canAim)) return;
    const { locationX, locationY } = e.nativeEvent;
    const y = (locationY * 360) / fieldWidth;
    if (down) finger.current = y;
    m.aim((locationX * 360) / fieldWidth, y);
    if (
      kind === "spin" &&
      finger.current - y > 42 &&
      (!table || table.canPlay)
    ) {
      if (table) duel?.sendInput?.(true);
      else m.fire();
      finger.current = y;
    } else duel?.sendInput?.();
    draw();
  }
  function button(
    label: string,
    f: () => void,
    selected = false,
    disabled = false,
  ) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        onPress={f}
        style={({ pressed }) => [
          s.btn,
          selected && { backgroundColor: accent, borderColor: accent },
          pressed && { opacity: 0.65 },
          disabled && { opacity: 0.47 },
        ]}
      >
        <Text style={[s.btnText, selected && { color: "#091d25" }]}>
          {label}
        </Text>
      </Pressable>
    );
  }
  const tabs = (
    <GameTabs
      title={p.card.title}
      onArena={() => {
        if (duel && ended) leave(game);
        p.onExit();
      }}
      onHowToPlay={() => show("How to play")}
      onSettings={p.onSettings}
      onFeedback={p.onFeedback}
      onChallenges={() => show("Challenges")}
      onLeaderboard={() => show("Leaderboard")}
    />
  );
  const setup = (
    <View style={[s.frame, wide && s.horizontal]}>
      <View
        style={{
          flex: wide ? 1 : undefined,
          height: wide
            ? undefined
            : Math.max(150, Math.min(height * 0.29, 266)),
        }}
      >
        <Image
          source={p.card.image}
          style={{ width: "100%", height: "100%", position: "absolute" }}
          resizeMode="cover"
        />
        <View style={[s.caption, { borderLeftColor: accent }]}>
          <Text style={[s.kicker, { color: accent }]}>
            {meta.place.toUpperCase()}
          </Text>
          <Text style={s.head}>{meta.tag}</Text>
        </View>
      </View>
      <View style={[s.body, wide && { flex: 1, padding: 26, gap: 18 }]}>
        <Text style={[s.kicker, { color: accent }]}>SOLO / MATCH SETUP</Text>
        <View style={s.row}>
          {meta.options.map((o, i) => button(o, () => choose(i), choice === i))}
        </View>
        {(kind === "arrow" || kind === "spin") && (
          <View style={s.row}>
            {["Relaxed", kind === "spin" ? "Pro CPU" : "High wind"].map(
              (o, i) => button(o, () => setHard(!!i), hard === !!i),
            )}
          </View>
        )}
        <Text style={s.copy}>{meta.hint}</Text>
        {button("Play solo", start, true)}
        <View style={s.divider} />
        <Text style={[s.kicker, { color: accent }]}>
          {shared ? "LIVE 1V1   /   HEAD TO HEAD" : "ONLINE / 1 V 1 · 2 MIN"}
        </Text>
        <Text style={s.copy}>
          {meta.online}
          {shared ? "" : " Highest score wins."} Unranked.
        </Text>
        {queue ? (
          <>
            <Text style={s.copy}>
              {queue.error ||
                (queue.phase === "ready"
                  ? "Opponent ready! Join from the top badge."
                  : queue.phase === "accepted"
                    ? "Waiting for confirmation…"
                    : "Finding an opponent…")}
            </Text>
            <View style={s.row}>
              {button("Browse Arena", p.onExit, true)}
              {button("Cancel queue", queue.cancel)}
            </View>
          </>
        ) : (
          button("Find opponent", () =>
            join(p.apiBase, game, p.headers, new Match(kind)),
          )
        )}
        {!!notice && <Text style={s.copy}>{notice}</Text>}
      </View>
    </View>
  );
  const action =
    kind === "spin" && m?.phase === "flight" ? "Smash" : meta.action;
  const finish =
    frame && frame.table.winner !== null
      ? frame.table.winner === frame.seat
        ? "Victory"
        : "Defeat"
      : duel
        ? duel.left
          ? "Disconnected"
          : duel.gone
            ? "Opponent left"
            : duel.rival === duel.score
              ? "Draw"
              : duel.rival < duel.score
                ? "Victory"
                : "Defeat"
        : kind === "spin" && m
          ? m.you > m.them
            ? "Victory"
            : "Defeat"
          : kind === "pool"
            ? m?.message
            : "Round complete";
  const rematch = table && duel ? duel.rematch : undefined;
  const rematchNote =
    rematch === "waiting"
      ? "Rematch requested — waiting for rival…"
      : rematch === "offered"
        ? "Rival wants a rematch"
        : rematch === "declined"
          ? "Rematch declined. Find a new match from Match setup."
          : rematch === "unavailable"
            ? "Rival left — rematch unavailable. Find a new match from Match setup."
            : "";
  function rematchButton(
    label: string,
    f: () => void,
    primary = false,
    disabled = false,
  ) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={f}
        style={({ pressed }) => [
          s.btn,
          rs.btn,
          primary && {
            backgroundColor: accent,
            borderColor: accent,
            shadowColor: accent,
          },
          primary && rs.glow,
          pressed && { opacity: 0.7, transform: [{ scale: 0.98 }] },
          disabled && rs.waiting,
        ]}
      >
        <Text
          style={[
            s.btnText,
            rs.text,
            primary && { color: "#091d25" },
            disabled && { color: accent },
          ]}
        >
          {primary && label === "Rematch" ? "↻  Rematch" : label}
        </Text>
      </Pressable>
    );
  }
  const mine = !!table?.mine;
  const group = frame?.seat === 1 ? "Stripes" : "Solids";
  const visit =
    frame &&
    m &&
    (kind === "pool"
      ? (mine ? "Your turn" : "Rival’s turn") +
        (m.phase === "flight"
          ? " · Shot in motion"
          : " · " + frame.table.seconds + "s")
      : m.phase === "ready"
        ? (mine ? "Your serve" : "Rival serves") +
          " · " +
          Math.ceil(frame.table.seconds) +
          "s"
        : "Rally " + m.rally + " · Best " + m.best);
  const tableMessage =
    frame && m && kind === "pool"
      ? poolMessage(m.message, mine, frame.table.winner === frame.seat)
      : m?.message;
  const instruction =
    frame &&
    m &&
    (frame.paused
      ? "Waiting for your opponent to reconnect…"
      : kind === "pool"
        ? (m.you === 7
            ? "You’re on the 8"
            : "You play " + group.toLowerCase()) +
          (tableMessage ? " · " + tableMessage : "")
        : m.phase === "ready"
          ? mine
            ? "Move the paddle, then serve."
            : "Slide to meet the serve."
          : table?.canPlay
            ? "Smash now!"
            : m.message || "Slide to return. Watch for the glow.");
  return (
    <View nativeID={visible ? "club-base" : undefined} style={s.wrap}>
      {tabs}
      {!m ? (
        setup
      ) : duel?.phase === "countdown" ? (
        <View nativeID={visible ? "club-join-stage" : undefined} style={[s.frame, s.body]}>
          <Text style={[s.kicker, { color: accent }]}>
            {meta.place.toUpperCase()} / ONLINE DUEL
          </Text>
          <View style={s.found}>
            <View style={[s.foundMark, { backgroundColor: accent }]}>
              <Text style={s.foundCheck}>✓</Text>
            </View>
            <View style={{ flexShrink: 1 }}>
              <Text style={s.head}>Opponent found</Text>
              <Text style={s.copy}>
                {"Joining match…   " + Math.max(0, Math.ceil(duel.seconds))}
              </Text>
            </View>
          </View>
          <Text style={s.copy}>
            {duel?.error ||
              (shared
                ? meta.online
                : meta.online + " Highest score in two minutes wins.")}
          </Text>

          {button("Cancel", reset)}
        </View>
      ) : (
        <GameFrame game="club" gap={0} onMaximize={setFull}>
          <View
            style={[
              s.frame,
              wide && s.horizontal,
              {
                alignItems: "center",
                justifyContent: "center",
                // Keep the 4px inset used to size the field and its touch targets.
                padding: 1,
              },
            ]}
          >
            <View
              nativeID={visible ? "club-field" : undefined}
              style={{ width: fieldWidth, height: (fieldWidth * 500) / 360 }}
            >
              <View
                style={
                  {
                    width: fieldWidth,
                    height: (fieldWidth * 500) / 360,
                    borderRadius: 15,
                    overflow: "hidden",
                    touchAction: "none",
                  } as any
                }
                onStartShouldSetResponder={() => true}
                onResponderGrant={(e) => aim(e, true)}
                onResponderMove={(e) => aim(e)}
                onResponderTerminationRequest={() => false}
              >
                <Field m={replay ?? m} />
                {replay && (
                  <View style={s.caption}>
                    <Text style={s.kicker}>INSTANT REPLAY</Text>
                  </View>
                )}
              </View>
            </View>
            <View
              nativeID={visible ? "club-actions" : undefined}
              style={[
                s.body,
                wide
                  ? {
                      flex: 1,
                      maxWidth: 410,
                      padding: tight ? 2 : compact ? 6 : 18,
                      gap: tight ? 2 : compact ? 5 : 15,
                    }
                  : { width: "100%", padding: 7, gap: 6 },
              ]}
            >
              <View
                style={[
                  s.row,
                  { justifyContent: "space-between", alignItems: "center" },
                ]}
              >
                <Text
                  style={[
                    s.head,
                    {
                      color: accent,
                      fontSize: wide && !compact ? 29 : tight ? 15 : 18,
                    },
                  ]}
                >
                  {frame
                    ? "You " + m.you + "  –  " + m.them + " Rival"
                    : (duel && ended ? duel.score : m.score) + " pts"}
                </Text>
                <Text style={s.text} numberOfLines={2}>
                  {frame
                    ? ended
                      ? kind === "pool"
                        ? "8-ball"
                        : "First to 5"
                      : visit
                    : duel
                      ? rivalClock(duel.rival, duel.seconds, ended)
                      : m.status}
                </Text>
              </View>
              {ended ? (
                <>
                  <Text style={s.head}>{finish}</Text>
                  {m.card.length > 0 && (
                    <Text style={s.copy}>
                      {kind === "golf" ? "Strokes" : "Rings"}{" "}
                      {m.card.join("  ·  ")}
                    </Text>
                  )}
                  <Text style={s.copy}>
                    {duel
                      ? duel.error ||
                        (frame?.reason === "forfeit"
                          ? frame.seat === frame.table.winner
                            ? "Opponent left the match"
                            : "Connection lost"
                          : (frame && tableMessage) || "Unranked duel")
                      : notice || "Saving round…"}
                  </Text>
                  {table && duel && rematchNote ? (
                    <View
                      nativeID={visible ? "club-rematch-note" : undefined}
                      accessibilityLiveRegion="polite"
                      style={[
                        rs.note,
                        { borderColor: accent + "88" },
                        rematch === "offered" && { backgroundColor: accent + "22" },
                      ]}
                    >
                      <Text style={[rs.noteText, rematch === "offered" && { color: accent }]}>
                        {rematchNote}
                      </Text>
                    </View>
                  ) : null}
                  {table && duel && rematch === "offered" ? (
                    <View style={s.row}>
                      {rematchButton("Accept Rematch", () => duel.requestRematch?.(), true)}
                      {rematchButton("Decline", () => duel.declineRematch?.())}
                    </View>
                  ) : null}
                  <View style={s.row}>
                    {!duel && button("Play again", start, true)}
                    {table && duel && (rematch === "idle" || rematch === "waiting")
                      ? rematchButton(
                          rematch === "waiting" ? "Rematch requested" : "Rematch",
                          () => duel.requestRematch?.(),
                          rematch !== "waiting",
                          rematch === "waiting",
                        )
                      : null}
                    {button("Match setup", reset, !!duel && !(table && (rematch === "idle" || rematch === "offered")))}
                    <MaximizeButton inline />
                  </View>
                </>
              ) : (
                <>
                  <Text style={s.text} numberOfLines={2}>
                    {duel?.error ||
                      instruction ||
                      (m.cpu
                        ? "CPU lining up…"
                        : duel
                          ? m.status
                          : m.message || meta.hint)}
                  </Text>
                  {(kind === "pool" || kind === "golf") && (
                    <View style={s.row}>
                      {button(
                        "↶",
                        () => adjust(-1, 0),
                        false,
                        !!table && !table.canAim,
                      )}
                      {button(
                        "−",
                        () => adjust(0, 1),
                        false,
                        !!table && !table.canAim,
                      )}
                      <View style={{ flex: 1.5, justifyContent: "center" }}>
                        <Text style={[s.text, { textAlign: "center" }]}>
                          {m.power}%
                        </Text>
                        <View
                          style={{
                            backgroundColor: accent,
                            height: 4,
                            width: `${m.power}%`,
                          }}
                        />
                      </View>
                      {button(
                        "+",
                        () => adjust(0, -1),
                        false,
                        !!table && !table.canAim,
                      )}
                      {button(
                        "↷",
                        () => adjust(1, 0),
                        false,
                        !!table && !table.canAim,
                      )}
                    </View>
                  )}
                  {(kind === "pool" || kind === "spin") && (
                    <View style={s.row}>
                      {["Left spin", "Flat", "Right spin"].map((o, i) =>
                        button(
                          o,
                          () => {
                            m.spin = i - 1;
                            duel?.sendInput?.();
                            draw();
                          },
                          m.spin === i - 1,
                          m.cpu || (!!table && !table.canAim),
                        ),
                      )}
                    </View>
                  )}
                  <View style={s.row}>
                    {button(
                      table && m.phase === "ready" && !mine
                        ? kind === "pool"
                          ? "Rival aiming"
                          : "Receiving"
                        : m.phase === "end"
                          ? "Waiting for rival…"
                          : action,
                      act,
                      true,
                      locked ||
                        (!!table && (!table.canPlay || !!duel?.error)) ||
                        m.cpu ||
                        m.phase === "end" ||
                        (m.phase === "flight" && kind !== "spin"),
                    )}
                    {button(duel ? "Leave" : "Pause", () =>
                      show(duel ? "Leave duel?" : "Pause"),
                    )}
                    <MaximizeButton inline />
                  </View>
                  {!duel && !replay && m.phase !== "end" && (
                    <BoostBar boosts={boosts} blocked={p.blocked || !!panel} controls={
                      kind === "spin"
                        ? { extra_life: { ready: m.them > 0, apply: () => { m.savePoint(); draw(); } } }
                        : { retry_shot: { ready: m.canRetry, apply: () => { m.retry(); draw(); } } }
                    } />
                  )}
                  {wide && !compact && (
                    <Text style={s.copy}>
                      Arrow keys to adjust · Space to {action.toLowerCase()}
                    </Text>
                  )}
                </>
              )}
              {!duel &&
                tape.available &&
                (ended || (wide && !compact && m.phase === "ready")) &&
                button(replay ? "Stop replay" : "Watch replay", () =>
                  setReplay(replay ? null : tape.first()),
                )}
            </View>
          </View>
        </GameFrame>
      )}
      <Modal
        visible={visible && !!panel}
        transparent
        animationType="fade"
        onRequestClose={() => show(null)}
      >
        <View style={s.shade}>
          <PanelBackdrop onClose={() => show(null)} />
          <View
            style={[
              s.modalPanel,
              s.body,
              { width: "100%", maxWidth: 460, maxHeight: "88%" },
            ]}
          >
            <PanelHeader label="Close" onClose={() => show(null)}>
              <Text style={s.head}>{panel}</Text>
            </PanelHeader>
            {panel === "How to play" ? (
              <Text style={s.copy}>{table ? meta.online : meta.rules}</Text>
            ) : panel === "Pause" || panel === "Leave duel?" ? (
              <>
                {button("Resume", () => show(null), true)}
                {!duel &&
                  tape.available &&
                  button("Watch replay", () => {
                    show(null);
                    setReplay(tape.first());
                  })}
                {button(duel ? "Leave duel" : "Match setup", reset)}
              </>
            ) : (
              <ScrollView>
                {rows.map((r, i) => (
                  <Text key={i} style={[s.copy, { paddingVertical: 9 }]}>
                    {r}
                  </Text>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}
const s = StyleSheet.create({
  wrap: { gap: 10 },
  frame: { ...gameStageFrame, backgroundColor: "#0b1928" },
  modalPanel: {
    backgroundColor: "#0b1928",
    borderWidth: 1,
    borderColor: "#33465b",
    borderRadius: 22,
    overflow: "hidden",
  },
  horizontal: { flexDirection: "row" },
  body: { padding: 16, gap: 11 },
  caption: {
    position: "absolute",
    bottom: 15,
    left: 14,
    right: 14,
    backgroundColor: "#071625e8",
    padding: 13,
    borderLeftWidth: 4,
    borderRadius: 8,
    gap: 4,
  },
  head: { fontSize: 23, fontWeight: "900", color: "#fff", letterSpacing: -0.5 },
  kicker: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 1.6,
    color: "#ffffff",
  },
  copy: { color: "#c4d3e3", fontSize: 15, lineHeight: 22 },
  text: { color: "#eef7ff", fontWeight: "700", fontSize: 13, flexShrink: 1 },
  row: { flexDirection: "row", gap: 7 },
  btn: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 36,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#425672",
    backgroundColor: "#192c42",
  },
  btnText: {
    textAlign: "center",
    fontSize: 14,
    fontWeight: "800",
    color: "white",
  },
  divider: { height: 1, backgroundColor: "#33465b", marginVertical: 3 },
  found: { flexDirection: "row", alignItems: "center", gap: 12 },
  foundMark: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  foundCheck: { color: "#06251a", fontSize: 21, fontWeight: "900" },
  shade: {
    flex: 1,
    backgroundColor: "#020817cc",
    justifyContent: "center",
    alignItems: "center",
    padding: 18,
  },
});
const rs = StyleSheet.create({
  btn: { minHeight: 46, borderRadius: 13, paddingHorizontal: 10 },
  glow: {
    shadowOpacity: 0.45,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 0 },
  },
  waiting: {
    opacity: 1,
    backgroundColor: "#12263a",
    borderStyle: "dashed",
  },
  text: { fontSize: 14, letterSpacing: 0.2 },
  note: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 9,
    paddingHorizontal: 12,
    backgroundColor: "#0f2236",
  },
  noteText: {
    color: "#e6f1fb",
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "800",
    textAlign: "center",
  },
});
