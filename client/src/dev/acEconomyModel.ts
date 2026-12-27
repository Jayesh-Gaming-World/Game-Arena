// Pure data rules of the developer AC Economy page. No React or DOM, so Node tests can load it.
import { gameTitle } from "./arenaBoostModel.ts";

export type Period = "24h" | "7d" | "30d" | "all";
export const PERIODS: { id: Period; label: string }[] = [
  { id: "24h", label: "24h" }, { id: "7d", label: "7d" }, { id: "30d", label: "30d" }, { id: "all", label: "All" },
];

export type BoostSignal = "raise_cost" | "healthy" | "lower_cost" | "review_value" | "low_data";
export type ChallengeSignal = "too_easy" | "healthy" | "hard" | "low_data";
export type Tone = "mint" | "sky" | "amber" | "coral" | "violet" | "gold" | "muted";

export type TrendPoint = { date: string; minted: number; spent: number };
export type PriceChange = {
  changed_at: string; date: string;
  changes: { game: string; boost: string; label: string; old_cost: number; new_cost: number }[];
};
export type SourceShare = { ac: number; pct: number; claims: number };
export type GameSupply = { game: string; ac_earned: number; play_seconds: number; ac_per_10m: number | null; high_faucet: boolean };
export type WalletBucket = { bucket: string; min: number; max: number | null; players: number; pct_players: number; ac_held: number; pct_ac_held: number };
export type ChallengeSupply = {
  id: string; title: string; game: string | null; type: "daily" | "extra" | "badge"; reward_ac: number; claims: number;
  ac_minted: number; claim_rate_pct: number | null; avg_mins_to_earn: number | null; signal: ChallengeSignal;
};
export type BoostDemand = {
  game: string; boost: string; label: string; cost_ac: number; uses: number; ac_burned: number; runs: number;
  adoption_pct: number | null; mins_to_afford: number | null; low_ac_taps: number; signal: BoostSignal;
};
export type EconomyReport = {
  period: Period;
  window: { start: string; end: string; bucket: "hour" | "day" | "week"; days: number };
  kpis: {
    ac_minted: number; ac_spent: number; net_flow: number; sink_ratio: number | null;
    minted_delta_pct: number | null; spent_delta_pct: number | null; boost_purchases: number;
    earning_ease: { ac_per_10m_median: number | null; ac_per_active_player_day: number | null };
    wallet_liquidity: {
      median_balance: number | null; p90_balance: number | null; active_wallets: number; pct_can_afford_boost: number | null;
      cheapest_boost: { game: string; boost: string; label: string; cost_ac: number };
    };
  };
  trend: TrendPoint[];
  price_changes: PriceChange[];
  supply: {
    by_source: { daily_challenges: SourceShare; extra_challenges: SourceShare; badges: SourceShare };
    by_game: GameSupply[]; wallet_buckets: WalletBucket[]; per_challenge: ChallengeSupply[];
  };
  demand: { per_boost: BoostDemand[] };
};

export const DASH = "—";
export const number = (value: number) => Math.round(value).toLocaleString("en-US");
export const maybe = (value: number | null, format: (value: number) => string = number) => value === null ? DASH : format(value);
export const oneDecimal = (value: number) => (Math.round(value * 10) / 10).toLocaleString("en-US");
export const percent = (value: number) => Math.round(value) + "%";
export const signed = (value: number) => value > 0 ? "+" + number(value) : value < 0 ? "−" + number(-value) : "0";
export const gameName = (game: string | null) => game === null ? "Arena-wide" : gameTitle(game);

export function playTime(seconds: number): string {
  if (!seconds) return DASH;
  if (seconds < 3600) return Math.max(1, Math.round(seconds / 60)) + " min";
  return oneDecimal(seconds / 3600) + " h";
}

// Server days are Pacific calendar days. Format the written date, not the viewer's zone.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dayLabel = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1] + " " + Number(iso.slice(8, 10));
export const weekdayLabel = (iso: string) => WEEKDAYS[new Date(iso.slice(0, 10) + "T12:00:00Z").getUTCDay()]!;
export function hourLabel(iso: string): string {
  const hour = Number(iso.slice(11, 13));
  return (hour % 12 || 12) + (hour < 12 ? " AM" : " PM");
}
export const pointLabel = (date: string, bucket: EconomyReport["window"]["bucket"]) => bucket === "hour" ? hourLabel(date) : dayLabel(date);

