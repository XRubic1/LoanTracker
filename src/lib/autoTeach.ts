/**
 * Teaching the reader without anyone clicking. The portal already knows each invoice's load number and billed
 * amount, so where that value sits on the rate confirmation shows where this broker puts it. A place is only
 * saved as a rule once several of the broker's invoices agree on it, and only if the rule reads the portal's
 * value back from those pages. A field a person has already taught, or one the reader already reads right, is
 * left alone. These are the same fixed rules clicking makes, not machine learning.
 */
import { applyRule, readValue, teachRule, type Rule, type RuleField, type Segment, type TeachPage } from '@/lib/rateConRules';
import { brokerKey } from '@/lib/brokerSplit';

/** The fields the portal gives an answer for. */
export type KnownField = Extract<RuleField, 'load' | 'amount'>;
export const KNOWN_FIELDS: KnownField[] = ['load', 'amount'];

/** How many of a broker's invoices must show the same place before it is saved. */
export const MIN_AGREE = 2;
/** The share of a broker's proposals the winning place must have, so a coincidence cannot win. */
const MIN_SHARE = 2 / 3;

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const same = (field: KnownField, a: string, b: string | number) =>
  field === 'amount' ? Math.abs(Number(a) - Number(b)) < 0.005 : squash(a) === squash(String(b));

/** Where a rule looks, without the figures that change from load to load. */
export const placeKey = (rule: Rule): string => JSON.stringify([rule.label, rule.inline, rule.column ?? false, rule.dx.toFixed(2), rule.dy.toFixed(2)]);

/**
 * The rule that reads `known` from where it sits on these pages, or null. Only a place with a label is used
 * (a bare position is too fragile), and only one that reads the known value back.
 */
export function proposeRule(field: KnownField, pages: TeachPage[], known: string | number): Rule | null {
  if (field === 'load' ? squash(String(known)).length < 4 : !(Number(known) > 0)) return null;
  const options: { rule: Rule; page: number; y: number }[] = [];
  for (const page of pages) {
    for (const segment of page.segments as Segment[]) {
      const read = readValue(field, segment.text);
      if (!read || !same(field, read.value, known)) continue;
      const rule = teachRule(field, page, segment);
      if (!rule || rule.label == null) continue;
      const back = applyRule(field, rule, pages);
      if (back == null || !same(field, back, known)) continue;
      options.push({ rule, page: page.position, y: segment.y });
    }
  }
  // A label right beside the value is the clearest; then the earliest page and the highest spot.
  options.sort((a, b) => Number(b.rule.inline) - Number(a.rule.inline) || a.page - b.page || a.y - b.y);
  return options[0]?.rule ?? null;
}

interface Tally {
  brokerName: string;
  field: KnownField;
  /** The invoices that proposed each place, with the rule from the first. */
  places: Map<string, { rule: Rule; invoices: Set<number> }>;
}

export interface TaughtRule {
  brokerName: string;
  field: KnownField;
  rule: Rule;
  /** Invoices that agreed on it. */
  invoices: number;
}

/** What is known of each broker's rate cons so far in a run. */
export class AutoTeacher {
  private tallies = new Map<string, Tally>();
  /** Brokers and fields already saved, so a rule is saved once. */
  private done = new Set<string>();

  /**
   * Look at one invoice. `current` is what the reader gave for the field without a taught rule: when it is the
   * portal's value already, there is nothing to teach.
   */
  consider(input: {
    brokerName: string;
    invoiceKey: number;
    field: KnownField;
    pages: TeachPage[];
    known: string | number | null | undefined;
    current: string | number | null | undefined;
    rules: Partial<Record<RuleField, Rule>> | undefined;
  }): void {
    const { brokerName, invoiceKey, field, pages, known, current, rules } = input;
    const key = `${brokerKey(brokerName)}|${field}`;
    if (known == null || known === '' || rules?.[field] || this.done.has(key)) return;
    if (current != null && current !== '' && same(field, String(current), known)) return;
    // A rate that differs from the billed amount may be a real mismatch the check should report, not a misread: only a rate
    // the reader did not find at all is taught.
    if (field === 'amount' && current != null && current !== '') return;
    const rule = proposeRule(field, pages, known);
    if (!rule) return;
    const tally = this.tallies.get(key) ?? { brokerName, field, places: new Map() };
    const place = tally.places.get(placeKey(rule)) ?? { rule, invoices: new Set<number>() };
    place.invoices.add(invoiceKey);
    tally.places.set(placeKey(rule), place);
    this.tallies.set(key, tally);
  }

  /** The rules that enough invoices agree on. Each is returned once; call `saved` once it has been kept. */
  ready(): TaughtRule[] {
    const out: TaughtRule[] = [];
    for (const [key, tally] of this.tallies) {
      if (this.done.has(key)) continue;
      const all = [...tally.places.values()];
      const total = all.reduce((sum, p) => sum + p.invoices.size, 0);
      const best = all.sort((a, b) => b.invoices.size - a.invoices.size)[0];
      if (best && best.invoices.size >= MIN_AGREE && best.invoices.size / total >= MIN_SHARE) {
        out.push({ brokerName: tally.brokerName, field: tally.field, rule: best.rule, invoices: best.invoices.size });
      }
    }
    return out;
  }

  /** The rule was saved: it is not offered again. */
  saved(brokerName: string, field: KnownField): void {
    this.done.add(`${brokerKey(brokerName)}|${field}`);
  }
}
