/**
 * Client Analysis backend. Reads each client's figures from the TruFunding portal and keeps them in the
 * client_analysis_* tables, so the Client Analysis tab can show month-by-month results.
 *
 * Signed-in people (JSON body): { action: 'list' | 'refresh' | 'backfill' | 'set_manual' | 'set_settings', accountId, ... }
 * The schedule (pg_cron): { trigger: 'cron', mode: 'daily' | 'monthly', part, parts } - answers with counts only.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { decryptPassword, resolveCaller, type AccountRow, type Admin } from '../_shared/portalAccess.ts';
import { buildAgingReview } from './agingReview.ts';
import { buildInvoiceDetail } from './invoiceDetail.ts';
import { collectBrokerHistory } from './brokerCollect.ts';
import { syncAccount } from '../aging-invoices/sync.ts';
import { savedInvoices } from '../aging-invoices/delta.ts';
import { buildReserveReport, readReserveLedger } from './reserveReport.ts';
import {
  getAnalysisSnapshot,
  getBalanceHistory,
  getMonthFigures,
  listOpenInvoices,
  listRecentBatches,
  normalizePortalUrl,
  portalLogin,
  type PortalSession,
} from '../_shared/truPortal.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

/** The scheduled run stops starting new clients after this long, so it ends before the platform's limit. */
const CRON_BUDGET_MS = 120_000;
/** A scheduled call repeated within this time does nothing. */
const RECENT_MS = 3 * 60 * 60 * 1000;
const MANUAL_FIELDS = ['sales', 'avg_invoice', 'avg_balance', 'avg_funds', 'earnings', 'dilution', 'days_turn', 'yield'];

interface Month {
  year: number;
  month: number;
}

/** Today's date in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const monthOf = (isoDay: string): Month => ({ year: Number(isoDay.slice(0, 4)), month: Number(isoDay.slice(5, 7)) });
const previous = ({ year, month }: Month): Month => (month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 });
const monthKey = ({ year, month }: Month) => `${year}-${String(month).padStart(2, '0')}-01`;

function parseMonth(text: unknown): Month | null {
  const match = /^(\d{4})-(\d{2})$/.exec(String(text ?? ''));
  if (!match) return null;
  const month = Number(match[2]);
  return month >= 1 && month <= 12 ? { year: Number(match[1]), month } : null;
}

async function login(account: AccountRow): Promise<PortalSession> {
  const base = normalizePortalUrl(account.portal_url);
  if (!base) throw new Error('This saved login has an invalid portal address.');
  return await portalLogin(base, account.username, await decryptPassword(account.password_enc));
}

/** Read a month's figures from the portal and keep them; typed-in overrides are never touched. */
async function saveMonth(admin: Admin, session: PortalSession, accountId: number, month: Month) {
  const figures = await getMonthFigures(session, month.year, month.month);
  const { error } = await admin.from('client_analysis_months').upsert(
    {
      account_id: accountId,
      month: monthKey(month),
      sales: figures.sales,
      invoice_count: figures.invoiceCount,
      collections: figures.collections,
      chargebacks: figures.chargebacks,
      chargebacks_other: figures.chargebacksOther,
      give_backs: figures.giveBacks,
      refreshed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'account_id,month' }
  );
  if (error) throw new Error(error.message);
}

/** What is still unpaid, split by invoice age: up to 45 days, older than 45, older than 60. Null when the portal cannot say. */
async function agingBuckets(session: PortalSession): Promise<{ aging_current: number; aging_over_45: number; aging_over_60: number } | null> {
  try {
    const open = await listOpenInvoices(session);
    const today = Date.parse(todayEt());
    let current = 0;
    let over45 = 0;
    let over60 = 0;
    for (const i of open) {
      const days = Math.round((today - Date.parse(i.date)) / 86_400_000);
      if (days > 60) over60 += i.balance;
      if (days > 45) over45 += i.balance;
      else current += i.balance;
    }
    const cents = (n: number) => Math.round(n * 100) / 100;
    return { aging_current: cents(current), aging_over_45: cents(over45), aging_over_60: cents(over60) };
  } catch (err) {
    console.log('client-analysis aging', err instanceof Error ? err.message : err);
    return null;
  }
}

