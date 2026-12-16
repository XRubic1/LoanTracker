import type { GrowthInput } from '@/lib/brokerGrowth';
import type { BrokerMonthRow } from '@/lib/brokerRisk';
import type { ReserveLedger } from '@/lib/reserveCoverage';
import type { BatchRow } from '@/lib/batchPattern';
import { getSupabase } from '@/lib/supabase';
import type { ConcentrationClient } from '@/lib/brokerConcentration';
import type { BatchDay, NegativeEpisode, NoteCategory, SummaryGroup } from '@/lib/reserveAnalysis';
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

/** Super admins viewing another team's client: every Client Analysis call is made on that team's behalf. */
let viewingOwner: string | null = null;
export const setAnalysisOwner = (ownerId: string | null) => {
  viewingOwner = ownerId;
};
export const getAnalysisOwner = () => viewingOwner;

async function call<T>(body: Record<string, unknown>, owner: string | null = viewingOwner): Promise<T> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('client-analysis', { body: owner ? { ...body, asOwner: owner } : body });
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
export const refreshAnalysis = (accountId: number, ownerId?: string | null) =>
  call<{ ok: true; months?: number; days?: number }>({ action: 'refresh', accountId }, ownerId ?? viewingOwner);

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

/** Batches of every client (or one) over the last 9 months, for the weekday pattern. */
export async function loadBatches(accountId?: number): Promise<{ accounts: { id: number; label: string }[]; batches: BatchRow[] }> {
  const raw = await call<{ accounts: { id: number; label: string }[]; batches: Record<string, unknown>[] }>({
    action: 'batch_overview',
    ...(accountId != null ? { accountId } : {}),
  });
  return {
    accounts: raw.accounts,
    batches: raw.batches.map((b) => ({
      account_id: Number(b.account_id),
      post_date: String(b.post_date),
      amount: Number(b.amount),
      invoice_count: Number(b.invoice_count),
    })),
  };
}

/** Read one client's batches from the portal and keep them. */
export const readBatches = (accountId: number) => call<{ ok: true; batches: number }>({ action: 'batches', accountId });

/** Today's balances and debtors for one client, without the months and history (quick). */
/** `ownerId`: a super admin reading a client on behalf of its team. */
export const snapshotAnalysis = (accountId: number, ownerId?: string | null) =>
  call<{ ok: true }>({ action: 'snapshot', accountId }, ownerId ?? viewingOwner);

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

export interface ReserveClient {
  id: number;
  label: string;
  snapshot: {
    day: string;
    ar_balance: number;
    cash_reserves: number;
    escrow_reserves: number;
    total_loan: number;
    credit_limit: number;
    collected_at: string;
  } | null;
}

/** Every client's reserves from its newest saved portal snapshot. */
export async function loadReserves(): Promise<ReserveClient[]> {
  const raw = await call<{ clients: { id: number; label: string; snapshot: Record<string, unknown> | null }[] }>({
    action: 'reserves',
  });
  return raw.clients.map((c) => ({
    id: c.id,
    label: c.label,
    snapshot: c.snapshot
      ? {
          day: String(c.snapshot.day),
          ar_balance: Number(c.snapshot.ar_balance),
          cash_reserves: Number(c.snapshot.cash_reserves),
          escrow_reserves: Number(c.snapshot.escrow_reserves),
          total_loan: Number(c.snapshot.total_loan),
          credit_limit: Number(c.snapshot.credit_limit),
          collected_at: String(c.snapshot.collected_at),
        }
      : null,
  }));
}

export interface ReserveCause {
  invNo: string;
  invoiceKey: number;
  loadNo: string;
  broker: string;
  total: number;
  entries: { date: string; activity: string; amount: number; balance: number; description: string }[];
  notes: { date: string | null; note: string; response: string }[];
  category: NoteCategory;
  summary: string;
  next: string;
  /** Why the money was taken back or not paid in full, as the notes say it (can be empty). */
  reason: string;
  /** The note line that backs the reason, with its date. */
  evidence: string;
  /** The amount the notes say was taken back, when they say one. */
  amountNoted: number | null;
  aiRead: boolean;
}

export interface ReserveBreakdown {
  closing: number;
  release: { date: string; released: number; balanceAfter: number } | null;
  carried: number;
  carriedUnattributed: number;
  carriedInvoices: { invNo: string; invoiceKey: number; loadNo: string; broker: string; net: number; invoiceAmount: number }[];
  /** What happened since the release, in total and by kind (biggest entries listed, small ones rolled up). */
  sinceTotal: number;
  groups: SummaryGroup[];
  /** Funding-batch lines (reserve held and applied on the day a batch was funded). */
  batches: BatchDay[];
}

export interface ReserveReport {
  from: string;
  to: string;
  opening: number;
  closing: number;
  lowest: number;
  portalReserve: number | null;
  ledgerMatchesPortal: boolean | null;
  wentNegative: boolean;
  episode: NegativeEpisode | null;
  moreInvoices: number;
  causes: ReserveCause[];
  movements: number;
  breakdown: ReserveBreakdown;
  ledger: { date: string; activity: string; invNo: string; broker: string; amount: number; balance: number }[];
}

export interface OpenInvoice {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  balance: number;
  date: string;
}

