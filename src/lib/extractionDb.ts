/** The extraction counts, kept in Supabase (see migration 20261202140000_rate_con_extractions.sql). */
import { getSupabase } from '@/lib/supabase';
import { summariseExtraction, type ExtractionCounts, type ExtractionRow, type ExtractionSummary } from '@/lib/extractionRate';

export const EXTRACTION_SQL_FILE = '20261202140000_rate_con_extractions.sql';
const CHUNK = 500;
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table and view are missing until their SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /rate_con_extraction.*(not exist|schema cache)|schema cache.*rate_con_extraction/i.test(error.message)) {
    return new Error(`The extraction rate is not set up yet: run the SQL file ${EXTRACTION_SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

/** Save what was extracted from these invoices. An invoice read again replaces its row. */
export async function recordExtractions(rows: ExtractionRow[]): Promise<void> {
  const unique = new Map(
    rows.map((r) => [
      `${r.accountId}:${r.invoiceKey}`,
      {
        account_id: r.accountId,
        invoice_key: r.invoiceKey,
        broker_key: r.brokerKey,
        broker_name: r.brokerName.slice(0, 200),
        text_found: r.textFound,
        got_amount: r.amount,
        got_load: r.load,
        got_pickup: r.pickup,
        got_delivery: r.delivery,
        got_broker: r.broker,
      },
    ])
  );
  const all = [...unique.values()];
  for (let i = 0; i < all.length; i += CHUNK) {
    const { error } = await client().from('rate_con_extractions').upsert(all.slice(i, i + CHUNK), { onConflict: 'account_id,invoice_key' });
    if (error) throw explain(error);
  }
}

interface SummaryRow {
  broker_key: string;
  invoices: number;
  text_found: number;
  got_amount: number;
  got_load: number;
  got_pickup: number;
  got_delivery: number;
  got_broker: number;
  complete: number;
}

export async function loadExtractionSummary(): Promise<ExtractionSummary> {
  const perBroker: Record<string, ExtractionCounts> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from('rate_con_extraction_summary')
      .select('broker_key, invoices, text_found, got_amount, got_load, got_pickup, got_delivery, got_broker, complete')
      .order('broker_key')
      .range(from, from + PAGE - 1);
    if (error) throw explain(error);
    for (const r of (data ?? []) as SummaryRow[]) {
      perBroker[r.broker_key] = {
        invoices: Number(r.invoices),
        textFound: Number(r.text_found),
        amount: Number(r.got_amount),
        load: Number(r.got_load),
        pickup: Number(r.got_pickup),
        delivery: Number(r.got_delivery),
        broker: Number(r.got_broker),
        complete: Number(r.complete),
      };
    }
    if ((data?.length ?? 0) < PAGE) return summariseExtraction(perBroker);
  }
}
