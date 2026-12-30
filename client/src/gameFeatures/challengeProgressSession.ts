import type { Progress } from "../challengeQueue";
import type { WalletState } from "../wallet";

type Queue = {
  enqueue: (report: Progress) => Promise<void>;
  flush: () => Promise<void>;
  stop: () => void;
};

type Options = {
  owner: string;
  isCurrentOwner?: () => boolean;
  headers: Record<string, string>;
  apply: Record<Progress["game"], (wallet: WalletState) => void>;
  request: (path: string, init: RequestInit) => Promise<WalletState>;
  createQueue: (send: (report: Progress) => Promise<void>, notify: (message: string) => void) => Queue;
  notify: (message: string) => void;
  online?: Pick<Window, "addEventListener" | "removeEventListener">;
};

// One identity-scoped session owns the sender, retry timer and online listener.
// The shell owns identity changes and wallet state; this module owns delivery.
export function startChallengeProgressSession({ owner, headers, apply, request, createQueue, notify, online, isCurrentOwner = () => true }: Options) {
  let active = true;
  const queue = createQueue(async ({ game, data }) => {
    // Keep unsent reports scoped to their original owner even before React
    // runs the previous session's cleanup.
    if (!active || !isCurrentOwner()) throw Error("Challenge owner changed before delivery");
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 12000);
    try {
      const result = await request("/api/wallet/" + game, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ ...data, expected_scope: owner }),
        signal: abort.signal,
      });
      if (active && isCurrentOwner()) apply[game](result);
    } finally {
      clearTimeout(timeout);
    }
  }, notify);
  void queue.flush();
  const retry = setInterval(queue.flush, 15000);
  online?.addEventListener("online", queue.flush);
  return {
    queue,
    stop() {
      if (!active) return;
      active = false;
      queue.stop();
      clearInterval(retry);
      online?.removeEventListener("online", queue.flush);
    },
  };
}
