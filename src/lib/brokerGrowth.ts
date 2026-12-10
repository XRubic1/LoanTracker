/**
 * Growth of a client's business with one broker: the amount bought from that broker in the last N days against the
 * N days before. Pure; the rows come from the saved invoice history (one row per client and broker).
 */

/** The windows the user can pick, in days. */
export const GROWTH_WINDOWS = [14, 30, 60] as const;
export type GrowthWindow = (typeof GROWTH_WINDOWS)[number];
export const DEFAULT_GROWTH_WINDOW: GrowthWindow = 30;

/** Growth counts as significant at this percent or more over the earlier period... */
export const SIGNIFICANT_PERCENT = 100;
/** ...and only when the extra amount is at least this much, so small clients do not light up. */
export const SIGNIFICANT_EXTRA = 25000;

export interface GrowthInput {
  accountId: number;
  client: string;
  broker: string;
  /** Bought in the last N days. */
  current: number;
  /** Bought in the N days before that. */
  previous: number;
  currentCount: number;
}

export interface GrowthRow extends GrowthInput {
  extra: number;
  /** Percent over the earlier period; null for a broker with nothing before (new). */
  percent: number | null;
  isNew: boolean;
}

/** The company's own funding entity shows up as a "broker" on some invoices; it is not one. */
const isOwnFunding = (broker: string) => /tru\s*funding/i.test(broker);

/** The significant growth lines, biggest increase first. */
export function significantGrowth(rows: GrowthInput[]): GrowthRow[] {
  return rows
    .filter((r) => !isOwnFunding(r.broker))
    .map((r): GrowthRow => {
      const extra = r.current - r.previous;
      const isNew = r.previous <= 0;
      return { ...r, extra, isNew, percent: isNew ? null : (extra / r.previous) * 100 };
    })
    .filter((r) => r.extra >= SIGNIFICANT_EXTRA && (r.isNew || (r.percent ?? 0) >= SIGNIFICANT_PERCENT))
    .sort((a, b) => b.extra - a.extra);
}

/** One week of a client's purchases: how much came from the chosen broker and how much in all. */
export interface WeekPoint {
  /** The Monday of the week, YYYY-MM-DD. */
  week: string;
  broker: number;
  total: number;
}

export interface GrowthStory {
  /** First week with any purchase from this broker. */
  firstWeek: string | null;
  /** The week the broker's amount first reached at least double its usual (the average of the weeks before) and a real size. */
  tookOffWeek: string | null;
  /** The broker's share of the client's purchases in the first and the last four weeks, in percent. */
  shareThen: number | null;
  shareNow: number | null;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);

/** When the client started buying from the broker, when that took off, and how much of its business the broker is now. */
export function growthStory(weeks: WeekPoint[]): GrowthStory {
  const firstIdx = weeks.findIndex((w) => w.broker > 0);
  if (firstIdx < 0) return { firstWeek: null, tookOffWeek: null, shareThen: null, shareNow: null };
  let tookOff: string | null = null;
  for (let i = firstIdx + 1; i < weeks.length; i += 1) {
    const before = weeks.slice(firstIdx, i).map((w) => w.broker);
    const avg = sum(before) / before.length;
    if (weeks[i].broker >= SIGNIFICANT_EXTRA && weeks[i].broker >= avg * 2) {
      tookOff = weeks[i].week;
      break;
    }
  }
  const head = weeks.slice(firstIdx, firstIdx + 4);
  const tail = weeks.slice(-4);
  return {
    firstWeek: weeks[firstIdx].week,
    tookOffWeek: tookOff,
    shareThen: pct(sum(head.map((w) => w.broker)), sum(head.map((w) => w.total))),
    shareNow: pct(sum(tail.map((w) => w.broker)), sum(tail.map((w) => w.total))),
  };
}