export function windowLabel({ period, window }: Pick<EconomyReport, "period" | "window">): { range: string; compared: string } {
  const span = dayLabel(window.start) + " – " + dayLabel(window.end);
  if (period === "24h") return { range: "Last 24 hours · " + span, compared: "Compared with the prior 24 hours" };
  if (period === "all") return { range: "All time · " + span, compared: window.bucket === "week" ? "Weekly points" : "Daily points" };
  return { range: "Last " + window.days + " days · " + span, compared: "Compared with prior " + window.days + " days" };
}

export function delta(value: number | null): { text: string; tone: Tone } | null {
  if (value === null) return null;
  if (value === 0) return { text: "● 0%", tone: "muted" };
  return value > 0 ? { text: "▲ +" + number(value) + "%", tone: "mint" } : { text: "▼ −" + number(-value) + "%", tone: "coral" };
}

/** The healthy band of spent ÷ earned. */
export const HEALTHY_SINK = { low: 0.6, high: 0.85 };

export function sinkGauge(ratio: number | null): { fill: number; label: string; verdict: string; tone: Tone } {
  if (ratio === null) return { fill: 0, label: "No sink ratio", verdict: "Nothing minted yet", tone: "muted" };
  const fill = Math.min(100, Math.max(0, ratio * 100));
  const label = percent(ratio * 100) + " Sink Ratio";
  if (ratio < 0.3) return { fill, label, verdict: "Inflationary", tone: "coral" };
  if (ratio < HEALTHY_SINK.low) return { fill, label, verdict: "Slightly inflationary", tone: "amber" };
  if (ratio <= HEALTHY_SINK.high) return { fill, label, verdict: "Healthy loop", tone: "mint" };
  if (ratio < 1) return { fill, label, verdict: "Running low", tone: "amber" };
  return { fill, label, verdict: "Players running dry", tone: "coral" };
}

export const BOOST_SIGNALS: Record<BoostSignal, { label: string; tone: Tone; rule: string }> = {
  raise_cost: { label: "Raise cost", tone: "coral", rule: "25%+ of runs buy it while AC keeps piling up." },
  healthy: { label: "Healthy", tone: "mint", rule: "Adoption and affordability in balance." },
  lower_cost: { label: "Lower cost", tone: "amber", rule: "Low adoption, and the price turns players away." },
  review_value: { label: "Review value", tone: "violet", rule: "Low adoption though players can afford it." },
  low_data: { label: "Low data", tone: "muted", rule: "Too few runs to judge yet." },
};

export const CHALLENGE_SIGNALS: Record<ChallengeSignal, { label: string; tone: Tone; rule: string }> = {
  too_easy: { label: "Too easy", tone: "coral", rule: "Claimed by most players within a few minutes of play." },
  healthy: { label: "Healthy", tone: "mint", rule: "Reachable with steady play, not automatic." },
  hard: { label: "Hard", tone: "amber", rule: "Rarely claimed, or takes 20+ minutes." },
  low_data: { label: "Low data", tone: "muted", rule: "Fewer than 5 chances to claim so far." },
};

export const TYPE_TONES: Record<ChallengeSupply["type"], { label: string; tone: Tone }> = {
  daily: { label: "Daily", tone: "mint" }, extra: { label: "Extra", tone: "gold" }, badge: { label: "Badge", tone: "violet" },
};

/** A round axis maximum at or above the data, split into four steps. */
export function niceMax(value: number): number {
  if (value <= 0) return 100;
  const step = value / 4;
  const power = 10 ** Math.floor(Math.log10(step));
  const unit = [1, 2, 2.5, 5, 10].find(candidate => candidate * power >= step)!;
  return Math.max(4, unit * power * 4);
}

