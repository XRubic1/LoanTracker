/**
 * The active aging population: open invoices older than 45 days, counted from the PURCHASE date (the portal's batch
 * posting date), never from the invoice date. Pure (no network), so the edge function and the tests share it.
 */

export const AGING_AFTER_DAYS = 45;
const DAY = 86_400_000;

export interface SyncInvoice {
  invoiceKey: number;
  invoiceNo: string;
  debtorName: string;
  debtorKey: number;
  amount: number;
  balance: number;
  /** YYYY-MM-DD or null */
  invoiceDate: string | null;
  batchNo: string;
}

export interface AgingRow {
  invoice_key: number;
  invoice_no: string;
  broker_name: string;
  debtor_key: number | null;
  amount: number;
  balance: number;
  invoice_date: string | null;
  purchase_date: string;
  batch_no: string;
}

/** Whole days from a YYYY-MM-DD date to `today`; null when the date is missing or not a date. */
export function ageInDays(date: string | null | undefined, today: string): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return null;
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date.slice(0, 10)}T00:00:00Z`)) / DAY);
}

export interface SyncPlan {
  /** Open invoices older than 45 days by purchase date: insert or update. */
  upserts: AgingRow[];
  /** Invoices the portal now shows as fully paid: leave the active list. */
  paidKeys: number[];
  /** Open invoices whose batch has no known posting date: kept out of the list rather than aged from another date. */
  noPurchaseDate: number;
}

/**
 * @param invoices every invoice the portal returned for the client
 * @param batchDates batch number -> posting date (purchase date)
 * @param trackedKeys invoice keys currently in the active list for this client
 */
export function planSync(invoices: SyncInvoice[], batchDates: Map<string, string>, trackedKeys: Set<number>, today: string): SyncPlan {
  const upserts: AgingRow[] = [];
  const paidKeys: number[] = [];
  let noPurchaseDate = 0;
  for (const i of invoices) {
    if (!(i.invoiceKey > 0)) continue;
    if (i.balance <= 0) {
      if (trackedKeys.has(i.invoiceKey)) paidKeys.push(i.invoiceKey);
      continue;
    }
    const purchase = batchDates.get(String(i.batchNo).trim());
    const age = ageInDays(purchase, today);
    if (!purchase || age == null) {
      noPurchaseDate += 1;
      continue;
    }
    if (age <= AGING_AFTER_DAYS || !i.debtorName.trim()) continue;
    upserts.push({
      invoice_key: i.invoiceKey,
      invoice_no: i.invoiceNo,
      broker_name: i.debtorName.trim(),
      debtor_key: i.debtorKey > 0 ? i.debtorKey : null,
      amount: i.amount,
      balance: i.balance,
      invoice_date: i.invoiceDate,
      purchase_date: purchase.slice(0, 10),
      batch_no: String(i.batchNo).trim(),
    });
  }
  return { upserts, paidKeys, noPurchaseDate };
}

export interface ListRow {
  accountId: number;
  invoiceKey: number;
  brokerKey: string;
  brokerName: string;
  invoiceNo: string;
  clientLabel: string;
  amount: number;
  balance: number;
  purchaseDate: string;
  categoryIds: number[];
  /** What is wrong, from the newest AI summary (null when none was generated). */
  issue?: string | null;
  summaryAt?: string | null;
}

export interface ListQuery {
  search?: string;
  brokerKey?: string;
  /** Match invoices having ANY of these categories; the value 0 means "no category". */
  categoryIds?: number[];
  minAge?: number;
  maxAge?: number;
  sort?: 'age' | 'balance' | 'broker' | 'invoiceNo' | 'amount';
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
}

export function queryList(rows: ListRow[], q: ListQuery, today: string) {
  const needle = (q.search ?? '').trim().toLowerCase();
  const cats = q.categoryIds ?? [];
  const filtered = rows.filter((r) => {
    const age = ageInDays(r.purchaseDate, today) ?? 0;
    if (q.brokerKey && r.brokerKey !== q.brokerKey) return false;
    if (q.minAge != null && age < q.minAge) return false;
    if (q.maxAge != null && age > q.maxAge) return false;
    if (cats.length && !(r.categoryIds.length === 0 ? cats.includes(0) : r.categoryIds.some((c) => cats.includes(c)))) return false;
    if (needle && !`${r.brokerName} ${r.invoiceNo} ${r.clientLabel}`.toLowerCase().includes(needle)) return false;
    return true;
  });
  const dir = q.dir === 'asc' ? 1 : -1;
  const sort = q.sort ?? 'age';
  const value = (r: ListRow): number | string =>
    sort === 'age' ? ageInDays(r.purchaseDate, today) ?? 0 : sort === 'balance' ? r.balance : sort === 'amount' ? r.amount : sort === 'broker' ? r.brokerName.toLowerCase() : r.invoiceNo;
  filtered.sort((a, b) => {
    const x = value(a);
    const y = value(b);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return c * dir || a.invoiceKey - b.invoiceKey;
  });
  const pageSize = Math.min(200, Math.max(1, q.pageSize ?? 50));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(pages, Math.max(1, q.page ?? 1));
  return {
    total: filtered.length,
    totalBalance: filtered.reduce((t, r) => t + r.balance, 0),
    page,
    pages,
    rows: filtered.slice((page - 1) * pageSize, page * pageSize),
  };
}

/** A category name as stored: trimmed, single spaces. Null when it is empty or too long. */
export function cleanCategoryName(raw: unknown): string | null {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  return name.length >= 1 && name.length <= 60 ? name : null;
}

export const DEFAULT_CATEGORIES = ['Claim', 'Paperwork Issue', 'Broker Delaying Payment', 'Dispute', 'Missing Documents', 'No Response from Broker', 'Other'];
