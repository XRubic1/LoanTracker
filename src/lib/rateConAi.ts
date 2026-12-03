/**
 * AI fill-in for what the reader could not find on a rate con. The model's answer is only kept when the words it
 * quotes are really on the pages, so it cannot make up an address or a figure.
 */
import { getSupabase } from '@/lib/supabase';
import type { Reading } from '@/lib/batchReading';
import type { Stop } from '@/lib/rateCon';

export type AiField = 'pickup' | 'delivery' | 'carrier' | 'load' | 'amount';

/** What the AI gave for one invoice, after checking. */
export interface AiFound {
  stops: Stop[];
  carrier?: string;
  load?: string;
  amount?: number;
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The fields the reader did not find, which the AI is asked for. */
export function wantedFields(reading: Reading): AiField[] {
  const { rateCon } = reading;
  const out: AiField[] = [];
  if (!rateCon.stops.some((s) => s.type === 'pickup')) out.push('pickup');
  if (!rateCon.stops.some((s) => s.type === 'delivery')) out.push('delivery');
  if (!rateCon.carrier && !reading.carrierOk) out.push('carrier');
  if (!rateCon.load && !reading.loadOk) out.push('load');
  if (rateCon.amount == null && !reading.amountOk) out.push('amount');
  return out;
}

interface Answer {
  place?: unknown;
  value?: unknown;
  quote?: unknown;
}

const PLACE = /^([A-Za-z][A-Za-z.'\- ]{1,30}),\s*([A-Z]{2})$/;

/** Keeps the answers whose quote is on the pages and really holds what is claimed. */
export function checkAnswer(fields: Record<string, unknown>, pageText: string, want: AiField[]): AiFound {
  const text = squash(pageText);
  const quoted = (a: Answer | undefined) => (a && typeof a.quote === 'string' && squash(a.quote).length >= 3 && text.includes(squash(a.quote)) ? String(a.quote) : null);
  const found: AiFound = { stops: [] };
  for (const type of ['pickup', 'delivery'] as const) {
    if (!want.includes(type)) continue;
    const list = Array.isArray(fields[type]) ? (fields[type] as Answer[]) : [];
    for (const answer of list) {
      const quote = quoted(answer);
      const match = typeof answer.place === 'string' ? PLACE.exec(answer.place.trim()) : null;
      // The city must be in the quote too, so a place cannot be invented.
      if (!quote || !match || !squash(quote).includes(squash(match[1]))) continue;
      const place = `${match[1].trim()}, ${match[2]}`;
      if (!found.stops.some((s) => s.type === type && s.place.toLowerCase() === place.toLowerCase())) {
        found.stops.push({ type, place, zip: /\b(\d{5})\b/.exec(quote)?.[1] ?? '' });
      }
    }
  }
  const one = (key: string) => {
    const a = fields[key] as Answer | undefined;
    return a && typeof a === 'object' && !Array.isArray(a) && quoted(a) && a.value != null ? { value: String(a.value).trim(), quote: String(a.quote) } : null;
  };
  const carrier = want.includes('carrier') ? one('carrier') : null;
  if (carrier && carrier.value.length >= 3 && squash(carrier.quote).includes(squash(carrier.value))) found.carrier = carrier.value;
  const load = want.includes('load') ? one('load') : null;
  if (load && squash(load.value).length >= 3 && squash(load.quote).includes(squash(load.value))) found.load = load.value;
  const amount = want.includes('amount') ? one('amount') : null;
  if (amount) {
    const n = Number(amount.value.replace(/[$,]/g, ''));
    const digits = n.toFixed(2);
    const inQuote = squash(amount.quote.replace(/,/g, ''));
    if (n > 0 && (inQuote.includes(squash(digits)) || inQuote.includes(String(Math.round(n))))) found.amount = n;
  }
  return found;
}

/** The reading with what the AI found added. Nothing the reader already has is replaced. */
export function withAi(reading: Reading, found: AiFound | undefined): Reading {
  if (!found) return reading;
  const rateCon = { ...reading.rateCon };
  const filled: string[] = [];
  for (const type of ['pickup', 'delivery'] as const) {
    if (rateCon.stops.some((s) => s.type === type)) continue;
    const added = found.stops.filter((s) => s.type === type);
    if (!added.length) continue;
    rateCon.stops = [...rateCon.stops, ...added].sort((a, b) => Number(a.type === 'delivery') - Number(b.type === 'delivery'));
    filled.push(type);
  }
  if (!rateCon.carrier && found.carrier) {
    rateCon.carrier = found.carrier;
    filled.push('carrier');
  }
  if (!rateCon.load && found.load) {
    rateCon.load = found.load;
    filled.push('load');
  }
  if (rateCon.amount == null && found.amount != null) {
    rateCon.amount = found.amount;
    rateCon.amountLine = 'Read by the AI';
    filled.push('amount');
  }
  if (!filled.length) return reading;
  return { ...reading, rateCon, ai: filled };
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

export interface AiUsage {
  model: string;
  input: number;
  output: number;
}

/** Dollars per million tokens (input, output): list prices, so the cost shown is an estimate. */
const PRICES: [prefix: string, input: number, output: number][] = [
  ['gpt-4o-mini', 0.15, 0.6],
  ['gpt-4o', 2.5, 10],
  ['gpt-4.1-mini', 0.4, 1.6],
  ['claude-haiku', 1, 5],
  ['claude-sonnet', 3, 15],
];

/** The estimated cost in dollars of one call; null for a model with no known price. */
export function costOf(usage: AiUsage): number | null {
  const price = PRICES.find(([prefix]) => usage.model.startsWith(prefix));
  return price ? (usage.input * price[1] + usage.output * price[2]) / 1_000_000 : null;
}

/** Asks the AI for these fields. Throws with a plain message when it cannot answer. */
export async function askAi(pages: string[], want: AiField[]): Promise<{ fields: Record<string, unknown>; usage: AiUsage | null }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { pages, want } });
  const payload = data as { fields?: Record<string, unknown>; usage?: AiUsage; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'The AI fill-in could not be reached.');
  return { fields: payload?.fields ?? {}, usage: payload?.usage ?? null };
}

// ---- checking what the reader called wrong ----

export type VerifyField = 'broker' | 'carrier' | 'load' | 'amount';

/** What was billed to the broker. */
export interface BilledFacts {
  broker: string;
  carrier: string;
  load: string;
  amount: number;
}

/** The fields that disagree with the billing or could not be confirmed. */
export function disputedFields(reading: Reading, billed: BilledFacts): VerifyField[] {
  const out: VerifyField[] = [];
  if (!reading.brokerOk) out.push('broker');
  if (!reading.carrierOk) out.push('carrier');
  if (billed.load.trim() && !reading.loadOk) out.push('load');
  const { amount } = reading.rateCon;
  if ((amount == null && !reading.amountOk) || (amount != null && Math.round(amount * 100) !== Math.round(billed.amount * 100))) out.push('amount');
  return out;
}

/** The fields the AI confirmed, each with the words it quoted. */
export type Verified = Partial<Record<VerifyField, string>>;

const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['inc', 'llc', 'dba', 'the', 'corp', 'ltd'].includes(w));

