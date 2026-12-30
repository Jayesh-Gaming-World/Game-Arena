import type { recordBowlingRoll, recordBullseyeDart, recordGalaxyProgress, recordTurboProgress } from "./wallet";

export type ClubGame = "pool_masters" | "spin_clash" | "arrow_legends" | "mini_golf_paradise";
type ClubReports = Record<`club/${ClubGame}`, { event_id: string; score: number }>;

// Keep these payloads in the queue contract, not in storage-bound game clients.
type Reports = {
  bowling: Parameters<typeof recordBowlingRoll>[3];
  bullseye: Parameters<typeof recordBullseyeDart>[3];
  galaxy: Parameters<typeof recordGalaxyProgress>[3];
  turbo: Parameters<typeof recordTurboProgress>[3];
  penalty: { event_id: string; kicks: number; goals: number; crowns: number; game_score: number; game_finished: boolean };
  cricket: { event_id: string; runs: number; sixes: number; fours: number; wickets: number; won: boolean; tied: boolean; overs: 2 | 4 | 6; batted_first: boolean; score: number };
  hyper_puck: { event_id: string; goals?: number; bank_shots?: number; power_smashes?: number; matches_finished?: number; matches_won?: number; game_score: number };
} & ClubReports;
export type Progress = { [K in keyof Reports]: { game: K; data: Reports[K] } }[keyof Reports];
type Entry = Progress & { created: number };
type Storage = {
  getAllKeys(): Promise<readonly string[]>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles" });

// apiRequest throws an ApiError with these fields. Keep the queue independent
// of platform-specific transport imports and treat unknown exceptions as retryable.
function refusal(error: unknown): "retry" | "suspended" | "permanent" {
  if (typeof error !== "object" || error === null) return "retry";
  const { name, status, detail } = error as { name?: unknown; status?: unknown; detail?: unknown };
  if (name !== "ApiError" || typeof status !== "number" || !Number.isInteger(status)) return "retry";
  if (status === 423) return "suspended";
  // A cookie/account switch can return this conflict. Only the original owner
  // may replay it; don't discard valid progress because the active wallet changed.
  if (status === 409 && detail === "The active wallet has changed.") return "retry";
  if (status === 401 || status === 408 || status === 425 || status === 429) return "retry";
  return status >= 400 && status < 500 ? "permanent" : "retry";
}

// Store individual events so one tab cannot overwrite another tab's pending progress.
// Only the running app supplies credentials, never the persisted event.
export function challengeQueue(
  storage: Storage, base: string, owner: string,
  send: (item: Progress) => Promise<void>, notify: (message: string) => void,
) {
  const prefix = "arena-progress:" + JSON.stringify([base, owner]) + ":";
  const pending = new Map<string, Entry>();
  let active = true;
  let busy = false;
  let lastNotice = "";
  const restored = (async () => {
    for (const key of await storage.getAllKeys()) {
      if (!key.startsWith(prefix)) continue;
      try {
        const entry = JSON.parse((await storage.getItem(key)) ?? "null");
        if (entry?.data?.event_id && prefix + entry.data.event_id === key &&
            ["bowling", "bullseye", "galaxy", "turbo", "penalty", "cricket", "hyper_puck", "club/pool_masters",
              "club/spin_clash", "club/arrow_legends", "club/mini_golf_paradise"].includes(entry.game) &&
            Number.isFinite(entry.created)) pending.set(key, entry);
      } catch {
        // An unreadable entry must not block other games.
      }
    }
  })().catch(() => { /* Continue in memory when device storage is unavailable. */ });

  async function flush() {
    await restored;
    if (!active || busy) return;
    busy = true;
    let suspended = false;
    const reportNotice = (retrying: boolean) => {
      if (!active) return;
      const pendingNotice = retrying ? "Challenge progress pending · retrying" : "";
      const suspendedNotice = suspended ? "Challenge progress pending · waiting for game availability" : "";
      notify([lastNotice, suspendedNotice, pendingNotice].filter(Boolean).join(" · "));
    };
    try {
      for (const [key, event] of pending) {
        if (!active) return;
        // Daily progress from yesterday must never qualify for today's rewards.
        if (day.format(event.created) !== day.format(Date.now())) {
          lastNotice = "Unconfirmed progress expired at daily reset";
        } else {
          try {
            await send(event);
          } catch (error) {
            if (!active) return;
            const result = refusal(error);
            if (result === "suspended") {
              // Leave the original entry intact for this owner/day. A suspended
              // game must not prevent reports from other games from being sent.
              suspended = true;
              continue;
            }
            if (result === "retry") {
              reportNotice(true);
              return;
            }
            lastNotice = "Unconfirmed challenge progress was rejected";
          }
        }
        pending.delete(key);
        await storage.removeItem(key).catch(() => {});
      }
      reportNotice(false);
      lastNotice = "";
    } finally {
      busy = false;
    }
  }

  async function enqueue(report: Progress) {
    const key = prefix + report.data.event_id;
    const entry = { ...report, created: Date.now() };
    await storage.setItem(key, JSON.stringify(entry)).catch(() => {});
    await restored;
    pending.set(key, entry);
    await flush();
  }
  return { enqueue, flush, stop: () => { active = false; } };
}
