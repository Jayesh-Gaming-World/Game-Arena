import { CARS } from "../garage/catalog.ts";

/**
 * Arena Boosts: optional Solo-only help bought with AC. The server (backend/app/boosts.py)
 * owns the prices and run limits; this copy is for display and is checked against it in tests.
 * These are the default prices. Developers can override them, so the chips load the live ones.
 */
export type BoostId = "aim_zoom" | "power_boost" | "retry_shot" | "extra_life";
export type BoostGame =
  | "basketball" | "bullseye" | "galaxy_blitz" | "turbo_rush" | "penalty_kings" | "strike_zone"
  | "cricket_smash" | "hyper_puck" | "hyper_puck_v2" | "pool_masters" | "spin_clash" | "arrow_legends" | "mini_golf_paradise";

export const BOOST_PRICES_AC: Record<BoostId, number> = { aim_zoom: 1, power_boost: 1, retry_shot: 1, extra_life: 1 };
export const BOOST_RUN_CAPS: Record<BoostId, number> = { aim_zoom: 1, power_boost: 1, retry_shot: 2, extra_life: 1 };

type Entry = { name: string; hint: string };

export const GAME_BOOSTS: Record<BoostGame, Partial<Record<BoostId, Entry>>> = {
  basketball: {
    retry_shot: { name: "Retry", hint: "Take your last missed shot again" },
    power_boost: { name: "Hot Hand", hint: "Pulls power toward the sweet spot for 3 shots" },
  },
  bullseye: {
    retry_shot: { name: "Retry", hint: "Take your last dart back" },
    aim_zoom: { name: "Aim Zoom", hint: "Zoomed, steadier aim for 2 darts" },
  },
  galaxy_blitz: {
    extra_life: { name: "Extra Life", hint: "Restore one hull point" },
    power_boost: { name: "Overcharge", hint: "Spread and rapid fire together" },
  },
  turbo_rush: {
    extra_life: { name: "Extra Life", hint: "Repair one crash, or drive on from a wreck" },
    power_boost: { name: "Nitro", hint: "A full nitro tank that stays full for 8 seconds" },
  },
  penalty_kings: {
    retry_shot: { name: "Retry", hint: "Take your last missed kick again" },
    power_boost: { name: "Sweet Strike", hint: "Power lands in the green for 2 kicks" },
  },
  strike_zone: {
    retry_shot: { name: "Retry", hint: "Bowl your last open ball again" },
    power_boost: { name: "Power Ball", hint: "A heavier, wider ball for 2 rolls" },
  },
  cricket_smash: {
    retry_shot: { name: "Retry", hint: "Replay the last ball" },
    power_boost: { name: "Power Bat", hint: "Harder hits for your next 3 balls at bat" },
  },
  hyper_puck: { extra_life: { name: "Goal Save", hint: "Wipe one CPU goal" } },
  hyper_puck_v2: { extra_life: { name: "Goal Save", hint: "Wipe one CPU goal" } },
  pool_masters: { retry_shot: { name: "Retry", hint: "Rewind your last turn and the CPU reply" } },
  spin_clash: { extra_life: { name: "Point Save", hint: "Wipe one CPU point" } },
  arrow_legends: { retry_shot: { name: "Retry", hint: "Shoot your last arrow again" } },
  mini_golf_paradise: { retry_shot: { name: "Retry", hint: "Take your last stroke again" } },
};

export function boostIds(game: BoostGame): BoostId[] {
  return Object.keys(GAME_BOOSTS[game]) as BoostId[];
}

export type BoostStatus = { disabled: boolean; note: string };

export type BoostSpend = { game: string; boost: string; cost_ac: number; created_at: string };

/** One line of the Arena Boosts history in the AC dialog. */
export function describeSpend({ game, boost, cost_ac }: BoostSpend): string {
  const car = CARS.find(item => boost === "car_" + item.id);
  if (car) return `${car.name} · Turbo Rush garage · −${cost_ac} AC`;
  const name = GAME_BOOSTS[game as BoostGame]?.[boost as BoostId]?.name ?? "Boost";
  const title = game === "basketball" ? "Fast Hoops" : game.split("_").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return `${name} · ${title} · −${cost_ac} AC`;
}

/** What a chip says and whether it can be pressed. */
export function boostStatus({ boost, balance, used, ready, active = 0, pending = false, blocked = false, price = BOOST_PRICES_AC[boost] }: {
  boost: BoostId; balance: number; used: number; ready: boolean; active?: number; pending?: boolean; blocked?: boolean; price?: number;
}): BoostStatus {
  const left = Math.max(0, BOOST_RUN_CAPS[boost] - used);
  if (pending) return { disabled: true, note: "Buying…" };
  if (active > 0) return { disabled: true, note: `Active · ${active}` };
  if (left === 0) return { disabled: true, note: "Used up" };
  if (balance < price) return { disabled: true, note: `Need ${price - balance} more AC` };
  return { disabled: blocked || !ready, note: `${left} left` };
}

/** True when AC is the only thing stopping a purchase, so a tap is demand the price turned away. */
export function isShortOfAc({ boost, balance, used, active = 0, pending = false, locked = false, price = BOOST_PRICES_AC[boost] }: {
  boost: BoostId; balance: number; used: number; active?: number; pending?: boolean; locked?: boolean; price?: number;
}): boolean {
  return !locked && !pending && active <= 0 && used < BOOST_RUN_CAPS[boost] && balance < price;
}

/** One report for a boost in this long, matching what the server counts. */
export const LOW_AC_TAP_GAP_MS = 60_000;

export function newBoostId(random: () => number = Math.random): string {
  return `${Date.now().toString(36)}-${random().toString(36).slice(2, 10).padEnd(8, "0")}`;
}

/** This game's live prices from the wallet's boost catalog, over the defaults. */
export function livePrices(game: BoostGame, catalog: unknown): Record<BoostId, number> {
  const prices = { ...BOOST_PRICES_AC };
  const items = (catalog as Partial<Record<string, unknown>> | null | undefined)?.[game];
  if (!Array.isArray(items)) return prices;
  for (const item of items as { boost?: string; cost?: unknown }[]) {
    if (item?.boost && item.boost in prices && Number.isInteger(item.cost) && (item.cost as number) > 0) {
      prices[item.boost as BoostId] = item.cost as number;
    }
  }
  return prices;
}

/** One per game session. Only the newest request in the current run may change the display. */
export function createBoostPriceLoader() {
  let latest = 0;
  return {
    invalidate() { latest++; },
    async load(game: BoostGame, response: Promise<{ catalog?: unknown }>, show: (prices: Record<BoostId, number>) => void) {
      const request = ++latest;
      const { catalog } = await response;
      if (request === latest) show(livePrices(game, catalog));
    },
  };
}
