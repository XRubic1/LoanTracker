/**
 * How old the open A/R is: what is still unpaid after 45 days and after 60 days, counted from the invoice date.
 * Pure: it takes the open invoices and today's date.
 */
export interface AgingInvoice {
  invoiceNo: string;
  broker: string;
  balance: number;
  /** YYYY-MM-DD */
  date: string;
}

export interface AgingPart {
  amount: number;
  count: number;
  /** Share of all open A/R, 0-100. */
  percent: number;
}

export interface Aging {
  total: AgingPart;
  /** Up to 45 days old. */
  current: AgingPart;
  /** Older than 45 days (includes the ones older than 60). */
  over45: AgingPart;
  /** Older than 60 days. */
  over60: AgingPart;
  /** The oldest open invoices older than 45 days, oldest first. */
  oldest: (AgingInvoice & { days: number })[];
}

const DAY = 86_400_000;
export const AGING_FIRST = 45;
export const AGING_SECOND = 60;

/** What is open with each broker (all open invoices, not only the old ones), keyed by upper-case broker name. */
export function brokerOpen(invoices: AgingInvoice[]): Map<string, { amount: number; count: number }> {
  const out = new Map<string, { amount: number; count: number }>();
  for (const i of invoices) {
    if (i.balance <= 0) continue;
    const key = i.broker.trim().toUpperCase();
    const cur = out.get(key) ?? { amount: 0, count: 0 };
    out.set(key, { amount: cur.amount + i.balance, count: cur.count + 1 });
  }
  return out;
}

export const invoiceAge = (date: string, today: string) => Math.round((Date.parse(today) - Date.parse(date)) / DAY);

export function buildAging(invoices: AgingInvoice[], today: string, listSize = 8): Aging {
  const open = invoices.filter((i) => i.balance > 0);
  const sum = (list: AgingInvoice[]) => list.reduce((s, i) => s + i.balance, 0);
  const all = sum(open);
  const part = (list: AgingInvoice[]): AgingPart => ({
    amount: sum(list),
    count: list.length,
    percent: all > 0 ? (sum(list) / all) * 100 : 0,
  });
  const aged = open.map((i) => ({ ...i, days: invoiceAge(i.date, today) }));
  const over45 = aged.filter((i) => i.days > AGING_FIRST);
  return {
    total: part(open),
    current: part(aged.filter((i) => i.days <= AGING_FIRST)),
    over45: part(over45),
    over60: part(aged.filter((i) => i.days > AGING_SECOND)),
    oldest: [...over45].sort((a, b) => b.days - a.days || b.balance - a.balance).slice(0, listSize),
  };
}
