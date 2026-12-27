// Bounded public release evidence; never log response bodies, cookies or query values.
const headersAllowed = ["cache-control", "age", "x-vercel-cache", "x-vercel-id", "content-type"];

export function documentEvidence(html) {
  return {
    buildId: /<meta name="arena-build" content="([A-Za-z0-9%._:-]{1,200})"\s*\/?>/.exec(html)?.[1] ?? null,
    entries: [...new Set([...html.matchAll(/<script src="(\/_expo\/static\/js\/web\/[\w.-]+\.js)" defer><\/script>/g)].map(([, path]) => path))],
  };
}

export function responseEvidence(rawUrl, status, headers) {
  const url = new URL(rawUrl);
  return {
    path: url.pathname,
    retry: url.searchParams.has("__arena_retry"),
    status,
    headers: Object.fromEntries(headersAllowed.filter(name => typeof headers[name] === "string")
      .map(name => [name, headers[name].slice(0, 256).replace(/[\u0000-\u001f\u007f]/g, " ")])),
  };
}

// Passive diagnostics: capture each original/retry document and entry response,
// then allow document-body reads a bounded time to settle without changing smoke assertions.
export function observeReleaseResponses(page, site, emit = console.log) {
  const origin = new URL(site).origin;
  const pending = [];
  const observe = response => {
    try {
      const url = new URL(response.url());
      if (url.origin !== origin) return;
      const request = response.request();
      const document = request.isNavigationRequest() && request.frame() === page.mainFrame();
      const entry = /^\/_expo\/static\/js\/web\/[\w.-]+\.js$/.test(url.pathname);
      const missingAsset = response.status() >= 400 && /^\/(assets|_expo)\//.test(url.pathname);
      if (!document && !entry && !missingAsset) return;
      const evidence = responseEvidence(response.url(), response.status(), response.headers());
      emit("Release response", { kind: document ? "document" : "asset", ...evidence });
      if (document && response.ok()) {
        pending.push(Promise.resolve().then(() => response.text()).then(html => {
          emit("Release document", { ...evidence, ...documentEvidence(html) });
        }).catch(() => emit("Release document", { ...evidence, bodyUnavailable: true })));
      }
    } catch { /* Diagnostics must not change probe outcomes. */ }
  };
  page.on("response", observe);
  return async () => {
    page.off("response", observe);
    let timer;
    await Promise.race([Promise.allSettled(pending), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
    clearTimeout(timer);
  };
}
