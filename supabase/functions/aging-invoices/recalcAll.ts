/**
 * "Recalculate all": reads every client from the portal (aging list and payment history), works the all-teams scores
 * out again, then reads the FactorSoft record (contacts, credit, days to pay) of the brokers with open invoices. It runs on the server in slices: each call does about a minute of work in the background and then
 * calls the function again, so nothing depends on anyone's browser staying open. No AI is called.
 */
import type { Admin, AccountRow } from '../_shared/portalAccess.ts';
import { portalSessionFor, syncAccount } from './sync.ts';
import { readBrokersByName } from '../_shared/truBrokerBulk.ts';
import { allTeamsList, recalculateAllTeamsChunk, type RiskCtx } from './risk.ts';

/** No new client is started after this long; the ones under way still finish inside the function's time limit. */
const SLICE_MS = 70_000;
const AT_ONCE = 4;
const LEASE_MS = 200_000;
/** A job that has not moved for this long lost its chain (a deploy, a crash) and is picked up again. */
const STALLED_MS = 4 * 60_000;

interface Job {
  status: 'idle' | 'running' | 'done';
  run_id: string | null;
  phase: 'clients' | 'scores' | 'factorsoft';
  queue: number[];
  total: number;
  done: number;
  failed: number;
  brokers_left: number | null;
  started_by: string | null;
  started_at: string | null;
  heartbeat_at: string | null;
  lease_until: string | null;
  finished_at: string | null;
}

const read = async (admin: Admin): Promise<Job> => {
  const { data, error } = await admin.from('broker_recalc_job').select('*').eq('id', 1).single();
  if (error) throw new Error(error.message);
  return data as Job;
};

/** Ask the function to do the next slice. The database's own schedule secret proves the call is ours. */
async function callAgain(admin: Admin, runId: string) {
  const { data } = await admin.from('risk_sync_settings').select('cron_secret').eq('id', 1).maybeSingle();
  await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/aging-invoices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trigger: 'recalc', secret: data?.cron_secret, runId }),
  });
}

/** Keeps working after the answer has been sent. */
const inBackground = (work: Promise<unknown>) => {
  const safe = work.catch((err) => console.log('aging-invoices recalculate all:', err instanceof Error ? err.message : 'failed'));
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil(safe);
};

export async function recalcStatus(admin: Admin, canStart: boolean): Promise<Record<string, unknown>> {
  const job = await read(admin);
  const now = Date.now();
  if (job.status === 'running' && job.run_id && Date.parse(job.heartbeat_at ?? '') < now - STALLED_MS && Date.parse(job.lease_until ?? '1970-01-01') < now) {
    inBackground(callAgain(admin, job.run_id));
  }
  const { data: latest } = await admin.from('broker_risk_summary').select('calculated_at').eq('scope', 'all').order('calculated_at', { ascending: false }).limit(1).maybeSingle();
  return {
    ok: true,
    canStart,
    running: job.status === 'running',
    phase: job.phase,
    done: job.done,
    total: job.total,
    failed: job.failed,
    brokersLeft: job.brokers_left,
    startedBy: job.started_by,
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    scoresAt: latest?.calculated_at ?? null,
  };
}

/** Starts the job, unless one is already running (then that one is simply reported). */
export async function recalcStart(admin: Admin, who: string): Promise<Record<string, unknown>> {
  const { data: accounts, error } = await admin.from('portal_upload_accounts').select('id').order('id');
  if (error) throw new Error(error.message);
  const queue = (accounts ?? []).map((a) => Number(a.id));
  const runId = crypto.randomUUID();
  const now = new Date().toISOString();
  // Only from a row that is not running: two people pressing at once start one job.
  const { data: claimed, error: claimError } = await admin
    .from('broker_recalc_job')
    .update({ status: 'running', run_id: runId, phase: 'clients', queue, total: queue.length, done: 0, failed: 0, brokers_left: null, started_by: who, started_at: now, heartbeat_at: now, lease_until: null, finished_at: null })
    .eq('id', 1)
    .neq('status', 'running')
    .select('id');
  if (claimError) throw new Error(claimError.message);
  if (claimed?.length) inBackground(callAgain(admin, runId));
  return await recalcStatus(admin, true);
}

