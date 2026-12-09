import { getSupabase } from '@/lib/supabase';
import type { McCreditRecord, McCreditSource, McCreditSourceResult } from '@/lib/mcCreditTypes';

export interface McLookup {
  mc: string;
  queriedAt: string;
  sources: McCreditSourceResult[];
  /** Every record from the sources that answered. */
  records: McCreditRecord[];
}

const names: Record<McCreditSource, string> = { compass: 'Compass', trufunding: 'TruFunding', factorsnetwork: 'Factors Network' };
export const sourceName = (s: McCreditSource) => names[s];

export const MC_SOURCES: McCreditSource[] = ['compass', 'trufunding', 'factorsnetwork'];

/** One source answers for one MC number. */
async function lookupSource(mc: string, source: McCreditSource): Promise<McCreditSourceResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('mc-lookup', { body: { mc, source } });
  const payload = data as ({ error?: string; sources?: McCreditSourceResult[] }) | null;
  if (payload?.error) throw new Error(payload.error);
  const own = payload?.sources?.find((x) => x.source === source);
  if (error || !own) throw new Error('The MC lookup is not reachable. Deploy the mc-lookup function.');
  return own;
}

/**
 * One MC number checked at every source at the same time. `onSource` is called as each source answers, so what is
 * already read can be shown while the slow one (Factors Network) is still being read. Resolves when all are done.
 */
export async function lookupMc(mc: string, onSource: (result: McCreditSourceResult) => void): Promise<void> {
  const clean = mc.replace(/^MC\s*/i, '').replace(/\D/g, '');
  await Promise.all(
    MC_SOURCES.map(async (source) => {
      try {
        onSource(await lookupSource(clean, source));
      } catch (err) {
        onSource({ source, ok: false, error: err instanceof Error ? err.message : 'The lookup failed.', results: [] });
      }
    })
  );
}
