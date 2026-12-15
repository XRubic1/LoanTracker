/**
 * The hourly check during business hours (Mon-Fri 08:00-17:59 Europe/Skopje), called by pg_cron. Between the nightly full
 * synchronisations it keeps the open A/R from going stale:
 *   1. Payments and charge backs. A/R posts payments the day after, so the portal's reserve report for the last few
 *      days is read (one call per client). Every invoice it shows a payment or charge back on is looked up again in the
 *      portal; a paid invoice leaves the aging list and gets its paid date, any other balance is updated.
 *   2. Purchased batches. The client's recent batches are compared with the ones seen on earlier checks; when a new batch
 *      was purchased the client is synchronised (aging list + purchase dates), so its invoices start aging at once.
 * A client's first check only records the batches that exist (nothing is synchronised for them). Clients are done in
 * turn within a time budget; what is left waits for the next hour. No AI is called and only counts are returned.
 */
import type { Admin, AccountRow } from '../_shared/portalAccess.ts';
import { getReserveReport, listRecentBatches, searchInvoices, type PortalSession } from '../_shared/truPortal.ts';
import { parseReserveRows } from '../../../src/lib/reserveAnalysis.ts';
import { inBusinessHours } from '../../../src/lib/nightlyWindow.ts';
import { movements, newBatches, usDay, type InvoiceMovement } from '../../../src/lib/hourlySync.ts';
import { portalSessionFor, syncAccount } from './sync.ts';
import { platformAdminOwners } from './schedule.ts';
import { recalculateAllTeamsChunk, recalculateAndSave, type RiskCtx } from './risk.ts';

const BUDGET_MS = 100_000;
/** Days of the reserve report read each hour: yesterday's payments, with room for a weekend or a late posting. */
const REPORT_DAYS = 3;
/** Days of purchased batches looked at for new ones. */
const BATCH_DAYS = 7;
/** Invoices looked up again per client in one check. */
const MAX_LOOKUPS = 40;

/** What happened to one invoice the report showed a payment or charge back on (kept for the Super Admin table). */
export interface HourlyDetail {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  /** paid = left the open list; balance = balance changed; unchanged = portal balance equals ours; not_open = we do not track it as open; not_found = the portal search did not return it; skipped = over the per-hour limit. */
  kind: 'paid' | 'balance' | 'unchanged' | 'not_open' | 'not_found' | 'skipped';
  before: number | null;
  after: number | null;
  paidDate: string | null;
  chargeback: boolean;
}
const MAX_DETAILS = 200;

interface Applied {
  removed: number;
  updated: number;
  unchanged: number;
  notOpen: number;
  looked: number;
  details: HourlyDetail[];
}

