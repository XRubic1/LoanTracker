/**
 * Broker payment analytics from the invoice history. Pure.
 * Two different measurements are kept apart on purpose:
 *   - the PURCHASE cohort of a month: invoices whose purchase date is in that month (and how they have fared since);
 *   - PAYMENTS RECEIVED in a month: invoices whose payment date is in that month, whichever month they were bought in.
 * Completed-payment statistics (days to pay, within 30/45/60 days) use only invoices that were really paid with a
 * payment date on or after the purchase date; open invoices are never counted as completed.
 */

export interface HistoryRow {
  accountId: number;
  invoiceKey: number;
  invoiceNo: string;
  clientLabel: string;
  amount: number;
  balance: number;
  /** YYYY-MM-DD, the portal's batch posting date */
  purchaseDate: string;
  paidDate: string | null;
}

export type StatusFilter = 'all' | 'paid' | 'unpaid';

const DAY = 86_400_000;
const r1 = (n: number) => Math.round(n * 10) / 10;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / DAY);

export const isPaid = (r: HistoryRow) => r.balance <= 0;
/** Days from purchase to payment, only for a paid invoice with a payment date that is not before the purchase date. */
export function daysToPay(r: HistoryRow): number | null {
  if (!isPaid(r) || !r.paidDate) return null;
  const d = daysBetween(r.purchaseDate, r.paidDate);
  return d >= 0 ? d : null;
}

const mean = (xs: number[]) => (xs.length ? r1(xs.reduce((t, x) => t + x, 0) / xs.length) : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : r1((s[m - 1] + s[m]) / 2);
};

export interface MonthBucket {
  /** YYYY-MM-01 */
  month: string;
  /** Purchased in the month (after the filter). */
  purchased: number;
  purchasedAmount: number;
  paid: number;
  unpaid: number;
  unpaidAmount: number;
  /** Share of the month's purchased invoices that are paid (percent); null when none were purchased. */
  paidPct: number | null;
  /** Average days to pay over the cohort's paid invoices; null when none has a usable payment date. */
  avgDays: number | null;
  /** Payments received in the month, by payment date (after the filter). */
  paymentsReceived: number;
  paymentsAmount: number;
  paymentsAvgDays: number | null;
  cohortRows: HistoryRow[];
  paymentRows: HistoryRow[];
}

/** The `months` calendar months ending with the one that holds `today`, oldest first (YYYY-MM-01). */
export function monthKeys(today: string, months: number): string[] {
  let y = Number(today.slice(0, 4));
  let m = Number(today.slice(5, 7));
  const out: string[] = [];
  for (let i = 0; i < months; i += 1) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}-01`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

export function sixMonthSeries(rows: HistoryRow[], filter: StatusFilter, today: string, months = 6): MonthBucket[] {
  const keep = (r: HistoryRow) => filter === 'all' || (filter === 'paid' ? isPaid(r) : !isPaid(r));
  const included = rows.filter(keep);
  return monthKeys(today, months).map((month) => {
    const cohortRows = included.filter((r) => monthOf(r.purchaseDate) === month);
    const paidRows = cohortRows.filter(isPaid);
    const unpaidRows = cohortRows.filter((r) => !isPaid(r));
    // Payments received: by payment date, only invoices that are paid.
    const paymentRows = included.filter((r) => isPaid(r) && r.paidDate && monthOf(r.paidDate) === month);
    return {
      month,
      purchased: cohortRows.length,
      purchasedAmount: cohortRows.reduce((t, r) => t + r.amount, 0),
      paid: paidRows.length,
      unpaid: unpaidRows.length,
      unpaidAmount: unpaidRows.reduce((t, r) => t + r.balance, 0),
      paidPct: cohortRows.length ? r1((paidRows.length / cohortRows.length) * 100) : null,
      avgDays: mean(paidRows.map(daysToPay).filter((d): d is number => d !== null)),
      paymentsReceived: paymentRows.length,
      paymentsAmount: paymentRows.reduce((t, r) => t + r.amount, 0),
      paymentsAvgDays: mean(paymentRows.map(daysToPay).filter((d): d is number => d !== null)),
      cohortRows,
      paymentRows,
    };
  });
}

export interface PaymentPerformance {
  /** Invoices in the history (all purchase dates). */
  total: number;
  /** Paid invoices with a usable payment date: the only ones the timing figures use. */
  completed: number;
  avgDays: number | null;
  medianDays: number | null;
  /** Percent of the completed payments made within 30 / 45 / 60 days, and after 60. Null when nothing is completed. */
  within30: number | null;
  within45: number | null;
  within60: number | null;
  after60: number | null;
  /** Percent of all purchased invoices still unpaid. */
  outstandingPct: number | null;
  outstandingCount: number;
  outstandingAmount: number;
  /** Paid invoices without a usable payment date, left out of the timing figures. */
  paidWithoutDate: number;
  /** Too few completed payments to rely on the percentages. */
  thin: boolean;
}

export const THIN_SAMPLE = 5;

export function paymentPerformance(rows: HistoryRow[]): PaymentPerformance {
  const days = rows.map(daysToPay).filter((d): d is number => d !== null);
  const share = (pred: (d: number) => boolean) => (days.length ? r1((days.filter(pred).length / days.length) * 100) : null);
  const open = rows.filter((r) => !isPaid(r));
  return {
    total: rows.length,
    completed: days.length,
    avgDays: mean(days),
    medianDays: median(days),
    within30: share((d) => d <= 30),
    within45: share((d) => d <= 45),
    within60: share((d) => d <= 60),
    after60: share((d) => d > 60),
    outstandingPct: rows.length ? r1((open.length / rows.length) * 100) : null,
    outstandingCount: open.length,
    outstandingAmount: open.reduce((t, r) => t + r.balance, 0),
    paidWithoutDate: rows.filter((r) => isPaid(r) && daysToPay(r) === null).length,
    thin: days.length < THIN_SAMPLE,
  };
}
