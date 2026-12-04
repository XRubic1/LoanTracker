/**
 * Client Analysis maths. The server keeps raw facts from the portal (sales, invoice count, daily balances);
 * everything derived from them lives here, so it can be checked against a real report.
 *
 * Verified against a TruFunding "Client Analysis" report (Sept-Dec 2026):
 *   Days Turn = Avg Balance / Sales x 365 / 12          Yield = Earnings / Avg Funds x 12
 *   Funds Employed = A/R - escrowed reserves - cash reserves
 *   Dilution = (chargebacks + give-backs) / collections, for months where no other chargebacks were posted
 */

export interface DailyRow {
  day: string;
  ar_balance: number;
  cash_reserves: number;
  escrow_reserves: number;
  total_loan: number;
  advanced_balance: number;
  credit_limit: number;
}

export interface MonthRow {
  /** First day of the month, YYYY-MM-DD. */
  month: string;
  sales: number | null;
  invoice_count: number | null;
  collections: number | null;
  chargebacks: number | null;
  chargebacks_other: number | null;
  give_backs: number | null;
  /** Figures a person typed in; they win over anything calculated. */
  manual: Partial<Record<ManualField, number>>;
}

export interface AnalysisSettings {
  /** Percent advanced on an invoice. */
  advance_rate: number;
  hold_accounts: number;
  active_debtors: number | null;
}

export type ManualField = 'sales' | 'avg_invoice' | 'avg_balance' | 'avg_funds' | 'earnings' | 'dilution' | 'days_turn' | 'yield';

/** Where a figure came from, so the screen can say how far to trust it. */
export type Source = 'portal' | 'daily' | 'formula' | 'typed';

export interface Figure {
  value: number | null;
  source: Source | null;
  /** True for a daily average that does not cover the whole month (tracking started mid-month, or the month is still running). */
  partial?: boolean;
  /** Days of data behind a daily average. */
  days?: number;
}

