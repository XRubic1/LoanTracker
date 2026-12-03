/** Every broker the team has come across, and tidying domains typed for them. */
import { getSupabase } from '@/lib/supabase';
import { cleanHost, registrableDomain } from '@/lib/brokerDomains';
import { brokerKey, exactKey, setSplitBrokers } from '@/lib/brokerSplit';

export interface KnownBroker {
  key: string;
  name: string;
}

const TABLE = 'broker_directory';
const SQL_FILE = '20261201190000_broker_logos_and_list.sql';
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;

/** Brokers from several places as one list, each once; the first spelling met is kept. */
export function mergeBrokers(...lists: KnownBroker[][]): KnownBroker[] {
  const found = new Map<string, KnownBroker>();
  for (const broker of lists.flat()) if (broker.key && !found.has(broker.key)) found.set(broker.key, broker);
  return [...found.values()];
}

export const brokersFromNames = (names: string[]): KnownBroker[] =>
  mergeBrokers(names.map((name) => ({ key: brokerKey(name), name: name.trim() })));

/**
 * Domains typed as a list, such as "acme.com, pay@acme-logistics.com": each tidied to its registrable domain.
 * `bad` holds the entries that are not domains.
 */
export function parseDomains(text: string): { domains: string[]; bad: string[] } {
  const domains: string[] = [];
  const bad: string[] = [];
  for (const entry of text.split(/[\s,;]+/).filter(Boolean)) {
    const host = cleanHost(entry);
    if (host) domains.push(registrableDomain(host));
    else bad.push(entry);
  }
  return { domains: [...new Set(domains)], bad };
}

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /broker_directory.*(not exist|schema cache)|schema cache.*broker_directory/i.test(error.message)) {
    return new Error(`The full broker list is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

export async function loadBrokerList(): Promise<KnownBroker[]> {
  const brokers: KnownBroker[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from(TABLE)
      .select('broker_key, broker_name')
      .order('broker_key')
      .range(from, from + PAGE - 1);
    if (error) throw explain(error);
    brokers.push(...((data ?? []) as { broker_key: string; broker_name: string }[]).map((r) => ({ key: r.broker_key, name: r.broker_name })));
    if ((data?.length ?? 0) < PAGE) return keyedApart(brokers);
  }
}

/**
 * The list with each broker under its key. Which names are two companies, such as "Trinity Logistics" and
 * "Trinity Logistics INC", is worked out from the whole list first, since the list holds one row per spelling.
 */
export function keyedApart(rows: KnownBroker[]): KnownBroker[] {
  setSplitBrokers(rows.map((r) => r.name));
  return mergeBrokers(rows.map((r) => ({ key: brokerKey(r.name), name: r.name })));
}

/** Remember the brokers billed on a batch that was read. */
export async function recordBrokers(names: string[]): Promise<void> {
  // One row per exact spelling, so two companies that differ only by INC are both on record.
  const spellings = new Map(names.filter((n) => exactKey(n)).map((n) => [exactKey(n), n.trim()]));
  const rows = [...spellings].map(([key, name]) => ({ broker_key: key, broker_name: name }));
  if (rows.length === 0) return;
  const { error } = await client().from(TABLE).upsert(rows, { onConflict: 'broker_key' });
  if (error) throw explain(error);
}
