/**
 * The AI's own reading of who the broker on a rate con is. It is asked without being told the billed broker or the
 * system's domains, so it cannot just agree. Its answer is kept only when the words it quotes are on the pages.
 */
import { getSupabase } from '@/lib/supabase';
import { isFreeMail, isIgnoredDomain, registrableDomain } from '@/lib/brokerDomains';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { misreadOf } from '@/lib/domainAi';
import type { AiUsage } from '@/lib/rateConAi';

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Words that say what kind of company it is, not which one. */
const GENERIC = new Set(['inc', 'llc', 'ltd', 'corp', 'co', 'dba', 'the', 'and', 'logistics', 'logistic', 'freight', 'transport', 'transportation', 'trucking', 'group', 'management', 'services', 'service', 'solutions', 'brokerage', 'carrier', 'carriers', 'company', 'international', 'global', 'express', 'lines', 'systems']);

/** The words that name a company, without the generic ones. */
export const nameWords = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !GENERIC.has(w));

export interface Identity {
  /** The broker's name as the rate con writes it, and the words it came from. */
  name: string;
  quote: string;
  /** Domains of the broker's email addresses, each seen in a quote on the pages. */
  domains: string[];
}

/** Keeps the AI's answer when its quotes are on the pages. Null when the broker could not be told. */
export function checkIdentity(fields: Record<string, unknown>, pageText: string): Identity | null {
  const text = squash(pageText);
  const broker = fields.broker as { name?: unknown; quote?: unknown } | undefined;
  if (!broker || typeof broker.name !== 'string' || typeof broker.quote !== 'string') return null;
  const quote = squash(broker.quote);
  if (quote.length < 4 || !text.includes(quote) || !quote.includes(squash(broker.name)) || squash(broker.name).length < 3) return null;
  const emails = Array.isArray(fields.emails) ? (fields.emails as { email?: unknown; quote?: unknown }[]) : [];
  const domains = new Set<string>();
  for (const e of emails) {
    if (typeof e?.email !== 'string' || typeof e.quote !== 'string' || !e.email.includes('@')) continue;
    const q = squash(e.quote);
    if (q.length < 5 || !text.includes(q) || !q.includes(squash(e.email))) continue;
    const host = e.email.slice(e.email.indexOf('@') + 1).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(host)) continue;
    // The company's own domain, not a subdomain of it, and never one ignored for every broker.
    const domain = registrableDomain(host);
    if (domain && !isFreeMail(domain) && !isIgnoredDomain(domain)) domains.add(domain);
  }
  return { name: broker.name.trim(), quote: String(broker.quote).trim(), domains: [...domains] };
}

/** Whether the rate con's broker is the billed one: a name word in common, or the billed broker's own domain. */
export function sameCompany(identity: Identity, billed: string, system: string[]): boolean {
  const mine = nameWords(billed);
  const theirs = new Set(nameWords(identity.name));
  if (mine.some((w) => theirs.has(w))) return true;
  // "ZIP LINE" and "Zipline": the same name spaced differently.
  const a = mine.join('');
  const b = [...theirs].join('');
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) return true;
  if (identity.domains.some((d) => system.some((s) => s.toLowerCase() === d))) return true;
  // Only generic words in the billed name ("Ryder Freight" has "ryder"; "Global Logistics" has none): fall back to the whole name.
  return mine.length === 0 && squash(identity.name).includes(squash(billed)) ;
}

/** The outcome after the AI's blind reading. A lookalike domain is never cleared; an unreadable answer changes nothing. */
export function applyIdentity(outcome: InvoiceOutcome, identity: Identity | null, system: string[], carrier = ''): InvoiceOutcome {
  if (!identity) return { ...outcome, aiChecked: true, message: `${outcome.message} (The AI could not tell who the broker is.)` };
  // The AI took the carrier for the broker: that says nothing about the billed broker.
  if (carrier && sameCompany(identity, carrier, [])) return { ...outcome, aiChecked: true, message: `${outcome.message} (The AI named the carrier, ${identity.name}, so it could not tell the broker.)` };
  const evidence = `“${identity.quote}”`;
  const own = sameCompany(identity, outcome.broker, system);
  if (!own) {
    return { ...outcome, level: 'error', kind: 'other_company', label: 'Other broker', aiChecked: true, found: identity.domains, message: `The rate con names ${identity.name}, not ${outcome.broker}. ${evidence}`, aiNote: evidence };
  }
  const seenSystem = identity.domains.find((d) => system.some((s) => s.toLowerCase() === d));
  const misread = identity.domains.map((d) => ({ d, s: system.find((s) => misreadOf(d, s.toLowerCase())) })).find((x) => x.s);
  if (outcome.kind === 'lookalike' || outcome.kind === 'wrong_broker') return { ...outcome, aiChecked: true, aiNote: `The AI reads the broker as ${identity.name} ${evidence}` };
  if (seenSystem) return { ...outcome, level: 'ok', kind: 'matches', label: 'Matches (AI)', message: '', found: identity.domains, aiChecked: true, aiNote: evidence };
  if (misread) {
    return { ...outcome, level: 'warning', kind: 'misread', label: 'Scan misread?', found: identity.domains, aiChecked: true, aiNote: evidence, message: `The rate con reads ${misread.d}, which looks like ${misread.s} misread by text recognition. Open the picture to be sure.` };
  }
  if (outcome.level === 'ok') return outcome;
  // The right company, a domain the system does not hold: not a wrong broker, but a person adds the domain.
  return {
    ...outcome,
    level: 'warning',
    kind: 'new_domain',
    label: identity.domains.length ? 'New domain?' : 'Name matches',
    aiChecked: true,
    found: identity.domains,
    aiNote: evidence,
    message: identity.domains.length ? `The rate con is from ${identity.name} and writes ${identity.domains.join(', ')}, which the system does not hold for ${outcome.broker}.` : `The rate con names ${identity.name}; no broker email address was found.`,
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

/** Asks the AI who the broker on these pages is. */
export async function askIdentify(pages: string[], carrier = ''): Promise<{ fields: Record<string, unknown>; usage: AiUsage | null }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'identify', pages, want: ['broker'], billed: { carrier } } });
  const payload = data as { fields?: Record<string, unknown>; usage?: AiUsage; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'The AI check could not be reached.');
  return { fields: payload?.fields ?? {}, usage: payload?.usage ?? null };
}