/** A FactorSoft record read this recently is not asked for again. */
const RECORD_FRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** Brokers asked about together. */
const BROKERS_AT_ONCE = 12;

/** FactorSoft's keys of the brokers with open invoices whose record is missing or old. */
async function brokersToRead(admin: Admin, fetchAll: RiskCtx['fetchAll']): Promise<number[]> {
  const since = new Date(Date.now() - RECORD_FRESH_MS).toISOString();
  const [open, fresh] = await Promise.all([
    fetchAll<{ debtor_key: number }>((from, to) => admin.from('broker_credit_invoices').select('debtor_key').gt('balance', 0).not('debtor_key', 'is', null).order('account_id').order('invoice_key').range(from, to)),
    fetchAll<{ debtor_key: number }>((from, to) => admin.from('broker_factorsoft').select('debtor_key').gte('credit_fetched_at', since).order('debtor_key').range(from, to)),
  ]);
  const have = new Set(fresh.map((r) => Number(r.debtor_key)));
  // The brokers with the most open invoices first.
  const count = new Map<number, number>();
  for (const r of open) count.set(Number(r.debtor_key), (count.get(Number(r.debtor_key)) ?? 0) + 1);
  return [...count].filter(([key]) => key > 0 && !have.has(key)).sort((a, b) => b[1] - a[1]).map(([key]) => key);
}

/** Read these brokers' records and keep them. One FactorSoft does not answer for keeps what it had. */
async function readRecords(admin: Admin, keys: number[]) {
  const named = await Promise.all(
    keys.map(async (key) => {
      const { data } = await admin.from('broker_credit_invoices').select('broker_name').eq('debtor_key', key).limit(1).maybeSingle();
      return { key, name: String(data?.broker_name ?? '').trim() };
    })
  );
  // Two keys can carry one name: each round asks for a name once, with its own key.
  let left = named.filter((b) => b.name);
  while (left.length) {
    const round = new Map<string, number>();
    const later: typeof left = [];
    for (const b of left) if (round.has(b.name)) later.push(b); else round.set(b.name, b.key);
    const found = await readBrokersByName([...round.keys()], async (name) => [round.get(name) as number]);
    if (found.kept.length) {
      const { error } = await admin.from('broker_factorsoft').upsert(found.kept, { onConflict: 'debtor_key' });
      if (error) throw new Error(error.message);
    }
    left = later;
  }
}

