import { useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { apiRequest, ApiError } from "../api";
import { BoostWalletContext } from "../boosts/useBoosts";
import { carById, newGarage, readGarage, type Car } from "./catalog";

const URL = "/api/wallet/turbo/garage";

export type Garage = ReturnType<typeof useGarage>;

/** The player's Turbo Rush cars. Until the server answers, everyone drives the starter car. */
export function useGarage(active = true) {
  const wallet = useContext(BoostWalletContext);
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  // A signed-in web wallet uses an HttpOnly cookie, not an Authorization header.
  const owner = JSON.stringify([wallet?.apiBase, wallet?.ownerKey ?? wallet?.headers()]);
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const [state, setState] = useState(newGarage);
  const [loading, setLoading] = useState(active);
  const [busy, setBusy] = useState<Car["id"] | null>(null);
  const [message, setMessage] = useState("");
  const working = useRef<number | null>(null);
  // Counts requests, so a slow read cannot undo a purchase made after it.
  const latest = useRef(0);

  const send = useCallback(async (path: string, body?: object, signal?: AbortSignal) => {
    const current = walletRef.current;
    if (!current) return;
    const asked = ownerRef.current;
    const request = ++latest.current;
    const reply = readGarage(await apiRequest<unknown>(current.apiBase, URL + path, body ? {
      method: "POST",
      headers: { "Content-Type": "application/json", ...current.headers() },
      body: JSON.stringify(body),
    } : { headers: current.headers(), cache: "no-store", signal }));
    // Ignore a reply for a wallet the player has since signed out of.
    if (asked !== ownerRef.current || request !== latest.current) return;
    if (!reply) throw new Error("Invalid garage reply");
    setState(reply);
    if (body) walletRef.current?.setBalance(reply.balance);
  }, []);

  const load = useCallback((keepMessage = false) => {
    if (working.current !== null) return;
    if (!walletRef.current || walletRef.current.ownerKey === null) {
      setLoading(false);
      return;
    }
    const asked = ownerRef.current;
    const request = latest.current + 1;
    const current = () => asked === ownerRef.current && request === latest.current;
    setLoading(true);
    if (!keepMessage) setMessage("");
    // A race should still be playable offline; don't wait indefinitely for the garage.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    void send("", undefined, controller.signal).catch(() => {
      if (current() && !keepMessage) setMessage("Couldn't load your cars. You can still race.");
    }).finally(() => {
      clearTimeout(timeout);
      if (current()) setLoading(false);
    });
  }, [send]);

  useLayoutEffect(() => {
    latest.current++;
    working.current = null;
    setState(newGarage());
    setMessage("");
    setBusy(null);
    setLoading(false);
  }, [owner]);

  // A parked race stays mounted while the player shops in the lobby. Refresh
  // when it is shown again, but don't replace the car captured by a live run.
  useLayoutEffect(() => {
    if (active) load();
  }, [active, owner, load]);

  useLayoutEffect(() => () => {
    latest.current++;
    working.current = null;
  }, []);

  const change = useCallback(async (car: Car, path: string, body: object) => {
    if (working.current !== null || !walletRef.current || walletRef.current.ownerKey === null) return;
    const asked = ownerRef.current;
    const request = latest.current + 1;
    working.current = request;
    setLoading(false);
    setBusy(car.id);
    setMessage("");
    let refused = false;
    try {
      await send(path, body);
    } catch (error) {
      if (asked !== ownerRef.current || request !== latest.current) return;
      refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
      setMessage(refused && error instanceof ApiError ? error.detail : "Couldn't reach the garage. Tap again; you won't be charged twice.");
      if (refused) walletRef.current?.refresh();
    } finally {
      if (working.current === request && asked === ownerRef.current) {
        working.current = null;
        setBusy(null);
        if (refused) load(true);
      }
    }
  }, [send, load]);

  return {
    state,
    car: carById(state, state.equipped),
    balance: wallet?.balance ?? state.balance,
    loading,
    busy,
    message,
    load,
    buy: (car: Car) => change(car, "/buy", { car: car.id, shown_cost: car.cost }),
    drive: (car: Car) => change(car, "/drive", { car: car.id }),
  };
}