/** Look the invoices up again and bring both tables in step with the portal's balance. */
async function applyMovements(admin: Admin, account: AccountRow, session: PortalSession, moved: InvoiceMovement[]): Promise<Applied> {
  const keys = moved.map((m) => m.invoiceKey);
  const [aging, credit] = await Promise.all([
    admin.from('aging_invoices').select('invoice_key, invoice_no, broker_name, balance').eq('account_id', account.id).in('invoice_key', keys),
    admin.from('broker_credit_invoices').select('invoice_key, invoice_no, broker_name, balance').eq('account_id', account.id).in('invoice_key', keys).gt('balance', 0),
  ]);
  const open = new Map<number, { invoiceNo: string; broker: string; balance: number }>();
  for (const r of [...(credit.data ?? []), ...(aging.data ?? [])]) open.set(Number(r.invoice_key), { invoiceNo: String(r.invoice_no ?? ''), broker: String(r.broker_name ?? ''), balance: Number(r.balance ?? 0) });
  const out: Applied = { removed: 0, updated: 0, unchanged: 0, notOpen: 0, looked: 0, details: [] };
  const note = (d: HourlyDetail) => { if (out.details.length < MAX_DETAILS) out.details.push(d); };
  const now = new Date().toISOString();
  for (const m of moved) {
    const known = open.get(m.invoiceKey);
    const base = { invoiceKey: m.invoiceKey, invoiceNo: known?.invoiceNo || m.invoiceNo, broker: known?.broker ?? '', paidDate: m.paidDate, chargeback: m.chargeback };
    if (!known) {
      out.notOpen += 1;
      note({ ...base, kind: 'not_open', before: null, after: null });
      continue;
    }
    if (out.looked >= MAX_LOOKUPS) {
      note({ ...base, kind: 'skipped', before: known.balance, after: null });
      continue;
    }
    out.looked += 1;
    const rows = await searchInvoices(session, { invoice: known.invoiceNo || m.invoiceNo }).catch(() => []);
    const fresh = rows.find((r) => r.invoiceKey === m.invoiceKey);
    if (!fresh) {
      note({ ...base, kind: 'not_found', before: known.balance, after: null });
      continue;
    }
    if (Math.abs(fresh.balance - known.balance) < 0.005) {
      out.unchanged += 1;
      note({ ...base, kind: 'unchanged', before: known.balance, after: fresh.balance });
      continue;
    }
    if (fresh.balance <= 0) {
      await admin.from('aging_invoices').delete().eq('account_id', account.id).eq('invoice_key', m.invoiceKey);
      await admin.from('broker_credit_invoices').update({ balance: 0, paid_date: m.paidDate, refreshed_at: now }).eq('account_id', account.id).eq('invoice_key', m.invoiceKey);
      out.removed += 1;
      note({ ...base, kind: 'paid', before: known.balance, after: 0 });
    } else {
      await admin.from('aging_invoices').update({ balance: fresh.balance, last_synced_at: now }).eq('account_id', account.id).eq('invoice_key', m.invoiceKey);
      await admin.from('broker_credit_invoices').update({ balance: fresh.balance, paid_date: null, refreshed_at: now }).eq('account_id', account.id).eq('invoice_key', m.invoiceKey);
      out.updated += 1;
      note({ ...base, kind: 'balance', before: known.balance, after: fresh.balance });
    }
  }
  return out;
}

