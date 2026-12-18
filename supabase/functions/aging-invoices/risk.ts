/**
 * Broker risk scoring backend: the saved scoring configuration (versioned, changed only by the team owner or a platform
 * admin) and the broker scores calculated from the database. Pure database figures; no AI is called here.
 */
import type { Admin } from '../_shared/portalAccess.ts';
import { forAccounts, inScope, writeAudit } from './sync.ts';
import { brokerKeyOf } from '../client-analysis/brokerCollect.ts';
import { AGING_BRACKETS, agingByClient } from '../../../src/lib/agingBrackets.ts';
import { isStatus, shouldRecord, type BrokerStatus } from '../../../src/lib/brokerStatus.ts';
import { DEFAULT_CONFIG, PARAM_KEYS, scoreBroker, validateConfig, type AgingInvoice, type BrokerInputs, type BrokerScore, type HistoryInvoice, type RiskConfig } from '../../../src/lib/riskScoring.ts';

type Page<T> = (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export interface RiskCtx {
  admin: Admin;
  ownerId: string;
  actor: { ownerId: string; actorId: string; actorLabel: string };
  /** The team owner or a platform admin: the only people who may change the scoring. */
  canManage: boolean;
  /** Source data (clients, invoices, history) is pooled across every team; true only for platform admins. */
  scopeAll: boolean;
  today: string;
  fetchAll: <T>(page: Page<T>) => Promise<T[]>;
  /** May change the scoring rules, which every account shares. */
  canEditRules?: boolean;
}

export interface RiskReply {
  status: number;
  body: Record<string, unknown>;
}

/** A stored configuration with anything newer than it (a parameter added later) filled in from the defaults. */
function merge(stored: Partial<RiskConfig> | null): RiskConfig {
  const base = JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as RiskConfig;
  if (!stored) return base;
  for (const k of PARAM_KEYS) {
    const s = stored.params?.[k];
    if (s) base.params[k] = { enabled: !!s.enabled, weight: Number(s.weight), thresholds: { ...base.params[k].thresholds, ...s.thresholds } };
  }
  return {
    params: base.params,
    classifications: stored.classifications?.length ? stored.classifications : base.classifications,
    minCoverage: stored.minCoverage ?? base.minCoverage,
    volumeWindowDays: stored.volumeWindowDays ?? base.volumeWindowDays,
    claimCategories: stored.claimCategories ?? base.claimCategories,
  };
}

/** One set of scoring rules for every account. It is stored under this owner, which is nobody's. */
const SHARED_RULES = '00000000-0000-0000-0000-000000000000';

async function latestConfig(admin: Admin) {
  const { data } = await admin.from('risk_scoring_configs').select('version, config, created_at, created_by_label').eq('owner_id', SHARED_RULES).order('version', { ascending: false }).limit(1).maybeSingle();
  return data;
}

/** The rules in use. The first read saves the built-in defaults, as version 2 so that scores saved under each team's version 1 are worked out again. */
async function activeConfig(admin: Admin): Promise<{ version: number; config: RiskConfig }> {
  let row = await latestConfig(admin);
  if (!row) {
    await admin.from('risk_scoring_configs').insert({ owner_id: SHARED_RULES, version: 2, config: DEFAULT_CONFIG, note: 'Shared settings for all accounts', created_by_label: 'system default' });
    row = await latestConfig(admin);
  }
  if (!row) throw new Error('Could not read the scoring settings.');
  return { version: Number(row.version), config: merge(row.config as Partial<RiskConfig>) };
}

async function saveConfig(ctx: RiskCtx, config: RiskConfig, action: 'risk_config_changed' | 'risk_config_reset', note: string): Promise<RiskReply> {
  const errors = validateConfig(config);
  if (errors.length) return { status: 400, body: { error: errors[0], errors } };
  const before = await activeConfig(ctx.admin);
  const { error } = await ctx.admin.from('risk_scoring_configs').insert({
    owner_id: SHARED_RULES,
    version: before.version + 1,
    config,
    note,
    created_by: ctx.actor.actorId,
    created_by_label: ctx.actor.actorLabel,
  });
  if (error) return { status: 409, body: { error: 'The settings changed while you were editing. Reload and try again.' } };
  await writeAudit(ctx.admin, { ...ctx.actor, action, entityType: 'risk_scoring_config', entityId: before.version + 1, previous: { version: before.version, config: before.config }, next: { version: before.version + 1, config } });
  return { status: 200, body: { ok: true, ...(await configReply(ctx)) } };
}

async function configReply(ctx: RiskCtx) {
  const { version, config } = await activeConfig(ctx.admin);
  const { data } = await ctx.admin.from('risk_scoring_configs').select('version, note, created_at, created_by_label').eq('owner_id', SHARED_RULES).order('version', { ascending: false }).limit(15);
  return {
    version,
    config,
    canManage: !!ctx.canEditRules,
    versions: (data ?? []).map((v) => ({ version: Number(v.version), note: v.note ?? '', createdAt: String(v.created_at), by: String(v.created_by_label ?? '') })),
  };
}

/** Scores every broker (or one) from the database as it is now. Nothing is saved here. */
async function computeScores(ctx: RiskCtx, brokerKey: string | string[] | null): Promise<{ version: number; scored: BrokerScore[]; purchaseDateMissing: number }> {
  const { admin, ownerId, today } = ctx;
  /** The brokers asked for: one, a batch, or null for every broker. */
  const only = brokerKey === null ? null : Array.isArray(brokerKey) ? brokerKey : [brokerKey];
  const { version, config } = await activeConfig(admin);
  const accounts = await ctx.fetchAll<Record<string, unknown>>((from, to) => inScope(ctx.scopeAll, ownerId)(admin.from('portal_upload_accounts').select('id')).order('id').range(from, to));
  const ids = accounts.map((a) => Number(a.id));
  if (!ids.length) return { version, scored: [], purchaseDateMissing: 0 };

  const [cats, agingRows, allLinks, historyRows, missing] = await Promise.all([
    admin.from('invoice_categories').select('id, name').eq('owner_id', ownerId).is('archived_at', null),
    ctx.fetchAll<Record<string, unknown>>((from, to) => {
      const q = inScope(ctx.scopeAll, ownerId)(admin.from('aging_invoices').select('broker_key, broker_name, account_id, invoice_key, balance, purchase_date')).order('account_id').order('invoice_key');
      return (only ? q.in('broker_key', only) : q).range(from, to);
    }),
    only ? Promise.resolve([] as Record<string, unknown>[]) : ctx.fetchAll<Record<string, unknown>>((from, to) => forAccounts(ctx.scopeAll, ids)(admin.from('invoice_category_links').select('account_id, invoice_key, category_id')).order('account_id').order('invoice_key').range(from, to)),
    ctx.fetchAll<Record<string, unknown>>((from, to) => {
      const q = forAccounts(ctx.scopeAll, ids)(admin.from('broker_credit_invoices').select('broker_key, broker_name, amount, balance, purchase_date, paid_date')).not('purchase_date', 'is', null).order('account_id').order('invoice_key');
      return (only ? q.in('broker_key', only) : q).range(from, to);
    }),
    forAccounts(ctx.scopeAll, ids)(admin.from('broker_credit_invoices').select('invoice_key', { count: 'exact', head: true })).is('purchase_date', null),
  ]);

  // One broker: read only the category links of its own invoices.
  const accountsOfBroker = [...new Set(agingRows.map((r) => Number(r.account_id)))];
  const links = only && accountsOfBroker.length
    ? await ctx.fetchAll<Record<string, unknown>>((from, to) => admin.from('invoice_category_links').select('account_id, invoice_key, category_id').in('account_id', accountsOfBroker).order('account_id').order('invoice_key').range(from, to))
    : allLinks;

  const catName = new Map<number, string>((cats.data ?? []).map((c) => [Number(c.id), String(c.name)]));
  const namesOf = new Map<string, string[]>();
  for (const l of links) {
    const name = catName.get(Number(l.category_id));
    if (name) namesOf.set(`${l.account_id}:${l.invoice_key}`, [...(namesOf.get(`${l.account_id}:${l.invoice_key}`) ?? []), name]);
  }

  const brokers = new Map<string, BrokerInputs>();
  const get = (key: string, name: string) => {
    let b = brokers.get(key);
    if (!b) brokers.set(key, (b = { brokerKey: key, brokerName: name, history: [], aging: [] }));
    return b;
  };
  for (const r of historyRows) {
    get(String(r.broker_key), String(r.broker_name)).history.push({ amount: Number(r.amount), balance: Number(r.balance), purchaseDate: String(r.purchase_date), paidDate: r.paid_date ? String(r.paid_date) : null } satisfies HistoryInvoice);
  }
  for (const r of agingRows) {
    get(String(r.broker_key), String(r.broker_name)).aging.push({ balance: Number(r.balance), purchaseDate: String(r.purchase_date), categoryNames: namesOf.get(`${r.account_id}:${r.invoice_key}`) ?? [] } satisfies AgingInvoice);
  }

  const scored = [...brokers.values()].map((b) => scoreBroker(b, config, today));
  // Riskiest first; brokers that could not be scored last.
  scored.sort((a, b) => (a.score ?? 1e9) - (b.score ?? 1e9) || a.brokerName.localeCompare(b.brokerName));
  return { version, scored, purchaseDateMissing: missing.count ?? 0 };
}

interface ProfileRow {
  broker_key: string;
  status: string;
  status_note: string | null;
  status_changed_at: string | null;
  status_changed_by: string | null;
  last_score: number | null;
  previous_score: number | null;
  last_classification: string | null;
  last_config_version: number | null;
  last_calculated_at: string | null;
}

const profileOut = (p: ProfileRow | undefined) => ({
  status: (p?.status as BrokerStatus | undefined) ?? 'normal',
  statusNote: p?.status_note ?? '',
  statusChangedAt: p?.status_changed_at ?? null,
  statusChangedBy: p?.status_changed_by ?? '',
  lastSavedScore: p?.last_score == null ? null : Number(p.last_score),
  previousScore: p?.previous_score == null ? null : Number(p.previous_score),
  lastCalculatedAt: p?.last_calculated_at ?? null,
});

async function loadProfiles(ctx: RiskCtx, only: string[] | null = null): Promise<Map<string, ProfileRow>> {
  const rows = await ctx.fetchAll<ProfileRow>((from, to) => {
    const q = ctx.admin.from('broker_profiles').select('*').eq('owner_id', ctx.ownerId);
    return (only ? q.in('broker_key', only) : q).range(from, to);
  });
  return new Map(rows.map((r) => [r.broker_key, r]));
}

/** The scores as they are now, with each broker's operational status and saved score movement. Saves nothing. */
async function brokerScores(ctx: RiskCtx, brokerKey: string | null): Promise<RiskReply> {
  const [{ version, scored, purchaseDateMissing }, profiles] = await Promise.all([computeScores(ctx, brokerKey), loadProfiles(ctx)]);
  return { status: 200, body: { ok: true, today: ctx.today, scope: ctx.scopeAll ? 'all' : 'team', version, purchaseDateMissing, canManage: ctx.canManage, brokers: scored.map((b) => ({ ...b, ...(brokerKey ? {} : { parameters: [] }), profile: profileOut(profiles.get(b.brokerKey)) })) } };
}

const SORTS: Record<string, string> = { score: 'score', balance: 'aging_balance', volume: 'volume', name: 'broker_name', invoices: 'aging_count' };
const escapeLike = (v: string) => v.replace(/[%_,()]/g, ' ').trim();

/** One page of brokers from the saved summary: filtered, sorted and counted by the database. Reads no invoices. */
async function brokerList(ctx: RiskCtx, body: Record<string, unknown>): Promise<RiskReply> {
  const scope = ctx.scopeAll ? 'all' : 'team';
  const size = Math.min(100, Math.max(10, Math.floor(Number(body.pageSize) || 50)));
  const page = Math.max(0, Math.floor(Number(body.page) || 0));
  const sortCol = SORTS[String(body.sort ?? 'score')] ?? 'score';
  const asc = body.dir ? body.dir === 'asc' : sortCol === 'score' || sortCol === 'broker_name';
  let q = ctx.admin.from('broker_risk_summary').select('*', { count: 'exact' }).eq('owner_id', ctx.ownerId).eq('scope', scope);
  const search = escapeLike(String(body.search ?? ''));
  if (search) q = q.ilike('broker_name', '%' + search + '%');
  const cls = String(body.classification ?? '');
  if (cls === 'unscored') q = q.is('score', null);
  else if (cls) q = q.eq('class_key', cls);
  const status = String(body.status ?? '');
  if (isStatus(status)) q = q.eq('status', status);
  if (body.exposureOnly === true) q = q.gt('aging_count', 0);
  // Everything that does not depend on the page of brokers is asked for at the same time.
  const summary = () => ctx.admin.from('broker_risk_summary');
  const [pageReply, latestReply, totalReply, accounts, times] = await Promise.all([
    q.order(sortCol, { ascending: asc, nullsFirst: false }).order('broker_key').range(page * size, page * size + size - 1),
    summary().select('calculated_at, config_version').eq('owner_id', ctx.ownerId).eq('scope', scope).order('calculated_at', { ascending: false }).limit(1).maybeSingle(),
    summary().select('broker_key', { count: 'exact', head: true }).eq('owner_id', ctx.ownerId).eq('scope', scope),
    ctx.fetchAll<Record<string, unknown>>((from, to) => inScope(ctx.scopeAll, ctx.ownerId)(ctx.admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to)),
    ctx.admin.rpc('last_sync_times'),
  ]);
  const { data, count, error } = pageReply;
  if (error) return { status: 500, body: { error: error.message } };
  if (times.error) return { status: 500, body: { error: times.error.message } };
  const latest = latestReply.data;
  const total = totalReply.count;
  const keys = (data ?? []).map((r) => String(r.broker_key));
  const ids = accounts.map((a) => Number(a.id));
  const [profileReply, missing] = await Promise.all([
    keys.length ? ctx.admin.from('broker_profiles').select('*').eq('owner_id', ctx.ownerId).in('broker_key', keys) : Promise.resolve({ data: [] }),
    ids.length ? forAccounts(ctx.scopeAll, ids)(ctx.admin.from('broker_credit_invoices').select('invoice_key', { count: 'exact', head: true })).is('purchase_date', null) : Promise.resolve({ count: 0 }),
  ]);
  const profiles = new Map<string, ProfileRow>();
  for (const p of (profileReply.data ?? []) as ProfileRow[]) profiles.set(p.broker_key, p);
  const readAt = (times.data ?? {}) as Record<string, string>;
  const clientReads = accounts.map((a) => ({ id: Number(a.id), label: String(a.label ?? ''), lastReadAt: readAt[String(a.id)] ?? null }));
  const lastReadAt = clientReads.map((c) => c.lastReadAt ?? '').sort().pop() || null;
  return {
    status: 200,
    body: {
      ok: true,
      scope,
      clients: ids.length,
      lastReadAt,
      clientReads,
      canManage: ctx.canManage,
      today: ctx.today,
      total: count ?? 0,
      all: total ?? 0,
      pageSize: size,
      calculatedAt: latest?.calculated_at ?? null,
      version: latest?.config_version ?? null,
      purchaseDateMissing: missing.count ?? 0,
      brokers: (data ?? []).map((r) => ({
        brokerKey: String(r.broker_key),
        brokerName: String(r.broker_name),
        score: r.score == null ? null : Number(r.score),
        classification: r.class_key ? { key: String(r.class_key), label: String(r.class_label ?? '') } : null,
        coverage: Number(r.coverage),
        exposure: { agingBalance: Number(r.aging_balance), agingCount: Number(r.aging_count), volume: Number(r.volume), volumeCount: 0 },
        parameters: [],
        note: null,
        profile: profileOut(profiles.get(String(r.broker_key))),
      })),
    },
  };
}

/**
 * Every broker across every team, for the Brokers page, which is the same for everyone and is not team specific. It
 * reads the all-teams summary that was saved last (the one a platform admin or the collections team recalculates), so
 * it holds each broker's open aging and volume summed over all teams. Only broker figures leave here: no client
 * names, no team names and no invoices, so a team member sees nothing about another team's clients.
 */
/**
 * Whose saved all-teams list everyone reads. Every admin and collections user can have one, some only part way built, so
 * it is the one holding the most brokers, not the one touched last (saving a single score would otherwise swap the lists).
 */
export async function allTeamsList(ctx: RiskCtx): Promise<{ owner_id: string; calculated_at: string; config_version: number | null } | null> {
  const owners: { owner_id: string; calculated_at: string; config_version: number | null; rows: number }[] = [];
  // There are only a few such lists: the newest row of each, skipping the owners already seen.
  while (owners.length < 10) {
    let q = ctx.admin.from('broker_risk_summary').select('owner_id, calculated_at, config_version').eq('scope', 'all').order('calculated_at', { ascending: false }).limit(1);
    if (owners.length) q = q.not('owner_id', 'in', `(${owners.map((o) => o.owner_id).join(',')})`);
    const { data } = await q.maybeSingle();
    if (!data) break;
    const { count } = await ctx.admin.from('broker_risk_summary').select('broker_key', { count: 'exact', head: true }).eq('owner_id', data.owner_id).eq('scope', 'all');
    owners.push({ owner_id: String(data.owner_id), calculated_at: String(data.calculated_at), config_version: data.config_version, rows: count ?? 0 });
  }
  return owners.sort((a, b) => b.rows - a.rows)[0] ?? null;
}

async function brokerListAll(ctx: RiskCtx, body: Record<string, unknown>): Promise<RiskReply> {
  const latest = await allTeamsList(ctx);
  const empty = { ok: true, scope: 'all', clients: 0, lastReadAt: null, clientReads: [], canManage: false, today: ctx.today, total: 0, all: 0, pageSize: 50, calculatedAt: null, version: null, purchaseDateMissing: 0, brokers: [] };
  if (!latest) return { status: 200, body: empty };
  const owner = String(latest.owner_id);
  const size = Math.min(1000, Math.max(10, Math.floor(Number(body.pageSize) || 50)));
  const page = Math.max(0, Math.floor(Number(body.page) || 0));
  const sortCol = SORTS[String(body.sort ?? 'volume')] ?? 'volume';
  const asc = body.dir ? body.dir === 'asc' : sortCol === 'score' || sortCol === 'broker_name';
  let q = ctx.admin.from('broker_risk_summary').select('*', { count: 'exact' }).eq('owner_id', owner).eq('scope', 'all');
  const search = escapeLike(String(body.search ?? ''));
  if (search) q = q.ilike('broker_name', '%' + search + '%');
  const { data, count, error } = await q.order(sortCol, { ascending: asc, nullsFirst: false }).order('broker_key').range(page * size, page * size + size - 1);
  if (error) return { status: 500, body: { error: error.message } };
  return {
    status: 200,
    body: {
      ...empty,
      pageSize: size,
      total: count ?? 0,
      all: count ?? 0,
      calculatedAt: latest.calculated_at ?? null,
      version: latest.config_version ?? null,
      brokers: (data ?? []).map((r) => ({
        brokerKey: String(r.broker_key),
        brokerName: String(r.broker_name),
        score: r.score == null ? null : Number(r.score),
        classification: r.class_key ? { key: String(r.class_key), label: String(r.class_label ?? '') } : null,
        coverage: Number(r.coverage),
        exposure: { agingBalance: Number(r.aging_balance), agingCount: Number(r.aging_count), volume: Number(r.volume), volumeCount: 0 },
        parameters: [],
        note: null,
        profile: { ...profileOut(undefined), status: isStatus(String(r.status)) ? String(r.status) : 'normal', lastCalculatedAt: r.calculated_at ?? null },
      })),
    },
  };
}

/**
 * Recalculates the scores and saves a history row for every broker whose score, class or scoring settings changed
 * (nothing is overwritten). Also notes when each broker was last calculated. Never touches a broker's status.
 */
export async function recalculateAndSave(ctx: RiskCtx, brokerKey: string | string[] | null, trigger: 'manual' | 'cron' | 'refresh', opts: { audit?: boolean } = {}): Promise<{ brokers: number; changed: number; version: number }> {
  const only = brokerKey === null ? null : Array.isArray(brokerKey) ? brokerKey : [brokerKey];
  const { version, scored } = await computeScores(ctx, only);
  const profiles = await loadProfiles(ctx, only);
  const now = new Date().toISOString();
  const history: Record<string, unknown>[] = [];
  const profileRows: Record<string, unknown>[] = [];
  const summaryRows: Record<string, unknown>[] = [];
  const scope = ctx.scopeAll ? 'all' : 'team';
  for (const b of scored) {
    const last = profiles.get(b.brokerKey);
    const lastState = last ? { score: last.last_score == null ? null : Number(last.last_score), classification: last.last_classification, configVersion: last.last_config_version } : null;
    const next = { score: b.score, classification: b.classification?.key ?? null, configVersion: version };
    const record = shouldRecord(lastState, next);
    if (record) {
      history.push({
        owner_id: ctx.ownerId,
        broker_key: b.brokerKey,
        broker_name: b.brokerName,
        score: b.score,
        previous_score: lastState?.score ?? null,
        classification: next.classification,
        coverage: b.coverage,
        config_version: version,
        parameters: b.parameters,
        exposure: b.exposure,
        trigger,
        calculated_by: trigger === 'cron' ? null : ctx.actor.actorId,
      });
    }
    // The same columns on every row (a bulk upsert needs that); a broker whose score did not change keeps its saved values.
    profileRows.push({
      owner_id: ctx.ownerId,
      broker_key: b.brokerKey,
      broker_name: b.brokerName,
      last_calculated_at: now,
      last_score: record ? b.score : last?.last_score ?? null,
      previous_score: record ? lastState?.score ?? null : last?.previous_score ?? null,
      last_classification: record ? next.classification : last?.last_classification ?? null,
      last_config_version: record ? version : last?.last_config_version ?? null,
    });
    summaryRows.push({
      owner_id: ctx.ownerId,
      scope,
      broker_key: b.brokerKey,
      broker_name: b.brokerName,
      score: b.score,
      class_key: b.classification?.key ?? null,
      class_label: b.classification?.label ?? null,
      coverage: b.coverage,
      aging_balance: b.exposure.agingBalance,
      aging_count: b.exposure.agingCount,
      volume: b.exposure.volume,
      status: last?.status ?? 'normal',
      config_version: version,
      calculated_at: now,
    });
  }
  const changed = history.length;
  const chunks = <T,>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / 400) }, (_, i) => rows.slice(i * 400, i * 400 + 400));
  for (const c of chunks(history)) {
    const { error } = await ctx.admin.from('broker_risk_scores').insert(c);
    if (error) throw new Error(error.message);
  }
  for (const c of chunks(profileRows)) {
    const { error } = await ctx.admin.from('broker_profiles').upsert(c, { onConflict: 'owner_id,broker_key' });
    if (error) throw new Error(error.message);
  }
  for (const c of chunks(summaryRows)) {
    const { error } = await ctx.admin.from('broker_risk_summary').upsert(c, { onConflict: 'owner_id,scope,broker_key' });
    if (error) throw new Error(error.message);
  }
  // A full recalculation also drops brokers that no longer have any data.
  if (!only) await ctx.admin.from('broker_risk_summary').delete().eq('owner_id', ctx.ownerId).eq('scope', scope).lt('calculated_at', now);
  if (opts.audit !== false) await writeAudit(ctx.admin, { ...ctx.actor, actorId: trigger === 'cron' ? null : ctx.actor.actorId, actorLabel: trigger === 'cron' ? 'system' : ctx.actor.actorLabel, action: 'risk_scores_recalculated', entityType: only ? 'broker' : 'team', entityId: only ? only.join(',').slice(0, 200) : ctx.ownerId, next: { brokers: scored.length, changed, configVersion: version, trigger } });
  return { brokers: scored.length, changed, version };
}

