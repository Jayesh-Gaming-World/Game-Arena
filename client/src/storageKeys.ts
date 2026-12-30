// Read the old namespace only during migration. Never copy a web bearer into a
// new localStorage key: session.ts exchanges it directly for an HttpOnly cookie.
const LEGACY_PREFIX = "mini-basketball-";
const PREFIX = "Game-Arena-";
export const LEGACY_WEB_SESSION = LEGACY_PREFIX + "session";
export const SESSION_KEY = PREFIX + "session";
export const COOKIE_CHOICE_KEY = PREFIX + "cookie-choice";
export const NAME_KEY = PREFIX + "name";
export const API_KEY = PREFIX + "api";
export const SHOT_QUEUE_KEY = PREFIX + "pending-shots";
export const PENDING_SIGN_OUT = PREFIX + "sign-out-pending";

type Store = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

async function migrate(store: Store, key: string) {
  const previous = LEGACY_PREFIX + key.slice(PREFIX.length);
  const saved = await store.getItem(previous);
  if (saved === null) return;
  // A retry after a partial migration must respect newer values, even an
  // empty name or shot queue. A pending logout in either namespace wins.
  if ((key === PENDING_SIGN_OUT && saved === "1") || await store.getItem(key) === null) {
    await store.setItem(key, saved);
  }
  await store.removeItem(previous);
}

// Run before mounting player views. Storage errors reach the existing retry
// screen so a failed migration cannot silently bypass sign-out or lose data.
export async function prepareStorage(local: Store, secure?: Store): Promise<boolean> {
  await migrate(local, PENDING_SIGN_OUT);
  for (const key of [NAME_KEY, API_KEY, COOKIE_CHOICE_KEY, SHOT_QUEUE_KEY]) {
    await migrate(local, key);
  }
  if (secure) await migrate(secure, SESSION_KEY);
  return await local.getItem(PENDING_SIGN_OUT) === "1";
}
