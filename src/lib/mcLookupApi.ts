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
export async function lookupSource(mc: string, source: McCreditSource): Promise<McCreditSourceResult> {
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

export interface FillAnswer {
  saved: number;
  /** FactorSoft has no broker of that exact name. */
  missing: string[];
  /** FactorSoft has several brokers of that name; none was taken. */
  ambiguous: string[];
  /** The search failed; they can be tried again. */
  failed: string[];
}

/** Brokers asked about in one request; the function reads this many at most. */
export const FILL_CHUNK = 12;

/** Read a few brokers by name from FactorSoft; the function keeps what it finds. */
export async function fillFromFactorsoft(names: string[]): Promise<FillAnswer> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('mc-lookup', { body: { names: names.slice(0, FILL_CHUNK) } });
  const payload = data as (Partial<FillAnswer> & { error?: string }) | null;
  if (payload?.error) throw new Error(payload.error);
  if (error || !payload) throw new Error('The broker lookup is not reachable. Deploy the mc-lookup function.');
  return { saved: payload.saved ?? 0, missing: payload.missing ?? [], ambiguous: payload.ambiguous ?? [], failed: payload.failed ?? [] };
}

/** The names cut into the requests that are sent. */
export const fillChunks = (names: string[]): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < names.length; i += FILL_CHUNK) out.push(names.slice(i, i + FILL_CHUNK));
  return out;
};
