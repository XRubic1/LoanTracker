/**
 * Manual "Refresh Data" for ONE broker, in three calls so the app can show real progress:
 *   broker_refresh_start    takes a lock on the broker (a second refresh of it is refused) and lists the clients to look at:
 *                           every one when the portal can be asked for the broker's totals, else those we hold invoices for;
 *   broker_refresh_check    asks the portal for one client's open total with the broker and compares it with ours (one small
 *                           request, so only the clients that differ are read in full);
 *   broker_refresh_account  reads one of those clients from the portal and saves only this broker's invoices;
 *   broker_refresh_finish   recalculates and saves this broker's score, then releases the lock.
 * A failed client leaves the last good data untouched (nothing is written before the read succeeds) and can be retried.
 * No AI is called anywhere in here.
 */
import { forAccounts, inScope, portalSessionFor, syncAccount, writeAudit } from './sync.ts';
import { debtorAging } from '../_shared/truPortal.ts';
import { brokerKeyOf } from '../client-analysis/brokerCollect.ts';
import { recalculateAndSave, type RiskCtx, type RiskReply } from './risk.ts';
import type { AccountRow } from '../_shared/portalAccess.ts';

const LOCK_TTL_MS = 5 * 60 * 1000;

/**
 * FactorSoft's own keys for the broker, the same for every client. Usually one; a few brokers are filed twice under
 * the same name, and their totals are added up.
 */
async function debtorKeys(ctx: RiskCtx, brokerKey: string, name: string): Promise<number[]> {
  const { data } = await ctx.admin.from('broker_credit_invoices').select('debtor_key').eq('broker_key', brokerKey).not('debtor_key', 'is', null).order('purchase_date', { ascending: false, nullsFirst: false }).limit(1000);
  const keys = new Set<number>((data ?? []).map((r) => Number(r.debtor_key)).filter((k) => k > 0));
  if (keys.size === 0 && name) {
    // Nobody has billed it that we know of: the record kept from a lookup, under the same name.
    const { data: kept } = await ctx.admin.from('broker_factorsoft').select('debtor_key, broker_name').ilike('broker_name', name.replace(/[%_]/g, ' ')).limit(5);
    for (const r of kept ?? []) if (brokerKeyOf(String(r.broker_name)) === brokerKey) keys.add(Number(r.debtor_key));
  }
  return [...keys].slice(0, 4);
}

/** The lock this caller holds for the broker, or null. */
async function heldLock(ctx: RiskCtx, brokerKey: string, token: string) {
  const { data } = await ctx.admin.from('broker_refresh_locks').select('token').eq('owner_id', ctx.ownerId).eq('broker_key', brokerKey).eq('token', token).maybeSingle();
  return data;
}

