/** The daily check's results and run slots, kept in Supabase (see migration 20261205100000_batch_monitor.sql). */
import { getSupabase } from '@/lib/supabase';
import type { BatchResult, InvoiceOutcome, Level } from '@/lib/batchMonitor';
import type { BolReport } from '@/lib/bolCheck';
import type { InvoiceFacts } from '@/lib/invoiceChecklist';

export const BATCH_MONITOR_SQL_FILE = '20261205100000_batch_monitor.sql';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The tables are missing until their SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /batch_monitor.*(not exist|schema cache)|schema cache.*batch_monitor/i.test(error.message)) {
    return new Error(`The daily check is not set up yet: run the SQL file ${BATCH_MONITOR_SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

interface ResultRow {
  account_id: number;
  batch_no: number;
  day: string;
  trans_key: number | null;
  account_label: string;
  status: Level;
  invoices: number;
  compared: number;
  check_amount: number;
  problems: InvoiceOutcome[];
  bol_reports?: BolReport[];
  invoice_checks?: InvoiceFacts[];
  checked_at: string;
}

/** Everything checked for one day. */
export async function loadResults(day: string): Promise<BatchResult[]> {
  const read = (columns: string) => client().from('batch_monitor_results').select(columns).eq('day', day).order('account_label').order('batch_no').limit(1000);
  const base = 'account_id, batch_no, day, trans_key, account_label, status, invoices, compared, check_amount, problems, checked_at';
  let { data, error } = await read(`${base}, bol_reports, invoice_checks`);
  // The BOL column is added by 20261207100000_batch_monitor_bol.sql and the checklist column by 20261208100000_batch_monitor_checks.sql:
  // until they are run, results load without those details.
  if (error && /invoice_checks/i.test(error.message)) ({ data, error } = await read(`${base}, bol_reports`));
  if (error && /bol_reports/i.test(error.message)) ({ data, error } = await read(base));
  if (error) throw explain(error);
  return ((data ?? []) as unknown as ResultRow[]).map((r) => ({
    accountId: Number(r.account_id),
    accountLabel: r.account_label,
    batchNo: Number(r.batch_no),
    transKey: Number(r.trans_key ?? 0),
    day: r.day,
    status: r.status,
    invoices: Number(r.invoices),
    compared: Number(r.compared),
    checkAmount: Number(r.check_amount),
    problems: Array.isArray(r.problems) ? r.problems : [],
    bolReports: Array.isArray(r.bol_reports) ? r.bol_reports : [],
    checks: Array.isArray(r.invoice_checks) ? r.invoice_checks : [],
    checkedAt: r.checked_at,
  }));
}

/** Save a batch's result. Checking it again replaces it. */
export async function saveResult(result: BatchResult): Promise<void> {
  const row = {
    account_id: result.accountId,
    batch_no: result.batchNo,
    day: result.day,
    trans_key: result.transKey,
    account_label: result.accountLabel,
    status: result.status,
    invoices: result.invoices,
    compared: result.compared,
    check_amount: result.checkAmount,
    problems: result.problems,
  };
  const save = (values: object) => client().from('batch_monitor_results').upsert(values, { onConflict: 'account_id,batch_no' });
  let { error } = await save({ ...row, bol_reports: result.bolReports ?? [], invoice_checks: result.checks ?? [] });
  // Without the newer columns (their SQL not run yet) the result is still saved, only without those details.
  if (error && /invoice_checks/i.test(error.message)) ({ error } = await save({ ...row, bol_reports: result.bolReports ?? [] }));
  if (error && /bol_reports/i.test(error.message)) ({ error } = await save(row));
  if (error) throw explain(error);
}

/** Take a 30-minute slot. True for the first computer to ask; false when another has it. */
export async function claimSlot(slot: string, day: string): Promise<boolean> {
  const { error } = await client().from('batch_monitor_runs').insert({ slot, day });
  if (!error) return true;
  // The slot is already taken: another computer is running this check.
  if (error.code === '23505') return false;
  throw explain(error);
}

export const BATCH_MONITOR_CLEAR_SQL_FILE = '20261205110000_batch_monitor_clear.sql';

/** Removes everything saved for one day, so its batches are checked afresh. Returns how many results went. */
export async function clearResults(day: string): Promise<number> {
  const { data, error } = await client().from('batch_monitor_results').delete().eq('day', day).select('batch_no');
  if (error) {
    if (error.code === '42501' || /permission denied/i.test(error.message)) {
      throw new Error(`Clearing is not allowed yet: run the SQL file ${BATCH_MONITOR_CLEAR_SQL_FILE} in Supabase.`);
    }
    throw explain(error);
  }
  return (data ?? []).length;
}

// ---- decisions about flagged and sampled invoices ----

import type { Verdict, VerdictRow } from '@/lib/verdicts';

export const BATCH_MONITOR_VERDICTS_SQL_FILE = '20261205120000_batch_monitor_verdicts.sql';

function explainVerdicts(error: { code?: string; message: string }): Error {
  if (error.code === '42P01' || error.code === 'PGRST205' || /batch_monitor_verdicts/.test(error.message)) {
    return new Error(`Recording decisions is not set up yet: run the SQL file ${BATCH_MONITOR_VERDICTS_SQL_FILE} in Supabase.`);
  }
  return explain(error);
}

interface VerdictDb {
  account_id: number;
  batch_no: number;
  invoice_no: string;
  day: string;
  account_label: string;
  broker: string;
  source: 'flagged' | 'sample';
  kind: string | null;
  level: 'ok' | 'warning' | 'error' | null;
  ai_checked: boolean;
  note: string | null;
  verdict: Verdict | null;
  broker_key?: string | null;
  signature?: string | null;
}

const toRow = (r: VerdictDb): VerdictRow => ({
  accountId: Number(r.account_id),
  batchNo: Number(r.batch_no),
  invoiceNo: r.invoice_no,
  day: r.day,
  accountLabel: r.account_label,
  broker: r.broker,
  source: r.source,
  kind: r.kind,
  level: r.level,
  aiChecked: r.ai_checked,
  note: r.note,
  verdict: r.verdict,
  brokerKey: r.broker_key ?? null,
  signature: r.signature ?? null,
});

/** Save a decision about a flagged invoice, or put a passed one up for a spot check (verdict null). */
export async function saveVerdict(row: Omit<VerdictRow, 'day'> & { day: string }): Promise<void> {
  const save = (withPair: boolean) => client()
    .from('batch_monitor_verdicts')
    .upsert(
      {
    account_id: row.accountId,
    batch_no: row.batchNo,
        invoice_no: row.invoiceNo,
    day: row.day,
    account_label: row.accountLabel.slice(0, 200),
        broker: row.broker.slice(0, 300),
        source: row.source,
        kind: row.kind,
        level: row.level,
        ai_checked: row.aiChecked,
        note: row.note?.slice(0, 600) ?? null,
        verdict: row.verdict,
        // Present once the pairs SQL file has been run; sent only then so decisions are saved before it.
        ...(withPair && row.signature ? { broker_key: row.brokerKey ?? null, signature: row.signature } : {}),
      },
      { onConflict: 'account_id,batch_no,invoice_no' }
    );
  let { error } = await save(true);
  if (error && /broker_key|signature/.test(error.message)) ({ error } = await save(false));
  if (error) throw explainVerdicts(error);
}

/** Every decision and waiting spot check from this day on. */
export async function loadVerdicts(since: string): Promise<VerdictRow[]> {
  const read = (columns: string) =>
    client().from('batch_monitor_verdicts').select(columns).gte('day', since).order('day', { ascending: false }).limit(5000);
  const base = 'account_id, batch_no, invoice_no, day, account_label, broker, source, kind, level, ai_checked, note, verdict';
  let { data, error } = await read(`${base}, broker_key, signature`);
  // Before the pairs SQL file has been run those two columns do not exist.
  if (error && /broker_key|signature/.test(error.message)) ({ data, error } = await read(base));
  if (error) throw explainVerdicts(error);
  return ((data ?? []) as unknown as VerdictDb[]).map(toRow);
}

/** Every decision that has a pair on it, to count what people taught. Empty before the SQL file has been run. */
export async function loadPairRows(): Promise<{ brokerKey: string | null; signature: string | null; verdict: Verdict | null }[]> {
  const { data, error } = await client().from('batch_monitor_verdicts').select('broker_key, signature, verdict').not('signature', 'is', null).not('verdict', 'is', null).limit(10000);
  if (error) return [];
  return ((data ?? []) as { broker_key: string | null; signature: string | null; verdict: Verdict | null }[]).map((r) => ({ brokerKey: r.broker_key, signature: r.signature, verdict: r.verdict }));
}

export interface WrongRecord {
  /** Invoices billed to this broker that a person confirmed were the wrong broker, at this client and at others. */
  wrongHere: number;
  wrongElsewhere: number;
  /** How many other clients that happened at. */
  clientsElsewhere: number;
  /** The check flagged them and a person said they were fine. */
  falseAlarms: number;
}

/** What people decided about this broker so far. Empty before the decisions table exists. */
export async function wrongRecord(brokerKey: string, accountId: number, keyOf: (name: string) => string): Promise<WrongRecord> {
  const out: WrongRecord = { wrongHere: 0, wrongElsewhere: 0, clientsElsewhere: 0, falseAlarms: 0 };
  const { data, error } = await client().from('batch_monitor_verdicts').select('account_id, broker, verdict').not('verdict', 'is', null).limit(5000);
  if (error) return out;
  const others = new Set<number>();
  for (const r of (data ?? []) as { account_id: number; broker: string; verdict: Verdict }[]) {
    if (keyOf(r.broker) !== brokerKey) continue;
    if (r.verdict === 'ok') out.falseAlarms += 1;
    else if (Number(r.account_id) === accountId) out.wrongHere += 1;
    else {
      out.wrongElsewhere += 1;
      others.add(Number(r.account_id));
    }
  }
  out.clientsElsewhere = others.size;
  return out;
}

/** Put a passed invoice up for a spot check. One already decided is left as it is. */
export async function proposeSample(row: Omit<VerdictRow, 'verdict' | 'source'>): Promise<void> {
  const { error } = await client()
    .from('batch_monitor_verdicts')
    .upsert(
      {
    account_id: row.accountId,
    batch_no: row.batchNo,
        invoice_no: row.invoiceNo,
    day: row.day,
    account_label: row.accountLabel.slice(0, 200),
        broker: row.broker.slice(0, 300),
        source: 'sample',
        kind: row.kind,
        level: row.level,
        ai_checked: row.aiChecked,
        note: row.note?.slice(0, 600) ?? null,
      },
      { onConflict: 'account_id,batch_no,invoice_no', ignoreDuplicates: true }
    );
  if (error) throw explainVerdicts(error);
}
