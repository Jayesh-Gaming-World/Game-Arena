import { useSyncExternalStore } from "react";
import { apiRequest, isApiError } from "../api";
import type { Frame, SharedTable } from "./table";
import type { ArenaDuel, Play } from "./arenaDuel";
import { RivalTrack, type CarPose } from "../turboRival";
import type { Match } from "./match";
import {
  startQueue,
  getOnlineSession,
  leaveMatch,
} from "../hyperpuck/onlineStore";

export type SharedPause = { by: 0 | 1; ready: [boolean, boolean] };
type PauseResponse = {
  pauseState?: SharedPause | null;
  pauseCycle?: number | null;
  pauseRevision?: number;
  opponentLeft?: boolean;
};
type State = PauseResponse & {
  phase: "waiting" | "ready" | "accepted" | "countdown" | "live" | "end";
  ticket: string;
  seconds: number;
  rival: number;
  score: number;
  left: boolean;
  gone: boolean;
  room?: string;
  seat?: 0 | 1;
  events?: Play[];
  waitingForLoad?: boolean;
  cancelled?: boolean;
  finished?: boolean;
  rivalFinished?: boolean;
  /** Shared tables after the match: idle, waiting, offered, declined, unavailable. */
  rematch?: Rematch;
  rivalAccepted?: boolean;
  /** Races only: the rival's last position, its race time and its age in seconds. */
  rivalCar?: (CarPose & { at: number; age: number }) | null;
};
export type Rematch = "" | "idle" | "waiting" | "offered" | "declined" | "unavailable";
export type Queue = State & {
  online?: ArenaDuel;
  game: string;
  error: string;
  round?: Match;
  table?: SharedTable;
  sendInput?: (fire?: boolean) => void;
  setPause?: (action: "pause" | "ready") => Promise<void>;
  since: number;
  // Set the moment this player accepts an invitation the opponent already
  // accepted, so the match-starting notice shows before the reply arrives.
  joining?: boolean;
  cancel: () => void;
  accept: () => void;
  requestRematch?: () => void;
  declineRematch?: () => void;
};
// The opponent accepted this player's invitation, or this player accepted
// theirs, and the match is being set up. Cleared once the match is live.
export function starting(q: Queue) {
  if (q.phase === "live" || q.phase === "end" || q.left) return false;
  if (q.joining) return true;
  return !!q.room && q.phase === "countdown";
}
let queues: Queue[] = [];
// A quick cancel and rejoin must release the previous same-tab ticket first,
// including one still on its way back from a join request.
const releasing = new Map<string, Promise<void>>();
export function clearQueues() {
  for (const q of queues) q.cancel();
}
const listeners = new Set<() => void>();
function emit() {
  queues = [...queues];
  listeners.forEach((f) => f());
}
function listen(f: () => void) {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}
export function useQueues() {
  return useSyncExternalStore(
    listen,
    () => queues,
    () => nullQueues,
  );
}
const nullQueues: Queue[] = [];
export function leave(game: string) {
  queues.find((q) => q.game === game)?.cancel();
}
export function pending(q: Queue) {
  return ["waiting", "ready", "accepted"].includes(q.phase);
}
// Monotonic where the platform has it, so a clock change cannot disturb a race.
const tick = () => (typeof performance === "undefined" || !performance.now ? Date.now() : performance.now());

const SEARCHES = "arena-pending-searches";
let queueScope: string | undefined;

function savedSearches(scope: string): string[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEARCHES) ?? "null");
    if (saved?.scope === scope && Array.isArray(saved.games))
      return saved.games.filter((game: unknown) => typeof game === "string");
  } catch {
    // Storage may be unavailable or contain an invalid record.
  }
  return [];
}

function saveSearches(scope: string, games: string[]) {
  try {
    if (games.length) sessionStorage.setItem(SEARCHES, JSON.stringify({ scope, games }));
    else sessionStorage.removeItem(SEARCHES);
  } catch {
    // Searching still works without storage.
  }
}

function rememberSearch(scope: string | undefined, game: string, active: boolean) {
  if (!scope || scope !== queueScope) return;
  const games = savedSearches(scope);
  if (games.includes(game) === active) return;
  saveSearches(scope, active ? [...games, game] : games.filter(item => item !== game));
}

