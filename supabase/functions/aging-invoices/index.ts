/**
 * Aging Invoices backend (broker risk module, phase 1).
 * Signed-in people (JSON body): { action: 'list' | 'categories' | 'category_create' | 'category_rename' | 'category_remove'
 *   | 'set_categories' | 'notes' | 'sync' | 'sync_status', ... }. Everything is scoped to the caller's team.
 * No action here calls the AI.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { decryptPassword, resolveCaller, type AccountRow, type Admin } from '../_shared/portalAccess.ts';
import { getInvoiceNotes, normalizePortalUrl, portalLogin } from '../_shared/truPortal.ts';
import { ask } from '../_shared/ai.ts';
import { forAccounts, inScope, syncAccount, writeAudit } from './sync.ts';
import { handleRisk } from './risk.ts';
import { runHourly } from './hourly.ts';
import { handleRefresh } from './refresh.ts';
import { runScheduled } from './schedule.ts';
import { recalcSlice, weeklyFull, recalcStart, recalcStatus } from './recalcAll.ts';
import { buildUserMessage, emptySummary, parseSummary, SUMMARY_PROMPT, type SummaryFacts } from '../../../src/lib/invoiceSummary.ts';
import { ageInDays } from '../../../src/lib/agingInvoices.ts';
import { cleanCategoryName, DEFAULT_CATEGORIES, queryList, type ListQuery, type ListRow } from '../../../src/lib/agingInvoices.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

/** Today in New York, where the portal's business day runs (the same day the other analysis tabs use). */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

/** Invoices being summarised right now in this instance, so two clicks never start two AI calls. */
const summarizing = new Set<string>();
/** A repeat request for the same invoice within this time returns the summary just made. */
const DUPLICATE_WINDOW_MS = 30_000;

const summaryRecord = (r: Record<string, unknown>) => ({
  id: Number(r.id),
  createdAt: String(r.created_at),
  requestedBy: String(r.requested_by_label ?? ''),
  model: (r.model as string | null) ?? null,
  summary: r.summary,
});

/** Supabase answers at most 1000 rows at a time. */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

/** A team gets the default categories once; later removals are not undone. */
async function ensureDefaults(admin: Admin, ownerId: string) {
  const { count } = await admin.from('invoice_categories').select('id', { count: 'exact', head: true }).eq('owner_id', ownerId);
  if ((count ?? 0) > 0) return;
  await admin.from('invoice_categories').insert(DEFAULT_CATEGORIES.map((name, i) => ({ owner_id: ownerId, name, sort_order: i, is_default: true })));
}

const activeCategories = async (admin: Admin, ownerId: string) => {
  await ensureDefaults(admin, ownerId);
  const { data, error } = await admin.from('invoice_categories').select('id, name, is_default, sort_order').eq('owner_id', ownerId).is('archived_at', null).order('sort_order').order('id');
  if (error) throw new Error(error.message);
  return (data ?? []).map((c) => ({ id: Number(c.id), name: String(c.name), isDefault: Boolean(c.is_default) }));
};

async function ownedAccount(admin: Admin, ownerId: string, accountId: unknown, scopeAll: boolean): Promise<AccountRow | null> {
  const id = Number(accountId);
  if (!Number.isInteger(id)) return null;
  const { data } = await inScope(scopeAll, ownerId)(admin.from('portal_upload_accounts').select('*').eq('id', id)).maybeSingle();
  return (data as AccountRow | null) ?? null;
}

