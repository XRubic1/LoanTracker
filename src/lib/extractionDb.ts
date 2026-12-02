/** The extraction records, kept in Supabase (see migrations 20261202140000_rate_con_extractions.sql and 20261202150000_rate_con_extraction_detail.sql). */
import { getSupabase } from '@/lib/supabase';
import type { ExtractionRecord, ExtractionRow } from '@/lib/extractionRate';

export const EXTRACTION_SQL_FILE = '20261202140000_rate_con_extractions.sql';
export const EXTRACTION_DETAIL_SQL_FILE = '20261202150000_rate_con_extraction_detail.sql';
const CHUNK = 500;
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

/** The detail columns are missing until their SQL has been run. */
const noColumn = (error: { code?: string; message: string }) =>
  error.code === '42703' || error.code === 'PGRST204' || /column .*(does not exist|schema cache)|could not find the .* column/i.test(error.message);

function explain(error: { code?: string; message: string }): Error {
  // The table and view are missing until their SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /rate_con_extraction.*(not exist|schema cache)|schema cache.*rate_con_extraction/i.test(error.message)) {
    return new Error(`The extraction rate is not set up yet: run the SQL file ${EXTRACTION_SQL_FILE} in Supabase.`);
  }
  if (noColumn(error)) {
    return new Error(`The extraction rate needs more columns: run the SQL file ${EXTRACTION_DETAIL_SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

const BASE = (r: ExtractionRow) => ({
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
});

const DETAIL = (r: ExtractionRow) => ({
  ...BASE(r),
  invoice_no: (r.invoiceNo ?? '').slice(0, 100),
  client_name: (r.clientName ?? '').slice(0, 200),
  got_carrier: r.carrier,
  got_domains: r.domains,
  got_pickup_date: r.pickupDate,
  got_pickup_time: r.pickupTime,
  got_pickup_ref: r.pickupRef,
  got_delivery_date: r.deliveryDate,
  got_delivery_time: r.deliveryTime,
  got_delivery_ref: r.deliveryRef,
  has_detail: r.detailed,
});

/** Save what was extracted from these invoices. An invoice read again replaces its row. */
export async function recordExtractions(rows: ExtractionRow[]): Promise<void> {
  const unique = new Map(rows.map((r) => [`${r.accountId}:${r.invoiceKey}`, r]));
  const all = [...unique.values()];
  let detail = true;
  for (let i = 0; i < all.length; i += CHUNK) {
    const chunk = all.slice(i, i + CHUNK);
    const save = (withDetail: boolean) =>
      client()
        .from('rate_con_extractions')
        .upsert(chunk.map(withDetail ? DETAIL : BASE), { onConflict: 'account_id,invoice_key' });
    let { error } = await save(detail);
    // Before the detail SQL has been run, the counts are still saved.
    if (error && detail && noColumn(error)) {
      detail = false;
      ({ error } = await save(false));
    }
    if (error) throw explain(error);
  }
}

interface SavedRow {
  account_id: number;
  invoice_key: number;
  broker_key: string;
  broker_name: string;
  text_found: boolean;
  got_amount: boolean;
  got_load: boolean;
  got_pickup: boolean;
  got_delivery: boolean;
  got_broker: boolean;
  read_at: string;
  invoice_no?: string;
  client_name?: string;
  got_carrier?: boolean;
  got_domains?: boolean;
  got_pickup_date?: boolean;
  got_pickup_time?: boolean;
  got_pickup_ref?: boolean;
  got_delivery_date?: boolean;
  got_delivery_time?: boolean;
  got_delivery_ref?: boolean;
  has_detail?: boolean;
}

const BASE_COLUMNS = 'account_id, invoice_key, broker_key, broker_name, text_found, got_amount, got_load, got_pickup, got_delivery, got_broker, read_at';
const DETAIL_COLUMNS = `${BASE_COLUMNS}, invoice_no, client_name, got_carrier, got_domains, got_pickup_date, got_pickup_time, got_pickup_ref, got_delivery_date, got_delivery_time, got_delivery_ref, has_detail`;

/** One saved row as the page uses it. Rows saved before the detail columns existed are not `detailed`. */
export const fromSaved = (r: SavedRow): ExtractionRecord => ({
  accountId: Number(r.account_id),
  invoiceKey: Number(r.invoice_key),
  brokerKey: r.broker_key,
  brokerName: r.broker_name,
  textFound: r.text_found,
  amount: r.got_amount,
  load: r.got_load,
  pickup: r.got_pickup,
  delivery: r.got_delivery,
  broker: r.got_broker,
  carrier: Boolean(r.got_carrier),
  domains: Boolean(r.got_domains),
  pickupDate: Boolean(r.got_pickup_date),
  pickupTime: Boolean(r.got_pickup_time),
  pickupRef: Boolean(r.got_pickup_ref),
  deliveryDate: Boolean(r.got_delivery_date),
  deliveryTime: Boolean(r.got_delivery_time),
  deliveryRef: Boolean(r.got_delivery_ref),
  detailed: Boolean(r.has_detail),
  invoiceNo: r.invoice_no ?? '',
  clientName: r.client_name ?? '',
  readAt: r.read_at,
});

/** Every saved row. They are small yes/no records, so the page reads them all. */
export async function loadExtractionRows(): Promise<ExtractionRecord[]> {
  const out: ExtractionRecord[] = [];
  let columns = DETAIL_COLUMNS;
  for (let from = 0; ; from += PAGE) {
    let { data, error } = await client()
      .from('rate_con_extractions')
      .select(columns)
      .order('account_id')
      .order('invoice_key')
      .range(from, from + PAGE - 1);
    if (error && columns === DETAIL_COLUMNS && noColumn(error)) {
      // The detail SQL has not been run: the counts still show.
      columns = BASE_COLUMNS;
      ({ data, error } = await client()
        .from('rate_con_extractions')
        .select(columns)
        .order('account_id')
        .order('invoice_key')
        .range(from, from + PAGE - 1));
    }
    if (error) throw explain(error);
    out.push(...((data ?? []) as unknown as SavedRow[]).map(fromSaved));
    if ((data?.length ?? 0) < PAGE) return out;
  }
}