export async function handleRefresh(action: string, body: Record<string, unknown>, ctx: RiskCtx): Promise<RiskReply | null> {
  if (action !== 'broker_refresh_start' && action !== 'broker_refresh_check' && action !== 'broker_refresh_account' && action !== 'broker_refresh_finish') return null;
  const { admin, ownerId } = ctx;
  const brokerKey = String(body.brokerKey ?? '');
  if (!brokerKey) return { status: 400, body: { error: 'Missing broker.' } };

  if (action === 'broker_refresh_start') {
    // The clients that bill this broker, from what we already hold.
    const mine = await ctx.fetchAll<Record<string, unknown>>((from, to) => inScope(ctx.scopeAll, ownerId)(admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to));
    const ids = mine.map((a) => Number(a.id));
    const [a, h] = await Promise.all([
      ctx.fetchAll<{ account_id: number }>((from, to) => inScope(ctx.scopeAll, ownerId)(admin.from('aging_invoices').select('account_id')).eq('broker_key', brokerKey).order('account_id').order('invoice_key').range(from, to)).then((data) => ({ data })),
      ids.length ? ctx.fetchAll<{ account_id: number }>((from, to) => forAccounts(ctx.scopeAll, ids)(admin.from('broker_credit_invoices').select('account_id')).eq('broker_key', brokerKey).order('account_id').order('invoice_key').range(from, to)).then((data) => ({ data })) : Promise.resolve({ data: [] as { account_id: number }[] }),
    ]);
    const hasBroker = new Set<number>([...(a.data ?? []), ...(h.data ?? [])].map((r) => Number(r.account_id)));
    // With the broker's FactorSoft key every client can be asked, so one that only just started billing it is not missed.
    // Only for a caller that checks before reading (`quick`): an older one would read every client in full.
    const quick = body.quick === true && (await debtorKeys(ctx, brokerKey, String(body.brokerName ?? '').trim())).length > 0;
    const accounts = mine.filter((x) => quick || hasBroker.has(Number(x.id))).map((x) => ({ id: Number(x.id), label: String(x.label ?? '') }));
    if (accounts.length === 0) return { status: 404, body: { error: 'No client has invoices for this broker yet. Sync the clients first.' } };

    // Take the lock. An old one (its owner closed the page) is cleared first; a live one refuses a second refresh.
    await admin.from('broker_refresh_locks').delete().eq('owner_id', ownerId).eq('broker_key', brokerKey).lt('started_at', new Date(Date.now() - LOCK_TTL_MS).toISOString());
    const { data: lock, error } = await admin.from('broker_refresh_locks').insert({ owner_id: ownerId, broker_key: brokerKey, started_by: ctx.actor.actorLabel }).select('token').single();
    if (error || !lock) return { status: 409, body: { error: 'This broker is already being refreshed. Wait for it to finish.' } };
    return { status: 200, body: { ok: true, token: String(lock.token), accounts, quick } };
  }

  const token = String(body.token ?? '');
  if (!(await heldLock(ctx, brokerKey, token))) return { status: 409, body: { error: 'This refresh is no longer active (it timed out or finished). Start it again.' } };

  if (action === 'broker_refresh_check') {
    const accountId = Number(body.accountId);
    const { data: found } = Number.isInteger(accountId) ? await inScope(ctx.scopeAll, ownerId)(admin.from('portal_upload_accounts').select('*').eq('id', accountId)).maybeSingle() : { data: null };
    if (!found) return { status: 404, body: { error: 'Client login not found.' } };
    await admin.from('broker_refresh_locks').update({ started_at: new Date().toISOString() }).eq('owner_id', ownerId).eq('broker_key', brokerKey).eq('token', token);
    try {
      const keys = await debtorKeys(ctx, brokerKey, String(body.brokerName ?? '').trim());
      const session = await portalSessionFor(found as AccountRow);
      let portal = 0;
      for (const key of keys) portal += (await debtorAging(session, key)).aging.reduce((t, n) => t + n, 0);
      const rows = await ctx.fetchAll<{ balance: number }>((from, to) => admin.from('broker_credit_invoices').select('balance').eq('account_id', accountId).eq('broker_key', brokerKey).gt('balance', 0).order('invoice_key').range(from, to));
      const saved = rows.reduce((t, r) => t + Number(r.balance), 0);
      return { status: 200, body: { ok: true, portal, saved, changed: Math.abs(portal - saved) > 0.005 } };
    } catch (err) {
      return { status: 502, body: { error: err instanceof Error ? err.message : 'Could not read this client from the portal.' } };
    }
  }

  if (action === 'broker_refresh_account') {
    const accountId = Number(body.accountId);
    const { data: found } = Number.isInteger(accountId) ? await inScope(ctx.scopeAll, ownerId)(admin.from('portal_upload_accounts').select('*').eq('id', accountId)).maybeSingle() : { data: null };
    if (!found) return { status: 404, body: { error: 'Client login not found.' } };
    // Keep the lock alive while the refresh is making progress.
    await admin.from('broker_refresh_locks').update({ started_at: new Date().toISOString() }).eq('owner_id', ownerId).eq('broker_key', brokerKey).eq('token', token);
    try {
      const account = found as AccountRow;
      const result = await syncAccount(admin, account, await portalSessionFor(account), ctx.today, 'refresh', { id: ctx.actor.actorId, label: ctx.actor.actorLabel }, { brokerKey, withHistory: true });
      return { status: 200, body: { ok: true, result } };
    } catch (err) {
      return { status: 502, body: { error: err instanceof Error ? err.message : 'Could not read this client from the portal.' } };
    }
  }

  // broker_refresh_finish
  try {
    if (body.failed === true) {
      await writeAudit(admin, { ...ctx.actor, action: 'broker_refresh_failed', entityType: 'broker', entityId: brokerKey, next: { error: String(body.error ?? '').slice(0, 300) } });
      return { status: 200, body: { ok: true, recalculated: false } };
    }
    const recalculated = await recalculateAndSave(ctx, brokerKey, 'refresh');
    return { status: 200, body: { ok: true, recalculated: true, ...recalculated } };
  } catch (err) {
    return { status: 500, body: { error: err instanceof Error ? err.message : 'Could not recalculate the score.' } };
  } finally {
    await admin.from('broker_refresh_locks').delete().eq('owner_id', ownerId).eq('broker_key', brokerKey).eq('token', token);
  }
}
