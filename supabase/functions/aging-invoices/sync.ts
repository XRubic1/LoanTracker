/**
 * Keeps aging_invoices (the active list) in step with the portal for ONE client login: adds invoices that became
 * older than 45 days (by purchase date), refreshes the ones already listed, and removes the ones now paid.
 * Idempotent and safe to retry; paid invoices leave the list but their categories, notes and history stay. Never calls the AI.
 */
import { listLastYearInvoices, listRecentBatches, type PortalSession } from '../_shared/truPortal.ts';
import type { AccountRow, Admin } from '../_shared/portalAccess.ts';
import { brokerKeyOf, paymentDays, purchaseDates, saveBrokerHistory } from '../client-analysis/brokerCollect.ts';
import { decryptPassword } from '../_shared/portalAccess.ts';
import { normalizePortalUrl, portalLogin } from '../_shared/truPortal.ts';
import { planSync } from '../../../src/lib/agingInvoices.ts';

/** Batches are looked up this far back (days) to find each invoice's purchase date. */
const BATCH_LOOKBACK_DAYS = 430;
/** A run still marked "running" after this long is treated as dead, so a crash never blocks retries. */
const STALE_RUN_MS = 10 * 60 * 1000;
const CHUNK = 500;

/**
 * Limits a query on a table with an owner_id column to one team, unless the caller sees every team (a platform admin).
 * The team's own settings (categories, scoring, broker status) always belong to the caller's team; only the SOURCE data
 * (clients, invoices, payment history) is pooled across teams.
 */
// deno-lint-ignore no-explicit-any
export const inScope = (scopeAll: boolean, ownerId: string) => (q: any) => (scopeAll ? q : q.eq('owner_id', ownerId));

/** Limits a query on a table with an account_id column to these clients; when every team is in view the list is not sent (it would be very long). */
// deno-lint-ignore no-explicit-any
export const forAccounts = (scopeAll: boolean, ids: number[]) => (q: any) => (scopeAll ? q : q.in('account_id', ids));

export interface SyncResult {
  runId: number;
  processed: number;
  added: number;
  updated: number;
  removed: number;
  noPurchaseDate: number;
  /** Set when the aging list was synchronised but the payment history could not be refreshed. */
  historyWarning: string | null;
}

/** Logs in to a client's saved portal account. */
export async function portalSessionFor(account: AccountRow): Promise<PortalSession> {
  const base = normalizePortalUrl(account.portal_url);
  if (!base) throw new Error('This saved login has an invalid portal address.');
  return await portalLogin(base, account.username, await decryptPassword(account.password_enc));
}

export interface SyncOptions {
  /** Only this broker's invoices are read into the lists (the manual refresh); everything else is left alone. */
  brokerKey?: string;
  /** Also refresh the broker payment history (purchase and payment dates) from the same read. */
  withHistory?: boolean;
}

export type SyncTrigger = 'manual' | 'cron' | 'refresh' | 'hourly';

export async function writeAudit(
  admin: Admin,
  e: { ownerId: string; actorId?: string | null; actorLabel?: string; action: string; entityType: string; entityId?: string | number | null; previous?: unknown; next?: unknown }
) {
  const { error } = await admin.from('risk_audit_log').insert({
    owner_id: e.ownerId,
    actor_id: e.actorId ?? null,
    actor_label: e.actorLabel ?? 'system',
    action: e.action,
    entity_type: e.entityType,
    entity_id: e.entityId == null ? null : String(e.entityId),
    previous_value: e.previous ?? null,
    new_value: e.next ?? null,
  });
  if (error) console.log('audit log write failed:', error.message);
}

