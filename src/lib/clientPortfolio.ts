/**
 * Client Portfolio: one compact line per client, the signals that need a look, and the filters and sorting
 * that go with them. Pure: built on `overviewRow`, no network and no DOM.
 */
import {
  FAST_GROWTH_PERCENT,
  NEAR_LIMIT_PERCENT,
  REVIEW_MIN_BALANCE,
  SALES_DROP_PERCENT,
  STEADY_90_PERCENT,
  overviewRow,
  type Change,
  type OverviewDay,
  type OverviewMonth,
  type OverviewRow,
} from '@/lib/clientAnalysis';

/** Where a client's A/R is heading over the last 30 days. */
export type Direction = 'growing' | 'falling' | 'steady';

export type SignalId = 'over' | 'near' | 'growth' | 'sales';

export interface Signal {
  id: SignalId;
  /** Two or three words for the tag. */
  label: string;
  /** The reason with its numbers, for the tooltip and the Risk section. */
  detail: string;
  /** Higher is more serious. */
  severity: number;
}

export interface PortfolioRow {
  id: number;
  label: string;
  balance: number | null;
  asOf: string | null;
  creditLimit: number | null;
  /** A/R as a percent of the credit limit; null without a limit or a balance. */
  limitUsed: number | null;
  change7: Change | null;
  change30: Change | null;
  change90: Change | null;
  direction: Direction | null;
  /** The weekly balances that exist, oldest first, for the small line. */
  trend: number[];
  /** This month's sales against the average of the 4 before, as a percent. */
  salesVsAverage: number | null;
  /** Reasons to look at the client, most serious first. Empty when there are none. */
  signals: Signal[];
  needsReview: boolean;
  /** When the client went over its credit limit, if it is over today. */
  over: OverLimit | null;
  /** Highest signal severity, 0 without signals. */
  severity: number;
  /** The row `overviewRow` made, for the detail page. */
  overview: OverviewRow;
}

const pct = (n: number) => `${Math.abs(n).toFixed(0)}%`;

/** The direction of a 30-day move: within the steady band it is steady. */
export function directionOf(change: Change | null): Direction | null {
  if (!change || change.percent == null) return null;
  if (change.percent >= STEADY_90_PERCENT) return 'growing';
  if (change.percent <= -STEADY_90_PERCENT) return 'falling';
  return 'steady';
}

/**
 * The reasons to look at a client, with the same rules and thresholds as `reviewReasons` in clientAnalysis.ts:
 * over or near the credit limit, A/R up fast in 30 days, last month's sales down. A/R falling is not a signal.
 */
export function signalsFor(row: OverviewRow, creditLimit: number | null): Signal[] {
  const signals: Signal[] = [];
  const ar = row.balance ?? 0;
  const limit = creditLimit ?? 0;
  if (limit > 0 && ar > 0) {
    const used = (ar / limit) * 100;
    if (used > 100) signals.push({ id: 'over', label: 'Over limit', detail: `Over the credit limit: A/R is ${pct(used)} of it.`, severity: 4 });
    else if (used >= NEAR_LIMIT_PERCENT) signals.push({ id: 'near', label: 'Near limit', detail: `Close to the credit limit: A/R is ${pct(used)} of it.`, severity: 3 });
  }
  const c30 = row.change30;
  if (c30?.percent != null && row.balance != null && c30.percent >= FAST_GROWTH_PERCENT && row.balance - c30.amount >= REVIEW_MIN_BALANCE) {
    signals.push({ id: 'growth', label: `A/R +${pct(c30.percent)}`, detail: `A/R grew ${pct(c30.percent)} in 30 days. Check the new invoices are real.`, severity: 2 });
  }
  const s = row.compare?.sales;
  if (s?.percent != null && s.percent <= -SALES_DROP_PERCENT && s.baseline >= REVIEW_MIN_BALANCE) {
    signals.push({ id: 'sales', label: `Sales −${pct(s.percent)}`, detail: `Last month's sales are down ${pct(s.percent)} on the months before.`, severity: 1 });
  }
  return signals.sort((a, b) => b.severity - a.severity);
}

/** One client's line in the portfolio list. */
export function portfolioRow(
  account: { id: number; label: string },
  daily: OverviewDay[],
  months: OverviewMonth[],
  asOf: string
): PortfolioRow {
  const overview = overviewRow(account, daily, months, asOf);
  let latest: OverviewDay | null = null;
  for (const d of daily) {
    if (d.account_id === account.id && (!latest || d.day > latest.day)) latest = d;
  }
  const creditLimit = latest && latest.credit_limit > 0 ? latest.credit_limit : null;
  const limitUsed = creditLimit != null && overview.balance != null ? (overview.balance / creditLimit) * 100 : null;
  const signals = signalsFor(overview, creditLimit);
  return {
    id: account.id,
    label: account.label,
    balance: overview.balance,
    asOf: overview.asOf,
    creditLimit,
    limitUsed,
    change7: overview.change7,
    change30: overview.change30,
    change90: overview.change90,
    direction: directionOf(overview.change30),
    trend: overview.trend,
    salesVsAverage: overview.vsAverage?.percent ?? null,
    signals,
    needsReview: signals.length > 0,
    over: overLimit(daily.filter((d) => d.account_id === account.id)),
    severity: signals[0]?.severity ?? 0,
    overview,
  };
}

