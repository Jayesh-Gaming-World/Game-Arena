// Playwright init script. Capture the document number before application code
// runs. Reload keeps the same tab (and presence session), so neither identifies
// a keepalive request which outlives the document that sent it.
export function tagStartupHeartbeats(tab = window) {
  const key = "startup-fixture-document";
  const id = String(Number(tab.sessionStorage.getItem(key)) + 1);
  tab.sessionStorage.setItem(key, id);
  const send = tab.fetch.bind(tab);
  tab.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, tab.location.href);
    if (url.origin !== tab.location.origin || url.pathname !== "/api/presence/heartbeat") {
      return send(input, init);
    }
    const headers = new Headers(init?.headers ?? input.headers);
    headers.set("X-Startup-Document", id);
    return send(input, { ...init, headers });
  };
}
