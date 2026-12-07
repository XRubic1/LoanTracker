import { getSupabase } from '@/lib/supabase';
import { totalUsage, type UsageRow, type UsageTotal } from '@/lib/aiCost';
import type { DailyNote, Flag, FindingKind, Severity } from '@/lib/clientDaily';

/** A client's figures for one day (a row of client_summary_days). */
export interface DayRow {
  account_id: number;
  day: string;
  account_label: string;
  status: 'ok' | 'error';
  error: string | null;
  open_invoices: number;
  open_amount: number;
  n_0_30: number;
  amt_0_30: number;
  n_31_60: number;
  amt_31_60: number;
  n_61_79: number;
  amt_61_79: number;
  n_80_plus: number;
  amt_80_plus: number;
  findings_open: number;
  findings_high: number;
  claims_amount: number;
  risk_amount: number;
  exposure: number;
  reserve: number | null;
  projected_reserve: number | null;
  negative_risk: boolean | null;
  notes_read: number;
  ai_read: number;
  ai_model: string | null;
  ai_input: number;
  ai_output: number;
  ai_summary: DailyNote | null;
  ai_calls: number;
  ai_cost: number | null;
  ran_at: string;
}

export interface FindingRow {
  account_id: number;
  invoice_key: number;
  invoice_no: string;
  broker: string;
  kind: FindingKind;
  severity: Severity;
  est_amount: number | null;
  amount_basis: 'notes' | 'balance' | null;
  balance: number;
  days: number;
  text: string;
  quote: string;
  first_seen: string;
  last_seen: string;
}

export interface BrokerFactRow {
  account_id: number;
  broker_key: string;
  broker: string;
  open_invoices: number;
  open_amount: number;
  oldest_days: number;
  claims_total: number;
  claims_open: number;
  claims_open_amount: number;
  first_flagged: string | null;
  last_flagged: string | null;
  flags: Flag[];
}

export interface ClientFactRow {
  account_id: number;
  account_label: string;
  last_day: string | null;
  last_status: 'ok' | 'error' | null;
  last_error: string | null;
  flags: Flag[];
}

export interface DailySummaryData {
  clients: ClientFactRow[];
  /** Each client's newest day, and the one before it (to show what moved). */
  latest: DayRow[];
  previous: DayRow[];
  /** Every ok day loaded (about the last 10), newest first: for the trend. */
  history: DayRow[];
  /** AI used this month (every run) and today. */
  aiMonth: UsageTotal;
  aiToday: UsageTotal;
  findings: FindingRow[];
  brokers: BrokerFactRow[];
}

const num = (v: unknown) => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown) => (v == null ? null : Number(v));

const DAY_COLUMNS =
  'account_id, day, account_label, status, error, open_invoices, open_amount, n_0_30, amt_0_30, n_31_60, amt_31_60, n_61_79, amt_61_79, n_80_plus, amt_80_plus, findings_open, findings_high, claims_amount, risk_amount, exposure, reserve, projected_reserve, negative_risk, notes_read, ai_read, ai_model, ai_input, ai_output, ai_summary, ai_calls, ai_cost, ran_at';

function cleanDay(r: Record<string, unknown>): DayRow {
  const out = { ...r } as Record<string, unknown>;
  for (const key of Object.keys(out)) {
    if (/^(n_|amt_)|_amount$|^(open_invoices|findings_)|exposure|^(notes_read|ai_read|ai_input|ai_output|ai_calls)$/.test(key)) out[key] = num(out[key]);
  }
  out.ai_cost = numOrNull(r.ai_cost);
  out.reserve = numOrNull(r.reserve);
  out.projected_reserve = numOrNull(r.projected_reserve);
  return out as unknown as DayRow;
}

/** Every row of a query, a page at a time: the database answers at most 1000 rows at once. */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) {
      throw new Error(/relation .* does not exist|schema cache/i.test(error.message) ? 'The daily summary tables are not set up yet (run the migration).' : error.message);
    }
    rows.push(...((data ?? []) as T[]));
    if (((data ?? []) as unknown[]).length < 1000) return rows;
  }
}

/**
 * Everything the Daily summary page shows, read straight from the tables (row-level security keeps each team to its
 * own clients). One load when the page opens and one after a run: nothing polls.
 */
