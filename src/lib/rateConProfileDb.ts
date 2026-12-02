/** The learned rate confirmation profile, kept as counts in Supabase (see migration 20261202120000_rate_con_profile.sql). */
import { getSupabase } from '@/lib/supabase';
import type { PageSample } from '@/lib/learningTypes';
import { aggregate, profileFromRows, type ProfileRows, type RateConProfile } from '@/lib/rateConProfile';

export const RATE_CON_PROFILE_SQL_FILE = '20261202120000_rate_con_profile.sql';
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The tables and the function are missing until their SQL has been run.
  if (
    ['42P01', '42883', 'PGRST205', 'PGRST202'].includes(error.code ?? '') ||
    /rate_con_\w+.*(not exist|schema cache|could not find)|schema cache.*rate_con_/i.test(error.message)
  ) {
    return new Error(`The rate con profile is not set up yet: run the SQL file ${RATE_CON_PROFILE_SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

/**
 * Add one invoice's samples to what has been learned. Only counts and phrases are sent, in one call that
 * the database applies all at once. Call it once per invoice: reading an invoice twice counts it twice.
 */
export async function recordSamples(samples: PageSample[]): Promise<void> {
  if (samples.length === 0) return;
  const delta = aggregate(samples);
  if (delta.stats.length === 0) return;
  const { error } = await client().rpc('record_rate_con_samples', { delta });
  if (error) throw explain(error);
}

async function all<T>(table: string, columns: string, order: string[]): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = client().from(table).select(columns);
    for (const column of order) query = query.order(column);
    const { data, error } = await query.range(from, from + PAGE - 1);
    if (error) throw explain(error);
    rows.push(...((data ?? []) as unknown as T[]));
    if ((data?.length ?? 0) < PAGE) return rows;
  }
}

/** Everything learned so far. */
export async function loadProfile(): Promise<RateConProfile> {
  const rows: ProfileRows = {
    stats: await all('rate_con_page_stats', 'kind, broker_key, pages, with_text, invoices', ['kind', 'broker_key']),
    phrases: await all('rate_con_phrases', 'kind, broker_key, phrase, pages, invoices', ['kind', 'broker_key', 'phrase']),
    positions: await all('rate_con_positions', 'kind, position, pages', ['kind', 'position']),
    layouts: await all('rate_con_layouts', 'broker_key, layout, invoices', ['broker_key', 'layout']),
  };
  return profileFromRows(rows);
}
