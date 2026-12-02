import { getSupabase } from '@/lib/supabase';
import type { ConcentrationClient } from '@/lib/brokerConcentration';
import type { AnalysisSettings, DailyRow, ManualField, MonthRow, OverviewDay, OverviewMonth } from '@/lib/clientAnalysis';

export interface AnalysisAccount {
  id: number;
  label: string;
  client_id: number | null;
}

export interface LatestSnapshot extends DailyRow {
  top_debtors: { name: string; balance: number }[];
  collected_at: string;
}

export interface AnalysisData {
  months: MonthRow[];
  daily: DailyRow[];
  latest: LatestSnapshot | null;
  settings: AnalysisSettings;
}

const UNREACHABLE =
  'Client Analysis is not reachable. Deploy the client-analysis function (npx.cmd supabase functions deploy client-analysis).';

async function errorMessage(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response })?.context;
  if (!ctx || typeof ctx.clone !== 'function') return null;
  try {
    const body = (await ctx.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('client-analysis', { body });
  const payload = data as (T & { error?: string }) | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? UNREACHABLE);
  return payload as T;
}

const numeric = (value: unknown) => (value == null ? null : Number(value));

/** The database sends numbers as text; turn them back into numbers. */
function cleanDaily(row: Record<string, unknown>): DailyRow {
  return {
    day: String(row.day),
    ar_balance: Number(row.ar_balance),
    cash_reserves: Number(row.cash_reserves),
    escrow_reserves: Number(row.escrow_reserves),
    total_loan: Number(row.total_loan),
    advanced_balance: Number(row.advanced_balance),
    credit_limit: Number(row.credit_limit),
  };
}

export const listAnalysisAccounts = () => call<{ accounts: AnalysisAccount[] }>({ action: 'list' });

export async function loadAnalysis(accountId: number): Promise<AnalysisData> {
  const raw = await call<{
    months: Record<string, unknown>[];
    daily: Record<string, unknown>[];
    latest: Record<string, unknown> | null;
    settings: Record<string, unknown>;
  }>({ action: 'list', accountId });

  return {
    months: raw.months.map((m) => ({
      month: String(m.month),
      sales: numeric(m.sales),
      invoice_count: numeric(m.invoice_count),
      collections: numeric(m.collections),
      chargebacks: numeric(m.chargebacks),
      chargebacks_other: numeric(m.chargebacks_other),
      give_backs: numeric(m.give_backs),
      manual: (m.manual ?? {}) as MonthRow['manual'],
    })),
    daily: raw.daily.map(cleanDaily),
    latest: raw.latest
      ? {
          ...cleanDaily(raw.latest),
          top_debtors: ((raw.latest.top_debtors as { name: string; balance: number }[] | null) ?? []).map((d) => ({
            name: d.name,
            balance: Number(d.balance),
          })),
          collected_at: String(raw.latest.collected_at),
        }
      : null,
    settings: {
      advance_rate: Number(raw.settings.advance_rate ?? 98),
      hold_accounts: Number(raw.settings.hold_accounts ?? 0),
      active_debtors: numeric(raw.settings.active_debtors),
    },
  };
}

/** `months` and `days` say how much was read this time; an older function version answers without them. */
export const refreshAnalysis = (accountId: number) =>
  call<{ ok: true; months?: number; days?: number }>({ action: 'refresh', accountId });

export const backfillAnalysis = (accountId: number, from: string, to: string) =>
  call<{ ok: true; months: number }>({ action: 'backfill', accountId, from, to });

/** Type in a figure for a month, or pass null to go back to the calculated one. */
export const setManualFigure = (accountId: number, month: string, field: ManualField, value: number | null) =>
  call<{ ok: true }>({ action: 'set_manual', accountId, month: month.slice(0, 7), field, value });

export const saveAnalysisSettings = (accountId: number, settings: AnalysisSettings) =>
  call<{ ok: true }>({ action: 'set_settings', accountId, ...settings });

export interface OverviewData {
  accounts: { id: number; label: string }[];
  daily: OverviewDay[];
  months: OverviewMonth[];
}

/** Every client's recent balances and this and last month's sales, for the list view. */
export async function loadOverview(): Promise<OverviewData> {
  const raw = await call<{
    accounts: { id: number; label: string }[];
    daily: Record<string, unknown>[];
    months: Record<string, unknown>[];
  }>({ action: 'overview' });
  return {
    accounts: raw.accounts,
    daily: raw.daily.map((d) => ({
      account_id: Number(d.account_id),
      day: String(d.day),
      ar_balance: Number(d.ar_balance),
      total_loan: Number(d.total_loan),
      credit_limit: Number(d.credit_limit),
    })),
    months: raw.months.map((m) => ({
      account_id: Number(m.account_id),
      month: String(m.month),
      sales: numeric(m.sales),
      invoice_count: numeric(m.invoice_count),
    })),
  };
}

/** Today's balances and debtors for one client, without the months and history (quick). */
export const snapshotAnalysis = (accountId: number) => call<{ ok: true }>({ action: 'snapshot', accountId });

/** Every client's newest snapshot of its largest debtors, for the broker concentration list. */
export async function loadConcentration(): Promise<ConcentrationClient[]> {
  const raw = await call<{
    clients: { id: number; label: string; snapshot: Record<string, unknown> | null }[];
  }>({ action: 'concentration' });
  return raw.clients.map((c) => ({
    id: c.id,
    label: c.label,
    snapshot: c.snapshot
      ? {
          day: String(c.snapshot.day),
          ar_balance: Number(c.snapshot.ar_balance),
          top_debtors: ((c.snapshot.top_debtors as { name: string; balance: number }[] | null) ?? []).map((d) => ({
            name: d.name,
            balance: Number(d.balance),
          })),
        }
      : null,
  }));
}
