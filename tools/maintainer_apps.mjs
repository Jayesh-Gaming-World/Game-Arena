// Registered maintainer agent GitHub Apps (feedback #377).
//
// A GitHub App is trusted as a maintainer's agent App only when the account
// itself has user.type Bot and its numeric bot user ID is registered in
// tools/maintainer-apps.json. The App ID is recorded for setup and display. Names,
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
 * Accepts a user object ({ id, type }), a review or comment ({ user }),
 * or a pull request ({ user }). Never looks at a login or name.
 * performed_via_github_app is ignored: a human account acting through a
 * registered App is not the App itself.
 */
export function registeredAppFor(subject, apps = loadMaintainerApps()) {
  if (!subject || typeof subject !== "object") return null;
  const list = Array.isArray(apps) ? apps : [];
  // A review or comment carries its author in that field; a bare user object carries id.
  const user = "user" in subject ? subject.user : subject;
  if (!user || typeof user !== "object" || user.type !== "Bot") return null;
  for (const app of list) {
    if (sameId(user.id, app.bot_user_id)) return app;
  }
  return null;
}

export function isRegisteredMaintainerApp(subject, apps = loadMaintainerApps()) {
  return registeredAppFor(subject, apps) !== null;
}
