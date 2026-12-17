import { chosenModel } from '@/lib/aiModel';
/**
 * The AI's second look at a domain mismatch in the daily check. Text recognition garbles scanned rate cons
 * ("afclagistics.cam" for "afclogistics.com"), which looks like a wrong broker. The AI is asked which email on the
 * rate con is the broker's and what it was meant to say. Its answer is kept only when the words it quotes are on the
 * pages and the domain differs from the system's by letters text recognition really mixes up.
 */
import { getSupabase } from '@/lib/supabase';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import type { AiUsage } from '@/lib/rateConAi';

/** Letters text recognition takes for each other. */
const LOOK_ALIKE = ['oac0eq', 'ilj1t', 'uv', 'bh6', 's5', 'g9q', 'z2', 'ft', 'mn', 'rn', 'rm'];

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const same = (a: string, b: string) => a === b || LOOK_ALIKE.some((group) => group.length > 1 && group.includes(a) && group.includes(b) && a.length === 1 && b.length === 1);

/** Whether two domains could be the same text read two ways: equal length once "rn" is "m", every difference a confusable pair. */
export function misreadOf(seen: string, meant: string): boolean {
  const a = seen.toLowerCase().replace(/rn/g, 'm');
  const b = meant.toLowerCase().replace(/rn/g, 'm');
  if (a.length !== b.length || a === b) return a === b;
  let differing = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === b[i]) continue;
    differing += 1;
    if (!same(a[i], b[i])) return false;
  }
  return differing <= 4;
}

export interface DomainVerdict {
  /** The system domain the rate con's email was meant to show. */
  domain: string;
  /** What the rate con says, as read. */
  seen: string;
}

const DOMAIN = /([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/i;

/** Keeps the AI's answer when it quotes the pages and the quoted domain is a plain misreading of a system domain. */
export function checkDomainAnswer(fields: Record<string, unknown>, pageText: string, systemDomains: string[]): DomainVerdict | null {
  const text = squash(pageText);
  const list = Array.isArray(fields.emails) ? (fields.emails as { quote?: unknown; intended?: unknown }[]) : [];
  for (const item of list) {
    if (!item || typeof item.quote !== 'string' || typeof item.intended !== 'string') continue;
    const quote = squash(item.quote);
    if (quote.length < 5 || !text.includes(quote)) continue;
    const seen = DOMAIN.exec(item.quote.includes('@') ? item.quote.slice(item.quote.indexOf('@') + 1) : item.quote)?.[1]?.toLowerCase();
    const intended = item.intended.trim().toLowerCase();
    if (!seen || !systemDomains.map((d) => d.toLowerCase()).includes(intended)) continue;
    if (misreadOf(seen, intended)) return { domain: intended, seen };
  }
  return null;
}

/** The outcome after the AI's look: a probable misreading is a warning to glance at, not an error. */
export function withDomainVerdict(outcome: InvoiceOutcome, verdict: DomainVerdict | null): InvoiceOutcome {
  if (!verdict) return { ...outcome, aiChecked: true };
  return {
    ...outcome,
    level: 'warning',
    kind: 'misread',
    label: 'Scan misread?',
    message: `The rate con reads ${verdict.seen}, which looks like ${verdict.domain} misread by text recognition. Open the picture to be sure.`,
    aiChecked: true,
  };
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

/** Asks the AI which emails on the rate con belong to the broker. */
export async function askDomains(pages: string[], broker: string, systemDomains: string[]): Promise<{ fields: Record<string, unknown>; usage: AiUsage | null }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'domain', pages, want: ['broker'], billed: { broker, domains: systemDomains }, ...chosenModel('read') } });
  const payload = data as { fields?: Record<string, unknown>; usage?: AiUsage; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'The AI check could not be reached.');
  return { fields: payload?.fields ?? {}, usage: payload?.usage ?? null };
}
