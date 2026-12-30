#!/usr/bin/env node
// Registered maintainer agent GitHub Apps (feedback #377).
//
// The trusted registry is the private maintainer_apps table in Neon, read
// through the production backend. A GitHub App is trusted only when the
// account itself has user.type Bot and its numeric bot user ID is registered.
// Names, slugs and logins are display only.
//
// A missing secret, a network error, a non-200 response, an empty list or a
// malformed response trusts no App (fail closed). There is no repository
// fallback.

import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MAINTAINER_APPS_URL = "https://game-arena-live.vercel.app/api/ci/maintainer-apps";

let loaded = [];

const positiveId = (v) => {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? String(v) : null;
  if (typeof v === "string" && /^[1-9][0-9]{0,19}$/.test(v)) return v;
  return null;
};

/** Parse the backend response. Returns [] for an empty or malformed response. */
export function parseMaintainerApps(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.apps)) return [];
  const apps = [];
  const seen = new Set();
  for (const a of data.apps) {
    if (!a || typeof a !== "object" || Array.isArray(a)) return [];
    if (!Number.isSafeInteger(a.bot_user_id) || a.bot_user_id <= 0) return [];
    if (typeof a.maintainer_login !== "string" || !a.maintainer_login.trim()) return [];
    if (a.active !== undefined && a.active !== true) return [];
    const key = String(a.bot_user_id);
    if (seen.has(key)) return [];
    seen.add(key);
    apps.push({ bot_user_id: a.bot_user_id, maintainer: a.maintainer_login.trim() });
  }
  return apps;
}

/** Fetch the registered Apps. Never throws; any failure returns []. */
export async function fetchMaintainerApps({
  env = process.env,
  fetchImpl = globalThis.fetch,
  log = (message) => console.error("::warning title=maintainer-apps::" + message),
  timeoutMs = 10000,
} = {}) {
  const fail = (reason) => {
    log("No maintainer App is trusted: " + reason + ".");
    return [];
  };
  const token = env.MAINTAINER_APPS_CI_TOKEN || "";
  if (!token) return fail("MAINTAINER_APPS_CI_TOKEN is not set");
  try {
    const res = await fetchImpl(MAINTAINER_APPS_URL, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) return fail("the backend answered HTTP " + res.status);
    let data;
    try {
      data = await res.json();
    } catch {
      return fail("the backend response is not JSON");
    }
    const apps = parseMaintainerApps(data);
    return apps.length ? apps : fail("the backend returned an empty or malformed list");
  } catch {
    return fail("the backend could not be reached");
  }
}

/** Store the list fetched by this process. Only validated entries are kept. */
export function setMaintainerApps(apps) {
  loaded = Array.isArray(apps) ? apps : [];
}

/** The list fetched earlier in this process, or [] when nothing was fetched. */
export function loadMaintainerApps() {
  return loaded;
}

/** Fetch and store the list for the synchronous helpers. */
export async function refreshMaintainerApps(options = {}) {
  setMaintainerApps(await fetchMaintainerApps(options));
  return loaded;
}

/**
 * The registry entry for a GitHub account or review, or null.
 * Accepts a user object ({ id, type }), a review or comment ({ user }),
 * or a pull request ({ user }). Never looks at a login or name.
 * performed_via_github_app is ignored: a human account acting through a
 * registered App is not the App itself.
 */
export function registeredAppFor(subject, apps = loadMaintainerApps()) {
  if (!subject || typeof subject !== "object") return null;
  const list = Array.isArray(apps) ? apps : [];
  const user = "user" in subject ? subject.user : subject;
  if (!user || typeof user !== "object" || user.type !== "Bot") return null;
  const id = positiveId(user.id);
  if (id === null) return null;
  for (const app of list) {
    if (positiveId(app?.bot_user_id) === id) return app;
  }
  return null;
}

export function isRegisteredMaintainerApp(subject, apps = loadMaintainerApps()) {
  return registeredAppFor(subject, apps) !== null;
}

async function main() {
  const out = process.argv[2];
  if (!out) {
    console.error("usage: maintainer_apps.mjs <output.json>");
    process.exit(2);
  }
  const apps = await fetchMaintainerApps();
  writeFileSync(out, JSON.stringify({
    apps: apps.map((a) => ({ bot_user_id: a.bot_user_id, maintainer_login: a.maintainer })),
  }) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