/**
 * The all-teams scores, a batch of brokers at a time, and only the brokers whose score can have moved: one never scored, scored
 * under other scoring settings, with an invoice that changed since, or with an open balance (its ages grow every day) scored more
 * than maxAgeMs ago. Anything else is left alone, apart from a refresh once a week.
 * Scoring every broker at once loads every invoice of every team (hundreds
 * of thousands) into one run, which is more than a function run can hold, so this works through the brokers whose all-teams
 * score is missing or older than maxAgeMs, the oldest first, for as long as the time budget lasts. What is left waits for the
 * next scheduled run. Brokers that no longer have any invoice are dropped from the all-teams list.
 */
export async function recalculateAllTeamsChunk(ctx: RiskCtx, opts: { budgetMs: number; maxAgeMs: number; manual?: boolean }): Promise<{ done: number; remaining: number; removed: number; version: number }> {
  const { admin, ownerId } = ctx;
  const started = Date.now();
  const keyRows = await ctx.fetchAll<{ broker_key: string; changed_at: string | null; has_open: boolean }>((from, to) => admin.rpc('broker_scoring_state').order('broker_key').range(from, to));
  const existing = await ctx.fetchAll<{ broker_key: string; calculated_at: string; config_version: number | null }>((from, to) =>
    admin.from('broker_risk_summary').select('broker_key, calculated_at, config_version').eq('owner_id', ownerId).eq('scope', 'all').order('broker_key').range(from, to)
  );
  const scoredWith = new Map(existing.map((r) => [r.broker_key, r.config_version]));
  const activeVersion = (await activeConfig(admin)).version;
  const savedAt = new Map(existing.map((r) => [r.broker_key, Date.parse(r.calculated_at)]));
  const live = new Set(keyRows.map((r) => r.broker_key));

  const gone = existing.map((r) => r.broker_key).filter((k) => !live.has(k));
  for (let i = 0; i < gone.length; i += 200) await admin.from('broker_risk_summary').delete().eq('owner_id', ownerId).eq('scope', 'all').in('broker_key', gone.slice(i, i + 200));

  const openCutoff = Date.now() - opts.maxAgeMs;
  const weekCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const state = new Map(keyRows.map((r) => [r.broker_key, r]));
  const isDue = (k: string): boolean => {
    const saved = savedAt.get(k);
    if (saved === undefined || scoredWith.get(k) !== activeVersion) return true;
    const s = state.get(k);
    if (s?.changed_at && Date.parse(s.changed_at) > saved) return true;
    if (s?.has_open && saved < openCutoff) return true;
    return saved < weekCutoff;
  };
  const due = [...live].filter(isDue).sort((a, b) => (savedAt.get(a) ?? 0) - (savedAt.get(b) ?? 0));
  const BATCH = 100;
  let done = 0;
  let version = (await activeConfig(admin)).version;
  for (let i = 0; i < due.length && Date.now() - started < opts.budgetMs; i += BATCH) {
    const batch = due.slice(i, i + BATCH);
    version = (await recalculateAndSave(ctx, batch, opts.manual ? 'manual' : 'cron', { audit: false })).version;
    done += batch.length;
  }
  if (done > 0 || gone.length > 0) await writeAudit(admin, { ...ctx.actor, actorId: null, actorLabel: 'system', action: 'risk_scores_recalculated', entityType: 'team', entityId: ownerId, next: { scope: 'all', brokers: done, remaining: due.length - done, removed: gone.length, trigger: opts.manual ? 'manual' : 'cron' } });
  return { done, remaining: due.length - done, removed: gone.length, version };
}