// --- Filters ---

export type FilterId = 'review' | 'growing' | 'falling' | 'near' | 'over';

export const FILTERS: { id: FilterId; label: string }[] = [
  { id: 'review', label: 'Needs review' },
  { id: 'growing', label: 'Growing' },
  { id: 'falling', label: 'Falling' },
  { id: 'near', label: 'Near limit' },
  { id: 'over', label: 'Over limit' },
];

const matches = (row: PortfolioRow, id: FilterId): boolean => {
  switch (id) {
    case 'review':
      return row.needsReview;
    case 'growing':
      return row.direction === 'growing';
    case 'falling':
      return row.direction === 'falling';
    case 'near':
      // "Near" includes clients already over, so Near + Over never contradict each other.
      return row.limitUsed != null && row.limitUsed >= NEAR_LIMIT_PERCENT;
    case 'over':
      return row.limitUsed != null && row.limitUsed > 100;
  }
};

/** Rows matching every chosen filter (none chosen: all rows) and the search text. */
export function filterRows(rows: PortfolioRow[], filters: FilterId[], query: string): PortfolioRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => filters.every((f) => matches(r, f)) && (q === '' || r.label.toLowerCase().includes(q)));
}

/** How many rows each chip would show on its own. */
export function filterCounts(rows: PortfolioRow[]): Record<FilterId, number> {
  const counts = { review: 0, growing: 0, falling: 0, near: 0, over: 0 } as Record<FilterId, number>;
  for (const r of rows) for (const f of FILTERS) if (matches(r, f.id)) counts[f.id] += 1;
  return counts;
}

// --- Sorting ---

export type SortKey = 'label' | 'balance' | 'change' | 'limit' | 'sales';

const sortValue = (row: PortfolioRow, key: SortKey, window: ChangeWindow): number | string | null => {
  switch (key) {
    case 'label':
      return row.label.toLowerCase();
    case 'balance':
      return row.balance;
    case 'change':
      return changeFor(row, window)?.percent ?? null;
    case 'limit':
      return row.limitUsed;
    case 'sales':
      return row.salesVsAverage;
  }
};

/** Which change the list shows: the last 7, 30 or 90 days. */
export type ChangeWindow = 7 | 30 | 90;

export const changeFor = (row: PortfolioRow, window: ChangeWindow): Change | null =>
  window === 7 ? row.change7 : window === 90 ? row.change90 : row.change30;

/** Sorted by one column. Rows without a value always go last. */
export function sortRows(rows: PortfolioRow[], key: SortKey, down: boolean, window: ChangeWindow = 30): PortfolioRow[] {
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key, window);
    const y = sortValue(b, key, window);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const order = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
    return down ? -order : order;
  });
}

/** The pinned group first: needs-review clients, most serious first, then by balance. */
export function reviewOrder(rows: PortfolioRow[]): PortfolioRow[] {
  return rows
    .filter((r) => r.needsReview)
    .sort((a, b) => b.severity - a.severity || (b.balance ?? 0) - (a.balance ?? 0));
}

// --- Over the limit ---

export interface OverLimit {
  /** The first day of the current run over the limit, YYYY-MM-DD. */
  since: string;
  /** Days in that run, counting today. */
  days: number;
  /** A/R minus the credit limit, on the latest day. */
  overBy: number;
}

/** When the client went over its credit limit and has stayed over; null when it is not over today. */
export function overLimit(daily: OverviewDay[]): OverLimit | null {
  const rows = [...daily].sort((a, b) => a.day.localeCompare(b.day));
  const latest = rows[rows.length - 1];
  if (!latest || latest.credit_limit <= 0 || latest.ar_balance <= latest.credit_limit) return null;
  let first = rows.length - 1;
  while (first > 0 && rows[first - 1].credit_limit > 0 && rows[first - 1].ar_balance > rows[first - 1].credit_limit) first -= 1;
  const since = rows[first].day;
  const days = Math.round((Date.parse(latest.day + 'T00:00:00Z') - Date.parse(since + 'T00:00:00Z')) / 86_400_000) + 1;
  return { since, days, overBy: Math.round((latest.ar_balance - latest.credit_limit) * 100) / 100 };
}
