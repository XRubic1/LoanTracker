/**
 * The short sync: only what changed since the client was last read. Purchases, payments and charge backs since then are
 * asked for, saved invoices that did not change are left alone, and the aging list is then worked out from the saved
 * invoices (an invoice passing 45 days needs no portal read). Returns the reason when the answers do not add up, and
 * the caller reads the whole year instead. Adjustments that are neither payment nor charge back are caught by the weekly
 * full read. A failed portal call throws, so "could not read" is never taken for "nothing changed".
 */
import { getReserveReport, listBatchInvoices, listInvoicesSince, listRecentBatches, searchInvoices, type PortalInvoice, type PortalSession } from '../_shared/truPortal.ts';
import type { AccountRow, Admin } from '../_shared/portalAccess.ts';
import { purchaseDates, saveBrokerHistory, type SavedInvoice } from '../client-analysis/brokerCollect.ts';
import { atMost } from '../../../src/lib/inBatches.ts';
import { parseReserveRows } from '../../../src/lib/reserveAnalysis.ts';
import { movements, usDay } from '../../../src/lib/hourlySync.ts';
import { changesSince, differs, lookupsNeeded, searchFrom, type SyncState } from '../../../src/lib/deltaSync.ts';

const DAY = 24 * 60 * 60 * 1000;
export const yearAgo = (): string => new Date(Date.now() - 366 * DAY).toISOString().slice(0, 10);

/** Every saved invoice of one client from the last year, past the database's page limit. */
export async function savedInvoices(admin: Admin, accountId: number): Promise<SavedInvoice[]> {
  const all: SavedInvoice[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from('broker_credit_invoices')
      .select('invoice_key, invoice_no, broker_name, debtor_key, amount, balance, invoice_date, purchase_date, paid_date, batch_no')
      .eq('account_id', accountId)
      .gte('invoice_date', yearAgo())
      .order('invoice_key')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    all.push(...((data ?? []) as SavedInvoice[]));
    if ((data?.length ?? 0) < 1000) return all;
  }
}

export async function readChanges(admin: Admin, account: AccountRow, session: PortalSession, state: SyncState): Promise<{ fetched: number } | { fallback: string }> {
  const now = new Date();
  const since = changesSince(state.read_at);
  const saved = new Map((await savedInvoices(admin, account.id)).map((r) => [Number(r.invoice_key), r]));
  const moved = movements(parseReserveRows(await getReserveReport(session, usDay(since), usDay(now))));
  // A payment on an invoice already saved as paid changes nothing; a charge back can reopen it.
  const relevant = moved.filter((m) => m.chargeback || Number(saved.get(m.invoiceKey)?.balance ?? 1) > 0);
  const from = searchFrom(state.read_at, relevant.map((m) => saved.get(m.invoiceKey)?.invoice_date ?? null));

  const [recent, batches] = await Promise.all([
    listInvoicesSince(session, from),
    listRecentBatches(session, Math.ceil((now.getTime() - from.getTime()) / DAY) + 1),
  ]);
  if (!recent) return { fallback: 'too many invoices for one search' };
  const fetched = new Map<number, PortalInvoice>(recent.map((i) => [i.invoiceKey, i]));

  // Batches bought since the last read: every invoice in them must be either fetched or saved.
  const bought = batches.filter((b) => b.postDate && b.postDate.slice(0, 10) >= since.toISOString().slice(0, 10));
  const contents = await atMost(3, bought, async (b) => ({ batch: b, invoices: await listBatchInvoices(session, b.transKey) }));
  const asKey = (i: { invoiceKey: number; invoiceNo: string }) => ({ key: i.invoiceKey, invoiceNo: i.invoiceNo });
  const lookups = lookupsNeeded(relevant.map(asKey), contents.flatMap((c) => c.invoices.map(asKey)), saved, fetched);
  if (!lookups) return { fallback: 'too many invoices to look up one by one' };
  const found = await atMost(3, lookups, async (l) => ({ l, hit: (await searchInvoices(session, { invoice: l.invoiceNo })).find((r) => r.invoiceKey === l.key) }));
  for (const { l, hit } of found) {
    if (hit) fetched.set(l.key, hit);
    else if (l.mustFind) return { fallback: 'an invoice could not be found' };
  }

  // A saved invoice that was bought just now: only the purchase date is new.
  for (const { batch, invoices } of contents) {
    for (const i of invoices) {
      if (fetched.has(i.invoiceKey) || saved.get(i.invoiceKey)?.purchase_date !== null) continue;
      const { error } = await admin
        .from('broker_credit_invoices')
        .update({ purchase_date: batch.postDate!.slice(0, 10), batch_no: String(batch.batchNo) })
        .eq('account_id', account.id)
        .eq('invoice_key', i.invoiceKey);
      if (error) throw new Error(error.message);
    }
  }

  // Only what differs from the saved row is written.
  const paid = new Map<number, string>();
  for (const m of moved) if (m.paidDate) paid.set(m.invoiceKey, m.paidDate);
  const purchase = purchaseDates(batches);
  const changed = [...fetched.values()].filter((i) => differs(saved.get(i.invoiceKey), i, purchase.has(String(i.batchNo).trim()), paid.has(i.invoiceKey)));
  await saveBrokerHistory(admin, account.id, changed, paid, purchase, undefined, saved);
  return { fetched: fetched.size };
}
