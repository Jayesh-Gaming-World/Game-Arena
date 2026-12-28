// Local checkpoint state only. Never use this for leaderboard scores or currency.
export type CampaignProgress = { version: 1; unlocked: number; completed: boolean };
export const initialProgress: CampaignProgress = { version: 1, unlocked: 0, completed: false };
export function progressKey(id: string, owner: string) {
  return "arena-story-v1:" + encodeURIComponent(owner) + ":" + encodeURIComponent(id);
}
export function parseProgress(raw: string | null, length: number): CampaignProgress {
  try {
    const p = raw && JSON.parse(raw);
    if (p && p.version === 1 && Number.isInteger(p.unlocked) && p.unlocked >= 0 &&
        p.unlocked < length && typeof p.completed === "boolean" &&
        (!p.completed || p.unlocked === length - 1)) return p;
  } catch { /* malformed/old save must not unlock any chapter */ }
  return initialProgress;
}
export function finishChapter(p: CampaignProgress, level: number, length: number): CampaignProgress {
  if (!Number.isInteger(level) || level < 0 || level > p.unlocked || level >= length) return p;
  return { version: 1, unlocked: Math.max(p.unlocked, Math.min(level + 1, length - 1)),
    completed: p.completed || level === length - 1 };
}
