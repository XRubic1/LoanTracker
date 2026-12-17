/**
 * What FactorSoft holds for each broker the app has looked up: identity, all emails, credit limit, credit rating,
 * warning and the office's notes. Read from `broker_factorsoft`, which the broker lookups fill (see
 * migration 20261215120000_broker_factorsoft.sql). The Brokers page shows it next to the rest.
 */
import { getSupabase } from '@/lib/supabase';
import { brokerKey } from '@/lib/brokerSplit';

const SQL_FILE = '20261215120000_broker_factorsoft.sql';
const PAGE = 1000;

export interface FactorsoftCredit {
  rating: string;
  score: number | null;
  paydex: number | null;
  dbRate: string;
  daysToPay: (number | null)[];
  invoices: (number | null)[];
  noBuy: string;
  note: string;
  rateDate: string;
  expires: string;
}

export interface FactorsoftBroker {
  /** The Brokers page's key for the broker, made from its name. */
  key: string;
  debtorKey: number;
  name: string;
  mc: string;
  dot: string;
  address: string;
  city: string;
  state: string;
  phones: string[];
  emails: string[];
  creditLimit: number;
  warning: string;
  notes: string;
  /** When the full record was read; null when only the search row was. */
  fetchedAt: string | null;
  credit: FactorsoftCredit | null;
  creditFetchedAt: string | null;
}

export interface FactorsoftRow {
  debtor_key: number | string;
  broker_name: string | null;
  mc: string | null;
  dot: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  phones: string[] | null;
  emails: string[] | null;
  credit_limit: number | string | null;
  warning: string | null;
  notes: string | null;
  fetched_at: string | null;
  credit: Partial<FactorsoftCredit> | null;
  credit_fetched_at: string | null;
}

const list = (values: unknown): (number | null)[] => (Array.isArray(values) ? values.map((v) => (v === null || v === undefined ? null : Number(v))) : []);

/** A stored row as the page uses it. A row with no name cannot be placed under a broker and is left out. */
export function fromRow(row: FactorsoftRow): FactorsoftBroker | null {
  const name = (row.broker_name ?? '').trim();
  if (!name) return null;
  const c = row.credit;
  return {
    key: brokerKey(name),
    debtorKey: Number(row.debtor_key),
    name,
    mc: row.mc ?? '',
    dot: row.dot ?? '',
    address: row.address ?? '',
    city: row.city ?? '',
    state: row.state ?? '',
    phones: row.phones ?? [],
    emails: row.emails ?? [],
    creditLimit: Number(row.credit_limit ?? 0) || 0,
    warning: row.warning ?? '',
    notes: row.notes ?? '',
    fetchedAt: row.fetched_at,
    credit: c
      ? {
          rating: c.rating ?? '',
          score: c.score ?? null,
          paydex: c.paydex ?? null,
          dbRate: c.dbRate ?? '',
          daysToPay: list(c.daysToPay),
          invoices: list(c.invoices),
          noBuy: c.noBuy ?? '',
          note: c.note ?? '',
          rateDate: c.rateDate ?? '',
          expires: c.expires ?? '',
        }
      : null,
    creditFetchedAt: row.credit_fetched_at,
  };
}

const notSetUp = (error: { code?: string; message: string }): Error =>
  error.code === '42P01' || error.code === 'PGRST205' || /broker_factorsoft/.test(error.message)
    ? new Error(`The FactorSoft broker records are not set up yet: run the SQL file ${SQL_FILE} in Supabase.`)
    : new Error(error.message);

/** Brokers named in one request, so the address stays short enough. */
const NAMES_AT_ONCE = 25;

/** A name as a search pattern that case and punctuation do not defeat: "Acme, Inc." finds "ACME INC". */
export const namePattern = (name: string): string => `${name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join('%')}%`;

/** The records of these brokers only: a batch needs a few dozen, not the whole table. */
export async function loadFactorsoftByNames(names: string[]): Promise<FactorsoftBroker[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const keys = new Set(names.map((n) => brokerKey(n)).filter(Boolean));
  const wanted = [...new Set(names.filter((n) => brokerKey(n)).map(namePattern))];
  const out = new Map<number, FactorsoftBroker>();
  for (let at = 0; at < wanted.length; at += NAMES_AT_ONCE) {
    const filter = wanted.slice(at, at + NAMES_AT_ONCE).map((p) => `broker_name.ilike."${p}"`).join(',');
    const { data, error } = await supabase.from('broker_factorsoft').select(COLUMNS).or(filter);
    if (error) throw notSetUp(error);
    for (const row of (data ?? []) as unknown as FactorsoftRow[]) {
      const broker = fromRow(row);
      // The pattern also finds longer names; only the brokers asked for are kept.
      if (broker && keys.has(broker.key)) out.set(broker.debtorKey, broker);
    }
  }
  return [...out.values()];
}

const COLUMNS =
  'debtor_key, broker_name, mc, dot, address, city, state, phones, emails, credit_limit, warning, notes, fetched_at, credit, credit_fetched_at';

export async function loadFactorsoftBrokers(): Promise<FactorsoftBroker[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const out: FactorsoftBroker[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('broker_factorsoft').select(COLUMNS).order('debtor_key').range(from, from + PAGE - 1);
    if (error) throw notSetUp(error);
    for (const row of (data ?? []) as unknown as FactorsoftRow[]) {
      const broker = fromRow(row);
      if (broker) out.push(broker);
    }
    if ((data?.length ?? 0) < PAGE) return out;
  }
}