export async function loadDailySummary(): Promise<DailySummaryData> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const since = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const monthStart = `${new Date().toISOString().slice(0, 8)}01`;
  const [clients, days, findings, brokers, runs] = await Promise.all([
    all<Record<string, unknown>>((from, to) =>
      supabase.from('client_summary_clients').select('account_id, account_label, last_day, last_status, last_error, flags').order('account_id').range(from, to)
    ),
    all<Record<string, unknown>>((from, to) =>
      supabase.from('client_summary_days').select(DAY_COLUMNS).gte('day', since).order('day', { ascending: false }).order('account_id').range(from, to)
    ),
    all<Record<string, unknown>>((from, to) =>
      supabase
        .from('client_summary_findings')
        .select('account_id, invoice_key, invoice_no, broker, kind, severity, est_amount, amount_basis, balance, days, text, quote, first_seen, last_seen')
        .eq('status', 'open')
        .order('id')
        .range(from, to)
    ),
    all<Record<string, unknown>>((from, to) =>
      supabase
        .from('client_summary_brokers')
        .select('account_id, broker_key, broker, open_invoices, open_amount, oldest_days, claims_total, claims_open, claims_open_amount, first_flagged, last_flagged, flags')
        .order('account_id')
        .order('broker_key')
        .range(from, to)
    ),
    all<Record<string, unknown>>((from, to) =>
      supabase.from('client_summary_runs').select('day, model, calls, input_tokens, output_tokens, cost').gte('day', monthStart).order('id').range(from, to)
    ),
  ]);
  const usageRows = runs.map((r) => ({ day: String(r.day), row: { model: (r.model as string | null) ?? null, calls: num(r.calls), input: num(r.input_tokens), output: num(r.output_tokens), cost: numOrNull(r.cost) } as UsageRow }));
  const newestDay = usageRows.reduce((m, r) => (r.day > m ? r.day : m), '');
  // Newest ok day of each client, and the ok day before it.
  const latest = new Map<number, DayRow>();
  const previous = new Map<number, DayRow>();
  const history: DayRow[] = [];
  for (const raw of days) {
    const row = cleanDay(raw);
    if (row.status !== 'ok') continue;
    history.push(row);
    if (!latest.has(row.account_id)) latest.set(row.account_id, row);
    else if (!previous.has(row.account_id) && row.day < (latest.get(row.account_id) as DayRow).day) previous.set(row.account_id, row);
  }
  return {
    clients: clients as unknown as ClientFactRow[],
    latest: [...latest.values()],
    previous: [...previous.values()],
    history,
    aiMonth: totalUsage(usageRows.map((r) => r.row)),
    aiToday: totalUsage(usageRows.filter((r) => r.day === newestDay).map((r) => r.row)),
    findings: findings.map((f) => ({
      ...(f as unknown as FindingRow),
      est_amount: numOrNull(f.est_amount),
      balance: num(f.balance),
      days: num(f.days),
    })),
    brokers: brokers.map((b) => ({
      ...(b as unknown as BrokerFactRow),
      open_invoices: num(b.open_invoices),
      open_amount: num(b.open_amount),
      oldest_days: num(b.oldest_days),
      claims_total: num(b.claims_total),
      claims_open: num(b.claims_open),
      claims_open_amount: num(b.claims_open_amount),
    })),
  };
}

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

/** Runs the summary for one client now (reads the portal and the notes; takes up to a minute or two). */
export async function runDailySummary(accountId: number, skipDone = false): Promise<{ open: number; findings: number; skipped: boolean }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('client-daily', { body: { action: 'run', accountId, ...(skipDone ? { skipDone: true } : {}) } });
  const payload = data as { error?: string; open?: number; findings?: number; skipped?: boolean } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) {
    throw new Error((await errorMessage(error)) ?? 'The daily summary is not reachable. Deploy the client-daily function (npx.cmd supabase functions deploy client-daily).');
  }
  return { open: payload?.open ?? 0, findings: payload?.findings ?? 0, skipped: payload?.skipped === true };
}

/** Whether the morning run is switched on (off until a super admin turns it on). */
export async function loadDailyEnabled(): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  const { data } = await supabase.from('client_summary_settings').select('daily_enabled').eq('id', 1).maybeSingle();
  return (data as { daily_enabled?: boolean } | null)?.daily_enabled === true;
}

/** Super admin: switch the morning run on or off. */
export async function setDailyEnabled(enabled: boolean): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('client-daily', { body: { action: 'setDaily', enabled } });
  const payload = data as { error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'Could not change the switch. Deploy the client-daily function.');
}

export interface PortalNote {
  date: string | null;
  note: string;
  response: string;
}

/** The notes written on one invoice, read from the portal when you open it (not stored anywhere). */
export async function loadInvoiceNotes(accountId: number, invoiceKey: number): Promise<PortalNote[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('client-daily', { body: { action: 'notes', accountId, invoiceKey } });
  const payload = data as { error?: string; notes?: PortalNote[] } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) {
    throw new Error((await errorMessage(error)) ?? 'The notes are not reachable. Deploy the client-daily function (npx.cmd supabase functions deploy client-daily).');
  }
  return payload?.notes ?? [];
}