async function login(account: AccountRow) {
  const base = normalizePortalUrl(account.portal_url);
  if (!base) throw new Error('This saved login has an invalid portal address.');
  return await portalLogin(base, account.username, await decryptPassword(account.password_enc));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    // The schedule (pg_cron) calls with no sign-in; it answers with counts only.
    const signedIn = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    if ((body.trigger === 'cron' || body.trigger === 'hourly' || body.trigger === 'recalc' || body.trigger === 'weekly') && !signedIn) {
      // Only the database's own schedule knows the secret.
      const { data: cfg } = await admin.from('risk_sync_settings').select('cron_secret').eq('id', 1).maybeSingle();
      if (!cfg?.cron_secret || body.secret !== cfg.cron_secret) return json({ error: 'Not allowed.' }, 401);
      if (body.trigger === 'recalc') return json(recalcSlice(admin, String(body.runId ?? ''), todayEt(), fetchAll));
      if (body.trigger === 'weekly') return json(await weeklyFull(admin));
      return json(body.trigger === 'hourly' ? await runHourly(admin, todayEt(), fetchAll) : await runScheduled(admin, todayEt(), fetchAll));
    }

    let caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use Aging Invoices.' }, 401);
    // Platform admins may look at another team: { asOwner }. Anyone else is ignored.
    const { data: platformAdmin } = await admin.from('platform_admins').select('email').eq('email', caller.email.trim().toLowerCase()).maybeSingle();
    // Only the team owner (or a platform admin) may change the scoring settings, not ordinary team members.
    const canManage = !!platformAdmin || caller.userId === caller.ownerId;
    if (platformAdmin && typeof body.asOwner === 'string' && body.asOwner) caller = { ...caller, ownerId: body.asOwner };
    const ownerId = caller.ownerId;
    // A platform admin sees every team's clients unless they pick one team (asOwner); so does the collections team. Everyone else sees their own team only.
    // The collections department (Super Admin > Collections team) also sees every team's clients in Broker Risk.
    const { data: collectionsUser } = platformAdmin ? { data: null } : await admin.from('collections_users').select('email').eq('email', caller.email.trim().toLowerCase()).maybeSingle();
    const scopeAll = (!!platformAdmin && !(typeof body.asOwner === 'string' && body.asOwner)) || !!collectionsUser;
    const scoped = inScope(scopeAll, ownerId);
    const actor = { ownerId, actorId: caller.userId, actorLabel: caller.email || caller.userId };
    const action = String(body.action ?? '');

    // A platform admin can run the hourly check now (for testing), outside business hours too. It still needs the switch on.
    if (action === 'hourly_run') {
      if (!platformAdmin) return json({ error: 'Only platform admins can run the hourly check.' }, 403);
      return json(await runHourly(admin, todayEt(), fetchAll, true));
    }

    // Whether the full "sync every client" run (Super Admin) has already completed today, and by whom; and marking it done.
    // A full run reads every team's portal, so it is held back to once a day unless the person overrides it.
    if (action === 'full_sync_status' || action === 'full_sync_mark') {
      if (!platformAdmin) return json({ error: 'Only platform admins can run the full sync.' }, 403);
      if (action === 'full_sync_mark') {
        const { error } = await admin.from('risk_sync_settings').update({ last_full_sync_at: new Date().toISOString(), last_full_sync_by: caller.email || caller.userId }).eq('id', 1);
        if (error) return json({ error: error.message }, 500);
      }
      const { data } = await admin.from('risk_sync_settings').select('last_full_sync_at, last_full_sync_by').eq('id', 1).maybeSingle();
      const lastAt = (data?.last_full_sync_at as string | null) ?? null;
      return json({ ok: true, lastFullSyncAt: lastAt, lastFullSyncBy: data?.last_full_sync_by ?? null, ranToday: !!lastAt && lastAt.slice(0, 10) === todayEt() });
    }

    // Just the client list in scope, with none of the heavy aggregation 'list' does: used to loop over clients for a sync.
    if (action === 'accounts') {
      const accounts = await fetchAll((from, to) => scoped(admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to));
      return json({ ok: true, scope: scopeAll ? 'all' : 'team', accounts });
    }

    if (action === 'list') {
      const today = todayEt();
      const [categories, accounts, invoices] = await Promise.all([
        activeCategories(admin, ownerId),
        fetchAll((from, to) => scoped(admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to)),
        fetchAll((from, to) => scoped(admin.from('aging_invoices').select('*')).order('account_id').order('invoice_key').range(from, to)),
      ]);
      const labels = new Map<number, string>(accounts.map((a) => [Number(a.id), String(a.label ?? '')]));
      const accountIds = [...labels.keys()];
      const links = accountIds.length
        ? await fetchAll((from, to) => forAccounts(scopeAll, accountIds)(admin.from('invoice_category_links').select('account_id, invoice_key, category_id')).order('account_id').order('invoice_key').range(from, to))
        : [];
      const latest = accountIds.length
        ? await fetchAll((from, to) => forAccounts(scopeAll, accountIds)(admin.from('invoice_ai_summaries').select('account_id, invoice_key, issue, created_at')).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to))
        : [];
      const newest = new Map<string, { issue: string | null; at: string }>();
      for (const l of latest) if (!newest.has(`${l.account_id}:${l.invoice_key}`)) newest.set(`${l.account_id}:${l.invoice_key}`, { issue: l.issue ?? null, at: String(l.created_at) });
      const activeIds = new Set(categories.map((c) => c.id));
      const byInvoice = new Map<string, number[]>();
      for (const l of links) {
        if (!activeIds.has(Number(l.category_id))) continue;
        const k = `${l.account_id}:${l.invoice_key}`;
        byInvoice.set(k, [...(byInvoice.get(k) ?? []), Number(l.category_id)]);
      }
      const rows: ListRow[] = invoices.map((i) => ({
        accountId: Number(i.account_id),
        invoiceKey: Number(i.invoice_key),
        brokerKey: String(i.broker_key),
        brokerName: String(i.broker_name),
        invoiceNo: String(i.invoice_no ?? ''),
        clientLabel: labels.get(Number(i.account_id)) ?? '',
        amount: Number(i.amount),
        balance: Number(i.balance),
        purchaseDate: String(i.purchase_date),
        categoryIds: byInvoice.get(`${i.account_id}:${i.invoice_key}`) ?? [],
        issue: newest.get(`${i.account_id}:${i.invoice_key}`)?.issue ?? null,
        summaryAt: newest.get(`${i.account_id}:${i.invoice_key}`)?.at ?? null,
      }));
      const brokers = [...new Map(rows.map((r) => [r.brokerKey, r.brokerName])).entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
      const { data: lastRun } = await scoped(admin.from('aging_sync_runs').select('finished_at')).eq('status', 'ok').order('finished_at', { ascending: false }).limit(1).maybeSingle();
      const q = (body.query ?? {}) as ListQuery;
      return json({ ok: true, scope: scopeAll ? 'all' : 'team', today, categories, brokers, lastSync: lastRun?.finished_at ?? null, accounts: [...labels.entries()].map(([id, label]) => ({ id, label })), ...queryList(rows, q, today) });
    }

    // Everyone sees how the shared recalculation is going; starting it reads every team's clients.
    if (action === 'recalc_status') return json(await recalcStatus(admin, !!platformAdmin || !!collectionsUser));
    if (action === 'recalc_start') {
      if (!platformAdmin && !collectionsUser) return json({ error: 'Only platform admins and the collections team can recalculate everything.' }, 403);
      return json(await recalcStart(admin, caller.email || caller.userId));
    }

    if (action.startsWith('risk_') || action.startsWith('broker_')) {
      const ctx = { admin, ownerId, actor: { ownerId, actorId: caller.userId, actorLabel: caller.email || caller.userId }, canManage, canEditRules: !!platformAdmin || !!collectionsUser, scopeAll, today: todayEt(), fetchAll };
      const reply = (await handleRisk(action, body, ctx)) ?? (await handleRefresh(action, body, ctx));
      if (reply) return json(reply.body, reply.status);
    }

    if (action === 'categories') return json({ ok: true, categories: await activeCategories(admin, ownerId) });

    if (action === 'category_create') {
      const name = cleanCategoryName(body.name);
      if (!name) return json({ error: 'Give the category a name of up to 60 characters.' }, 400);
      await ensureDefaults(admin, ownerId);
      const { data: last } = await admin.from('invoice_categories').select('sort_order').eq('owner_id', ownerId).order('sort_order', { ascending: false }).limit(1).maybeSingle();
      const { data, error } = await admin.from('invoice_categories').insert({ owner_id: ownerId, name, sort_order: Number(last?.sort_order ?? 0) + 1 }).select('id').single();
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? 'A category with that name already exists.' : error.message }, 400);
      await writeAudit(admin, { ...actor, action: 'category_created', entityType: 'invoice_category', entityId: data.id, next: { name } });
      return json({ ok: true, categories: await activeCategories(admin, ownerId) });
    }

    if (action === 'category_rename' || action === 'category_remove') {
      const id = Number(body.categoryId);
      const { data: cat } = await admin.from('invoice_categories').select('id, name').eq('id', id).eq('owner_id', ownerId).is('archived_at', null).maybeSingle();
      if (!cat) return json({ error: 'Category not found.' }, 404);
      if (action === 'category_rename') {
        const name = cleanCategoryName(body.name);
        if (!name) return json({ error: 'Give the category a name of up to 60 characters.' }, 400);
        const { error } = await admin.from('invoice_categories').update({ name }).eq('id', id);
        if (error) return json({ error: /duplicate|unique/i.test(error.message) ? 'A category with that name already exists.' : error.message }, 400);
        await writeAudit(admin, { ...actor, action: 'category_renamed', entityType: 'invoice_category', entityId: id, previous: { name: cat.name }, next: { name } });
      } else {
        // Archived, not deleted: invoices keep their history and the name stays in the audit trail.
        await admin.from('invoice_categories').update({ archived_at: new Date().toISOString() }).eq('id', id);
        await writeAudit(admin, { ...actor, action: 'category_removed', entityType: 'invoice_category', entityId: id, previous: { name: cat.name } });
      }
      return json({ ok: true, categories: await activeCategories(admin, ownerId) });
    }

    if (action === 'set_categories') {
      const account = await ownedAccount(admin, ownerId, body.accountId, scopeAll);
      const invoiceKey = Number(body.invoiceKey);
      if (!account || !Number.isFinite(invoiceKey)) return json({ error: 'Invoice not found.' }, 404);
      const ids = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n)))];
      const add = ids(body.add);
      const remove = ids(body.remove);
      const valid = new Set((await activeCategories(admin, ownerId)).map((c) => c.id));
      const { data: before } = await admin.from('invoice_category_links').select('category_id').eq('account_id', account.id).eq('invoice_key', invoiceKey);
      const had = new Set((before ?? []).map((l) => Number(l.category_id)));
      const toAdd = add.filter((id) => valid.has(id) && !had.has(id));
      const toRemove = remove.filter((id) => had.has(id));
      if (toAdd.length) {
        const { error } = await admin.from('invoice_category_links').insert(toAdd.map((category_id) => ({ account_id: account.id, invoice_key: invoiceKey, category_id, assigned_by: caller.userId })));
        if (error) return json({ error: error.message }, 500);
      }
      if (toRemove.length) await admin.from('invoice_category_links').delete().eq('account_id', account.id).eq('invoice_key', invoiceKey).in('category_id', toRemove);
      if (toAdd.length || toRemove.length) {
        await writeAudit(admin, { ...actor, action: 'invoice_categories_changed', entityType: 'invoice', entityId: `${account.id}:${invoiceKey}`, previous: { categoryIds: [...had] }, next: { categoryIds: [...had].filter((x) => !toRemove.includes(x)).concat(toAdd) } });
      }
      return json({ ok: true, categoryIds: [...had].filter((x) => !toRemove.includes(x)).concat(toAdd) });
    }

    // The invoice's notes as written in the portal (the existing notes source), oldest first.
    if (action === 'notes') {
      const account = await ownedAccount(admin, ownerId, body.accountId, scopeAll);
      const invoiceKey = Number(body.invoiceKey);
      if (!account || !Number.isFinite(invoiceKey)) return json({ error: 'Invoice not found.' }, 404);
      try {
        return json({ ok: true, notes: await getInvoiceNotes(await login(account), invoiceKey) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not read the notes.' }, 502);
      }
    }

    // Earlier AI summaries of one invoice, newest first. Reading them costs no AI tokens.
    if (action === 'summary_history') {
      const account = await ownedAccount(admin, ownerId, body.accountId, scopeAll);
      const invoiceKey = Number(body.invoiceKey);
      if (!account || !Number.isFinite(invoiceKey)) return json({ error: 'Invoice not found.' }, 404);
      const { data, error } = await admin.from('invoice_ai_summaries').select('*').eq('account_id', account.id).eq('invoice_key', invoiceKey).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(30);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, summaries: (data ?? []).map(summaryRecord) });
    }

    // One AI summary, only because a person asked for it (the button, or a bulk selection). Suggests categories, never applies them.
    if (action === 'summarize') {
      const account = await ownedAccount(admin, ownerId, body.accountId, scopeAll);
      const invoiceKey = Number(body.invoiceKey);
      if (!account || !Number.isFinite(invoiceKey)) return json({ error: 'Invoice not found.' }, 404);
      const lock = `${account.id}:${invoiceKey}`;
      if (summarizing.has(lock)) return json({ error: 'A summary for this invoice is already being generated.' }, 409);
      summarizing.add(lock);
      try {
        // A second click right after the first returns the summary just made instead of paying for another.
        const { data: justNow } = await admin
          .from('invoice_ai_summaries')
          .select('*')
          .eq('account_id', account.id)
          .eq('invoice_key', invoiceKey)
          .gte('created_at', new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString())
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (justNow) return json({ ok: true, reused: true, summary: summaryRecord(justNow) });

        const { data: inv } = await admin.from('aging_invoices').select('*').eq('account_id', account.id).eq('invoice_key', invoiceKey).maybeSingle();
        if (!inv) return json({ error: 'This invoice is no longer in the aging list.' }, 404);
        const [categories, linked, credit] = await Promise.all([
          activeCategories(admin, ownerId),
          admin.from('invoice_category_links').select('category_id').eq('account_id', account.id).eq('invoice_key', invoiceKey),
          admin.from('broker_credit_invoices').select('balance, paid_date').eq('account_id', account.id).eq('invoice_key', invoiceKey).maybeSingle(),
        ]);
        const have = new Set((linked.data ?? []).map((l) => Number(l.category_id)));
        const balance = credit.data ? Number(credit.data.balance) : Number(inv.balance);
        const facts: SummaryFacts = {
          invoiceNo: String(inv.invoice_no ?? ''),
          broker: String(inv.broker_name),
          amount: Number(inv.amount),
          balance,
          purchaseDate: String(inv.purchase_date),
          ageDays: ageInDays(String(inv.purchase_date), todayEt()) ?? 0,
          paidDate: credit.data?.paid_date ? String(credit.data.paid_date) : null,
          categoryNames: categories.filter((c) => have.has(c.id)).map((c) => c.name),
        };
        let notes;
        try {
          notes = await getInvoiceNotes(await login(account), invoiceKey);
        } catch (err) {
          return json({ error: err instanceof Error ? err.message : 'Could not read the notes.' }, 502);
        }
        let summary;
        let usage: { model: string; input: number; output: number } | null = null;
        if (notes.length === 0) {
          summary = emptySummary(facts, notes); // nothing to read: no AI call, no tokens
        } else {
          try {
            const answer = await ask(SUMMARY_PROMPT, buildUserMessage(facts, notes, categories.map((c) => c.name)), 900);
            usage = { model: answer.model, input: answer.input, output: answer.output };
            summary = parseSummary(answer.text, facts, notes, categories);
          } catch (err) {
            return json({ error: err instanceof Error ? err.message : 'The AI could not read the notes.' }, 502);
          }
        }
        const { data: saved, error } = await admin
          .from('invoice_ai_summaries')
          .insert({
            owner_id: ownerId,
            account_id: account.id,
            invoice_key: invoiceKey,
            invoice_no: facts.invoiceNo,
            broker_name: facts.broker,
            issue: summary.whatIsWrong.slice(0, 300),
            summary,
            suggested_category_ids: summary.suggestedCategories.map((c) => c.id),
            model: usage?.model ?? null,
            input_tokens: usage?.input ?? null,
            output_tokens: usage?.output ?? null,
            requested_by: caller.userId,
            requested_by_label: caller.email || caller.userId,
          })
          .select('*')
          .single();
        if (error || !saved) return json({ error: error?.message ?? 'Could not save the summary.' }, 500);
        await writeAudit(admin, { ...actor, action: 'ai_summary_generated', entityType: 'invoice', entityId: lock, next: { summaryId: saved.id, model: usage?.model ?? null, suggestedCategoryIds: summary.suggestedCategories.map((c) => c.id) } });
        return json({ ok: true, reused: false, summary: summaryRecord(saved) });
      } finally {
        summarizing.delete(lock);
      }
    }

    // How the synchronisation is doing: the last good run, recent runs, failures, and whether the nightly run is on.
    // Super Admin: every automatic and manual run across all teams, the schedule, and what has been pooled so far.
    if (action === 'admin_runs') {
      if (!platformAdmin) return json({ error: 'Only platform admins can see all runs.' }, 403);
      const size = 50;
      const page = Math.max(0, Math.floor(Number(body.page) || 0));
      const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
      const [accounts, companies, recent, settings, cron] = await Promise.all([
        fetchAll((from, to) => admin.from('portal_upload_accounts').select('id, label, owner_id').order('id').range(from, to)),
        admin.from('companies').select('owner_id, name'),
        fetchAll((from, to) => admin.from('aging_sync_runs').select('account_id, trigger, started_at, status, processed, added, updated, removed').gte('started_at', since).order('started_at', { ascending: false }).range(from, to)),
        admin.from('risk_sync_settings').select('daily_enabled').eq('id', 1).maybeSingle(),
        admin.rpc('admin_cron_overview'),
      ]);
      const label = new Map<number, { label: string; owner: string | null }>(accounts.map((a) => [Number(a.id), { label: String(a.label ?? ''), owner: (a.owner_id as string | null) ?? null }]));
      const team = new Map<string, string>((companies.data ?? []).map((c) => [String(c.owner_id), String(c.name)]));
      const days = new Map<string, { day: string; auto: number; manual: number; ok: number; failed: number; read: number; added: number; updated: number; removed: number }>();
      for (const r of recent) {
        const day = String(r.started_at).slice(0, 10);
        const d = days.get(day) ?? { day, auto: 0, manual: 0, ok: 0, failed: 0, read: 0, added: 0, updated: 0, removed: 0 };
        if (r.trigger === 'cron' || r.trigger === 'hourly') d.auto += 1; else d.manual += 1;
        if (r.status === 'ok') d.ok += 1;
        if (r.status === 'failed') d.failed += 1;
        d.read += Number(r.processed) || 0; d.added += Number(r.added) || 0; d.updated += Number(r.updated) || 0; d.removed += Number(r.removed) || 0;
        days.set(day, d);
      }
      let q = admin.from('aging_sync_runs').select('id, account_id, trigger, started_at, finished_at, status, processed, added, updated, removed, no_purchase_date, error', { count: 'exact' });
      q = body.trigger === 'cron' || body.trigger === 'manual' || body.trigger === 'refresh' ? q.eq('trigger', body.trigger) : q.neq('trigger', 'hourly');
      if (body.status === 'ok' || body.status === 'failed' || body.status === 'running') q = q.eq('status', body.status);
      const { data: runs, count } = await q.order('started_at', { ascending: false }).order('id', { ascending: false }).range(page * size, page * size + size - 1);
      const okAccounts = new Set((await fetchAll((from, to) => admin.from('aging_sync_runs').select('account_id').eq('status', 'ok').order('id').range(from, to))).map((r) => Number(r.account_id)));
      const head = (t: string) => admin.from(t).select('*', { count: 'exact', head: true });
      const [aging, history, noDate, scored] = await Promise.all([head('aging_invoices'), head('broker_credit_invoices'), head('broker_credit_invoices').is('purchase_date', null), head('broker_risk_summary').eq('scope', 'all')]);
      return json({
        ok: true,
        nightlyEnabled: !!settings.data?.daily_enabled,
        cron: cron.error ? null : (cron.data ?? []).map((c: Record<string, unknown>) => ({ id: Number(c.jobid), name: String(c.jobname ?? ''), schedule: String(c.schedule ?? ''), active: !!c.active, lastStart: c.last_start ?? null, lastEnd: c.last_end ?? null, lastStatus: c.last_status ?? null, lastMessage: c.last_message ?? null, runs24h: Number(c.runs_24h) || 0, failed24h: Number(c.failed_24h) || 0 })),
        cronError: cron.error ? cron.error.message : null,
        pooled: { clients: accounts.length, neverSynced: accounts.filter((a) => !okAccounts.has(Number(a.id))).length, agingInvoices: aging.count ?? 0, historyInvoices: history.count ?? 0, missingPurchaseDate: noDate.count ?? 0, brokersScored: scored.count ?? 0 },
        days: [...days.values()].sort((a, b) => b.day.localeCompare(a.day)),
        total: count ?? 0,
        pageSize: size,
        runs: (runs ?? []).map((r) => ({ id: Number(r.id), client: label.get(Number(r.account_id))?.label ?? '', team: team.get(label.get(Number(r.account_id))?.owner ?? '') ?? '', trigger: String(r.trigger), startedAt: String(r.started_at), finishedAt: (r.finished_at as string | null) ?? null, status: String(r.status), read: Number(r.processed), added: Number(r.added), updated: Number(r.updated), removed: Number(r.removed), noPurchaseDate: Number(r.no_purchase_date), error: (r.error as string | null) ?? null })),
      });
    }

    // Super Admin: the hourly checks, one row per client per check, with what was read and what changed.
    if (action === 'admin_hourly_runs') {
      if (!platformAdmin) return json({ error: 'Only platform admins can see all runs.' }, 403);
      const size = 50;
      const page = Math.max(0, Math.floor(Number(body.page) || 0));
      const [accounts, companies, settings] = await Promise.all([
        fetchAll((from, to) => admin.from('portal_upload_accounts').select('id, label, owner_id').order('id').range(from, to)),
        admin.from('companies').select('owner_id, name'),
        admin.from('risk_sync_settings').select('hourly_enabled').eq('id', 1).maybeSingle(),
      ]);
      const label = new Map<number, { label: string; owner: string | null }>(accounts.map((a) => [Number(a.id), { label: String(a.label ?? ''), owner: (a.owner_id as string | null) ?? null }]));
      const team = new Map<string, string>((companies.data ?? []).map((c) => [String(c.owner_id), String(c.name)]));
      let q = admin.from('aging_hourly_runs').select('*', { count: 'exact' });
      if (body.status === 'ok' || body.status === 'failed') q = q.eq('status', body.status);
      // Only checks where something happened (a payment moved, a new batch, a sync or an error).
      if (body.onlyChanges === true) q = q.or('paid.gt.0,balance_changed.gt.0,synced.eq.true,status.eq.failed,new_batches.gt.0');
      const { data: rows, count, error } = await q.order('started_at', { ascending: false }).order('id', { ascending: false }).range(page * size, page * size + size - 1);
      if (error) return json({ error: error.message }, 500);
      const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
      const { data: day } = await admin.from('aging_hourly_runs').select('status, paid, balance_changed, synced').gte('started_at', since).limit(5000);
      const last24 = { checks: (day ?? []).length, failed: (day ?? []).filter((r) => r.status === 'failed').length, paid: (day ?? []).reduce((n, r) => n + Number(r.paid), 0), balanceChanged: (day ?? []).reduce((n, r) => n + Number(r.balance_changed), 0), synced: (day ?? []).filter((r) => r.synced).length };
      return json({
        ok: true,
        hourlyEnabled: !!settings.data?.hourly_enabled,
        last24,
        total: count ?? 0,
        pageSize: size,
        runs: (rows ?? []).map((r) => {
          const d = (r.details ?? {}) as { invoices?: unknown[]; newBatches?: number[] };
          return {
            id: Number(r.id), client: label.get(Number(r.account_id))?.label ?? '', team: team.get(label.get(Number(r.account_id))?.owner ?? '') ?? '',
            startedAt: String(r.started_at), finishedAt: (r.finished_at as string | null) ?? null, status: String(r.status),
            reportRows: Number(r.report_rows), invoicesMoved: Number(r.invoices_moved), reread: Number(r.reread), paid: Number(r.paid), balanceChanged: Number(r.balance_changed), unchanged: Number(r.unchanged), notOpen: Number(r.not_open),
            batchesListed: Number(r.batches_listed), newBatches: Number(r.new_batches), firstCheck: !!r.first_check, synced: !!r.synced, syncRead: Number(r.sync_read), syncAdded: Number(r.sync_added), syncUpdated: Number(r.sync_updated), syncRemoved: Number(r.sync_removed),
            error: (r.error as string | null) ?? null, invoices: d.invoices ?? [], newBatchNos: d.newBatches ?? [],
          };
        }),
      });
    }

    // The audit trail: who changed what. Team owners and platform admins only; a platform admin sees every team.
    if (action === 'audit_list') {
      if (!canManage) return json({ error: 'Only the team owner can read the audit log.' }, 403);
      const page = Math.max(0, Math.floor(Number(body.page) || 0));
      const size = 50;
      let q = scoped(admin.from('risk_audit_log').select('id, owner_id, actor_label, action, entity_type, entity_id, previous_value, new_value, created_at', { count: 'exact' }));
      const kind = typeof body.entityType === 'string' ? body.entityType : '';
      if (kind) q = q.eq('entity_type', kind);
      const { data, count, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).range(page * size, page * size + size - 1);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, total: count ?? 0, pageSize: size, entries: (data ?? []).map((r) => ({ id: r.id, who: r.actor_label, action: r.action, entityType: r.entity_type, entityId: r.entity_id, previous: r.previous_value, next: r.new_value, at: r.created_at })) });
    }

    if (action === 'sync_status') {
      const accounts = await fetchAll((from, to) => scoped(admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to));
      const labels = new Map<number, string>((accounts ?? []).map((a) => [Number(a.id), String(a.label ?? '')]));
      const ids = [...labels.keys()];
      const [runs, settings] = await Promise.all([
        ids.length ? admin.from('aging_sync_runs').select('id, account_id, trigger, started_at, finished_at, status, processed, added, updated, removed, no_purchase_date, error').in('account_id', ids).order('started_at', { ascending: false }).limit(40) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
        admin.from('risk_sync_settings').select('daily_enabled').eq('id', 1).maybeSingle(),
      ]);
      const list = (runs.data ?? []).map((r) => ({ id: Number(r.id), client: labels.get(Number(r.account_id)) ?? '', trigger: String(r.trigger), startedAt: String(r.started_at), finishedAt: (r.finished_at as string | null) ?? null, status: String(r.status), processed: Number(r.processed), added: Number(r.added), updated: Number(r.updated), removed: Number(r.removed), noPurchaseDate: Number(r.no_purchase_date), error: (r.error as string | null) ?? null }));
      const lastOk = list.find((r) => r.status === 'ok');
      return json({ ok: true, nightlyEnabled: !!settings.data?.daily_enabled, lastSuccess: lastOk?.finishedAt ?? null, recent: list.slice(0, 15), problems: list.filter((r) => r.status === 'failed' || r.error).slice(0, 8) });
    }

    // Synchronise one client's aging invoices with the portal (the app calls this client by client and shows progress).
    if (action === 'sync') {
      const account = await ownedAccount(admin, ownerId, body.accountId, scopeAll);
      if (!account) return json({ error: 'Login not found.' }, 404);
      try {
        const result = await syncAccount(admin, account, await login(account), todayEt(), 'manual', { id: caller.userId, label: caller.email || caller.userId }, { withHistory: true, full: body.full === true });
        return json({ ok: true, result });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Could not synchronise.' }, 502);
      }
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, 500);
  }
});