export interface AnalysisRow {
  month: string;
  /** Month-year as the report prints it, e.g. 09-2026. */
  label: string;
  sales: Figure;
  invoiceCount: number | null;
  avgInvoice: Figure;
  avgBalance: Figure;
  avgFunds: Figure;
  earnings: Figure;
  yield: Figure;
  dilution: Figure;
  daysTurn: Figure;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const floorCents = (n: number) => Math.floor(n * 100 + 1e-6) / 100;
const none: Figure = { value: null, source: null };

/** Escrowed reserves: the portal's figure when it has one, otherwise what the advance rate holds back. */
export function escrowFor(day: Pick<DailyRow, 'ar_balance' | 'escrow_reserves'>, advanceRate: number): number {
  if (day.escrow_reserves > 0) return day.escrow_reserves;
  return floorCents(day.ar_balance * (1 - advanceRate / 100));
}

/** Funds employed on a day: A/R less escrowed and cash reserves. */
export function fundsEmployed(day: DailyRow, advanceRate: number): number {
  return cents(day.ar_balance - escrowFor(day, advanceRate) - day.cash_reserves);
}

export interface Position {
  arBalance: number;
  escrowReserves: number;
  cashReserves: number;
  fundsEmployed: number;
  holdAccounts: number;
  adjustedFunds: number;
  additionalLoan: number;
  totalLoan: number;
  creditLimit: number;
}

/** The block under the table: where the client stands on the latest snapshot. */
export function position(day: DailyRow, settings: AnalysisSettings): Position {
  const funds = fundsEmployed(day, settings.advance_rate);
  return {
    arBalance: day.ar_balance,
    escrowReserves: escrowFor(day, settings.advance_rate),
    cashReserves: day.cash_reserves,
    fundsEmployed: funds,
    holdAccounts: settings.hold_accounts,
    adjustedFunds: cents(funds - settings.hold_accounts),
    additionalLoan: cents(day.total_loan - funds),
    totalLoan: day.total_loan,
    creditLimit: day.credit_limit,
  };
}

export interface Concentration {
  name: string;
  balance: number;
  /** Percent of the client's A/R balance. */
  percent: number;
}

export function concentration(debtors: { name: string; balance: number }[], arBalance: number): Concentration[] {
  return debtors.map((d) => ({ ...d, percent: arBalance > 0 ? (d.balance / arBalance) * 100 : 0 }));
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Average of a daily figure over a month. A missed day takes the day before's value, and days before the
 * first snapshot are not guessed, so such a month is marked partial.
 */
export function monthlyAverage<T extends { day: string }>(
  daily: T[],
  month: string,
  pick: (day: T) => number,
  asOf: string
): Figure {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const prefix = month.slice(0, 7);
  const length = daysInMonth(year, mon);
  const lastDay = asOf.slice(0, 7) === prefix ? Number(asOf.slice(8, 10)) : asOf.slice(0, 7) > prefix ? length : 0;
  const byDay = new Map<number, number>();
  for (const row of daily) {
    if (row.day.startsWith(prefix)) byDay.set(Number(row.day.slice(8, 10)), pick(row));
  }
  if (lastDay === 0 || byDay.size === 0) return none;

  const first = Math.min(...byDay.keys());
  let last = 0;
  let sum = 0;
  let days = 0;
  for (let d = first; d <= lastDay; d += 1) {
    const value = byDay.get(d) ?? last;
    sum += value;
    last = value;
    days += 1;
  }
  return { value: cents(sum / days), source: 'daily', days, partial: first > 1 || lastDay < length };
}

const typed = (m: MonthRow, field: ManualField): Figure | null =>
  m.manual[field] != null ? { value: m.manual[field] as number, source: 'typed' } : null;

const monthLabel = (month: string) => `${month.slice(5, 7)}-${month.slice(0, 4)}`;

/** Every month as a report row, oldest first. */
export function buildRows(months: MonthRow[], daily: DailyRow[], settings: AnalysisSettings, asOf: string): AnalysisRow[] {
  return [...months]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m): AnalysisRow => {
      const sales: Figure = typed(m, 'sales') ?? (m.sales != null ? { value: m.sales, source: 'portal' } : none);
      const invoiceCount = m.invoice_count;

      const avgInvoice: Figure =
        typed(m, 'avg_invoice') ??
        (sales.value != null && invoiceCount != null && invoiceCount > 0
          ? { value: cents(sales.value / invoiceCount), source: 'formula' }
          : none);

      const avgBalance: Figure = typed(m, 'avg_balance') ?? monthlyAverage(daily, m.month, (d) => d.ar_balance, asOf);
      const avgFunds: Figure =
        typed(m, 'avg_funds') ?? monthlyAverage(daily, m.month, (d) => fundsEmployed(d, settings.advance_rate), asOf);
      const earnings: Figure = typed(m, 'earnings') ?? none;

      const yieldFigure: Figure =
        typed(m, 'yield') ??
        (earnings.value != null && avgFunds.value != null && avgFunds.value > 0
          ? { value: (earnings.value / avgFunds.value) * 1200, source: 'formula' }
          : none);

      // Only calculated when no other chargebacks were posted that month; otherwise it has to be typed in.
      const simpleDilution =
        m.collections != null && m.collections > 0 && (m.chargebacks_other == null || m.chargebacks_other === 0);
      const dilution: Figure =
        typed(m, 'dilution') ??
        (simpleDilution
          ? { value: (((m.chargebacks ?? 0) + (m.give_backs ?? 0)) / (m.collections as number)) * 100, source: 'formula' }
          : none);

      const daysTurn: Figure =
        typed(m, 'days_turn') ??
        (avgBalance.value != null && sales.value != null
          ? {
              value: sales.value > 0 ? (avgBalance.value / sales.value) * (365 / 12) : 0,
              source: 'formula',
              partial: avgBalance.partial,
            }
          : none);

      return { month: m.month, label: monthLabel(m.month), sales, invoiceCount, avgInvoice, avgBalance, avgFunds, earnings, yield: yieldFigure, dilution, daysTurn };
    });
}

const mean = (values: (number | null)[]): number | null => {
  const present = values.filter((v): v is number => v != null);
  return present.length ? present.reduce((a, b) => a + b, 0) / present.length : null;
};

export interface Totals {
  sales: number | null;
  avgInvoice: number | null;
  avgBalance: number | null;
  avgFunds: number | null;
  earnings: number | null;
  yield: number | null;
  dilution: number | null;
}

