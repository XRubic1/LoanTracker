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
export function judgeLoad(number: string, brokerKey: string, facts: BrokerFact[]): LoadJudgement {
  const load = number.trim();
  const formats = facts.filter((f) => f.kind === 'load_format' && f.status === 'confirmed');
  const mine = formats.filter((f) => f.brokerKey === brokerKey).map((f) => f.value);
  if (!load || mine.length === 0) return { status: 'unknown', number: load, expected: mine, others: [] };
  if (mine.some((shape) => fitsShape(load, shape))) return { status: 'fits', number: load, expected: mine, others: [] };
  const others = [...new Set(formats.filter((f) => f.brokerKey !== brokerKey && fitsShape(load, f.value)).map((f) => f.brokerName))];
  return { status: others.length ? 'other' : 'misfit', number: load, expected: mine, others };
}
