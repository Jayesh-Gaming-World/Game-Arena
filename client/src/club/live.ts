import { apiRequest, isApiError } from "../api";
import type { Frame, SharedTable } from "./table";

// One outstanding request at a time. The same sequence survives a lost socket
// response, so a shot is safe to retry through the HTTP fallback.
export function connectTable(
  base: string,
  headers: Record<string, string>,
  room: string,
  ticket: string,
  table: SharedTable,
  onFrame: (frame: Frame) => void,
  onError: (fatal: boolean) => void,
) {
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout>,
    timeout: ReturnType<typeof setTimeout>;
  let stopped = false,
    busy = false,
    useHTTP = false,
    sent = 0;
  let abort: AbortController | undefined;
  const root =
    base || (typeof window !== "undefined" ? window.location.origin : "");
  function dispose() {
    clearTimeout(timer);
    clearTimeout(timeout);
    abort?.abort();
    const old = ws;
    ws = undefined;
    old?.close();
    busy = false;
  }
  function stop() {
    stopped = true;
    dispose();
  }
  function failed(fatal = false) {
    if (stopped) return;
    if (fatal) {
      stop();
      onError(true);
      return;
    }
    const wasSocket = !!ws;
    dispose();
    // Keep a working fallback for the rest of this match. A second
    // handshake on a host without sockets can stall an entire rally.
    useHTTP = true;
    if (!wasSocket) onError(false);
    timer = setTimeout(send, wasSocket ? 0 : 450);
  }
  function receive(frame: Frame) {
    if (stopped) return;
    clearTimeout(timeout);
    busy = false;
    const now = performance.now();
    const accepted = table.receive(frame, now, now - sent);
    if (accepted !== false) onFrame(frame);
    if (frame.phase === "end") {
      stop();
      return;
    }
    const delay =
      frame.phase === "countdown"
        ? 160
        : frame.paused
          ? 220
          : table.match.kind === "pool" && frame.table.phase === "ready"
            ? 88
            : ws
              ? 32
              : 80;
    timer = setTimeout(send, Math.max(0, delay - (now - sent)));
  }
  function open() {
    const socket = new WebSocket(
      root.replace(/^http/, "ws").replace(/\/$/, "") + "/ws/club",
    );
    ws = socket;
    timeout = setTimeout(() => failed(), 1600);
    socket.onopen = () => {
      if (ws !== socket) return;
      clearTimeout(timeout);
      socket.send(
        JSON.stringify({
          authorization: headers.Authorization,
          guest: headers["X-Guest-Id"],
        }),
      );
      send();
    };
    socket.onmessage = (event) => {
      if (ws !== socket) return;
      try {
        receive(JSON.parse(event.data));
      } catch {
        failed();
      }
    };
    socket.onclose = (e) => {
      if (ws === socket) failed(e.code === 4403 || e.code === 4404);
    };
    socket.onerror = () => {
      if (ws === socket) failed();
    };
  }
  function send() {
    if (stopped || busy) return;
    clearTimeout(timer);
    try {
      if (!ws && !useHTTP && root && typeof WebSocket !== "undefined") {
        open();
        return;
      }
      if (ws && ws.readyState !== 1) return;
      busy = true;
      sent = performance.now();
      const body = JSON.stringify({ room, ticket, ...table.pending });
      if (ws) {
        timeout = setTimeout(() => failed(), 1800);
        ws.send(body);
      } else {
        const controller = new AbortController();
        abort = controller;
        timeout = setTimeout(() => controller.abort(), 2200);
        void apiRequest<Frame>(base, "/api/club/live", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body,
          signal: controller.signal,
        })
          .then(receive)
          .catch((e) =>
            failed(isApiError(e) && [401, 403, 404, 422].includes(e.status)),
          );
      }
    } catch {
      failed();
    }
  }
  send();
  return { stop, send };
}
