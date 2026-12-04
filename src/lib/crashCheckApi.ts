import { getSupabase } from '@/lib/supabase';
import { CRASH_BATCH_SIZE, cleanDot, inBatches, type CrashSummary } from '@/lib/crashSummary';

export interface CrashCheck {
  summary: CrashSummary;
  /** ISO time of the check. */
  checkedAt: string;
}

const CACHE_KEY = 'crash-check-v1';

/** What this browser last saw for each USDOT number, so a reload does not spend the API allowance again. */
export function loadCachedChecks(): Record<string, CrashCheck> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Record<string, CrashCheck>;
  } catch {
    return {};
  }
}

function saveCachedChecks(checks: Record<string, CrashCheck>) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(checks));
  } catch {
    // Storage full or blocked: the checks still show for this visit.
  }
}

interface Answer {
  ok?: boolean;
  error?: string;
  checkedAt: string;
  mode: 'batch' | 'single';
  apiCalls: number;
  results: Record<string, CrashSummary>;
}

async function errorMessage(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response })?.context;
  if (!ctx || typeof ctx.clone !== 'function') return null;
  try {
    const body = (await ctx.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

export interface CheckProgress {
  done: number;
  total: number;
}

/**
 * Check accidents for many clients. USDOT numbers go to the function in groups of 100, one request per group:
 * 250 clients cost 3 requests, not 250.
 */
export async function checkAccidents(
  rawDots: string[],
  onProgress?: (p: CheckProgress) => void
): Promise<{ checks: Record<string, CrashCheck>; requests: number; mode: 'batch' | 'single' | null; problems: string[] }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const dots = [...new Set(rawDots.map(cleanDot).filter(Boolean))];
  const checks = loadCachedChecks();
  const problems: string[] = [];
  let requests = 0;
  let mode: 'batch' | 'single' | null = null;
  let done = 0;
  for (const group of inBatches(dots, CRASH_BATCH_SIZE)) {
    onProgress?.({ done, total: dots.length });
    const { data, error } = await supabase.functions.invoke('brokersnapshot-crashes', { body: { dots: group } });
    const answer = data as Answer | null;
    if (answer?.error || error || !answer?.results) {
      problems.push(answer?.error ?? (await errorMessage(error)) ?? 'The accident check is not reachable. Deploy brokersnapshot-crashes.');
      done += group.length;
      continue;
    }
    requests += 1;
    if (answer.mode === 'single') mode = 'single';
    else mode ??= 'batch';
    for (const [dot, summary] of Object.entries(answer.results)) checks[dot] = { summary, checkedAt: answer.checkedAt };
    done += group.length;
  }
  onProgress?.({ done, total: dots.length });
  saveCachedChecks(checks);
  return { checks, requests, mode, problems };
}