async function saveSnapshot(admin: Admin, session: PortalSession, accountId: number) {
  const snap = await getAnalysisSnapshot(session);
  const aging = await agingBuckets(session);
  const { error } = await admin.from('client_analysis_daily').upsert(
    {
      account_id: accountId,
      day: todayEt(),
      ar_balance: snap.arBalance,
      cash_reserves: snap.cashReserves,
      escrow_reserves: snap.escrowReserves,
      total_loan: snap.totalLoan,
      advanced_balance: snap.advancedBalance,
      credit_limit: snap.creditLimit,
      top_debtors: snap.topDebtors,
      collected_at: new Date().toISOString(),
      ...(aging ?? {}),
    },
    { onConflict: 'account_id,day' }
  );
  if (error) throw new Error(error.message);
}

/** The month `back` months before `month`. */
function monthsBack(month: Month, back: number): Month {
  let m = month;
  for (let i = 0; i < back; i += 1) m = previous(m);
  return m;
}

/**
 * Months before last month that still need reading: ones never read, or read before they were over.
 * A finished month that was read afterwards is final and is not read again.
 */
async function monthsToCatchUp(admin: Admin, accountId: number, thisMonth: Month, upTo: number): Promise<Month[]> {
  const wanted = Array.from({ length: upTo - 1 }, (_, i) => monthsBack(thisMonth, i + 2));
  const { data } = await admin
    .from('client_analysis_months')
    .select('month, refreshed_at')
    .eq('account_id', accountId)
    .in('month', wanted.map(monthKey));
  const read = new Map(((data ?? []) as { month: string; refreshed_at: string | null }[]).map((r) => [r.month, r.refreshed_at]));
  return wanted.filter((m) => {
    const at = read.get(monthKey(m));
    // 05:00 UTC on the 1st is midnight in New York.
    const over = Date.UTC(m.month === 12 ? m.year + 1 : m.year, m.month === 12 ? 0 : m.month, 1, 5, 0, 0);
    return !at || Date.parse(at) < over;
  });
}

/** Days from `from` to `to` (inclusive), as YYYY-MM-DD. */
function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 24 * 60 * 60 * 1000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * Fill in the closing A/R balance for days that have no row yet. Only finished days are read, and a day that
 * already has a row (a real snapshot) is never replaced.
 */
