/**
 * What the learning already holds about a broker across every client: the paid invoices read for it (with the domains
 * on their rate cons) and the load numbers seen on them. This is how the deeper check finds the clients that work with
 * a broker without logging in to each portal.
 */
import { getSupabase } from '@/lib/supabase';

const MOST_ROWS = 600;

export interface LedgerRead {
  accountId: number;
  invoiceKey: number;
  domains: string[];
}

export interface LedgerLoad {
  accountId: number;
  invoiceKey: number;
  load: string;
}

export interface BrokerLedger {
  reads: LedgerRead[];
  loads: LedgerLoad[];
}

/** Paid, readable invoices read for this broker at any client, and the load numbers learned from them. Empty when the tables are not set up. */
export async function brokerLedger(brokerKey: string): Promise<BrokerLedger> {
  const supabase = getSupabase();
  if (!supabase) return { reads: [], loads: [] };
  const [reads, loads] = await Promise.all([
    supabase.from('broker_invoice_reads').select('account_id, invoice_key, domains').eq('broker_key', brokerKey).eq('paid', true).eq('readable', true).order('invoice_key', { ascending: false }).limit(MOST_ROWS),
    supabase.from('broker_sightings').select('account_id, invoice_key, example').eq('broker_key', brokerKey).eq('kind', 'load_format').not('example', 'is', null).order('invoice_key', { ascending: false }).limit(MOST_ROWS),
  ]);
  return {
    reads: reads.error ? [] : ((reads.data ?? []) as { account_id: number; invoice_key: number; domains: string[] | null }[]).map((r) => ({ accountId: Number(r.account_id), invoiceKey: Number(r.invoice_key), domains: r.domains ?? [] })),
    loads: loads.error ? [] : ((loads.data ?? []) as { account_id: number; invoice_key: number; example: string }[]).map((r) => ({ accountId: Number(r.account_id), invoiceKey: Number(r.invoice_key), load: r.example })),
  };
}
