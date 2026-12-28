import { createContext, useCallback, useContext, useRef, useState } from "react";
import { apiRequest, ApiError } from "../api";
import { BOOST_PRICES_AC, LOW_AC_TAP_GAP_MS, createBoostPriceLoader, newBoostId, type BoostGame, type BoostId } from "./catalog";

export type BoostWallet = {
  apiBase: string;
  headers: () => Record<string, string>;
  /** The real wallet identity, including web cookie sessions which have no auth header. */
  ownerKey?: string | null;
  balance: number | null;
  setBalance: (balance: number) => void;
  refresh: () => void;
};

export const BoostWalletContext = createContext<BoostWallet | null>(null);

export type Boosts = ReturnType<typeof useBoosts>;

/**
 * One game's boost purchases for the current run. A game holds play while `pending`
 * is true, so the effect lands on the same moment the player paid for.
 */
export function useBoosts(game: BoostGame, own?: BoostWallet) {
  const shared = useContext(BoostWalletContext);
  const wallet = own ?? shared;
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const run = useRef("");
  if (!run.current) run.current = newBoostId();
  const [priceLoader] = useState(createBoostPriceLoader);
  // A purchase keeps its key until the server answers, so a lost reply cannot charge twice.
  const keys = useRef<Partial<Record<BoostId, string>>>({});
  const busy = useRef(false);
  const shortTaps = useRef<Partial<Record<BoostId, number>>>({});
  const [used, setUsed] = useState<Partial<Record<BoostId, number>>>({});
  const [pending, setPending] = useState<BoostId | null>(null);
  const [message, setMessage] = useState("");
  const [prices, setPrices] = useState(BOOST_PRICES_AC);
  const pricesRef = useRef(prices);
  pricesRef.current = prices;

  // Ignore a delayed reply after a restart or a more recent price correction.
  const loadPrices = useCallback(async () => {
    const current = walletRef.current;
    if (!current) return;
    try {
      const response = apiRequest<{ catalog?: unknown }>(current.apiBase, "/api/wallet/boosts", {
        headers: current.headers(), cache: "no-store",
      });
      await priceLoader.load(game, response, setPrices);
    } catch {
      // Keep the last known prices. The server refuses a purchase made at a stale one.
    }
  }, [game, priceLoader]);

  const newRun = useCallback(() => {
    run.current = newBoostId();
    priceLoader.invalidate();
    keys.current = {};
    setUsed({});
    setMessage("");
    walletRef.current?.refresh();
  }, [priceLoader]);

  const buy = useCallback(async (boost: BoostId, apply: () => void) => {
    const current = walletRef.current;
    if (!current || busy.current) return;
    busy.current = true;
    setPending(boost);
    setMessage("");
    const runId = run.current;
    const key = (keys.current[boost] ??= newBoostId());
    try {
      const result = await apiRequest<{ balance: number; uses: number }>(current.apiBase, "/api/wallet/boosts/spend", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...current.headers() },
        body: JSON.stringify({ game, boost, run_id: runId, key, shown_cost: pricesRef.current[boost] }),
      });
      current.setBalance(result.balance);
      if (run.current !== runId) return;
      delete keys.current[boost];
      setUsed(previous => ({ ...previous, [boost]: result.uses }));
      apply();
    } catch (error) {
      const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
      if (refused) {
        delete keys.current[boost];
        current.refresh();
        void loadPrices();
        setMessage(error.detail);
      } else {
        setMessage("Couldn't reach the wallet. Tap again; you won't be charged twice.");
      }
    } finally {
      busy.current = false;
      setPending(null);
    }
  }, [game, loadPrices]);

  // Developers price boosts from what players could not afford. Fire and forget: play never waits on it.
  const lowAcTap = useCallback((boost: BoostId) => {
    const current = walletRef.current;
    const now = Date.now();
    if (!current || now - (shortTaps.current[boost] ?? -LOW_AC_TAP_GAP_MS) < LOW_AC_TAP_GAP_MS) return;
    shortTaps.current[boost] = now;
    apiRequest(current.apiBase, "/api/wallet/boosts/low-ac-tap", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...current.headers() },
      body: JSON.stringify({ game, boost }),
    }).catch(() => {});
  }, [game]);

  return { game, runId: run.current, prices, loadPrices, used, pending, message, balance: wallet?.balance ?? null, newRun, buy, lowAcTap };
}
