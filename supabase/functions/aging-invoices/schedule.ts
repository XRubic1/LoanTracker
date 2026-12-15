/**
 * The teams whose owner is a platform admin: their scores cover every team's clients, so they are recalculated whenever any
 * client in any team was refreshed. (Same owner resolution as a signed-in call: a team member's team owner, else themselves.)
 */
export async function platformAdminOwners(admin: Admin): Promise<Set<string>> {
  const { data: rows } = await admin.from('platform_admins').select('email');
  const emails = new Set((rows ?? []).map((r) => String(r.email).trim().toLowerCase()));
  const owners = new Set<string>();
  for (let page = 1; page <= 10 && emails.size; page += 1) {
    const { data } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    const users = data?.users ?? [];
    for (const u of users) {
      if (!u.email || !emails.has(u.email.trim().toLowerCase())) continue;
      const { data: membership } = await admin.from('team_members').select('owner_id').eq('member_id', u.id).limit(1).maybeSingle();
      owners.add((membership?.owner_id as string | undefined) ?? u.id);
    }
    if (users.length < 200) break;
  }
  return owners;
}

/**
 * The nightly run, called by pg_cron every 5 minutes between 22:00 and 00:55 UTC (see the migration). It only works while
 * the clock in Europe/Skopje reads 00:00-02:59, so it follows summer and winter time by itself, and it never does a
 * client twice in a night: a client with a successful nightly run in the last 20 hours is skipped, so each later call
 * just carries on with what is left and a failed client is tried again (at most 3 failures a night).
 * For each client it refreshes the aging list and the payment history; afterwards it recalculates the scores of every
 * team that had a client synchronised. No AI is called.
 */
import type { Admin, AccountRow } from '../_shared/portalAccess.ts';
import { portalSessionFor, syncAccount } from './sync.ts';
import { recalculateAllTeamsChunk, recalculateAndSave, type RiskCtx } from './risk.ts';
import { inNightlyWindow } from '../../../src/lib/nightlyWindow.ts';

const BUDGET_MS = 100_000;
const DONE_WINDOW_MS = 20 * 60 * 60 * 1000;
const MAX_FAILURES = 3;

export async function runScheduled(
  admin: Admin,
  todayEt: string,
  fetchAll: RiskCtx['fetchAll'],
  force = false
): Promise<Record<string, unknown>> {
  const { data: settings } = await admin.from('risk_sync_settings').select('daily_enabled').eq('id', 1).maybeSingle();
  if (!settings?.daily_enabled) return { ok: true, skipped: 'The nightly synchronisation is switched off.' };
  if (!force && !inNightlyWindow()) return { ok: true, skipped: 'Not the nightly window in Europe/Skopje.' };

  const started = Date.now();
  const since = new Date(started - DONE_WINDOW_MS).toISOString();
  const [{ data: accounts }, { data: done }, { data: failed }] = await Promise.all([
    admin.from('portal_upload_accounts').select('*').order('id'),
    admin.from('aging_sync_runs').select('account_id').eq('trigger', 'cron').eq('status', 'ok').gte('started_at', since),
    admin.from('aging_sync_runs').select('account_id').eq('trigger', 'cron').eq('status', 'failed').gte('started_at', new Date(started - 3 * 60 * 60 * 1000).toISOString()),
  ]);
  const doneIds = new Set((done ?? []).map((r) => Number(r.account_id)));
  const failures = new Map<number, number>();
  for (const r of failed ?? []) failures.set(Number(r.account_id), (failures.get(Number(r.account_id)) ?? 0) + 1);

  let synced = 0;
  let failedNow = 0;
  let skipped = 0;
  let notReached = 0;
  const touchedOwners = new Set<string>();
  for (const row of accounts ?? []) {
    const account = row as AccountRow;
    if (doneIds.has(account.id) || (failures.get(account.id) ?? 0) >= MAX_FAILURES) {
      skipped += 1;
      continue;
    }
    if (Date.now() - started > BUDGET_MS) {
      notReached += 1;
      continue;
    }
    try {
      await syncAccount(admin, account, await portalSessionFor(account), todayEt, 'cron', { id: null, label: 'system' }, { withHistory: true });
      synced += 1;
      touchedOwners.add(account.owner_id);
    } catch (err) {
      failedNow += 1;
      console.log('aging-invoices nightly: account', account.id, err instanceof Error ? err.message : 'failed');
    }
  }

  // Scores of every team whose data was just refreshed. Scoring reads the database only.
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
      console.log('aging-invoices nightly: scoring failed for a team:', err instanceof Error ? err.message : 'failed');
    }
  }
  // The all-teams scores of each platform admin, within a time budget; what is left is carried on by the next run.
  let allTeams: Record<string, unknown>[] = [];
  const perAdmin = Math.floor(25_000 / Math.max(1, adminOwners.size));
  for (const ownerId of adminOwners) {
    try {
      const ctx: RiskCtx = { admin, ownerId, actor: { ownerId, actorId: '', actorLabel: 'system' }, canManage: false, scopeAll: true, today: todayEt, fetchAll };
      allTeams.push(await recalculateAllTeamsChunk(ctx, { budgetMs: perAdmin, maxAgeMs: 20 * 60 * 60 * 1000 }));
    } catch (err) {
      console.log('aging-invoices nightly: all-teams scoring failed:', err instanceof Error ? err.message : 'failed');
      allTeams.push({ error: err instanceof Error ? err.message.slice(0, 200) : 'failed' });
    }
  }
  // Counts only: this path is open to the schedule, so it never returns client figures.
  return { ok: true, synced, failed: failedNow, skipped, notReached, teamsRescored: rescored, allTeams };
}
