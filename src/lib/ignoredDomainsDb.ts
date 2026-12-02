/** Domains ignored for every broker, kept in Supabase (see migration 20261202130000_ignored_domains.sql). */
import { getSupabase } from '@/lib/supabase';

export const IGNORED_DOMAINS_SQL_FILE = '20261202130000_ignored_domains.sql';

export interface IgnoredDomain {
  domain: string;
  note: string | null;
  addedBy: string | null;
  addedAt: string;
}

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /ignored_domains.*(not exist|schema cache)|schema cache.*ignored_domains/i.test(error.message)) {
    return new Error(`Ignoring a domain everywhere is not set up yet: run the SQL file ${IGNORED_DOMAINS_SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

export async function loadIgnoredDomains(): Promise<IgnoredDomain[]> {
  const { data, error } = await client().from('ignored_domains').select('domain, note, added_by, added_at').order('domain');
  if (error) throw explain(error);
  return ((data ?? []) as { domain: string; note: string | null; added_by: string | null; added_at: string }[]).map((r) => ({
    domain: r.domain,
    note: r.note,
    addedBy: r.added_by,
    addedAt: r.added_at,
  }));
}

/** Add a domain to the list; one already there is left as it is. */
export async function ignoreEverywhere(domain: string, note?: string): Promise<void> {
  const { error } = await client()
    .from('ignored_domains')
    .upsert({ domain, note: note?.trim().slice(0, 200) || null }, { onConflict: 'domain', ignoreDuplicates: true });
  if (error) throw explain(error);
}

export async function stopIgnoring(domain: string): Promise<void> {
  const { error } = await client().from('ignored_domains').delete().eq('domain', domain);
  if (error) throw explain(error);
}