export interface ReviewedInvoice {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  balance: number;
  date: string;
  days: number;
  category: string;
  label: string;
  problem: boolean;
  amount: number | null;
  /** The date the broker said it will pay (YYYY-MM-DD), when the notes give one. */
  payDate: string | null;
  summary: string;
  next: string;
  /** For a paperwork problem: what is missing, with the reference numbers from the notes. Absent on older results. */
  missing?: string;
}

export interface AgingReview {
  asOf: string;
  invoices: ReviewedInvoice[];
  notReviewed: number;
  aiUnavailable: boolean;
  usage: { model: string; input: number; output: number } | null;
}

/** The invoices over 45 days with their notes read by the model: claims, deductions and the amounts. Takes a few seconds. */
export async function reviewOldInvoices(accountId: number): Promise<AgingReview> {
  const raw = await call<{ ok: true; review: AgingReview }>({ action: 'aging_review', accountId });
  return raw.review;
}

/** Invoices still open in the portal, read live. */
export async function loadOpenInvoices(accountId: number, fresh = false): Promise<OpenInvoice[]> {
  const raw = await call<{ ok: true; invoices: OpenInvoice[]; readAt?: string }>({ action: 'open_invoices', accountId, fresh });
  if (raw.readAt) openInvoicesReadAt.set(accountId, raw.readAt);
  return raw.invoices;
}

/** When each client's open invoices were last read from the portal. */
export const openInvoicesReadAt = new Map<number, string>();

/** Reads the portal live: one client's reserve lines after `since` (YYYY-MM-DD). */
export async function loadReserveLedger(accountId: number, since: string): Promise<ReserveLedger> {
  const raw = await call<{ ok: true; ledger: ReserveLedger }>({ action: 'reserve_ledger', accountId, since });
  return raw.ledger;
}

/** Reads the portal live: the last 90 days of one client's reserve, what took it negative, and what the notes say. */
export async function generateReserveReport(accountId: number): Promise<ReserveReport> {
  const raw = await call<{ ok: true; report: ReserveReport }>({ action: 'reserve_report', accountId });
  return raw.report;
}

export interface InvoiceDetail {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  balance: number;
  date: string;
  days: number;
  category: string;
  label: string;
  problem: boolean;
  /** Who is working on it, from the notes ('' when nobody is named). */
  workingOn: string;
  payDate: string | null;
  /** Dollars the claim, deduction or dispute is about. */
  amount: number | null;
  /** Past the promised pay date. */
  overdue: boolean;
  summary: string;
  next: string;
  missing: string;
  notes: { date: string | null; note: string; response: string; by: string }[];
  aiUnavailable: boolean;
}

/** One invoice read live: its notes, who is on it, the expected pay date and what is wrong. Takes a few seconds. */
export async function loadInvoiceDetail(accountId: number, inv: OpenInvoice): Promise<InvoiceDetail> {
  const raw = await call<{ ok: true; detail: InvoiceDetail }>({
    action: 'invoice_detail',
    accountId,
    invoiceKey: inv.invoiceKey,
    invoiceNo: inv.invoiceNo,
    broker: inv.broker,
    balance: inv.balance,
    date: inv.date,
  });
  return raw.detail;
}

/** What each client bought from each broker in the last N days and the N days before (for broker growth). */
export async function loadBrokerGrowth(days: number): Promise<GrowthInput[]> {
  const raw = await call<{ rows: Record<string, unknown>[] }>({ action: 'broker_growth', days });
  return raw.rows.map((r) => ({
    accountId: Number(r.accountId),
    client: String(r.client),
    broker: String(r.broker),
    current: Number(r.current ?? 0),
    previous: Number(r.previous ?? 0),
    currentCount: Number(r.currentCount ?? 0),
  }));
}

/** One client's purchases per week for the last 26 weeks, per broker. */
export async function loadBrokerGrowthSeries(accountId: number): Promise<{ weeks: string[]; totals: number[]; brokers: { broker: string; amounts: number[] }[] }> {
  const raw = await call<{ weeks: string[]; totals: unknown[]; brokers: { broker: string; amounts: unknown[] }[] }>({ action: 'broker_growth_series', accountId });
  return { weeks: raw.weeks, totals: raw.totals.map(Number), brokers: raw.brokers.map((b) => ({ broker: b.broker, amounts: b.amounts.map(Number) })) };
}

/** Every broker's invoices per month across all clients, from the saved Broker Credit history. */
export async function loadBrokerCredit(): Promise<{ today: string; rows: BrokerMonthRow[] }> {
  const raw = await call<{ today: string; rows: Record<string, unknown>[] }>({ action: 'broker_credit' });
  const n = (v: unknown) => Number(v ?? 0);
  return {
    today: raw.today,
    rows: raw.rows.map((r) => ({
      broker_key: String(r.broker_key),
      broker_name: String(r.broker_name),
      month: String(r.month),
      billed_count: n(r.billed_count),
      billed_amount: n(r.billed_amount),
      paid_count: n(r.paid_count),
      paid_amount: n(r.paid_amount),
      days_sum: n(r.days_sum),
      days_count: n(r.days_count),
      late_count: n(r.late_count),
      open_count: n(r.open_count),
      open_amount: n(r.open_amount),
      open45_count: n(r.open45_count),
      open45_amount: n(r.open45_amount),
      clients: n(r.clients),
    })),
  };
}

/** Reads one client's last 12 months of invoices and broker payment dates into the Broker Credit history. Takes a while. */
export const collectBrokerHistory = (accountId: number) => call<{ ok: true; invoices: number; withPaidDate: number }>({ action: 'broker_collect', accountId });
