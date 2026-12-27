import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiRequest, ApiError } from "../api";
import { BoostWalletContext } from "../boosts/useBoosts";
import { carById, newGarage, readGarage, type Car } from "./catalog";

const URL = "/api/wallet/turbo/garage";

export type Garage = ReturnType<typeof useGarage>;

/** The player's Turbo Rush cars. Until the server answers, everyone drives the starter car. */
export function useGarage() {
  const wallet = useContext(BoostWalletContext);
  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const owner = JSON.stringify(wallet?.headers() ?? {});
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const [state, setState] = useState(newGarage);
  const [busy, setBusy] = useState<Car["id"] | null>(null);
  const [message, setMessage] = useState("");
  const working = useRef(false);
  // Counts requests, so a slow read cannot undo a purchase made after it.
  const latest = useRef(0);

  const send = useCallback(async (path: string, body?: object) => {
    const current = walletRef.current;
    if (!current) return;
    const asked = ownerRef.current;
    const request = ++latest.current;
    const reply = readGarage(await apiRequest<unknown>(current.apiBase, URL + path, body ? {
      method: "POST",
      headers: { "Content-Type": "application/json", ...current.headers() },
      body: JSON.stringify(body),
    } : { headers: current.headers(), cache: "no-store" }));
    // Ignore a reply for a wallet the player has since signed out of.
    if (!reply || asked !== ownerRef.current || request !== latest.current) return;
    setState(reply);
    if (body) walletRef.current?.setBalance(reply.balance);
  }, []);

  const load = useCallback(() => {
    if (ownerRef.current === "{}" || working.current) return;
    send("").catch(() => setMessage("Couldn't load your cars. You can still race."));
  }, [send]);

  useEffect(() => {
    setState(newGarage());
    setMessage("");
    load();
  }, [owner, load]);

  const change = useCallback(async (car: Car, path: string, body: object) => {
    if (working.current) return;
    working.current = true;
    setBusy(car.id);
    setMessage("");
    try {
      await send(path, body);
    } catch (error) {
      const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
      setMessage(refused ? error.detail : "Couldn't reach the garage. Tap again; you won't be charged twice.");
      if (refused) {
        walletRef.current?.refresh();
        send("").catch(() => {});
      }
    } finally {
      working.current = false;
      setBusy(null);
    }
  }, [send]);

  return {
    state,
    car: carById(state, state.equipped),
    balance: wallet?.balance ?? state.balance,
    busy,
    message,
    load,
    buy: (car: Car) => change(car, "/buy", { car: car.id, shown_cost: car.cost }),
    drive: (car: Car) => change(car, "/drive", { car: car.id }),
  };
}