async function fillHistory(admin: Admin, session: PortalSession, accountId: number, from: string, to: string): Promise<number> {
  const last = new Date(Date.parse(todayEt() + 'T00:00:00Z') - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const end = to < last ? to : last;
  if (from > end) return 0;
  const wanted = daysBetween(from, end);
  const { data } = await admin
    .from('client_analysis_daily')
    .select('day')
    .eq('account_id', accountId)
    .gte('day', from)
    .lte('day', end);
  const have = new Set(((data ?? []) as { day: string }[]).map((r) => r.day));
  const missing = wanted.filter((d) => !have.has(d));
  if (missing.length === 0) return 0;
  const balances = await getBalanceHistory(session, missing);
  if (balances.length === 0) return 0;
  const { error } = await admin.from('client_analysis_daily').upsert(
    balances.map((b) => ({ account_id: accountId, day: b.day, ar_balance: b.balance })),
    { onConflict: 'account_id,day', ignoreDuplicates: true }
  );
  if (error) throw new Error(error.message);
  return balances.length;
}

/** Keep this client's recent purchased batches (one row each) so the weekday pattern can be worked out. */
async function saveBatches(admin: Admin, session: PortalSession, accountId: number, days: number): Promise<number> {
  const batches = await listRecentBatches(session, days);
  if (batches.length === 0) return 0;
  const { error } = await admin.from('client_analysis_batches').upsert(
    batches.map((b) => ({
      account_id: accountId,
      trans_key: b.transKey,
      batch_no: Number.isFinite(b.batchNo) ? b.batchNo : null,
      post_date: b.postDate,
      amount: b.checkAmount,
      invoice_count: b.invoiceCount,
      status: b.status,
      collected_at: new Date().toISOString(),
    })),
    { onConflict: 'account_id,trans_key' }
  );
  if (error) throw new Error(error.message);
  return batches.length;
}

/** One client: log in once, then take the snapshot and refresh the months asked for. Returns problems, if any. */
async function refreshAccount(
  admin: Admin,
  account: AccountRow,
  work: { snapshot: boolean; months: Month[]; batchDays?: number; history?: { from: string; to: string }; stats?: { months: number; days: number } }
): Promise<string[]> {
  const problems: string[] = [];
  let session: PortalSession;
  try {
    session = await login(account);
  } catch (err) {
    return [err instanceof Error ? err.message : 'Portal login failed.'];
  }
  if (work.snapshot) {
    try {
      await saveSnapshot(admin, session, account.id);
    } catch (err) {
      problems.push(`Balances: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  if (work.batchDays) {
    try {
      await saveBatches(admin, session, account.id, work.batchDays);
    } catch (err) {
      problems.push(`Batches: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  // Months first: they are quick, and the long balance history must not cost them if it runs out of time.
  for (const month of work.months) {
    try {
      await saveMonth(admin, session, account.id, month);
      if (work.stats) work.stats.months += 1;
    } catch (err) {
      problems.push(`${monthKey(month).slice(0, 7)}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  if (work.history) {
    try {
      const days = await fillHistory(admin, session, account.id, work.history.from, work.history.to);
      if (work.stats) work.stats.days += days;
    } catch (err) {
      problems.push(`Balance history: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }
  return problems;
}

async function runScheduled(admin: Admin, body: Record<string, unknown>): Promise<Response> {
  const mode = body.mode === 'monthly' ? 'monthly' : 'daily';
  const parts = Math.max(1, Math.min(16, Number(body.parts) || 1));
  const part = Math.max(0, Math.min(parts - 1, Number(body.part) || 0));
  const started = Date.now();

  const { data } = await admin.from('portal_upload_accounts').select('*').order('id');
  const accounts = ((data ?? []) as AccountRow[]).filter((a) => a.id % parts === part);

  const today = todayEt();
  const thisMonth = monthOf(today);
  const lastMonth = previous(thisMonth);
  const months = mode === 'monthly' ? [lastMonth, thisMonth] : Number(today.slice(8, 10)) <= 3 ? [thisMonth, lastMonth] : [thisMonth];

  // A client done a moment ago is left alone, so calling this twice changes nothing. A snapshot taken earlier
  // in the day (someone pressing "Update now") does not count: the nightly one records the day's close.
  const done = new Set<number>();
  if (accounts.length) {
    const ids = accounts.map((a) => a.id);
    if (mode === 'daily') {
      const recent = new Date(Date.now() - RECENT_MS).toISOString();
      const { data: rows } = await admin
        .from('client_analysis_daily')
        .select('account_id')
        .gte('collected_at', recent)
        .in('account_id', ids);
      for (const row of (rows as { account_id: number }[] | null) ?? []) done.add(row.account_id);
    } else {
      // Monthly: done once the month that just ended has been read after it ended (05:00 UTC is midnight in New York).
      const endedAt = new Date(Date.UTC(thisMonth.year, thisMonth.month - 1, 1, 5, 0, 0)).toISOString();
      const { data: rows } = await admin
        .from('client_analysis_months')
        .select('account_id')
        .eq('month', monthKey(lastMonth))
        .gte('refreshed_at', endedAt)
        .in('account_id', ids);
      for (const row of (rows as { account_id: number }[] | null) ?? []) done.add(row.account_id);
    }
  }

  let processed = 0;
  let failed = 0;
  let skipped = 0;
  let late = 0;
  for (const account of accounts) {
    if (done.has(account.id)) {
      skipped += 1;
      continue;
    }
    if (Date.now() - started > CRON_BUDGET_MS) {
      late += 1;
      continue;
    }
    const problems = await refreshAccount(admin, account, { snapshot: mode === 'daily', months, batchDays: mode === 'daily' ? 45 : undefined });
    if (problems.length) {
      failed += 1;
      console.log('client-analysis', mode, 'account', account.id, problems.join(' | '));
    } else {
      processed += 1;
    }
  }
  // Counts only: this path is open to the schedule, so it never returns client figures.
  return json({ ok: true, mode, part, parts, processed, failed, skipped, not_reached: late });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const signedIn = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

    if (body.trigger === 'cron' && !signedIn) return await runScheduled(admin, body);

    let caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use Client Analysis.' }, 401);
    // Platform admins may look at another team's clients: { asOwner: <team owner id> }. Anyone else is ignored.
    if (typeof body.asOwner === 'string' && body.asOwner) {
      const { data: platformAdmin } = await admin
        .from('platform_admins')
        .select('email')
        .eq('email', caller.email.trim().toLowerCase())
        .maybeSingle();
      if (platformAdmin) caller = { ...caller, ownerId: body.asOwner };
    }
    const action = String(body.action ?? '');

    if (action === 'list' && body.accountId == null) {
      const { data } = await admin
        .from('portal_upload_accounts')
        .select('id, label, client_id')
        .eq('owner_id', caller.ownerId)
        .order('label');
      return json({ accounts: data ?? [] });
    }

    // Every client at a glance: the latest balances, about 6 months of closing A/R and the last 5 months' sales.
    if (action === 'overview') {
      const { data: list } = await admin
        .from('portal_upload_accounts')
        .select('id, label')
        .eq('owner_id', caller.ownerId)
        .order('label');
      const accounts = (list ?? []) as { id: number; label: string }[];
      const ids = accounts.map((a) => a.id);
      if (ids.length === 0) return json({ accounts: [], daily: [], months: [] });

      const since = new Date(Date.now() - 190 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      // The database answers at most 1000 rows at a time.
      const daily: Record<string, unknown>[] = [];
      for (let from = 0; ; from += 1000) {
        const { data: page, error } = await admin
          .from('client_analysis_daily')
          .select('account_id, day, ar_balance, total_loan, credit_limit, collected_at')
          .in('account_id', ids)
          .gte('day', since)
          .order('account_id')
          .order('day')
          .range(from, from + 999);
        if (error) return json({ error: error.message }, 500);
        daily.push(...((page ?? []) as Record<string, unknown>[]));
        if ((page ?? []).length < 1000) break;
      }
      const thisMonth = monthOf(todayEt());
      const { data: months } = await admin
        .from('client_analysis_months')
        .select('account_id, month, sales, collections, invoice_count')
        .in('account_id', ids)
        .in('month', Array.from({ length: 5 }, (_, i) => monthKey(monthsBack(thisMonth, i))));
      return json({ accounts, daily, months: months ?? [] });
    }

    // Purchased batches of every client (or one) over the last 9 months, for the weekday pattern.
    if (action === 'batch_overview') {
      const { data: list } = await admin
        .from('portal_upload_accounts')
        .select('id, label')
        .eq('owner_id', caller.ownerId)
        .order('label');
      const accounts = ((list ?? []) as { id: number; label: string }[]).filter(
        (a) => body.accountId == null || a.id === Number(body.accountId)
      );
      if (accounts.length === 0) return json({ accounts: [], batches: [] });
      const since = new Date(Date.now() - 280 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const batches: Record<string, unknown>[] = [];
      for (let from = 0; ; from += 1000) {
        const { data: page, error } = await admin
          .from('client_analysis_batches')
          .select('account_id, post_date, amount, invoice_count')
          .in('account_id', accounts.map((a) => a.id))
          .gte('post_date', since)
          .order('account_id')
          .order('post_date')
          .range(from, from + 999);
        if (error) return json({ error: error.message }, 500);
        batches.push(...((page ?? []) as Record<string, unknown>[]));
        if ((page ?? []).length < 1000) break;
      }
      return json({ accounts, batches });
    }

    // The largest debtors (brokers) of every client, from each client's latest snapshot.
    if (action === 'concentration') {
      const { data: list } = await admin
        .from('portal_upload_accounts')
        .select('id, label')
        .eq('owner_id', caller.ownerId)
        .order('label');
      const accounts = (list ?? []) as { id: number; label: string }[];
      if (accounts.length === 0) return json({ clients: [] });

      const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const { data: rows, error } = await admin
        .from('client_analysis_daily')
        .select('account_id, day, ar_balance, top_debtors, collected_at')
        .in('account_id', accounts.map((a) => a.id))
        .gte('day', since)
        .order('day', { ascending: false })
        .limit(5000);
      if (error) return json({ error: error.message }, 500);

      // Days filled in from history have no debtor list; take each client's newest real snapshot.
      const latest = new Map<number, Record<string, unknown>>();
      for (const row of (rows ?? []) as Record<string, unknown>[]) {
        const debtors = row.top_debtors as unknown[] | null;
        if (!Array.isArray(debtors) || debtors.length === 0) continue;
        if (!latest.has(Number(row.account_id))) latest.set(Number(row.account_id), row);
      }
      return json({
        clients: accounts.map((a) => ({ id: a.id, label: a.label, snapshot: latest.get(a.id) ?? null })),
      });
    }

    // Broker Credit: every broker's invoices per month across all of this team's clients (billed, paid, days to pay, open, over 45).
    if (action === 'broker_credit') {
      const { data, error } = await admin.rpc('broker_credit_monthly', { p_owner: caller.ownerId, p_today: todayEt() });
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, today: todayEt(), rows: data ?? [] });
    }

    // Growth with each broker: what every client bought from a broker in the last N days against the N days before.
    if (action === 'broker_growth') {
      const days = [14, 30, 60].includes(Number(body.days)) ? Number(body.days) : 30;
      const { data: list } = await admin.from('portal_upload_accounts').select('id, label').eq('owner_id', caller.ownerId);
      const accounts = (list ?? []) as { id: number; label: string }[];
      if (accounts.length === 0) return json({ ok: true, days, rows: [] });
      const label = new Map(accounts.map((a) => [a.id, a.label]));
      const DAY = 24 * 60 * 60 * 1000;
      const today = todayEt();
      const iso = (back: number) => new Date(Date.parse(today + 'T00:00:00Z') - back * DAY).toISOString().slice(0, 10);
      const split = iso(days - 1); // the last N days include today
      const from = iso(days * 2 - 1);
      type Acc = { accountId: number; broker: string; current: number; previous: number; currentCount: number };
      const groups = new Map<string, Acc>();
      for (let at = 0; ; at += 1000) {
        const { data: page, error } = await admin
          .from('broker_credit_invoices')
          .select('account_id, broker_key, broker_name, amount, purchase_date')
          .in('account_id', accounts.map((a) => a.id))
          .gte('purchase_date', from)
          .lte('purchase_date', today)
          .order('account_id')
          .order('invoice_key')
          .range(at, at + 999);
        if (error) return json({ error: error.message }, 500);
        for (const r of (page ?? []) as { account_id: number; broker_key: string; broker_name: string; amount: number | string; purchase_date: string }[]) {
          const key = r.account_id + '|' + r.broker_key;
          const g = groups.get(key) ?? { accountId: Number(r.account_id), broker: r.broker_name, current: 0, previous: 0, currentCount: 0 };
          if (r.purchase_date >= split) {
            g.current += Number(r.amount);
            g.currentCount += 1;
          } else g.previous += Number(r.amount);
          groups.set(key, g);
        }
        if ((page ?? []).length < 1000) break;
      }
      return json({ ok: true, days, rows: [...groups.values()].map((g) => ({ ...g, client: label.get(g.accountId) ?? '' })) });
    }

    // One client's purchases per week (Monday start) for the last 26 weeks, split by broker.
    if (action === 'broker_growth_series') {
      const accountId = Number(body.accountId);
      const { data: acc } = await admin.from('portal_upload_accounts').select('id').eq('id', accountId).eq('owner_id', caller.ownerId).maybeSingle();
      if (!acc) return json({ error: 'Client not found' }, 404);
      const DAY = 24 * 60 * 60 * 1000;
      const today = Date.parse(todayEt() + 'T00:00:00Z');
      const monday = (ms: number) => new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
      const firstWeek = Date.parse(monday(today)) - 25 * 7 * DAY;
      const from = new Date(firstWeek).toISOString().slice(0, 10);
      const weeks: string[] = [];
      for (let i = 0; i < 26; i += 1) weeks.push(new Date(firstWeek + i * 7 * DAY).toISOString().slice(0, 10));
      const byBroker = new Map<string, { broker: string; amounts: number[] }>();
      const totals: number[] = weeks.map(() => 0);
      for (let at = 0; ; at += 1000) {
        const { data: page, error } = await admin
          .from('broker_credit_invoices')
          .select('broker_key, broker_name, amount, purchase_date')
          .eq('account_id', accountId)
          .gte('purchase_date', from)
          .order('invoice_key')
          .range(at, at + 999);
        if (error) return json({ error: error.message }, 500);
        for (const r of (page ?? []) as { broker_key: string; broker_name: string; amount: number | string; purchase_date: string }[]) {
          const idx = weeks.indexOf(monday(Date.parse(r.purchase_date + 'T00:00:00Z')));
          if (idx < 0) continue;
          const b = byBroker.get(r.broker_key) ?? { broker: r.broker_name, amounts: weeks.map(() => 0) };
          b.amounts[idx] += Number(r.amount);
          totals[idx] += Number(r.amount);
          byBroker.set(r.broker_key, b);
        }
        if ((page ?? []).length < 1000) break;
      }
      return json({ ok: true, weeks, totals, brokers: [...byBroker.values()] });
    }

    // Every client's reserves from its newest real snapshot (history days have no reserves, so they are skipped).
    if (action === 'reserves') {
      const { data: list } = await admin
        .from('portal_upload_accounts')
        .select('id, label')
        .eq('owner_id', caller.ownerId)
        .order('label');
      const accounts = (list ?? []) as { id: number; label: string }[];
      if (accounts.length === 0) return json({ clients: [] });

      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const { data: rows, error } = await admin
        .from('client_analysis_daily')
        .select('account_id, day, ar_balance, cash_reserves, escrow_reserves, total_loan, credit_limit, top_debtors, collected_at')
        .in('account_id', accounts.map((a) => a.id))
        .gte('day', since)
        .order('day', { ascending: false })
        .limit(10000);
      if (error) return json({ error: error.message }, 500);

      const latest = new Map<number, Record<string, unknown>>();
      for (const row of (rows ?? []) as Record<string, unknown>[]) {
        const debtors = row.top_debtors as unknown[] | null;
        const real = (Array.isArray(debtors) && debtors.length > 0) || Number(row.cash_reserves) !== 0 || Number(row.escrow_reserves) !== 0;
        if (real && !latest.has(Number(row.account_id))) latest.set(Number(row.account_id), row);
      }
      return json({
        clients: accounts.map((a) => {
          const row = latest.get(a.id);
          return {
            id: a.id,
            label: a.label,
            snapshot: row
              ? {
                  day: row.day,
                  ar_balance: row.ar_balance,
                  cash_reserves: row.cash_reserves,
                  escrow_reserves: row.escrow_reserves,
                  total_loan: row.total_loan,
                  credit_limit: row.credit_limit,
                  collected_at: row.collected_at,
                }
              : null,
          };
        }),
      });
    }

    const accountId = Number(body.accountId);
    const { data: found } = Number.isInteger(accountId)
      ? await admin
          .from('portal_upload_accounts')
          .select('*')
          .eq('id', accountId)
          .eq('owner_id', caller.ownerId)
          .maybeSingle()
      : { data: null };
    if (!found) return json({ error: 'Login not found.' }, 404);
    const account = found as AccountRow;

    if (action === 'list') {
      const since = new Date(Date.now() - 800 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const [months, daily, latest, settings] = await Promise.all([
        admin.from('client_analysis_months').select('*').eq('account_id', accountId).order('month', { ascending: false }),
        admin
          .from('client_analysis_daily')
          .select('day, ar_balance, cash_reserves, escrow_reserves, total_loan, advanced_balance, credit_limit')
          .eq('account_id', accountId)
          .gte('day', since)
          .order('day'),
        admin
          .from('client_analysis_daily')
          .select('*')
          .eq('account_id', accountId)
          .order('day', { ascending: false })
          .limit(1)
          .maybeSingle(),
        admin.from('client_analysis_settings').select('*').eq('account_id', accountId).maybeSingle(),
      ]);
      return json({
        months: months.data ?? [],
        daily: daily.data ?? [],
        latest: latest.data ?? null,
        settings: settings.data ?? { advance_rate: 98, hold_accounts: 0, active_debtors: null },
      });
    }

    // Read this client's batches from the portal (9 months back) and keep them.
    if (action === 'batches') {
      try {
        const session = await login(account);
        return json({ ok: true, batches: await saveBatches(admin, session, account.id, 280) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the batches.' }, 502);
      }
    }

    // Just today's balances and debtors for one client (quick), without the months and history.
    if (action === 'snapshot') {
      const problems = await refreshAccount(admin, account, { snapshot: true, months: [] });
      if (problems.length) return json({ error: problems.join(' ') }, 502);
      return json({ ok: true });
    }

    if (action === 'refresh') {
      const thisMonth = monthOf(todayEt());
      // Also go back 5 months: closing balances for every day and the months before last month, so trends and
      // last month's comparison are there straight away. Days and months already read are not read again.
      const from = new Date(Date.now() - 150 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const earlier = await monthsToCatchUp(admin, accountId, thisMonth, 5);
      const stats = { months: 0, days: 0 };
      const problems = await refreshAccount(admin, account, {
        snapshot: true,
        months: [thisMonth, previous(thisMonth), ...earlier],
        history: { from, to: todayEt() },
        stats,
      });
      if (problems.length) return json({ error: problems.join(' ') }, 502);
      return json({ ok: true, ...stats });
    }

    if (action === 'backfill') {
      const from = parseMonth(body.from);
      const to = parseMonth(body.to);
      if (!from || !to) return json({ error: 'Choose the first and last month.' }, 400);
      const months: Month[] = [];
      for (let cursor = from; cursor.year * 12 + cursor.month <= to.year * 12 + to.month; ) {
        months.push(cursor);
        cursor = cursor.month === 12 ? { year: cursor.year + 1, month: 1 } : { year: cursor.year, month: cursor.month + 1 };
        if (months.length > 6) return json({ error: 'Choose 6 months or fewer at a time.' }, 400);
      }
      const lastMonth = months[months.length - 1];
      const lastDay = new Date(Date.UTC(lastMonth.year, lastMonth.month, 0)).toISOString().slice(0, 10);
      const problems = await refreshAccount(admin, account, {
        snapshot: false,
        months,
        history: { from: monthKey(from), to: lastDay },
      });
      if (problems.length) return json({ error: problems.join(' ') }, 502);
      return json({ ok: true, months: months.length });
    }

    if (action === 'set_manual') {
      const month = parseMonth(body.month);
      const field = String(body.field ?? '');
      if (!month || !MANUAL_FIELDS.includes(field)) return json({ error: 'That figure cannot be typed in.' }, 400);
      const value = body.value == null || body.value === '' ? null : Number(body.value);
      if (value != null && !Number.isFinite(value)) return json({ error: 'Enter a number.' }, 400);

      const key = monthKey(month);
      const { data: row } = await admin
        .from('client_analysis_months')
        .select('manual')
        .eq('account_id', accountId)
        .eq('month', key)
        .maybeSingle();
      const manual = { ...((row?.manual as Record<string, number> | null) ?? {}) };
      if (value == null) delete manual[field];
      else manual[field] = value;
      const { error } = await admin
        .from('client_analysis_months')
        .upsert({ account_id: accountId, month: key, manual, updated_at: new Date().toISOString() }, { onConflict: 'account_id,month' });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true, manual });
    }

    if (action === 'set_settings') {
      const advanceRate = Number(body.advance_rate);
      const holdAccounts = Number(body.hold_accounts ?? 0);
      const activeDebtors = body.active_debtors == null || body.active_debtors === '' ? null : Number(body.active_debtors);
      if (!(advanceRate > 0 && advanceRate <= 100)) return json({ error: 'The advance rate must be between 0 and 100.' }, 400);
      if (!(holdAccounts >= 0)) return json({ error: 'Hold accounts cannot be negative.' }, 400);
      if (activeDebtors != null && !(Number.isInteger(activeDebtors) && activeDebtors >= 0)) {
        return json({ error: 'Active debtors must be a whole number.' }, 400);
      }
      const { error } = await admin.from('client_analysis_settings').upsert(
        {
          account_id: accountId,
          advance_rate: advanceRate,
          hold_accounts: holdAccounts,
          active_debtors: activeDebtors,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'account_id' }
      );
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    // The client reserve report: the last 90 days of reserve movements, what took the reserve negative, and what the
    // notes on those invoices say. Reads the portal live, so it takes a few seconds.
    if (action === 'reserve_report') {
      const session = await login(account);
      return json({ ok: true, report: await buildReserveReport(session) });
    }

    // Reserve lines since a day, to split today's negative into old and new (the due-this-week lists).
    if (action === 'reserve_ledger') {
      const since = String(body.since ?? '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return json({ error: 'Choose a start day.' }, 400);
      try {
        return json({ ok: true, ledger: await readReserveLedger(await login(account), since) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the reserve history.' }, 502);
      }
    }

    // Open invoices over 45 days: the notes on each read by the model, with any claim or deduction and its amount.
    if (action === 'aging_review') {
      try {
        const session = await login(account);
        return json({ ok: true, review: await buildAgingReview(session, todayEt()) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not check the old invoices.' }, 502);
      }
    }

    // Broker Credit: read this client's last 12 months of invoices and broker payment dates into broker_credit_invoices.
    if (action === 'broker_collect') {
      try {
        const session = await login(account);
        return json({ ok: true, ...(await collectBrokerHistory(admin, session, account.id)) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the broker history.' }, 502);
      }
    }

    // One invoice: its notes, who is on it, when it should be paid and what is wrong, read by the model.
    if (action === 'invoice_detail') {
      try {
        const key = Number(body.invoiceKey);
        if (!Number.isFinite(key)) return json({ error: 'Missing invoice.' }, 400);
        const session = await login(account);
        return json({ ok: true, detail: await buildInvoiceDetail(session, key, String(body.invoiceNo ?? ''), String(body.broker ?? ''), Number(body.balance) || 0, String(body.date ?? ''), todayEt()) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the invoice.' }, 502);
      }
    }

    // Invoices still open, from the saved copy the syncs keep; the app works out how old they are. `fresh` reads what
    // changed since the last sync first. A client never synced is still read live.
    if (action === 'open_invoices') {
      try {
        const readState = async () => (await admin.from('client_sync_state').select('read_at').eq('account_id', account.id).maybeSingle()).data as { read_at: string } | null;
        let state = await readState();
        if (body.fresh === true) {
          try {
            await syncAccount(admin, account, await login(account), todayEt(), 'manual', { id: caller.userId, label: caller.email || caller.userId }, { withHistory: true });
            state = await readState();
          } catch (err) {
            // Already running, or the portal is down: show the saved invoices with their own time.
            if (!state) throw err;
          }
        }
        if (state) {
          const open = (await savedInvoices(admin, account.id))
            .filter((r) => Number(r.balance) > 0 && r.invoice_date)
            .map((r) => ({ invoiceKey: Number(r.invoice_key), invoiceNo: r.invoice_no ?? '', broker: r.broker_name, amount: Number(r.amount), balance: Number(r.balance), date: r.invoice_date as string }));
          return json({ ok: true, invoices: open, readAt: state.read_at });
        }
        const session = await login(account);
        return json({ ok: true, invoices: await listOpenInvoices(session), readAt: new Date().toISOString() });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the open invoices.' }, 502);
      }
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, 500);
  }
});
