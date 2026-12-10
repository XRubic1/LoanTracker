/**
 * The hourly check during the day (see supabase/functions/aging-invoices/hourly.ts). Pure helpers: which invoices the
 * portal's recent reserve report shows a payment or charge back on, and which purchased batches are new.
 */
import type { ReserveRow } from '@/lib/reserveAnalysis';

export interface InvoiceMovement {
  invoiceKey: number;
  invoiceNo: string;
  /** Newest day (YYYY-MM-DD) a payment was posted, or null when there was only a charge back. */
  paidDate: string | null;
  chargeback: boolean;
}

const CHARGEBACK = /charge[\s-]?back|c\/b|recourse|reverse/i;

/** The invoices a reserve report shows a payment ("Pmt") or a charge back on, newest payment day each. */
export function movements(rows: Pick<ReserveRow, 'invoiceKey' | 'invNo' | 'activity' | 'description' | 'date'>[]): InvoiceMovement[] {
  const found = new Map<number, InvoiceMovement>();
  for (const r of rows) {
    if (!(r.invoiceKey > 0)) continue;
    const payment = /^pmt$/i.test(r.activity.trim());
    const chargeback = CHARGEBACK.test(`${r.activity} ${r.description}`);
    if (!payment && !chargeback) continue;
    const m = found.get(r.invoiceKey) ?? { invoiceKey: r.invoiceKey, invoiceNo: r.invNo, paidDate: null, chargeback: false };
    if (payment && r.date && (!m.paidDate || r.date > m.paidDate)) m.paidDate = r.date;
    if (chargeback) m.chargeback = true;
    found.set(r.invoiceKey, m);
  }
  return [...found.values()];
}

/** Batches in the portal's recent list that were not seen on an earlier check. */
export function newBatches<T extends { batchNo: number }>(recent: T[], seen: Set<number>): T[] {
  return recent.filter((b) => !seen.has(b.batchNo));
}

/** MM/DD/YYYY, as the portal's reports take their dates. */
export const usDay = (d: Date): string => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;