async function slice(admin: Admin, runId: string, todayEt: string, fetchAll: RiskCtx['fetchAll']) {
  const started = Date.now();
  const nowIso = () => new Date().toISOString();
  // One slice at a time, whoever asked.
  const { data: mine } = await admin
    .from('broker_recalc_job')
    .update({ lease_until: new Date(started + LEASE_MS).toISOString(), heartbeat_at: nowIso() })
    .eq('id', 1)
    .eq('run_id', runId)
    .eq('status', 'running')
    .or(`lease_until.is.null,lease_until.lt.${new Date(started).toISOString()}`)
    .select('*');
  if (!mine?.length) return;
  const job = mine[0] as Job;
  const save = (patch: Partial<Job>) => admin.from('broker_recalc_job').update({ ...patch, heartbeat_at: nowIso() }).eq('id', 1).eq('run_id', runId);

  if (job.phase === 'clients') {
    let queue = job.queue.map(Number);
    let done = job.done;
    let failed = job.failed;
    while (queue.length && Date.now() - started < SLICE_MS) {
      const ids = queue.slice(0, AT_ONCE);
      const { data: rows } = await admin.from('portal_upload_accounts').select('*').in('id', ids);
      await Promise.all(
        ((rows ?? []) as AccountRow[]).map(async (account) => {
          try {
            await syncAccount(admin, account, await portalSessionFor(account), todayEt, 'refresh', { id: null, label: job.started_by === WEEKLY ? 'weekly full read' : 'recalculate all' }, { withHistory: true, full: job.started_by === WEEKLY });
          } catch (err) {
            failed += 1;
            console.log('aging-invoices recalculate all: account', account.id, err instanceof Error ? err.message : 'failed');
          }
        })
      );
      queue = queue.slice(AT_ONCE);
      done += ids.length;
      await save({ queue, done, failed });
    }
    if (!queue.length) await save({ phase: 'scores' });
  } else if (job.phase === 'factorsoft') {
    let queue = job.queue.map(Number);
    let done = job.done;
    try {
      while (queue.length && Date.now() - started < SLICE_MS) {
        const keys = queue.slice(0, BROKERS_AT_ONCE);
        await readRecords(admin, keys);
        queue = queue.slice(keys.length);
        done += keys.length;
        await save({ queue, done });
      }
      if (!queue.length) await save({ status: 'done', finished_at: nowIso() });
    } catch (err) {
      // The balances and scores are already in; the records are picked up by the next run.
      console.log('aging-invoices recalculate all: FactorSoft records:', err instanceof Error ? err.message : 'failed');
      await save({ status: 'done', finished_at: nowIso() });
    }
  } else {
    const records = async () => {
      const queue = await brokersToRead(admin, fetchAll);
      await save(queue.length ? { phase: 'factorsoft', queue, total: queue.length, done: 0 } : { status: 'done', finished_at: nowIso() });
    };
    const owner = (await allTeamsList({ admin } as RiskCtx))?.owner_id;
    if (!owner) {
      await records();
    } else {
      const ctx: RiskCtx = { admin, ownerId: owner, actor: { ownerId: owner, actorId: '', actorLabel: 'system' }, canManage: false, scopeAll: true, today: todayEt, fetchAll };
      // Everything saved before the job began is due; what this job has saved is not, so it comes to an end.
      const r = await recalculateAllTeamsChunk(ctx, { budgetMs: SLICE_MS, maxAgeMs: Date.now() - Date.parse(job.started_at ?? nowIso()) });
      // A broker that cannot be scored stays "due" for ever: a slice that gets no further ends the job.
      const stuck = job.brokers_left !== null && r.remaining >= job.brokers_left;
      await save({ brokers_left: r.remaining });
      if (r.remaining === 0 || stuck) await records();
    }
  }

  await save({ lease_until: null });
  if ((await read(admin)).status === 'running') await callAgain(admin, runId);
}

/** The name the Saturday job runs under; it reads every client's whole year. */
const WEEKLY = 'Saturday full read';

/**
 * Called by the schedule all Saturday morning: starts the full read once, and picks it up again if its chain of calls
 * broke. A run someone else started is left to finish first.
 */
export async function weeklyFull(admin: Admin): Promise<Record<string, unknown>> {
  const { data: settings } = await admin.from('risk_sync_settings').select('weekly_full_enabled, weekly_full_at').eq('id', 1).maybeSingle();
  if (!settings?.weekly_full_enabled) return { ok: true, skipped: 'The Saturday full read is switched off.' };
  const job = await read(admin);
  if (job.status === 'running') {
    await recalcStatus(admin, false);
    return { ok: true, running: true };
  }
  if (Date.now() - Date.parse(String(settings.weekly_full_at ?? '1970-01-01')) < 24 * 60 * 60 * 1000) return { ok: true, skipped: 'Already run today.' };
  await recalcStart(admin, WEEKLY);
  const { error } = await admin.from('risk_sync_settings').update({ weekly_full_at: new Date().toISOString() }).eq('id', 1);
  if (error) throw new Error(error.message);
  return { ok: true, started: true };
}

/** Answer at once and do the slice in the background. */
export function recalcSlice(admin: Admin, runId: string, todayEt: string, fetchAll: RiskCtx['fetchAll']): Record<string, unknown> {
  inBackground(slice(admin, runId, todayEt, fetchAll));
  return { ok: true };
}
