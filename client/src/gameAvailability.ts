import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "./api";
import { markStartup } from "./startupTiming";
import { gameLinkFromUrl, parseGameAvailability, type GameAvailability, type GameStatus } from "./gameAvailabilityModel";

export type { GameStatus } from "./gameAvailabilityModel";

const REFRESH_MS = 15_000;
// Allow the server’s 10s cold-start window, then offer Retry before the next poll.
const REQUEST_TIMEOUT_MS = 11_000;
const RETURN_GAME_KEY = "arena-sign-in-return-game";

export function initialGameLink(): string | null {
  if (typeof window === "undefined" || !window.location) return null;
  const linked = gameLinkFromUrl(window.location.href);
  if (linked !== null) return linked;
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.slice(1));
  if (!query.has("state") && !hash.has("state")) return null;
  try { return window.sessionStorage.getItem(RETURN_GAME_KEY); } catch { return null; }
}

export function rememberGameLink(slug: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (slug === null) window.sessionStorage.removeItem(RETURN_GAME_KEY);
    else window.sessionStorage.setItem(RETURN_GAME_KEY, slug);
  } catch { /* Sign-in still works when storage is disabled. */ }
}

export function replaceGameLink(slug: string | null) {
  if (typeof window === "undefined" || !window.location || !window.history) return;
  const url = new URL(window.location.href);
  if (slug === null) url.searchParams.delete("game");
  else url.searchParams.set("game", slug);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}

export function useGameAvailability(apiBase: string, slugs: readonly string[]) {
  const [snapshot, setSnapshot] = useState<{ apiBase: string; games: GameAvailability } | null>(null);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const deadline = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      markStartup("catalog-request");
      const data = await apiRequest<unknown>(apiBase, "/api/games/status", { signal: controller.signal });
      const games = parseGameAvailability(data, slugs);
      if (request.current !== controller) return;
      markStartup("catalog-settled");
      markStartup("catalog-ready");
      setSnapshot(current => current?.apiBase === apiBase && slugs.every(slug => games[slug] === current.games[slug])
        ? current : { apiBase, games });
      setError(false);
    } catch {
      if (request.current === controller) {
        markStartup("catalog-settled");
        setError(true);
      }
    } finally {
      clearTimeout(deadline);
      if (request.current === controller) request.current = null;
    }
  }, [apiBase, slugs]);

  useEffect(() => {
    const update = () => { void refresh(); };
    update();
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) update();
    }, REFRESH_MS);
    const onVisibility = () => { if (document.visibilityState === "visible") update(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  function onGameStatusChange(slug: string, status: GameStatus) {
    if (!slugs.includes(slug)) return;
    setSnapshot(current => current?.apiBase === apiBase
      ? { apiBase, games: { ...current.games, [slug]: status } } : current);
    void refresh();
  }

  return { games: snapshot?.apiBase === apiBase ? snapshot.games : null, error, refresh, onGameStatusChange };
}