export async function runHourly(admin: Admin, todayEt: string, fetchAll: RiskCtx['fetchAll'], force = false): Promise<Record<string, unknown>> {
  const { data: settings } = await admin.from('risk_sync_settings').select('hourly_enabled').eq('id', 1).maybeSingle();
  if (!settings?.hourly_enabled) return { ok: true, skipped: 'The hourly check is switched off.' };
  if (!force && !inBusinessHours()) return { ok: true, skipped: 'Not business hours in Europe/Skopje.' };

  const started = Date.now();
  await admin.from('aging_hourly_runs').delete().lt('started_at', new Date(Date.now() - 30 * 86_400_000).toISOString());
  const { data: accounts } = await admin.from('portal_upload_accounts').select('*').order('id');
  // The clients checked longest ago go first, so a budget that runs out never starves the same clients.
  const { data: lastRuns } = await admin.from('aging_batch_seen').select('account_id, checked_at').order('checked_at', { ascending: false }).limit(5000);
  const lastCheck = new Map<number, string>();
  for (const r of lastRuns ?? []) if (!lastCheck.has(Number(r.account_id))) lastCheck.set(Number(r.account_id), String(r.checked_at));
  const queue = [...(accounts ?? [])].sort((a, b) => (lastCheck.get(Number(a.id)) ?? '').localeCompare(lastCheck.get(Number(b.id)) ?? ''));

  let checked = 0;
  let failed = 0;
  let notReached = 0;
  let removed = 0;
  let updated = 0;
  let batchesSynced = 0;
  const touchedOwners = new Set<string>();
  const to = new Date();
  const from = new Date(to.getTime() - REPORT_DAYS * 86_400_000);
  for (const row of queue) {
    const account = row as AccountRow;
    if (Date.now() - started > BUDGET_MS) {
      notReached += 1;
      continue;
    }
    const startedAt = new Date().toISOString();
    const rec: Record<string, unknown> = { owner_id: account.owner_id, account_id: account.id, started_at: startedAt, status: 'ok' };
    let details: HourlyDetail[] = [];
    const newBatchNos: number[] = [];
    try {
      const session = await portalSessionFor(account);
      // 1. Payments and charge backs posted lately.
      const reportRows = parseReserveRows(await getReserveReport(session, usDay(from), usDay(to)));
      const moved = movements(reportRows);
      rec.report_rows = reportRows.length;
      rec.invoices_moved = moved.length;
      if (moved.length) {
        const applied = await applyMovements(admin, account, session, moved);
        removed += applied.removed;
        updated += applied.updated;
        details = applied.details;
        Object.assign(rec, { reread: applied.looked, paid: applied.removed, balance_changed: applied.updated, unchanged: applied.unchanged, not_open: applied.notOpen });
        if (applied.removed || applied.updated) touchedOwners.add(account.owner_id);
      }
      // 2. Batches purchased since the last check.
      const recent = await listRecentBatches(session, BATCH_DAYS);
      const { data: seenRows } = await admin.from('aging_batch_seen').select('batch_no').eq('account_id', account.id);
      const firstCheck = !seenRows?.length;
      const fresh = newBatches(recent, new Set((seenRows ?? []).map((r) => Number(r.batch_no))));
      newBatchNos.push(...fresh.map((b) => b.batchNo));
      Object.assign(rec, { batches_listed: recent.length, new_batches: fresh.length, first_check: firstCheck });
      if (fresh.length && !firstCheck) {
        const sync = await syncAccount(admin, account, session, todayEt, 'hourly', { id: null, label: 'system' }, { withHistory: true });
        Object.assign(rec, { synced: true, sync_read: sync.processed, sync_added: sync.added, sync_updated: sync.updated, sync_removed: sync.removed });
        batchesSynced += 1;
        touchedOwners.add(account.owner_id);
      }
      const now = new Date().toISOString();
      if (recent.length) {
        await admin.from('aging_batch_seen').upsert(recent.map((b) => ({ account_id: account.id, batch_no: b.batchNo, post_date: b.postDate, checked_at: now })), { onConflict: 'account_id,batch_no' });
      } else {
        // Nothing to record, but the check itself is remembered so this client moves to the back of the queue.
        await admin.from('aging_batch_seen').upsert({ account_id: account.id, batch_no: 0, post_date: null, checked_at: now }, { onConflict: 'account_id,batch_no' });
      }
      checked += 1;
    } catch (err) {
      failed += 1;
      rec.status = 'failed';
      rec.error = (err instanceof Error ? err.message : 'failed').slice(0, 500);
      console.log('aging-invoices hourly: account', account.id, rec.error);
    }
    // The record for the Super Admin table; a failure to write it never stops the run.
    const { error: recError } = await admin.from('aging_hourly_runs').insert({ ...rec, finished_at: new Date().toISOString(), details: { invoices: details, newBatches: newBatchNos } });
    if (recError) console.log('aging-invoices hourly: could not record the run:', recError.message);
  }

  // Scores of every team whose data changed. Scoring reads the database only.
  let rescored = 0;
  // Platform admins' teams hold the all-teams scores, which are built a batch of brokers at a time below.
  const adminOwners = await platformAdminOwners(admin).catch(() => new Set<string>());
  for (const ownerId of touchedOwners) {
    if (adminOwners.has(ownerId)) continue;
    try {
      const ctx: RiskCtx = { admin, ownerId, actor: { ownerId, actorId: '', actorLabel: 'system' }, canManage: false, scopeAll: adminOwners.has(ownerId), today: todayEt, fetchAll };
      await recalculateAndSave(ctx, null, 'cron');
      rescored += 1;
    } catch (err) {
      console.log('aging-invoices hourly: scoring failed for a team:', err instanceof Error ? err.message : 'failed');
    }
  }
  // The all-teams scores of each platform admin, within a time budget; what is left is carried on by the next run.
  let allTeams: Record<string, unknown>[] = [];
  const perAdmin = Math.floor(25_000 / Math.max(1, adminOwners.size));
  for (const ownerId of adminOwners) {
    try {
      const ctx: RiskCtx = { admin, ownerId, actor: { ownerId, actorId: '', actorLabel: 'system' }, canManage: false, scopeAll: true, today: todayEt, fetchAll };
      allTeams.push(await recalculateAllTeamsChunk(ctx, { budgetMs: perAdmin, maxAgeMs: (touchedOwners.size ? 50 * 60 * 1000 : 20 * 60 * 60 * 1000) }));
    } catch (err) {
      console.log('aging-invoices hourly: all-teams scoring failed:', err instanceof Error ? err.message : 'failed');
      allTeams.push({ error: err instanceof Error ? err.message.slice(0, 200) : 'failed' });
    }
  }
  return { ok: true, checked, failed, notReached, paidOrClosed: removed, balanceChanged: updated, batchesSynced, teamsRescored: rescored, allTeams };
}
