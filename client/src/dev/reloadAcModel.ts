// Pure data rules for the developer Reload AC page. No React or DOM, so Node tests can load it.
export const MAX_RELOAD_AC = 10_000;
export const MAX_NOTE_LENGTH = 160;
export const PRESET_AC = [100, 500, 1_000] as const;
export const HISTORY_SHOWN = 25;

export type ReloadUser = {
  user_id: number;
  display_name: string;
  email: string | null;
  providers: string[];
  balance: number;
  is_self: boolean;
};

export type ReloadEntry = {
  id: number;
  admin_email: string;
  target_user_id: number | null;
  target_name: string | null;
  target_email: string | null;
  amount_ac: number;
  balance_after: number;
  note: string | null;
  created_at: string;
};

export type ReloadResult = {
  target_user_id: number;
  wallet_id: number;
  balance: number;
  amount_ac: number;
  is_self: boolean;
  reload: ReloadEntry;
};

/** A whole number of AC from 1 to the limit, or null. */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  return amount >= 1 && amount <= MAX_RELOAD_AC ? amount : null;
}

export const formatAc = (amount: number) => amount.toLocaleString("en-US");

export const providerNames = (providers: string[]) =>
  providers.map(provider => provider.charAt(0).toUpperCase() + provider.slice(1)).join(", ");

export function applyReload(users: ReloadUser[], result: ReloadResult): ReloadUser[] {
  return users.map(user => (user.user_id === result.target_user_id ? { ...user, balance: result.balance } : user));
}

export function prependReload(entries: ReloadEntry[], entry: ReloadEntry): ReloadEntry[] {
  return [entry, ...entries.filter(item => item.id !== entry.id)].slice(0, HISTORY_SHOWN);
}