/** The bottom line of the report. Days Turn has no total: the report's own total does not follow from its rows. */
export function totals(rows: AnalysisRow[]): Totals {
  const avgFunds = mean(rows.map((r) => r.avgFunds.value));
  const earnings = mean(rows.map((r) => r.earnings.value));

  // Total average invoice is all sales over all invoices, not an average of the monthly averages.
  let salesSum = 0;
  let invoices = 0;
  for (const r of rows) {
    if (r.sales.value == null || !r.avgInvoice.value) continue;
    salesSum += r.sales.value;
    invoices += r.sales.value / r.avgInvoice.value;
  }

  return {
    sales: mean(rows.map((r) => r.sales.value)),
    avgInvoice: invoices > 0 ? salesSum / invoices : null,
    avgBalance: mean(rows.map((r) => r.avgBalance.value)),
    avgFunds,
    earnings,
    yield: earnings != null && avgFunds != null && avgFunds > 0 ? (earnings / avgFunds) * 1200 : null,
    dilution: mean(rows.map((r) => r.dilution.value)),
  };
}

export const MANUAL_FIELD_FOR = {
  sales: 'sales',
  avgInvoice: 'avg_invoice',
  avgBalance: 'avg_balance',
  avgFunds: 'avg_funds',
  earnings: 'earnings',
  yield: 'yield',
  dilution: 'dilution',
  daysTurn: 'days_turn',
} as const satisfies Record<string, ManualField>;

// --- All clients at a glance ---

/** A client falling by more than this (percent) needs a person to look at it. */
export const REVIEW_DROP_PERCENT = 30;
/** Balances under this are too small to raise a warning over. */
export const REVIEW_MIN_BALANCE = 5000;
/** A slide counts when A/R is down at least this much (percent) over 90 days and still falling in the last 30 and 7 days. */
export const SLIDE_90_PERCENT = 20;
/** Last month's sales this far down (percent) on the months before is a warning. */
export const SALES_DROP_PERCENT = 40;
/** A/R growing faster than this (percent) in 30 days is worth checking: new invoices may not be real. */
export const FAST_GROWTH_PERCENT = 50;
/** The loan is this close to the credit limit (percent of it) or over it. */
export const NEAR_LIMIT_PERCENT = 95;
/** Last month's average is compared with the average of this many months before it. */
export const BASELINE_MONTHS = 3;
/** A move over 90 days smaller than this (percent) counts as steady. */
export const STEADY_90_PERCENT = 10;
/** A month-on-month move smaller than this (percent) counts as steady. */
const STEADY_PERCENT = 5;

export interface OverviewDay {
  account_id: number;
  day: string;
  ar_balance: number;
  total_loan: number;
  credit_limit: number;
}

export interface OverviewMonth {
  account_id: number;
  month: string;
  sales: number | null;
  invoice_count: number | null;
}

export interface Change {
  amount: number;
  /** Percent of the earlier balance; null when that was zero. */
  percent: number | null;
}

export interface Comparison {
  last: number;
  /** Average of the months before it. */
  baseline: number;
  percent: number | null;
}

export type Verdict = 'growing' | 'steady' | 'falling';

/** How last month did against the months before it. */
export interface MonthCompare {
  /** First day of last month, YYYY-MM-DD. */
  month: string;
  /** How many earlier months the comparison rests on. */
  basedOn: number;
  balance: Comparison | null;
  sales: Comparison | null;
  /** Judged by the average A/R balance. */
  verdict: Verdict | null;
  /** True when last month's balance average does not cover the whole month. */
  partial: boolean;
}

/** A month's sales set against another figure (an earlier month, or the average of several). */
export interface SalesCompare {
  current: number;
  baseline: number;
  /** current - baseline. */
  amount: number;
  /** Percent of the baseline; null when it was zero. */
  percent: number | null;
  /** How many months the baseline is made of. */
  basedOn: number;
  /** The current month is still running, so its sales are month to date. */
  partial: boolean;
  verdict: Verdict | null;
}

/** How many months of sales the monthly list shows (this month and the 3 before). */
export const SALES_MONTHS_SHOWN = 4;
/** Months before this one that the "this month against the average" figure rests on. */
export const SALES_AVERAGE_MONTHS = 4;

export function compareSales(current: number | null, earlier: number[], partial: boolean): SalesCompare | null {
  if (current == null || earlier.length === 0) return null;
  const baseline = average(earlier);
  const amount = cents(current - baseline);
  const percent = baseline > 0 ? ((current - baseline) / baseline) * 100 : null;
  const verdict: Verdict | null =
    percent == null ? null : percent >= STEADY_90_PERCENT ? 'growing' : percent <= -STEADY_90_PERCENT ? 'falling' : 'steady';
  return { current, baseline: cents(baseline), amount, percent, basedOn: earlier.length, partial, verdict };
}

