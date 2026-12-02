/** The ledger of invoices the auto-learning has read, kept in Supabase (see migration 20261202100000_auto_learning_ledger.sql). */
import { getSupabase } from '@/lib/supabase';
import type { InvoiceRead } from '@/lib/learningTypes';

const SQL_FILE = '20261202100000_auto_learning_ledger.sql';
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;
const CHUNK = 500;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

export function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /broker_invoice_reads.*(not exist|schema cache)|schema cache.*broker_invoice_reads/i.test(error.message)) {
    return new Error(`Auto-learning is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

interface ReadRow {
  account_id: number;
  invoice_key: number;
  invoice_no: string;
  broker_key: string;
  broker_name: string;
  paid: boolean;
  readable: boolean;
  domains: string[] | null;
}

/** Every invoice read for this client so far. */
export async function loadReads(accountId: number): Promise<InvoiceRead[]> {
  const rows: ReadRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from('broker_invoice_reads')
      .select('account_id, invoice_key, invoice_no, broker_key, broker_name, paid, readable, domains')
      .eq('account_id', accountId)
      .order('invoice_key')
      .range(from, from + PAGE - 1);
    if (error) throw explain(error);
    rows.push(...((data ?? []) as ReadRow[]));
    if ((data?.length ?? 0) < PAGE) break;
  }
  return rows.map((r) => ({
    accountId: Number(r.account_id),
    invoiceKey: Number(r.invoice_key),
    invoiceNo: r.invoice_no,
    brokerKey: r.broker_key,
    brokerName: r.broker_name,
    paid: r.paid,
    readable: r.readable,
    domains: r.domains ?? [],
  }));
}

/** Save what was read. Reading the same invoice again replaces its row. `batchNo` is the invoice's batch, when known. */
export async function saveReads(reads: (InvoiceRead & { batchNo?: number })[]): Promise<void> {
  const unique = new Map(
    reads.map((r) => [
      `${r.accountId}:${r.invoiceKey}`,
      {
        account_id: r.accountId,
        invoice_key: r.invoiceKey,
        invoice_no: r.invoiceNo.slice(0, 100),
        broker_key: r.brokerKey,
        broker_name: r.brokerName,
        paid: r.paid,
        readable: r.readable,
        domains: r.domains.slice(0, 50),
        batch_no: r.batchNo && r.batchNo > 0 ? r.batchNo : null,
      },
    ])
  );
  const rows = [...unique.values()];
  for (let at = 0; at < rows.length; at += CHUNK) {
    const { error } = await client()
      .from('broker_invoice_reads')
      .upsert(rows.slice(at, at + CHUNK), { onConflict: 'account_id,invoice_key' });
    if (error) throw explain(error);
  }
}
