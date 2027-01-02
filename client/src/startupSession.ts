// Restores the player's identity at startup. Only a 401 means "signed out": a slow or failing
// server says nothing about the session, so it must never turn an account into a guest.

export type StartupSession<Profile> =
  | { status: "signed-in"; profile: Profile }
  | { status: "signed-out" }
  | { status: "unavailable" };

/** What the server last confirmed on this device. "" means it never recorded an answer. */
export type SessionOwner = "account" | "guest" | "";

type Timing = {
  /** Limit for one request, so a hanging server cannot leave the lobby waiting. */
  attemptMs?: number;
  /** Limit for all attempts together, including the pauses between them. */
  totalMs?: number;
  /** Pause before each retry. An empty list means one attempt. */
  pausesMs?: readonly number[];
};

function isSignedOut(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 401;
}

async function withLimit<T>(load: (signal: AbortSignal) => Promise<T>, limitMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Profile request timed out"));
    }, limitMs);
  });
  try {
    return await Promise.race([load(controller.signal), limit]);
  } finally {
    clearTimeout(timer);
  }
}

export async function restoreStartupSession<Profile>(
  load: (signal: AbortSignal) => Promise<Profile>,
  { attemptMs = 8000, totalMs = 15000, pausesMs = [1000, 2000] }: Timing = {},
): Promise<StartupSession<Profile>> {
  const deadline = Date.now() + totalMs;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const left = Math.max(1, deadline - Date.now());
      return { status: "signed-in", profile: await withLimit(load, Math.min(attemptMs, left)) };
    } catch (error) {
      if (isSignedOut(error)) return { status: "signed-out" };
    }
    const pause = pausesMs[attempt];
    if (pause === undefined || Date.now() + pause >= deadline) return { status: "unavailable" };
    await new Promise(resolve => setTimeout(resolve, pause));
  }
}

/**
 * Whether an unreachable server may be hiding an account. Web pages cannot read the HttpOnly
 * session cookie, so this uses the last confirmed answer. Before one is recorded, a saved name
 * without a guest choice can only have come from an earlier visit that may have been signed in.
 */
export function mayHaveAccount(owner: SessionOwner, saved: { name: string; guestChosen: boolean }): boolean {
  if (owner) return owner === "account";
  return Boolean(saved.name) && !saved.guestChosen;
}
