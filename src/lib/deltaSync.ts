/** The decisions of a short sync (only what changed since the last one). See supabase/functions/aging-invoices/delta.ts. */
const DAY = 24 * 60 * 60 * 1000;

/** Every client is read in full each Saturday; a sync does it itself only when that was missed. */
export const FULL_EVERY_DAYS = 8;
/** Payments post the day after and portal dates are whole days: look this far behind the last read. */
export const OVERLAP_DAYS = 3;
/** Invoices dated this long before the last read are searched again: they can be bought days after their date. */
export const INVOICE_LOOKBACK_DAYS = 45;
/** Up to this many older invoices are looked up one by one; more than that, the search reaches back to them instead. */
export const MAX_SINGLE_LOOKUPS = 8;

export interface SyncState {
  full_read_at: string;
  read_at: string;
  username: string;
}

export function canReadChangesOnly(state: SyncState | null | undefined, username: string, now: Date): state is SyncState {
  if (!state) return false;
  if (state.username.trim().toLowerCase() !== username.trim().toLowerCase()) return false;
  const full = Date.parse(state.full_read_at);
  return Number.isFinite(full) && Number.isFinite(Date.parse(state.read_at)) && now.getTime() - full < FULL_EVERY_DAYS * DAY;
}

/** Payments, charge backs and purchases are asked for from this day. */
export const changesSince = (readAt: string): Date => new Date(Date.parse(readAt) - OVERLAP_DAYS * DAY);

/**
 * How far back (by invoice date) to search. `moved` holds the invoice dates of saved invoices that had a payment or
 * charge back: a few older ones are looked up one by one, many widen the search instead.
 */
export function searchFrom(readAt: string, moved: (string | null)[]): Date {
  const usual = Date.parse(readAt) - INVOICE_LOOKBACK_DAYS * DAY;
  const older = moved.map((d) => Date.parse(`${d}T00:00:00Z`)).filter((t) => Number.isFinite(t) && t < usual);
  return new Date(older.length > MAX_SINGLE_LOOKUPS ? Math.min(...older) - DAY : usual);
}

/** Invoices looked up one at a time in one short read; past this a full read is cheaper. */
export const MAX_LOOKUPS = 25;

export interface SavedRow {
  invoice_no: string | null;
  amount: number;
  balance: number;
  purchase_date: string | null;
  paid_date: string | null;
}

export interface Lookup {
  key: number;
  invoiceNo: string;
  /** Not finding it means the saved copy can't be trusted. */
  mustFind: boolean;
}

/**
 * What the dated search did not return and has to be asked for one by one: invoices with a payment or charge back, and
 * invoices of a newly bought batch that were never saved. Null when there are too many.
 */
export function lookupsNeeded(
  moved: { key: number; invoiceNo: string }[],
  bought: { key: number; invoiceNo: string }[],
  saved: Map<number, Pick<SavedRow, 'invoice_no'>>,
  fetched: { has: (key: number) => boolean }
): Lookup[] | null {
  const out = new Map<number, Lookup>();
  for (const m of moved) {
    if (!fetched.has(m.key)) out.set(m.key, { key: m.key, invoiceNo: saved.get(m.key)?.invoice_no || m.invoiceNo, mustFind: saved.has(m.key) });
  }
  for (const b of bought) {
    if (!fetched.has(b.key) && !saved.has(b.key)) out.set(b.key, { key: b.key, invoiceNo: b.invoiceNo, mustFind: true });
  }
  return out.size > MAX_LOOKUPS ? null : [...out.values()];
}

/** Whether the portal's answer says something the saved row does not. */
export function differs(saved: SavedRow | undefined, now: { amount: number; balance: number }, purchaseKnown: boolean, paidKnown: boolean): boolean {
  if (!saved) return true;
  if (Math.abs(Number(saved.balance) - now.balance) >= 0.005 || Math.abs(Number(saved.amount) - now.amount) >= 0.005) return true;
  return (!saved.purchase_date && purchaseKnown) || (now.balance <= 0 && !saved.paid_date && paidKnown);
}

/**
 * After a complete full read: saved invoices still shown as open that the portal no longer returns (a changed login, a
 * voided invoice). The margin keeps invoices just leaving the portal's one-year window.
 */
export function goneInvoices(saved: { invoice_key: number; balance: number; invoice_date: string | null }[], returned: Set<number>, now: Date): number[] {
  if (!returned.size) return [];
  const from = new Date(now.getTime() - 360 * DAY).toISOString().slice(0, 10);
  return saved.filter((r) => Number(r.balance) > 0 && !!r.invoice_date && r.invoice_date >= from && !returned.has(Number(r.invoice_key))).map((r) => Number(r.invoice_key));
}
