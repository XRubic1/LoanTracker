/**
 * Load numbers tell brokers (and a broker's divisions) apart: one writes "12345-67899", another "1763099". The shapes
 * seen on a broker's paid invoices are what its load numbers should look like, and a load number that fits another
 * broker's shape and not its own was probably billed to the wrong one.
 */
import { fitsShape, loadShape, type BrokerFact } from '@/lib/brokerKnowledge';

export interface ShapeCount {
  shape: string;
  count: number;
  example: string;
}

/** A shape needs this many paid invoices, and this share of the broker's, to be trusted. */
export const SHAPE_MIN = 3;
export const SHAPE_SHARE = 0.1;

/** The shapes of these load numbers, commonest first. Text that is not a plain load number is left out. */
export function summariseLoads(loads: string[]): ShapeCount[] {
  const seen = new Map<string, ShapeCount>();
  for (const load of loads) {
    const shape = loadShape(load);
    if (!shape) continue;
    const one = seen.get(shape);
    if (one) one.count += 1;
    else seen.set(shape, { shape, count: 1, example: load.trim().toUpperCase().replace(/^#\s*/, '') });
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.shape.localeCompare(b.shape));
}

/** The shapes common enough to be this broker's own formats. */
export function trustedShapes(summary: ShapeCount[]): ShapeCount[] {
  const total = summary.reduce((sum, s) => sum + s.count, 0);
  return summary.filter((s) => s.count >= SHAPE_MIN && s.count / total >= SHAPE_SHARE);
}

/** An automatic confirmation needs this many invoices, and this share of the broker's, so a stray wrong-division load cannot earn one. */
export const AUTO_SHAPE_MIN = 8;
export const AUTO_SHAPE_SHARE = 0.2;

/** The load formats, among these brokers', that were seen often enough on invoices that passed the check to be confirmed by themselves. */
export function loadApprovals(facts: BrokerFact[], brokerKeys: Set<string>): { brokerKey: string; brokerName: string; value: string }[] {
  const out: { brokerKey: string; brokerName: string; value: string }[] = [];
  for (const key of brokerKeys) {
    const own = facts.filter((f) => f.kind === 'load_format' && f.brokerKey === key && f.status !== 'rejected' && f.status !== 'ignored');
    const total = own.reduce((sum, f) => sum + f.invoices, 0);
    for (const f of own) {
      // Only what nobody has decided about: a person's approval, rejection or ignoring is final.
      if (f.status === 'candidate' && f.invoices >= AUTO_SHAPE_MIN && f.invoices / total >= AUTO_SHAPE_SHARE) out.push({ brokerKey: f.brokerKey, brokerName: f.brokerName, value: f.value });
    }
  }
  return out;
}

/** Every number-like word on these lines: what the load number could be, whichever the reader took. */
export function candidateLoads(lines: string[]): string[] {
  const found = new Set<string>();
  for (const m of lines.join(' ').matchAll(/\b[A-Za-z0-9][A-Za-z0-9-]{3,28}[A-Za-z0-9]\b/g)) {
    if (/[0-9]{3}/.test(m[0])) found.add(m[0]);
    if (found.size >= 400) break;
  }
  return [...found];
}

export interface LoadJudgement {
  /** `fits`: one of the broker's own shapes. `other`: only fits other brokers' shapes. `misfit`: fits nobody's. `unknown`: no shape known for the broker. */
  status: 'fits' | 'other' | 'misfit' | 'unknown';
  number: string;
  /** The broker's own shapes. */
  expected: string[];
  /** The brokers whose shapes the number fits, when it is not this broker's. */
  others: string[];
}

/** A load number set against what is confirmed for the billed broker and for every other broker. */
export function judgeLoad(number: string, brokerKey: string, facts: BrokerFact[], alsoSeen: string[] = []): LoadJudgement {
  const load = number.trim();
  const formats = facts.filter((f) => f.kind === 'load_format' && f.status === 'confirmed');
  const mine = formats.filter((f) => f.brokerKey === brokerKey).map((f) => f.value);
  if (!load || mine.length === 0) return { status: 'unknown', number: load, expected: mine, others: [] };
  if (mine.some((shape) => fitsShape(load, shape))) return { status: 'fits', number: load, expected: mine, others: [] };
  // The reader may have taken another reference for the load number: any number on the rate con in the broker's own format settles it.
  const own = alsoSeen.find((token) => mine.some((shape) => fitsShape(token, shape)));
  if (own) return { status: 'fits', number: own, expected: mine, others: [] };
  const others = [...new Set(formats.filter((f) => f.brokerKey !== brokerKey && fitsShape(load, f.value)).map((f) => f.brokerName))];
  return { status: others.length ? 'other' : 'misfit', number: load, expected: mine, others };
}
