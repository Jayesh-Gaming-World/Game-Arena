// Registered maintainer agent GitHub Apps (feedback #377).
//
// A GitHub App is trusted as a maintainer's agent App only when its numeric
// App ID or bot user ID is registered in tools/maintainer-apps.json. Names,
// slugs and logins are display only: App names are global, so anyone can
// register an App whose name looks like "<maintainer login>-<AI tool>".
// A missing, unreadable or malformed registry trusts no App (fail closed).

import { readFileSync } from "node:fs";

export const REGISTRY_PATH = new URL("./maintainer-apps.json", import.meta.url);

const positiveId = (v) => {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
  const s = String(v ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(s) ? s.replace(/^0+/, "") : null;
};
const sameId = (a, b) => {
  const x = positiveId(a);
  const y = positiveId(b);
  return x !== null && y !== null && String(x) === String(y);
};

/** Registered apps, or [] when the registry cannot be read or is malformed. */
export function loadMaintainerApps(path = REGISTRY_PATH) {
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(data?.apps)) return [];
    return data.apps.filter((a) => a && typeof a === "object" && String(a.maintainer ?? "").trim());
  } catch {
    return [];
  }
}

/**
 * The registry entry for a GitHub account or review, or null.
 * Accepts a user object ({ id }), a review or comment ({ user, performed_via_github_app }),
 * or a pull request ({ user }). Never looks at a login or name.
 */
export function registeredAppFor(subject, apps = loadMaintainerApps()) {
  if (!subject || typeof subject !== "object") return null;
  const list = Array.isArray(apps) ? apps : [];
  // A review or comment carries its author in `user`; a bare user object carries `id`.
  const userId = "user" in subject ? subject.user?.id : subject.id;
  const viaAppId = subject.performed_via_github_app?.id;
  for (const app of list) {
    if (sameId(userId, app.bot_user_id) || sameId(viaAppId, app.app_id)) return app;
  }
  return null;
}

export function isRegisteredMaintainerApp(subject, apps = loadMaintainerApps()) {
  return registeredAppFor(subject, apps) !== null;
}