/** Keeps a confirmation only when its quote is on the pages and holds the billed value. */
export function checkVerified(fields: Record<string, unknown>, pageText: string, billed: BilledFacts, want: VerifyField[]): Verified {
  const text = squash(pageText);
  const out: Verified = {};
  for (const field of want) {
    const a = fields[field] as { present?: unknown; quote?: unknown } | undefined;
    if (!a || a.present !== true || typeof a.quote !== 'string') continue;
    const quote = squash(a.quote);
    if (quote.length < 3 || !text.includes(quote)) continue;
    const holds =
      field === 'amount'
        ? (a.quote.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []).some((n) => Math.abs(Number(n) - billed.amount) < 0.005)
        : field === 'load'
          ? quote.includes(squash(billed.load)) || squash(billed.load).includes(quote)
          : words(field === 'broker' ? billed.broker : billed.carrier).some((w) => quote.includes(w));
    if (holds) out[field] = a.quote;
  }
  return out;
}

/** The reading with what the AI confirmed: those fields count as read right. */
export function withVerified(reading: Reading, ok: Verified | undefined, billed: BilledFacts): Reading {
  if (!ok || Object.keys(ok).length === 0) return reading;
  const next: Reading = { ...reading, rateCon: { ...reading.rateCon }, aiChecked: Object.keys(ok) };
  if (ok.broker) next.brokerOk = true;
  if (ok.carrier) next.carrierOk = true;
  if (ok.load) next.loadOk = true;
  if (ok.amount) {
    next.rateCon.amount = billed.amount;
    next.rateCon.amountLine = 'Confirmed by the AI';
  }
  return next;
}

/** Asks the AI whether the billed values are on the rate con. */
export async function askVerify(pages: string[], billed: BilledFacts, want: VerifyField[]): Promise<{ fields: Record<string, unknown>; usage: AiUsage | null }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'verify', pages, want, billed } });
  const payload = data as { fields?: Record<string, unknown>; usage?: AiUsage; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? 'The AI check could not be reached.');
  return { fields: payload?.fields ?? {}, usage: payload?.usage ?? null };
}

// ---- checking the pickups and deliveries ----

/** What the AI made of the stops the reader found. */
export type StopsReview = { verdict: 'same' } | { verdict: 'fixed'; stops: Stop[] } | { verdict: 'unsure' };

const stopKey = (s: Pick<Stop, 'type' | 'place'>) => `${s.type} ${s.place.toLowerCase()}`;

/** Sets the stops the reader found against the AI's own (quoted) list. */
export function reviewStops(read: Stop[], found: AiFound): StopsReview {
  const mine = found.stops;
  // An answer without both a pickup and a delivery is not trusted over the reader's.
  if (!mine.some((s) => s.type === 'pickup') || !mine.some((s) => s.type === 'delivery')) return { verdict: 'unsure' };
  const a = new Set(read.map(stopKey));
  const b = new Set(mine.map(stopKey));
  if (a.size === b.size && [...a].every((k) => b.has(k))) return { verdict: 'same' };
  // The reader's facility names and dates are kept for the places the AI agrees on.
  const stops = mine.map((s) => read.find((r) => stopKey(r) === stopKey(s)) ?? s);
  return { verdict: 'fixed', stops: stops.sort((x, y) => Number(x.type === 'delivery') - Number(y.type === 'delivery')) };
}

/** The reading with the AI's review of its stops. */
export function withStopsReview(reading: Reading, review: StopsReview | undefined): Reading {
  if (!review || review.verdict === 'unsure') return reading;
  if (review.verdict === 'same') return { ...reading, aiChecked: [...(reading.aiChecked ?? []), 'stops'] };
  return { ...reading, rateCon: { ...reading.rateCon, stops: review.stops }, ai: [...(reading.ai ?? []), 'stops corrected'] };
}