export interface OverviewRow {
  id: number;
  label: string;
  /** Closing A/R balance on the latest day, and which day that is. */
  balance: number | null;
  asOf: string | null;
  change7: Change | null;
  change30: Change | null;
  change90: Change | null;
  /** Closing balance 90, 60 and 30 days before the latest day; null when there is no history that far back. */
  past: { d90: number | null; d60: number | null; d30: number | null };
  /**
   * Closing A/R balance at the end of each of the last 6 weeks: Week 1 is the oldest, Week 6 ends on the latest
   * day. Null for a week the saved history does not reach back to.
   */
  weeks: (number | null)[];
  /** Week 1 to Week 6: how much the client grew or shrank over the six weeks. */
  changeWeeks: Change | null;
  /** The weekly balances that exist, oldest first; what the weekly trend line draws. */
  trend: number[];
  /** Closing balances for the last 5 months, oldest first; what the monthly trend line draws. */
  monthTrend: number[];
  salesThisMonth: number | null;
  salesLastMonth: number | null;
  /** Sales for this month, last month, 2 and 3 months ago (null when the portal gave none). */
  sales4: (number | null)[];
  /** This month so far against the average of the previous 4 months. */
  vsAverage: SalesCompare | null;
  /** Last month against the month before it. */
  lastVsPrev: SalesCompare | null;
  /** Average invoice this month, or last month's until an invoice is bought this month. */
  avgInvoice: number | null;
  compare: MonthCompare | null;
  /** Why this client needs a manual review; empty when it does not. */
  review: string[];
}

