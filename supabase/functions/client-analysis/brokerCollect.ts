/**
 * Broker Credit data: every invoice of a client's last 12 months with its broker, dates and balance, and the date the
 * broker paid (the newest "Pmt" line of the portal's reserve report on that invoice). Kept in broker_credit_invoices.
 */
import { getReserveReport, listLastYearInvoices, listRecentBatches, type PortalInvoice, type PortalSession } from '../_shared/truPortal.ts';
import { parseReserveRows } from '../../../src/lib/reserveAnalysis.ts';
import type { Admin } from '../_shared/portalAccess.ts';
import { atMost } from '../../../src/lib/inBatches.ts';

const WORDS = /\b(INC|LLC|LTD|CORP|CORPORATION|CO|COMPANY|LP|LLP)\b/g;

/** The same broker under spellings like "RXO fka XPO LOGISTICS, LLC" and "RXO FKA XPO LOGISTICS" is one key. */
export function brokerKeyOf(name: string): string {
  return name
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(WORDS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const us = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;

/** The reserve report in 3-month windows (the portal may cap one answer), as invoiceKey -> newest payment day. */
export async function paymentDays(session: PortalSession): Promise<Map<number, string>> {
  const paid = new Map<number, string>();
  const end = new Date();
  const windows = await atMost(2, [0, 1, 2, 3], (w) => {
    const to = new Date(end.getTime() - w * 91 * 86_400_000);
    const from = new Date(to.getTime() - 91 * 86_400_000);
    const read = () => getReserveReport(session, us(from), us(to));
    // A missed window would blank paid dates, so a refused one is asked once more before it is given up.
    return read().catch(read).catch(() => []);
  });
  for (const window of windows) {
    for (const r of parseReserveRows(window)) {
      if (r.invoiceKey <= 0 || !r.date || !/^pmt$/i.test(r.activity.trim())) continue;
      const cur = paid.get(r.invoiceKey);
      if (!cur || r.date > cur) paid.set(r.invoiceKey, r.date);
    }
  }
  return paid;
}

/** The portal's batch posting date per batch number: the purchase date of every invoice in that batch. */
export function purchaseDates(batches: { batchNo: number; postDate: string | null }[]): Map<string, string> {
  const purchase = new Map<string, string>();
  for (const b of batches) if (b.postDate) purchase.set(String(b.batchNo), b.postDate);
  return purchase;
}

export interface SavedInvoice {
  invoice_key: number;
  invoice_no: string | null;
  broker_name: string;
  debtor_key: number | null;
  amount: number;
  balance: number;
  invoice_date: string | null;
  purchase_date: string | null;
  paid_date: string | null;
  batch_no: string | null;
}

/** Saves invoices into broker_credit_invoices; `onlyBrokerKey` limits it to one broker (the manual refresh). */
export async function saveBrokerHistory(
  admin: Admin,
  accountId: number,
  invoices: PortalInvoice[],
  paid: Map<number, string>,
  purchase: Map<string, string>,
  onlyBrokerKey?: string,
  /** What is already saved, kept where a short read does not say (a paid day, a purchase date). */
  saved?: Map<number, SavedInvoice>
): Promise<{ invoices: number; withPaidDate: number }> {
  const now = new Date().toISOString();
  const rows = invoices
    .filter((i) => i.invoiceKey > 0 && i.debtorName.trim() && i.invoiceDate)
    .map((i) => ({
      account_id: accountId,
      invoice_key: i.invoiceKey,
      broker_key: brokerKeyOf(i.debtorName),
      broker_name: i.debtorName.trim(),
      debtor_key: i.debtorKey > 0 ? i.debtorKey : null,
      invoice_no: i.invoiceNo,
      amount: i.amount,
      balance: i.balance,
      invoice_date: i.invoiceDate,
      paid_date: i.balance <= 0 ? paid.get(i.invoiceKey) ?? saved?.get(i.invoiceKey)?.paid_date ?? null : null,
      purchase_date: purchase.get(String(i.batchNo).trim()) ?? saved?.get(i.invoiceKey)?.purchase_date ?? null,
      batch_no: String(i.batchNo).trim() || null,
      refreshed_at: now,
    }))
    .filter((r) => r.broker_key && (!onlyBrokerKey || r.broker_key === onlyBrokerKey));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from('broker_credit_invoices').upsert(rows.slice(i, i + 500), { onConflict: 'account_id,invoice_key' });
    if (error) throw new Error(error.message);
  }
  return { invoices: rows.length, withPaidDate: rows.filter((r) => r.paid_date).length };
}

export async function collectBrokerHistory(admin: Admin, session: PortalSession, accountId: number): Promise<{ invoices: number; withPaidDate: number }> {
  const [invoices, paid, batches] = await Promise.all([listLastYearInvoices(session), paymentDays(session), listRecentBatches(session, 430).catch(() => [])]);
  return await saveBrokerHistory(admin, accountId, invoices, paid, purchaseDates(batches));
}
