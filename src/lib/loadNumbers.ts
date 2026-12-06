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

/** How many leading digits a refined format fixes: enough to tell brokers apart, few enough to survive numbers counting upwards. */
export const PREFIX_DIGITS = 2;

/** The format of a load number with its first digits fixed: 40491294 gives "40######". Null for a number without that many digits. */
export function prefixShape(load: string, digits = PREFIX_DIGITS): string | null {
  const shape = loadShape(load);
  const text = load.trim().toUpperCase().replace(/^#\s*/, '');
  const found = text.replace(/[^0-9]/g, '');
  if (!shape || found.length < digits + 3) return null;
  // Letters in front are part of the shape already: only the digits are counted.
  let seen = 0;
  return [...shape].map((c) => (c === '#' && seen < digits ? found[seen++] : c)).join('');
}

const isGeneric = (shape: string) => !/[0-9]/.test(shape);

/** The formats of a load number: its plain shape, and the shape with its first digits fixed. */
export function loadShapes(load: string): string[] {
  const shape = loadShape(load);
  if (!shape) return [];
  const prefixed = prefixShape(load);
  return prefixed ? [shape, prefixed] : [shape];
}

/** Whether `fine` is a plain shape with some digits fixed: "40######" refines "########". */
export function refines(fine: string, plain: string): boolean {
  if (fine === plain || fine.length !== plain.length) return false;
  return [...fine].every((c, i) => c === plain[i] || (plain[i] === '#' && /[0-9]/.test(c)));
}

/**
 * The refined formats a broker's loads agree on: where nearly every load of a plain shape starts with the same
 * digits ("40######"), those digits are part of the broker's format and tell it from brokers with the same shape.
 */
export function refinedShapes(loads: string[]): ShapeCount[] {
  const groups = new Map<string, string[]>();
  for (const load of loads) {
    const shape = loadShape(load);
    if (shape) groups.set(shape, [...(groups.get(shape) ?? []), load]);
  }
  const out: ShapeCount[] = [];
  for (const group of groups.values()) {
    if (group.length < SHAPE_MIN) continue;
    const tally = new Map<string, ShapeCount>();
    for (const load of group) {
      const fine = prefixShape(load);
      if (!fine) continue;
      const one = tally.get(fine);
      if (one) one.count += 1;
      else tally.set(fine, { shape: fine, count: 1, example: load.trim().toUpperCase().replace(/^#\s*/, '') });
    }
    const top = [...tally.values()].sort((a, b) => b.count - a.count)[0];
    if (top && top.count >= SHAPE_MIN && top.count / group.length >= 0.9) out.push(top);
  }
  return out;
}

/** An automatic confirmation needs this many invoices, and this share of the broker's, so a stray wrong-division load cannot earn one. */
export const AUTO_SHAPE_MIN = 8;
export const AUTO_SHAPE_SHARE = 0.2;

/** The load formats, among these brokers', that were seen often enough on invoices that passed the check to be confirmed by themselves. */
export function loadApprovals(facts: BrokerFact[], brokerKeys: Set<string>): { brokerKey: string; brokerName: string; value: string }[] {
  const out: { brokerKey: string; brokerName: string; value: string }[] = [];
  for (const key of brokerKeys) {
    const own = facts.filter((f) => f.kind === 'load_format' && f.brokerKey === key && f.status !== 'rejected' && f.status !== 'ignored');
    // The refined formats count the same invoices again: the share is taken from the plain ones.
    const total = own.filter((f) => isGeneric(f.value)).reduce((sum, f) => sum + f.invoices, 0) || own.reduce((sum, f) => sum + f.invoices, 0);
    for (const f of own) {
      // Only what nobody has decided about: a person's approval, rejection or ignoring is final.
      if (f.status === 'candidate' && f.invoices >= AUTO_SHAPE_MIN && f.invoices / total >= AUTO_SHAPE_SHARE) out.push({ brokerKey: f.brokerKey, brokerName: f.brokerName, value: f.value });
    }
  }
  return out;
}

/** The first page (after the carrier's own invoice) that has this load number written on it, whichever reference the reader took. */
export function findLoadOnPages(load: string, pages: { file: string; page: number; lines: string[] }[]): { file: string; page: number } | null {
  const wanted = load.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (wanted.length < 5) return null;
  for (const p of pages) if (p.lines.join(' ').toLowerCase().replace(/[^a-z0-9]/g, '').includes(wanted)) return { file: p.file, page: p.page };
  return null;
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
  /** The load number the broker was billed (the portal's), when it was looked up because the rate con's did not fit. */
  billed?: string;
  /** Whether the billed number is written on one of the documents' pages (the carrier's own invoice left out), and where. */
  billedOnDocs?: boolean;
  billedAt?: string;
  /** The format that settled it has its own look: fixed leading digits or letters, not just a count of digits. */
  specific: boolean;
}

/** A broker's shapes without the plain ones its refined shapes already narrow down. */
const narrowest = (shapes: string[]) => shapes.filter((s) => !shapes.some((t) => refines(t, s)));
const specific = (shape: string | undefined) => (shape ? !isGeneric(shape) || /[^#]/.test(shape) : false);

/** A load number set against what is confirmed for the billed broker and for every other broker. */
export function judgeLoad(number: string, brokerKey: string, facts: BrokerFact[], alsoSeen: string[] = []): LoadJudgement {
  const load = number.trim();
  const formats = facts.filter((f) => f.kind === 'load_format' && f.status === 'confirmed');
  const mine = narrowest(formats.filter((f) => f.brokerKey === brokerKey).map((f) => f.value));
  if (!load || mine.length === 0) return { status: 'unknown', number: load, expected: mine, others: [], specific: false };
  const fitting = mine.find((shape) => fitsShape(load, shape));
  if (fitting) return { status: 'fits', number: load, expected: mine, others: [], specific: specific(fitting) };
  // The reader may have taken another reference for the load number: any number on the rate con in the broker's own format settles it.
  const own = alsoSeen.find((token) => mine.some((shape) => fitsShape(token, shape)));
  if (own) return { status: 'fits', number: own, expected: mine, others: [], specific: specific(mine.find((shape) => fitsShape(own, shape))) };
  // Other brokers' shapes, each narrowed by its own refinements.
  const byBroker = new Map<string, { name: string; shapes: string[] }>();
  for (const f of formats) if (f.brokerKey !== brokerKey) byBroker.set(f.brokerKey, { name: f.brokerName, shapes: [...(byBroker.get(f.brokerKey)?.shapes ?? []), f.value] });
  const hits = [...byBroker.values()].map((b) => ({ name: b.name, shape: narrowest(b.shapes).find((s) => fitsShape(load, s)) })).filter((h) => h.shape);
  const others = [...new Set(hits.map((h) => h.name))];
  return { status: others.length ? 'other' : 'misfit', number: load, expected: mine, others, specific: hits.some((h) => specific(h.shape)) };
}