const dayBefore = (isoDay: string, days: number) =>
  new Date(Date.parse(isoDay + 'T00:00:00Z') - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** The first day of the month `back` months before the month of `isoDay`. */
export function monthStart(isoDay: string, back = 0): string {
  const d = new Date(Date.UTC(Number(isoDay.slice(0, 4)), Number(isoDay.slice(5, 7)) - 1 - back, 1));
  return d.toISOString().slice(0, 10);
}

/** How many weekly columns the list shows. */
export const WEEKS_SHOWN = 6;

/** A day's closing A/R balance; all the comparisons need. */
export type BalanceDay = Pick<OverviewDay, 'day' | 'ar_balance'>;

function changeSince(rows: BalanceDay[], latest: BalanceDay, days: number): Change | null {
  const target = dayBefore(latest.day, days);
  let earlier: BalanceDay | null = null;
  for (const row of rows) {
    if (row.day <= target) earlier = row;
    else break;
  }
  if (!earlier) return null;
  const amount = cents(latest.ar_balance - earlier.ar_balance);
  return { amount, percent: earlier.ar_balance > 0 ? (amount / earlier.ar_balance) * 100 : null };
}

/** The closing balance on a day, or the latest one before it; null when the history starts later. */
function balanceOnOrBefore(rows: BalanceDay[], target: string): number | null {
  let found: number | null = null;
  for (const row of rows) {
    if (row.day <= target) found = row.ar_balance;
    else break;
  }
  return found;
}

/** Closing balance at the end of each of the last WEEKS_SHOWN 7-day weeks; the last one ends on `latest`. */
export function weeklyBalances(rows: BalanceDay[], latest: BalanceDay): (number | null)[] {
  return Array.from({ length: WEEKS_SHOWN }, (_, i) => {
    const weeksBack = WEEKS_SHOWN - 1 - i;
    return weeksBack === 0 ? latest.ar_balance : balanceOnOrBefore(rows, dayBefore(latest.day, weeksBack * 7));
  });
}

const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

function comparison(last: number, earlier: number[]): Comparison | null {
  if (earlier.length === 0) return null;
  const baseline = average(earlier);
  return { last, baseline, percent: baseline > 0 ? ((last - baseline) / baseline) * 100 : null };
}

/**
 * Last month's average A/R balance and sales against the average of the months before it
 * (up to BASELINE_MONTHS). Needs at least one earlier month with data.
 */
export function compareLastMonth(
  daily: BalanceDay[],
  months: Pick<OverviewMonth, 'month' | 'sales'>[],
  asOf: string
): MonthCompare | null {
  const lastKey = monthStart(asOf, 1);
  const balanceOf = (key: string) => monthlyAverage(daily, key, (d) => d.ar_balance, asOf);

  const lastBalance = balanceOf(lastKey);
  const earlierKeys = Array.from({ length: BASELINE_MONTHS }, (_, i) => monthStart(asOf, i + 2));
  const earlierBalances = earlierKeys.map(balanceOf).filter((f) => f.value != null);

  const salesOf = (key: string) => months.find((m) => m.month === key)?.sales ?? null;
  const lastSales = salesOf(lastKey);
  const earlierSales = earlierKeys.map(salesOf).filter((v): v is number => v != null);

  const balance =
    lastBalance.value != null
      ? comparison(lastBalance.value, earlierBalances.map((f) => f.value as number))
      : null;
  const sales = lastSales != null ? comparison(lastSales, earlierSales) : null;
  if (!balance && !sales) return null;

  const percent = balance?.percent ?? null;
  const verdict: Verdict | null =
    percent == null ? null : percent >= STEADY_PERCENT ? 'growing' : percent <= -STEADY_PERCENT ? 'falling' : 'steady';
  return {
    month: lastKey,
    basedOn: Math.max(earlierBalances.length, earlierSales.length),
    balance,
    sales,
    verdict,
    partial: lastBalance.partial === true,
  };
}

/** More facts about the client that the rules look at (all optional). */
export interface RiskInputs {
  change7?: Change | null;
  change90?: Change | null;
  /** Loan balance and credit limit on the latest day (0 when the portal gave none). */
  loan?: number | null;
  creditLimit?: number | null;
}

/**
 * Reasons a client needs a manual look, most serious first:
 *  - over its credit limit, or within 5% of it
 *  - A/R down 30% in 30 days, or last month's average down 30% on the months before
 *  - a steady slide: down 20% over 90 days and still falling this month and this week
 *  - last month's sales down 40% on the months before
 *  - A/R up 50% in 30 days (check the new invoices are real)
 * Small balances (under REVIEW_MIN_BALANCE) never raise a warning.
 */
export function reviewReasons(
  change30: Change | null,
  compare: MonthCompare | null,
  latestBalance: number | null,
  more: RiskInputs = {}
): string[] {
  const reasons: string[] = [];
  const limit = more.creditLimit ?? 0;
  const loan = more.loan ?? 0;
  if (limit > 0 && loan > 0) {
    const used = (loan / limit) * 100;
    if (used > 100) reasons.push(`Over the credit limit: the loan is ${used.toFixed(0)}% of it.`);
    else if (used >= NEAR_LIMIT_PERCENT) reasons.push(`Close to the credit limit: the loan is ${used.toFixed(0)}% of it.`);
  }
  if (change30?.percent != null && latestBalance != null) {
    const before = latestBalance - change30.amount;
    if (change30.percent <= -REVIEW_DROP_PERCENT && before >= REVIEW_MIN_BALANCE) {
      reasons.push(`A/R is down ${Math.abs(change30.percent).toFixed(0)}% in the last 30 days.`);
    }
  }
  const b = compare?.balance;
  if (b?.percent != null && b.percent <= -REVIEW_DROP_PERCENT && b.baseline >= REVIEW_MIN_BALANCE) {
    reasons.push(`Last month's average A/R is down ${Math.abs(b.percent).toFixed(0)}% on the months before.`);
  }

  const c90 = more.change90;
  const c7 = more.change7;
  if (
    latestBalance != null &&
    c90?.percent != null &&
    c90.percent <= -SLIDE_90_PERCENT &&
    latestBalance - c90.amount >= REVIEW_MIN_BALANCE &&
    change30 != null &&
    change30.amount < 0 &&
    c7 != null &&
    c7.amount < 0 &&
    !reasons.some((r) => r.includes('30 days'))
  ) {
    reasons.push(`A/R keeps falling: down ${Math.abs(c90.percent).toFixed(0)}% in 90 days and still dropping.`);
  }

  const s = compare?.sales;
  if (s?.percent != null && s.percent <= -SALES_DROP_PERCENT && s.baseline >= REVIEW_MIN_BALANCE) {
    reasons.push(`Last month's sales are down ${Math.abs(s.percent).toFixed(0)}% on the months before.`);
  }

  if (change30?.percent != null && latestBalance != null && change30.percent >= FAST_GROWTH_PERCENT) {
    if (latestBalance - change30.amount >= REVIEW_MIN_BALANCE) {
      reasons.push(`A/R grew ${change30.percent.toFixed(0)}% in 30 days. Check the new invoices are real.`);
    }
  }
  return reasons;
}

export interface Assessment {
  change7: Change | null;
  change30: Change | null;
  compare: MonthCompare | null;
  /** Why this client needs a manual review; empty when it does not. */
  review: string[];
}

/** How one client's A/R is moving: recent changes, last month against the months before, and any warning. */
export function assess(
  daily: (BalanceDay & Partial<Pick<OverviewDay, 'total_loan' | 'credit_limit'>>)[],
  months: Pick<OverviewMonth, 'month' | 'sales'>[],
  asOf: string
): Assessment {
  const rows = [...daily].sort((a, b) => a.day.localeCompare(b.day));
  const latest = rows[rows.length - 1] ?? null;
  const change30 = latest ? changeSince(rows, latest, 30) : null;
  const compare = compareLastMonth(rows, months, asOf);
  const change7 = latest ? changeSince(rows, latest, 7) : null;
  const change90 = latest ? changeSince(rows, latest, 90) : null;
  return {
    change7,
    change30,
    compare,
    review: reviewReasons(change30, compare, latest?.ar_balance ?? null, {
      change7,
      change90,
      loan: latest?.total_loan ?? null,
      creditLimit: latest?.credit_limit ?? null,
    }),
  };
}

/** One client's line in the list: where the A/R balance stands and which way it is moving. */
export function overviewRow(
  account: { id: number; label: string },
  daily: OverviewDay[],
  months: OverviewMonth[],
  asOf: string
): OverviewRow {
  const rows = daily.filter((d) => d.account_id === account.id).sort((a, b) => a.day.localeCompare(b.day));
  const latest = rows[rows.length - 1] ?? null;
  const mine = months.filter((m) => m.account_id === account.id);
  const now = mine.find((m) => m.month === monthStart(asOf));
  const before = mine.find((m) => m.month === monthStart(asOf, 1));
  const averageOf = (m: OverviewMonth | undefined) =>
    m && m.sales != null && m.invoice_count != null && m.invoice_count > 0 ? cents(m.sales / m.invoice_count) : null;

  const { change7, change30, compare, review } = assess(rows, mine, asOf);
  const salesOf = (back: number) => mine.find((m) => m.month === monthStart(asOf, back))?.sales ?? null;
  const sales4 = Array.from({ length: SALES_MONTHS_SHOWN }, (_, i) => salesOf(i));
  const present = (values: (number | null)[]) => values.filter((v): v is number => v != null);
  const monthLength = new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), 0)).getUTCDate();
  const vsAverage = compareSales(
    salesOf(0),
    present(Array.from({ length: SALES_AVERAGE_MONTHS }, (_, i) => salesOf(i + 1))),
    Number(asOf.slice(8, 10)) < monthLength
  );
  const lastVsPrev = compareSales(salesOf(1), present([salesOf(2)]), false);
  const change90 = latest ? changeSince(rows, latest, 90) : null;
  const change60 = latest ? changeSince(rows, latest, 60) : null;
  const back = (c: Change | null) => (c && latest ? cents(latest.ar_balance - c.amount) : null);
  const weeks = latest ? weeklyBalances(rows, latest) : Array.from({ length: WEEKS_SHOWN }, () => null);
  const first = weeks[0];
  const last = weeks[WEEKS_SHOWN - 1];
  const changeWeeks: Change | null =
    first != null && last != null
      ? { amount: cents(last - first), percent: first > 0 ? ((last - first) / first) * 100 : null }
      : null;
  return {
    id: account.id,
    label: account.label,
    balance: latest?.ar_balance ?? null,
    asOf: latest?.day ?? null,
    change7,
    change30,
    change90,
    past: { d90: back(change90), d60: back(change60), d30: back(change30) },
    weeks,
    changeWeeks,
    trend: weeks.filter((w): w is number => w != null),
    monthTrend: rows.filter((r) => r.day >= dayBefore(asOf, 150)).map((r) => r.ar_balance),
    salesThisMonth: now?.sales ?? null,
    salesLastMonth: before?.sales ?? null,
    sales4,
    vsAverage,
    lastVsPrev,
    avgInvoice: averageOf(now) ?? averageOf(before),
    compare,
    review,
  };
}