export async function syncAccount(
  admin: Admin,
  account: AccountRow,
  session: PortalSession,
  today: string,
  trigger: SyncTrigger,
  actor: { id: string | null; label: string },
  opts: SyncOptions = {}
): Promise<SyncResult> {
  const { data: running } = await admin
    .from('aging_sync_runs')
    .select('id, started_at')
    .eq('account_id', account.id)
    .eq('status', 'running')
    .gte('started_at', new Date(Date.now() - STALE_RUN_MS).toISOString())
    .limit(1);
  if (running?.length) throw new Error('This client is already being synchronised. Try again in a minute.');

  const { data: run, error: runError } = await admin
    .from('aging_sync_runs')
    .insert({ owner_id: account.owner_id, account_id: account.id, trigger })
    .select('id')
    .single();
  if (runError || !run) throw new Error(runError?.message ?? 'Could not start the synchronisation.');
  const runId = Number(run.id);

  try {
    const [allInvoices, batches, tracked, paid] = await Promise.all([
      listLastYearInvoices(session),
      listRecentBatches(session, BATCH_LOOKBACK_DAYS),
      admin.from('aging_invoices').select('invoice_key, broker_key').eq('account_id', account.id),
      // Asked for alongside the rest; a failure is kept and reported with the history below.
      opts.withHistory ? paymentDays(session).catch((err: unknown) => (err instanceof Error ? err : new Error('failed'))) : null,
    ]);
    if (tracked.error) throw new Error(tracked.error.message);
    // A one-broker refresh looks at that broker's invoices only.
    const only = opts.brokerKey;
    const invoices = only ? allInvoices.filter((i) => brokerKeyOf(i.debtorName) === only) : allInvoices;
    const trackedKeys = new Set<number>((tracked.data ?? []).filter((r) => !only || r.broker_key === only).map((r) => Number(r.invoice_key)));
    const batchDates = new Map<string, string>();
    for (const b of batches) if (b.postDate) batchDates.set(String(b.batchNo), b.postDate);

    const plan = planSync(invoices, batchDates, trackedKeys, today);
    const now = new Date().toISOString();
    const rows = plan.upserts
      .map((r) => ({ ...r, account_id: account.id, owner_id: account.owner_id, broker_key: brokerKeyOf(r.broker_name), last_synced_at: now }))
      .filter((r) => r.broker_key);
    for (let i = 0; i < rows.length; i += CHUNK) {
      const { error } = await admin.from('aging_invoices').upsert(rows.slice(i, i + CHUNK), { onConflict: 'account_id,invoice_key' });
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < plan.paidKeys.length; i += CHUNK) {
      const { error } = await admin.from('aging_invoices').delete().eq('account_id', account.id).in('invoice_key', plan.paidKeys.slice(i, i + CHUNK));
      if (error) throw new Error(error.message);
    }

    let historyWarning: string | null = null;
    if (opts.withHistory) {
      // The payment history is a second job: if it fails the aging list above is still correct, and the run says so.
      try {
        if (paid instanceof Error) throw paid;
        await saveBrokerHistory(admin, account.id, invoices, paid ?? new Map(), purchaseDates(batches), only);
      } catch (err) {
        historyWarning = `History not refreshed: ${err instanceof Error ? err.message : 'failed'}`.slice(0, 500);
      }
    }

    const result: SyncResult = {
      runId,
      processed: invoices.length,
      added: rows.filter((r) => !trackedKeys.has(r.invoice_key)).length,
      updated: rows.filter((r) => trackedKeys.has(r.invoice_key)).length,
      removed: plan.paidKeys.length,
      noPurchaseDate: plan.noPurchaseDate,
      historyWarning,
    };
    await admin
      .from('aging_sync_runs')
      .update({ status: 'ok', error: historyWarning, finished_at: new Date().toISOString(), processed: result.processed, added: result.added, updated: result.updated, removed: result.removed, no_purchase_date: result.noPurchaseDate })
      .eq('id', runId);
    await writeAudit(admin, {
      ownerId: account.owner_id,
      actorId: actor.id,
      actorLabel: actor.label,
      action: trigger === 'cron' ? 'aging_sync_automated' : trigger === 'refresh' ? 'broker_refresh_manual' : 'aging_sync_manual',
      entityType: 'portal_account',
      entityId: account.id,
      next: { added: result.added, updated: result.updated, removed: result.removed, noPurchaseDate: result.noPurchaseDate },
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Synchronisation failed.';
    await admin.from('aging_sync_runs').update({ status: 'failed', finished_at: new Date().toISOString(), error: message.slice(0, 500) }).eq('id', runId);
    throw err;
  }
}
