/**
 * How many pages each carrier's own invoice runs to. Page 1 is always the invoice; some carriers' invoices
 * carry on for a second or third page, which must not be read as the rate con.
 */
import { getSupabase } from '@/lib/supabase';
import { inReadingOrder, type PdfPage } from '@/lib/rateCon';
import { brokerKey } from '@/lib/rateConRules';

export const MOST_INVOICE_PAGES = 6;
const TABLE = 'carrier_invoice_pages';
const SQL_FILE = '20261201200000_carrier_invoice_pages.sql';

/** The key a carrier's setting is filed under: its name without punctuation or company suffixes. */
export const carrierKey = brokerKey;

/**
 * The pages with the first `count` of the packet flagged as the carrier's invoice. The same array comes back
 * when that changes nothing, and the pages themselves are never altered.
 */
export function markInvoicePages<T extends PdfPage>(pages: T[], count: number): T[] {
  if (count <= 1) return pages;
  const own = new Set<PdfPage>(
    inReadingOrder(pages)
      .slice(0, count)
      .map((p) => p.page)
  );
  return pages.map((page) => (own.has(page) ? { ...page, invoice: true } : page));
}

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /carrier_invoice_pages.*(not exist|schema cache)|schema cache.*carrier_invoice/i.test(error.message)) {
    return new Error(`Invoice length per carrier is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

/** Invoice page counts by carrier key; a carrier not listed has a one-page invoice. */
export async function loadInvoiceLengths(): Promise<Record<string, number>> {
  const { data, error } = await client().from(TABLE).select('carrier_key, pages');
  if (error) throw explain(error);
  return Object.fromEntries(((data ?? []) as { carrier_key: string; pages: number }[]).map((r) => [r.carrier_key, r.pages]));
}

export async function saveInvoiceLength(carrierName: string, pages: number): Promise<void> {
  const { error } = await client()
    .from(TABLE)
    .upsert({ carrier_key: carrierKey(carrierName), carrier_name: carrierName, pages }, { onConflict: 'carrier_key' });
  if (error) throw explain(error);
}