async function scoreHistory(ctx: RiskCtx, brokerKey: string): Promise<RiskReply> {
  const { data, error } = await ctx.admin
    .from('broker_risk_scores')
    .select('id, score, previous_score, classification, coverage, config_version, trigger, calculated_at, parameters')
    .eq('owner_id', ctx.ownerId)
    .eq('broker_key', brokerKey)
    .order('calculated_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(60);
  if (error) return { status: 500, body: { error: error.message } };
  return {
    status: 200,
    body: {
      ok: true,
      entries: (data ?? []).map((r) => ({
        id: Number(r.id),
        score: r.score == null ? null : Number(r.score),
        previousScore: r.previous_score == null ? null : Number(r.previous_score),
        classification: r.classification ?? null,
        coverage: r.coverage == null ? null : Number(r.coverage),
        configVersion: Number(r.config_version),
        trigger: String(r.trigger),
        calculatedAt: String(r.calculated_at),
        parameters: r.parameters,
      })),
    },
  };
}

async function setStatus(ctx: RiskCtx, body: Record<string, unknown>): Promise<RiskReply> {
  if (!ctx.canManage) return { status: 403, body: { error: 'Only the team owner can change a broker’s status.' } };
  const brokerKey = String(body.brokerKey ?? '');
  const status = body.status;
  if (!brokerKey || !isStatus(status)) return { status: 400, body: { error: 'Choose a valid status.' } };
  const note = String(body.note ?? '').trim().slice(0, 500);
  const { data: before } = await ctx.admin.from('broker_profiles').select('status, broker_name').eq('owner_id', ctx.ownerId).eq('broker_key', brokerKey).maybeSingle();
  const previous = (before?.status as BrokerStatus | undefined) ?? 'normal';
  if (previous === status && !note) return { status: 200, body: { ok: true, unchanged: true } };
  const name = String(body.brokerName ?? before?.broker_name ?? brokerKey);
  const now = new Date().toISOString();
  const { error } = await ctx.admin.from('broker_profiles').upsert(
    { owner_id: ctx.ownerId, broker_key: brokerKey, broker_name: name, status, status_note: note || null, status_changed_at: now, status_changed_by: ctx.actor.actorLabel },
    { onConflict: 'owner_id,broker_key' }
  );
  if (error) return { status: 500, body: { error: error.message } };
  await ctx.admin.from('broker_risk_summary').update({ status }).eq('owner_id', ctx.ownerId).eq('broker_key', brokerKey);
  await ctx.admin.from('broker_status_history').insert({ owner_id: ctx.ownerId, broker_key: brokerKey, previous_status: previous, new_status: status, note: note || null, changed_by: ctx.actor.actorId, changed_by_label: ctx.actor.actorLabel });
  await writeAudit(ctx.admin, { ...ctx.actor, action: 'broker_status_changed', entityType: 'broker', entityId: brokerKey, previous: { status: previous }, next: { status, note: note || null } });
  return { status: 200, body: { ok: true, unchanged: false } };
}

async function statusHistory(ctx: RiskCtx, brokerKey: string): Promise<RiskReply> {
  const { data, error } = await ctx.admin.from('broker_status_history').select('previous_status, new_status, note, changed_by_label, changed_at').eq('owner_id', ctx.ownerId).eq('broker_key', brokerKey).order('changed_at', { ascending: false }).limit(30);
  if (error) return { status: 500, body: { error: error.message } };
  return { status: 200, body: { ok: true, entries: (data ?? []).map((r) => ({ previous: String(r.previous_status), status: String(r.new_status), note: r.note ?? '', by: String(r.changed_by_label ?? ''), at: String(r.changed_at) })) } };
}

/** Every invoice of one broker with its purchase and payment dates, for the payment analytics and the six-month chart. */
async function brokerHistory(ctx: RiskCtx, brokerKey: string): Promise<RiskReply> {
  const { admin, ownerId } = ctx;
  const accounts = await ctx.fetchAll<Record<string, unknown>>((from, to) => inScope(ctx.scopeAll, ownerId)(admin.from('portal_upload_accounts').select('id, label')).order('id').range(from, to));
  const ids = accounts.map((a) => Number(a.id));
  if (!ids.length) return { status: 200, body: { ok: true, today: ctx.today, rows: [], withoutPurchaseDate: 0 } };
  const labels = new Map<number, string>(accounts.map((a) => [Number(a.id), String(a.label ?? '')]));
  const [rows, missing] = await Promise.all([
    ctx.fetchAll<Record<string, unknown>>((from, to) =>
      forAccounts(ctx.scopeAll, ids)(admin.from('broker_credit_invoices').select('account_id, invoice_key, invoice_no, amount, balance, purchase_date, paid_date')).eq('broker_key', brokerKey).not('purchase_date', 'is', null).order('purchase_date', { ascending: false }).order('account_id').order('invoice_key').range(from, to)
    ),
    forAccounts(ctx.scopeAll, ids)(admin.from('broker_credit_invoices').select('invoice_key', { count: 'exact', head: true })).eq('broker_key', brokerKey).is('purchase_date', null),
  ]);
  return {
    status: 200,
    body: {
      ok: true,
      today: ctx.today,
      withoutPurchaseDate: missing.count ?? 0,
      rows: rows.map((r) => ({
        accountId: Number(r.account_id),
        invoiceKey: Number(r.invoice_key),
        invoiceNo: String(r.invoice_no ?? ''),
        clientLabel: labels.get(Number(r.account_id)) ?? '',
        amount: Number(r.amount),
        balance: Number(r.balance),
        purchaseDate: String(r.purchase_date),
        paidDate: r.paid_date ? String(r.paid_date) : null,
      })),
    },
  };
}

/** Returns a reply for the risk actions, or null when `action` is not one of them. */
/**
 * One broker's open invoices in every client of every team, split into aging brackets per client. Open means a balance left on an
 * invoice kept in the last year's history, so the young brackets are there too. Not scoped to the caller's team.
 */
async function brokerAgingAll(ctx: RiskCtx, body: Record<string, unknown>): Promise<RiskReply> {
  const name = String(body.brokerName ?? '').trim();
  const keys = [...new Set([String(body.brokerKey ?? '').trim(), name ? brokerKeyOf(name) : ''].filter(Boolean))];
  if (!keys.length) return { status: 400, body: { error: 'Missing broker.' } };
  const rows = await ctx.fetchAll<Record<string, unknown>>((from, to) =>
    ctx.admin.from('broker_credit_invoices').select('account_id, balance, purchase_date').in('broker_key', keys).gt('balance', 0).not('purchase_date', 'is', null).order('account_id').order('invoice_key').range(from, to)
  );
  const ids = [...new Set(rows.map((r) => Number(r.account_id)))];
  const labels = new Map<number, string>();
  if (ids.length) {
    const { data } = await ctx.admin.from('portal_upload_accounts').select('id, label').in('id', ids);
    for (const a of data ?? []) labels.set(Number(a.id), String(a.label));
  }
  const aging = agingByClient(rows.map((r) => ({ client: labels.get(Number(r.account_id)) ?? `Client ${r.account_id}`, balance: Number(r.balance), purchaseDate: String(r.purchase_date) })), ctx.today);
  return { status: 200, body: { ok: true, brackets: AGING_BRACKETS, ...aging } };
}

/** Open balance per client for the given brokers (their saved limits are checked against it). One grouped read; it is not scoped to a team. */
async function brokerClientExposure(ctx: RiskCtx, body: Record<string, unknown>): Promise<RiskReply> {
  const keys = [...new Set((Array.isArray(body.brokerKeys) ? body.brokerKeys : []).map((k) => String(k).trim()).filter(Boolean))].slice(0, 500);
  if (!keys.length) return { status: 200, body: { ok: true, rows: [] } };
  const data = await ctx.fetchAll<Record<string, unknown>>((from, to) => ctx.admin.rpc('broker_client_exposure', { p_keys: keys }).order('broker_key').order('account_id').range(from, to));
  const rows = data.map((r) => ({ brokerKey: String(r.broker_key), accountId: Number(r.account_id), client: String(r.label), balance: Number(r.balance), invoices: Number(r.invoices) }));
  return { status: 200, body: { ok: true, rows } };
}

/** Open balance of every broker over all clients of all teams, for the Brokers page. */
async function brokerOpenBalances(ctx: RiskCtx): Promise<RiskReply> {
  // Read in pages: one answer is capped at 1,000 rows and there are more brokers than that.
  const data = await ctx.fetchAll<Record<string, unknown>>((from, to) => ctx.admin.rpc('broker_open_balances').order('broker_name').order('balance').range(from, to));
  const brokers = data.map((r: Record<string, unknown>) => ({ name: String(r.broker_name), balance: Number(r.balance), invoices: Number(r.invoices) }));
  return { status: 200, body: { ok: true, brokers } };
}

/** For the Brokers page: what the score is made of, over every team. Aggregates only. */
async function brokerWhy(ctx: RiskCtx, key: string, save: boolean): Promise<RiskReply> {
  // The same settings as the scores the Brokers page lists, so the reasons match the number shown.
  const latest = await allTeamsList(ctx);
  const all = { ...ctx, scopeAll: true, ownerId: latest ? String(latest.owner_id) : ctx.ownerId };
  const { version, scored } = await computeScores(all, key);
  const b = scored[0];
  // Saved under the same owner the all-teams list is read from, so the row shows it for everyone. No list yet, nothing to add to.
  if (save && latest && b && b.score !== null) {
    const { data: profile } = await ctx.admin.from('broker_profiles').select('status').eq('owner_id', all.ownerId).eq('broker_key', b.brokerKey).maybeSingle();
    const { error } = await ctx.admin.from('broker_risk_summary').upsert(
      {
        owner_id: all.ownerId,
        scope: 'all',
        broker_key: b.brokerKey,
        broker_name: b.brokerName,
        score: b.score,
        class_key: b.classification?.key ?? null,
        class_label: b.classification?.label ?? null,
        coverage: b.coverage,
        aging_balance: b.exposure.agingBalance,
        aging_count: b.exposure.agingCount,
        volume: b.exposure.volume,
        status: profile?.status ?? 'normal',
        config_version: version,
        calculated_at: new Date().toISOString(),
      },
      { onConflict: 'owner_id,scope,broker_key' }
    );
    if (error) return { status: 500, body: { error: error.message } };
  }
  return { status: 200, body: { ok: true, score: b?.score ?? null, classification: b?.classification?.label ?? null, parameters: b?.parameters ?? [] } };
}

export async function handleRisk(action: string, body: Record<string, unknown>, ctx: RiskCtx): Promise<RiskReply | null> {
  if (action === 'risk_config') return { status: 200, body: { ok: true, ...(await configReply(ctx)) } };
  if (action === 'risk_config_save' || action === 'risk_config_reset') {
    if (!ctx.canEditRules) return { status: 403, body: { error: 'Only platform admins and the collections team can change how risk is calculated: it applies to every account.' } };
    if (action === 'risk_config_reset') return await saveConfig(ctx, merge(null), 'risk_config_reset', 'Restored default settings');
    return await saveConfig(ctx, merge(body.config as Partial<RiskConfig>), 'risk_config_changed', String(body.note ?? '').slice(0, 200));
  }
  if (action === 'broker_history') {
    const key = String(body.brokerKey ?? '');
    return key ? await brokerHistory(ctx, key) : { status: 400, body: { error: 'Missing broker.' } };
  }
  if (action === 'risk_recalculate') {
    const key = typeof body.brokerKey === 'string' && body.brokerKey ? body.brokerKey : null;
    // The all-teams view works through the brokers in batches (everything at once is more than a run can hold); the oldest go first,
    // so pressing the button again carries on where it stopped.
    if (ctx.scopeAll && !key) {
      const r = await recalculateAllTeamsChunk(ctx, { budgetMs: 100_000, maxAgeMs: 0, manual: true });
      return { status: 200, body: { ok: true, brokers: r.done, changed: 0, version: r.version, remaining: r.remaining } };
    }
    return { status: 200, body: { ok: true, ...(await recalculateAndSave(ctx, key, 'manual')) } };
  }
  if (action === 'broker_score_history' || action === 'broker_status_history') {
    const key = String(body.brokerKey ?? '');
    if (!key) return { status: 400, body: { error: 'Missing broker.' } };
    return action === 'broker_score_history' ? await scoreHistory(ctx, key) : await statusHistory(ctx, key);
  }
  if (action === 'broker_status_set') return await setStatus(ctx, body);
  if (action === 'broker_list') return await brokerList(ctx, body);
  if (action === 'broker_list_all') return await brokerListAll(ctx, body);
  if (action === 'broker_aging_all') return await brokerAgingAll(ctx, body);
  if (action === 'broker_open_balances') return await brokerOpenBalances(ctx);
  if (action === 'broker_client_exposure') return await brokerClientExposure(ctx, body);
  if (action === 'broker_why') {
    // A broker with no saved score has no key of its own yet: it is made from the name, as the invoices are filed.
    const key = String(body.brokerKey ?? '') || brokerKeyOf(String(body.brokerName ?? ''));
    return key ? await brokerWhy(ctx, key, body.save === true) : { status: 400, body: { error: 'Missing broker.' } };
  }
  if (action === 'broker_scores') return await brokerScores(ctx, typeof body.brokerKey === 'string' && body.brokerKey ? body.brokerKey : null);
  return null;
}
