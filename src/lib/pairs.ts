/**
 * What the Daily check learns from a person's clicks. Each decision is remembered against a pair: the broker that was
 * billed, and what the rate con showed (its domains, or the other company's name). A pair a person marked fine more than
 * once is not flagged again; a pair confirmed to be the wrong broker is flagged at once, with how often. A pair that has
 * been decided both ways is left to the checks.
 */
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { brokerKey } from '@/lib/rateConRules';

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The kinds of flag a click on the rate con's domains or name can settle. */
const LEARNABLE = new Set(['not_on_rc', 'lookalike', 'wrong_broker', 'not_set_up', 'other_company', 'new_domain', 'misread']);

/** What the rate con showed, as one string, or null when there is nothing to remember (a scan, a missing file). */
export function pairSignature(o: Pick<InvoiceOutcome, 'kind' | 'found' | 'otherName'>): string | null {
  if (!o.kind || !LEARNABLE.has(o.kind)) return null;
  if (o.found && o.found.length > 0) return [...new Set(o.found.map((d) => d.toLowerCase()))].sort().join(',');
  if (o.otherName) return `name:${squash(o.otherName)}`;
  return null;
}

export interface PairRow {
  brokerKey: string | null;
  signature: string | null;
  verdict: 'wrong' | 'ok' | null;
}

export interface PairCounts {
  ok: number;
  wrong: number;
}

export type Pairs = Map<string, PairCounts>;

const keyOf = (broker: string, signature: string) => `${broker}\u0000${signature}`;

/** Counts the decisions made for each pair. */
export function buildPairs(rows: PairRow[]): Pairs {
  const out: Pairs = new Map();
  for (const r of rows) {
    if (!r.brokerKey || !r.signature || !r.verdict) continue;
    const k = keyOf(r.brokerKey, r.signature);
    const one = out.get(k) ?? { ok: 0, wrong: 0 };
    if (r.verdict === 'ok') one.ok += 1;
    else one.wrong += 1;
    out.set(k, one);
  }
  return out;
}

/** What has been decided about one broker and one thing its rate con showed (null when nothing yet). */
export function pairStanding(pairs: Pairs, broker: string, signature: string): PairCounts | null {
  return pairs.get(keyOf(brokerKey(broker), signature)) ?? null;
}

/** Marked fine this many times, and never confirmed wrong, and the pair is settled. One click is one person's guess. */
export const ACCEPT_AFTER = 2;

/**
 * The outcome with what has been learned about its pair: settled when people kept marking it fine, flagged at once
 * when it was confirmed wrong before. Anything else (no decisions, or decisions both ways) is left as it was.
 */
export function applyPair(outcome: InvoiceOutcome, pairs: Pairs): InvoiceOutcome {
  if (outcome.level === 'ok') return outcome;
  const signature = pairSignature(outcome);
  if (!signature) return outcome;
  const seen = pairs.get(keyOf(brokerKey(outcome.broker), signature));
  if (!seen) return outcome;
  if (seen.ok >= ACCEPT_AFTER && seen.wrong === 0) {
    return { ...outcome, level: 'ok', kind: 'matches', label: `Accepted before (${seen.ok}×)`, message: '', compared: true, aiNote: `People marked this broker with ${signature.startsWith('name:') ? 'this name' : signature} on the rate con as fine ${seen.ok} times.` };
  }
  if (seen.wrong >= 1 && seen.ok === 0) {
    return {
      ...outcome,
      level: 'error',
      kind: 'known_mixup',
      label: `Known mix-up (${seen.wrong}×)`,
      aiNote: `Confirmed as the wrong broker ${seen.wrong} time${seen.wrong === 1 ? '' : 's'} before: billed to ${outcome.broker.trim()}, rate con showing ${signature.startsWith('name:') ? 'another company' : signature}.`,
      message: `This is a known mix-up: billed to ${outcome.broker.trim()} while the rate con shows ${signature.startsWith('name:') ? 'another company' : signature}, confirmed wrong ${seen.wrong} time${seen.wrong === 1 ? '' : 's'} before. ${outcome.message}`.trim(),
    };
  }
  return outcome;
}