export function resumeQueues(
  base: string, headers: Record<string, string>, owner: string, available: string[], name: string,
) {
  // A new tab opened from this one can inherit sessionStorage. Only a reload
  // should restore intent from a previous document.
  const fromReload = queueScope === undefined &&
    (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
  const scope = JSON.stringify([base, owner]);
  const games = (fromReload || queueScope === scope ? savedSearches(scope) : [])
    .filter(game => available.includes(game));
  queueScope = scope;
  saveSearches(scope, games);

  let active = true;
  for (const game of games) {
    if (game === "pool_masters" || game === "spin_clash") {
      void import("./match").then(({ Match }) => {
        if (active && savedSearches(scope).includes(game)) {
          const round = new Match(game === "pool_masters" ? "pool" : "spin");
          join(base, game, headers, round, name, "", true);
        }
      }).catch(() => {});
    } else {
      join(base, game, headers, undefined, name, "", true);
    }
  }
  return () => { active = false; };
}

const ACTIVE = "arena-live-table";
function remember(game: string, ticket: string, remove = false) {
  try {
    if (remove) {
      if (
        JSON.parse(sessionStorage.getItem(ACTIVE) ?? "null")?.ticket === ticket
      )
        sessionStorage.removeItem(ACTIVE);
    } else sessionStorage.setItem(ACTIVE, JSON.stringify({ game, ticket }));
  } catch {
    /* Storage is optional outside a browser. */
  }
}

// Resume a live table by its existing ticket, separately from pending searches.
export function resumeTable(base: string, headers: Record<string, string>) {
  let active = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(ACTIVE) ?? "null");
    if (
      saved &&
      ["pool_masters", "spin_clash"].includes(saved.game) &&
      typeof saved.ticket === "string"
    ) {
      void import("./match")
        .then(({ Match }) => {
          if (active)
            join(
              base,
              saved.game,
              headers,
              new Match(saved.game === "pool_masters" ? "pool" : "spin"),
              "Guest",
              saved.ticket,
            );
        })
        .catch(() => {});
    }
  } catch {
    /* Not a browser or no stored match. */
  }
  return () => {
    active = false;
  };
}
export function join(
  base: string,
  game: string,
  headers: Record<string, string>,
  round?: Match,
  name = "Guest",
  resumeTicket = "",
  restoreSearch = false,
) {
  if (queues.some((q) => q.game === game)) return;
  const searchScope = resumeTicket ? undefined : queueScope;
  const shared = game === "pool_masters" || game === "spin_clash";
  const original = !round && game !== "hyper_puck";
  const racing = game === "turbo_rush";
  const RACE_SECONDS = 90;
  let raceClock: { elapsed: number; read: number } | null = null;
  let scoreShown = 0;
  let confirmedPause: SharedPause | null = null;
  let provisionalPause: SharedPause | undefined;
  let pauseRequest: Promise<void> | undefined;
  let ready = false,
    fastPoll = false,
    points = 0,
    done = false;
  let move: { index: number; data: number[] } | undefined;
  let joining: Promise<State> | undefined;
  function wake() {
    if (stopped || (q.phase === "end" && !watching)) return;
    if (busy) fastPoll = true;
    else {
      clearTimeout(timer);
      void poll();
    }
  }
  function session(room: string, seat: 0 | 1): ArenaDuel {
    return {
      seat,
      room,
      live: false,
      pauseState: null,
      events: [],
      play(data) {
        if (!this.live || this.pauseState || move || done || stopped) return;
        move = { index: this.events.length, data };
        wake();
      },
      progress(score, finished) {
        if (stopped || done || !this.live) return;
        // Score-attack points only climb during a match, so a stale report
        // must never lower the score that the next poll sends.
        points = Math.max(points, Math.round(score));
        done = finished;
        if (done) wake();
      },
      ...(racing
        ? {
            race: {
              pose: null,
              rival: new RivalTrack(),
              clock: () =>
                raceClock && raceClock.elapsed + (tick() - raceClock.read) / 1000,
            },
          }
        : {}),
      ready() {
        if (!ready) {
          ready = true;
          wake();
        }
      },
    };
  }
  let transport: { send: () => void; stop: () => void } | undefined;
  let stopped = false,
    busy = false,
    requested = false,
    // After a shared table ends, the queue is polled again for rematch votes.
    watching = false,
    vote = "",
    timer: ReturnType<typeof setTimeout>;
  const send = async (action: string) => {
    // Bound a stalled poll so a second attempt can still renew the seat.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 5000);
    try {
      return await apiRequest<State>(base, "/api/club/" + game + "/queue", {
        method: "POST",
        signal: controller.signal,
        // A leave must outlive the page that sends it.
        keepalive: action === "leave",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ticket: q.ticket,
          score: shared ? 0 : (round?.score ?? points),
          done: !shared && (done || round?.phase === "end"),
          ...(q.online && action === "poll" ? { ready, move } : {}),
          ...(action === "poll" && q.online?.live && !q.pauseState && q.online.race?.pose
            ? { car: q.online.race.pose() }
            : {}),
          ...((action === "pause" || action === "resume") && q.pauseCycle
            ? { pause_cycle: q.pauseCycle }
            : {}),
        }),
      });
    } finally {
      clearTimeout(deadline);
    }
  };
  function applyPause(state?: PauseResponse) {
    const before = q.pauseState;
    const opponentLeft = q.opponentLeft;
    const revision = q.pauseRevision ?? 0;
    if (state?.opponentLeft) q.opponentLeft = true;
    if (state?.pauseRevision !== undefined && state.pauseRevision >= revision) {
      confirmedPause = state.pauseState ?? null;
      q.pauseRevision = state.pauseRevision;
      q.pauseCycle = state.pauseCycle;
    }
    q.pauseState = q.phase === "end" || q.opponentLeft
      ? null
      : confirmedPause ?? provisionalPause ?? null;
    if (q.online) q.online.pauseState = q.pauseState;
    return revision !== (q.pauseRevision ?? 0) ||
      (before === null || before === undefined) !== (q.pauseState === null) ||
      opponentLeft !== q.opponentLeft;
  }
  async function setPause(action: "pause" | "ready") {
    if (pauseRequest) await pauseRequest;
    if (stopped || q.phase !== "live" || !q.room || q.seat === undefined)
      throw new Error("Match is no longer in play");
    const room = q.room;
    if (action === "pause" && !q.pauseState) {
      provisionalPause = { by: q.seat, ready: [false, false] };
      if (applyPause()) emit();
    }
    const operation = (async () => {
      try {
        const result = await send(action === "ready" ? "resume" : "pause");
        if (stopped || q.room !== room) return;
        if (shared && q.table) q.table.receive(result as State & Frame, performance.now(), 0);
        provisionalPause = undefined;
        applyPause(result);
        emit();
        if (shared) transport?.send();
        else wake();
      } catch (error) {
        provisionalPause = undefined;
        if (!stopped && q.room === room && applyPause()) emit();
        throw error;
      }
    })();
    pauseRequest = operation;
    try {
      await operation;
    } finally {
      if (pauseRequest === operation) pauseRequest = undefined;
    }
  }
  // Release pending server seats on page exit. Only the search intent survives
  // in this tab's storage, so a closed tab stops holding a place in the queue.
  let suspended = false;
  const page =
    typeof window !== "undefined" && typeof window.addEventListener === "function"
      ? window
      : undefined;
  function hide() {
    if (stopped || suspended || resumeTicket) return;
    if (shared && watching && q.phase === "end" && q.ticket) {
      // Closing the tab on the end screen withdraws from any rematch.
      void send("leave").catch(() => {});
      return;
    }
    if (!pending(q)) return;
    suspended = true;
    clearTimeout(timer);
    if (q.ticket) void send("leave").catch(() => {});
    q.ticket = "";
    q.phase = "waiting";
    q.error = "";
    emit();
  }
  // The back-forward cache can bring the page back: search again.
  function show() {
    if (stopped || !suspended) return;
    suspended = false;
    if (!busy) void poll();
  }
  page?.addEventListener("pagehide", hide);
  page?.addEventListener("pageshow", show);
  function cancel() {
    if (stopped) return;
    stopped = true;
    rememberSearch(searchScope, game, false);
    page?.removeEventListener("pagehide", hide);
    page?.removeEventListener("pageshow", show);
    transport?.stop();
    if (shared) remember(game, q.ticket, true);
    clearTimeout(timer);
    // Leaving a finished shared table tells the rival a rematch is off.
    if ((q.phase !== "end" || (shared && watching)) && (q.ticket || joining)) {
      const release = async () => {
        if (!q.ticket && joining) q.ticket = (await joining).ticket;
        if (!q.ticket) return;
        try {
          await send("leave");
        } catch (e) {
          // Retry a transient failure once. A missing ticket is already released.
          if (!isApiError(e) || e.status >= 500) await send("leave");
        }
      };
      const finished = release().catch(() => {});
      releasing.set(game, finished);
      void finished.then(() => {
        if (releasing.get(game) === finished) releasing.delete(game);
      });
    }
    queues = queues.filter((item) => item !== q);
    emit();
  }
  const q: Queue = {
    game,
    phase: "waiting",
    ticket: resumeTicket,
    seconds: 0,
    rival: 0,
    score: 0,
    left: false,
    gone: false,
    error: "",
    round,
    since: Date.now(),
    cancel,
    ...(game !== "hyper_puck" ? { setPause } : {}),
    requestRematch() {
      if (!watching || q.phase !== "end") return;
      if (!["idle", "offered", undefined, ""].includes(q.rematch)) return;
      vote = "rematch";
      q.rematch = "waiting";
      emit();
      wake();
    },
    declineRematch() {
      if (!watching || q.phase !== "end" || q.rematch !== "offered") return;
      vote = "decline";
      q.rematch = "declined";
      emit();
      wake();
    },
    accept() {
      if (q.phase !== "ready") return;
      if (q.rivalAccepted) {
        q.joining = true;
        emit();
      }
      requested = true;
      clearTimeout(timer);
      if (!busy) void poll();
    },
  };
  queues.push(q);
  rememberSearch(searchScope, game, true);
  emit();
  async function poll() {
    if (!q.ticket && releasing.has(game)) await releasing.get(game);
    if (stopped || suspended) return;
    busy = true;
    fastPoll = false;
    const action = !q.ticket
      ? "join"
      : requested
        ? "accept"
        : watching && vote
          ? vote
          : "poll";
    requested = false;
    if (action === vote) vote = "";
    try {
      const asked = tick();
      const request = send(action);
      if (action === "join") joining = request;
      const result = await request;
      if (stopped || suspended) return;
      if (watching) {
        if (result.phase === "end") {
          const status = result.rematch ?? "idle";
          const update =
            q.phase !== "end" || q.rematch !== status || q.error ||
            q.gone !== result.gone;
          Object.assign(q, { rematch: status, gone: result.gone, error: "" });
          if (update) emit();
          if (status === "unavailable" || status === "declined") {
            watching = false;
            return;
          }
        }
        // Otherwise both players asked: fall through and open the new table.
      } else if (resumeTicket && (!result.room || result.phase === "end")) {
        cancel();
        return;
      }
      if (pending(q) && result.room && result.phase !== "end") {
        for (const other of queues)
          if (other !== q && !pending(other) && other.phase !== "end")
            other.cancel();
        if (!["idle", "over"].includes(getOnlineSession().phase)) leaveMatch();
      }
      const changed =
        q.phase !== result.phase ||
        q.error ||
        (!pending(q) &&
          (!q.online ||
            // Race polls are frequent. Twice a second is enough for the match bar.
            ((q.score !== result.score || q.rival !== result.rival) &&
              (!racing || result.phase !== "live" || asked - scoreShown >= 500)) ||
            q.finished !== result.finished ||
            q.rivalFinished !== result.rivalFinished ||
            q.waitingForLoad !== result.waitingForLoad ||
            Math.ceil(q.seconds) !== Math.ceil(result.seconds) ||
            q.online.events.length !== (result.events?.length ?? 0)));
      if (original && result.room && result.seat !== undefined) {
        const online = (q.online ??= session(result.room, result.seat));
        online.live = result.phase === "live";
        if (result.events && result.events.length > online.events.length)
          online.events = result.events;
        if (move && online.events.length > move.index) move = undefined;
        if (online.race) {
          const now = tick();
          const trip = (now - asked) / 1000;
          raceClock =
            result.phase === "live" && !result.pauseState
              ? { elapsed: RACE_SECONDS - result.seconds + trip / 2, read: now }
              : null;
          // The rival's update spent about as long on its way up as this reply did coming down.
          if (result.rivalCar)
            online.race.rival.push(result.rivalCar, result.rivalCar.at, result.rivalCar.age + trip);
        }
      }
      const previousRoom = q.room;
      const wasPending = pending(q);
      const { pauseState, pauseRevision, pauseCycle, opponentLeft, rivalCar: _car, ...snapshot } = result;
      if (racing && !changed) {
        // Compare the next reply with what is on screen, not with this one.
        snapshot.score = q.score;
        snapshot.rival = q.rival;
      } else if (changed) scoreShown = asked;
      Object.assign(q, snapshot, { error: "" });
      if (wasPending && !pending(q)) rememberSearch(searchScope, game, false);
      if (previousRoom && q.room !== previousRoom) {
        confirmedPause = null;
        provisionalPause = undefined;
        q.pauseRevision = undefined;
        q.opponentLeft = false;
      }
      const pauseChanged = applyPause({ pauseState, pauseRevision, pauseCycle, opponentLeft });
      // The invitation lapsed or the match ended before it began.
      if (q.joining && (result.phase === "end" || pending(q))) q.joining = false;
      if (game === "hyper_puck" && result.room && result.phase !== "end") {
        // Only after mutual consent, hand both seats to the existing live engine.
        void startQueue(base, name, result.room);
        cancel();
        return;
      }
      if (shared && result.room && round && result.phase !== "end") {
        // Keep live physics out of the lobby and do not refresh the whole
        // shell on each snapshot. Only phase and connection changes notify it.
        const [{ SharedTable }, { connectTable }] = await Promise.all([
          import("./table"),
          import("./live"),
        ]);
        if (stopped) return;
        // A rematch starts from a clean rack, score and turn.
        if (watching) {
          const { Match } = await import("./match");
          if (stopped) return;
          round = new Match(game === "pool_masters" ? "pool" : "spin");
          q.round = round;
          q.rematch = "";
          watching = false;
          transport?.stop();
        }
        const current = round;
        const table = new SharedTable(current);
        q.table = table;
        remember(game, q.ticket);
        q.sendInput = (fire = false) => {
          if (q.error || q.pauseState) return;
          table.input(fire);
          transport?.send();
        };
        transport = connectTable(
          base,
          headers,
          result.room,
          q.ticket,
          table,
          (frame) => {
            const update =
              frame.phase !== q.phase ||
              q.error ||
              Math.ceil(frame.countdown) !== Math.ceil(q.seconds);
            const pauseChanged = applyPause(frame);
            q.phase = frame.phase;
            q.seat = frame.seat;
            q.seconds = frame.countdown;
            q.score = current.you;
            q.rival = current.them;
            q.error = "";
            if (frame.phase === "end") {
              remember(game, q.ticket, true);
              if (!watching) {
                watching = true;
                q.rematch = frame.reason === "forfeit" ? "unavailable" : "idle";
                if (q.rematch === "idle") timer = setTimeout(poll, 400);
              }
            }
            if (update || pauseChanged) emit();
          },
          (fatal) => {
            q.error = fatal ? "Match unavailable" : "Reconnecting…";
            if (fatal) {
              q.phase = "end";
              q.left = true;
              watching = false;
              q.rematch = "unavailable";
              remember(game, q.ticket, true);
            }
            emit();
          },
        );
        emit();
        return;
      }
      if (changed || pauseChanged) emit();
      if (result.phase === "end" && !watching) return;
    } catch (e) {
      if (stopped || suspended) return;
      if (resumeTicket && isApiError(e) && [401, 403, 404].includes(e.status)) {
        cancel();
        return;
      }
      if (action === "join" && isApiError(e) && e.status === 409) {
        const reason =
          e.detail === "Already queued" ? "Already queued" : "Match active";
        const error =
          reason +
          " in another tab or a recent session. Retrying… Leave there, or wait 15s after disconnecting.";
        if (q.error !== error) {
          q.error = error;
          emit();
        }
        // The server never hands over a live seat, so retrying is safe: it
        // succeeds once the other seat leaves or its lease expires.
        timer = setTimeout(poll, 3000);
        return;
      }
      if (restoreSearch && action === "join" && (!isApiError(e) || e.status >= 500)) {
        q.error = "Reconnecting…";
        emit();
        timer = setTimeout(poll, 3000);
        return;
      }
      // A suspended tab can miss the heartbeat lease. Rejoin only pending
      // queues; never silently start a second game after a disconnect.
      if (q.ticket && pending(q) && isApiError(e) && e.status === 404) {
        q.ticket = "";
        q.phase = "waiting";
        q.error = "";
        emit();
        timer = setTimeout(poll, 1000);
        return;
      }
      const stop =
        !q.ticket || (isApiError(e) && [401, 404, 422].includes(e.status));
      if (watching && isApiError(e) && [401, 403, 404, 422].includes(e.status)) {
        watching = false;
        q.rematch = "unavailable";
        emit();
        return;
      }
      if (stop && q.online) {
        q.online.live = false;
        q.phase = "end";
        q.left = true;
      }
      if (stop) q.joining = false;
      if (stop) rememberSearch(searchScope, game, false);
      q.error = stop
        ? "Queue unavailable. Cancel and try again."
        : "Reconnecting…";
      emit();
      if (stop) return;
    } finally {
      joining = undefined;
      busy = false;
    }
    timer = setTimeout(
      poll,
      requested || fastPoll
        ? 0
        : watching
          ? 900
          : q.phase === "countdown"
          ? 220
          : q.phase === "accepted"
            ? 250
            : pending(q)
              ? 1800
              : racing && q.online?.live && !q.pauseState && !done
                ? 140
              : q.online
                ? ["galaxy_blitz", "turbo_rush", "basketball"].includes(game)
                  ? 600
                  : 350
                : 950,
    );
  }
  void poll();
}