export type ChartGeometry = {
  max: number; left: number; right: number; top: number; bottom: number;
  ticks: { value: number; y: number }[];
  xs: number[]; minted: number[]; spent: number[];
  /** Indexes whose date is written under the axis. */
  labels: number[];
  /** Whether there is room to write every value on the lines. */
  values: boolean;
};

export function chartGeometry(points: TrendPoint[], width: number, height: number): ChartGeometry {
  const left = 44, right = width - 22, top = 26, bottom = height - 34;
  const max = niceMax(Math.max(0, ...points.map(point => Math.max(point.minted, point.spent))));
  const y = (value: number) => bottom - (value / max) * (bottom - top);
  const xs = points.map((_, index) => points.length === 1 ? (left + right) / 2 : left + 14 + index * (right - left - 28) / (points.length - 1));
  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor((right - left) / 52))));
  // Count back from the newest point, so today is always labelled.
  const labels = points.map((_, index) => index).filter(index => (points.length - 1 - index) % every === 0);
  return {
    max, left, right, top, bottom,
    ticks: [0, 1, 2, 3, 4].map(step => ({ value: max * step / 4, y: y(max * step / 4) })),
    xs, minted: points.map(point => y(point.minted)), spent: points.map(point => y(point.spent)),
    labels, values: points.length <= 8 && (right - left) / points.length >= 40,
  };
}

export const linePath = (xs: number[], ys: number[]) => xs.map((x, index) => (index ? "L" : "M") + x.toFixed(1) + " " + ys[index]!.toFixed(1)).join(" ");
export const areaPath = (xs: number[], ys: number[], bottom: number) =>
  xs.length < 2 ? "" : linePath(xs, ys) + " L" + xs[xs.length - 1]!.toFixed(1) + " " + bottom + " L" + xs[0]!.toFixed(1) + " " + bottom + " Z";

export function changeSummary(change: PriceChange): string {
  const [first, ...rest] = change.changes;
  if (!first) return "Boost prices tuned";
  return gameName(first.game) + " " + first.label + " " + first.old_cost + " → " + first.new_cost + " AC" + (rest.length ? ", +" + rest.length + " more" : "");
}

/** How spending moved around the newest price change, from whole points on both sides. */
export function trendInsight(points: TrendPoint[], changes: PriceChange[], bucket: EconomyReport["window"]["bucket"]): string | null {
  const latest = changes[changes.length - 1];
  if (!latest) return null;
  const at = points.findIndex(point => point.date === latest.date);
  if (at < 0) return null;
  // The newest point is still filling up, and the change's own point mixes both prices.
  const before = points.slice(0, at), after = points.slice(at + 1, -1);
  if (!before.length || !after.length) return null;
  const mean = (list: TrendPoint[], key: "minted" | "spent") => list.reduce((total, point) => total + point[key], 0) / list.length;
  const was = mean(before, "spent"), now = mean(after, "spent");
  if (!was && !now) return null;
  const change = was ? " (" + (now >= was ? "+" : "−") + Math.abs(Math.round((now - was) * 100 / was)) + "%)" : "";
  return "Average AC spent per " + bucket + " went from " + number(was) + " to " + number(now) + change + " after the "
    + pointLabel(latest.date, bucket) + " price change, while minted went from " + number(mean(before, "minted")) + " to " + number(mean(after, "minted")) + ".";
}

export const BUCKET_TONES: Tone[] = ["coral", "gold", "sky", "violet"];

export function bucketNote(bucket: WalletBucket, index: number, median: number | null): { text: string; tone: Tone } | null {
  if (!bucket.players) return null;
  if (median !== null && median >= bucket.min && (bucket.max === null || median <= bucket.max)) {
    return { text: "Median " + number(median) + " AC sits here", tone: BUCKET_TONES[index]! };
  }
  const text = ["Can't afford most boosts", "Saving for a boost", "Comfortable spenders", bucket.pct_ac_held >= 35 ? "High hoard" : "Deep wallets"][index]!;
  return { text, tone: BUCKET_TONES[index]! };
}

/** Widths of a stacked bar; empty parts are dropped. */
export function stackParts(values: number[]): { index: number; width: number }[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  return values.map((value, index) => ({ index, width: total ? value * 100 / total : 0 })).filter(part => part.width > 0);
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
