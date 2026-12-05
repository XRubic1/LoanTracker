/** The daily check's results and run slots, kept in Supabase (see migration 20261205100000_batch_monitor.sql). */
import { getSupabase } from '@/lib/supabase';
import type { BatchResult, InvoiceOutcome, Level } from '@/lib/batchMonitor';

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
  checked_at: string;
}

/** Everything checked for one day. */
export async function loadResults(day: string): Promise<BatchResult[]> {
  const { data, error } = await client()
    .from('batch_monitor_results')
    .select('account_id, batch_no, day, trans_key, account_label, status, invoices, compared, check_amount, problems, checked_at')
    .eq('day', day)
    .order('account_label')
    .order('batch_no')
    .limit(1000);
  if (error) throw explain(error);
  return ((data ?? []) as ResultRow[]).map((r) => ({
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
    checkedAt: r.checked_at,
  }));
}

/** Save a batch's result. Checking it again replaces it. */
export async function saveResult(result: BatchResult): Promise<void> {
  const { error } = await client()
    .from('batch_monitor_results')
    .upsert(
      {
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
      },
      { onConflict: 'account_id,batch_no' }
    );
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
