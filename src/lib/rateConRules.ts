/**
 * Rules taught by clicking a value on a broker's rate confirmation. A rule remembers the label beside the
 * value and where the value sits from it; a value with no label is remembered by its place on the page.
 * These are fixed, inspectable rules, not machine learning.
 */

export type RuleField = 'amount' | 'load' | 'broker' | 'carrier' | 'pickup' | 'delivery' | 'domain';

export const FIELD_NAMES: Record<RuleField, string> = {
  amount: 'amount',
  load: 'load #',
  broker: 'broker',
  carrier: 'carrier',
  pickup: 'pickup',
  delivery: 'delivery',
  domain: 'email domain',
};

/** A run of text on a page. Positions are fractions of the page as seen, from its top-left corner. */
export interface Segment {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One page with text, placed by its position in its document. */
export interface TeachPage {
  position: number;
  segments: Segment[];
}

export interface Rule {
  /** The wording that marks the spot, with digits blanked; null when there is none. */
  label: string | null;
  /** The value is in the same run of text, straight after the label. */
  inline: boolean;
  /** From the label to the value. */
  dx: number;
  dy: number;
  /** Where the value was when taught. */
  x: number;
  y: number;
  page: number;
  /**
   * Email domains only: the broker's own domains, comma separated. A domain does not change from load to
   * load, so the value itself is remembered and each rate confirmation is checked for it.
   */
  value?: string;
  /** Amounts only: the value is the total of a table column headed by `label`, wherever the column ends. */
  column?: boolean;
  /**
   * Fields with several values only: what this place reads is taken OUT of the field's result (a stop that is
   * not one, or belongs to the other kind) instead of added to it.
   */
  exclude?: boolean;
  /** Further places to look, taught besides this one. */
  more?: Rule[];
}

const MAX_PLACES = 8;
/** How far below its heading a table column is followed, as a share of the page height. */
const COLUMN_DEPTH = 0.3;
const sameColumn = (a: Segment, b: Segment) => Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) < 0.07;
const inColumn = (head: Segment, s: Segment) => s.y > head.y && s.y - head.y < COLUMN_DEPTH && sameColumn(head, s);
/** The nearest "Total" column heading above a figure. */
const totalHeading = (page: TeachPage, figure: Segment) =>
  page.segments.filter((s) => /^total$/i.test(s.text.trim()) && inColumn(s, figure)).sort((a, b) => b.y - a.y)[0];

/**
 * The total of the column under a heading: the largest figure that equals the sum of those above it, else
 * the largest figure.
 */
function columnTotal(page: TeachPage, head: Segment): string | null {
  const cents = page.segments
    .filter((s) => inColumn(head, s))
    .sort((a, b) => a.y - b.y)
    .map((s) => readValue('amount', s.text))
    .filter((v): v is NonNullable<typeof v> => v != null)
    .map((v) => Math.round(Number(v.value) * 100));
  if (cents.length === 0) return null;
  let above = 0;
  const sums: number[] = [];
  for (const [index, figure] of cents.entries()) {
    if (index > 0 && figure === above) sums.push(figure);
    above += figure;
  }
  return (Math.max(...(sums.length ? sums : cents)) / 100).toFixed(2);
}
/** Fields that can hold several values on one rate confirmation. */
const MANY: RuleField[] = ['pickup', 'delivery', 'domain'];

/** Every place a rule looks, the first taught first. */
export function placesOf(rule: Rule | undefined): Rule[] {
  if (!rule) return [];
  const { more = [], ...first } = rule;
  return [first, ...more];
}

/** The domains a rule holds. */
export const ruleDomains = (rule: Rule | undefined) => [
  ...new Set(placesOf(rule).flatMap((p) => (p.value ?? '').split(',').filter(Boolean))),
];

/**
 * The rule to save after teaching `taught` places: they are tried first, and every place known from before is
 * kept behind them. Removing places is done by forgetting the rule. Null when there is nothing to save.
 */
export function combineRule(taught: Rule[], previous: Rule | undefined): Rule | null {
  const where = (p: Rule) =>
    JSON.stringify(
      p.value ??
        (p.column ? ['column', p.label] : p.label ? [p.label, p.inline, p.dx.toFixed(3), p.dy.toFixed(3)] : [p.page, p.x.toFixed(3), p.y.toFixed(3)])
    );
  const key = (p: Rule) => `${p.exclude ? 'exclude' : 'include'}:${where(p)}`;
  // Teaching a spot the other way round (included after excluded, or the reverse) cancels the earlier place.
  const reversed = new Set(taught.map((p) => `${p.exclude ? 'include' : 'exclude'}:${where(p)}`));
  const seen = new Set<string>();
  const places = [...taught, ...placesOf(previous).filter((p) => !reversed.has(key(p)))].filter((p) => {
    const k = key(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (places.length === 0) return null;
  const [first, ...rest] = places.slice(0, MAX_PLACES);
  return rest.length ? { ...first, more: rest } : first;
}

const EMAIL_DOMAIN = /@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/;

const STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NL|NS|ON|PE|QC|SK';
const PLACE = new RegExp(`([A-Za-z][A-Za-z.'\\- ]{1,28}?)\\s*[,|]?\\s+\\b(${STATES})\\b\\.?(?:\\s+(\\d{5}))?|([A-Za-z][A-Za-z.'\\- ]{1,28}?)\\s*,\\s*(${STATES})\\b`, 'i');
const MONEY = /(?:\$|USD)?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(?!\d)/i;

const capitalise = (text: string) =>
  text.replace(/\b([A-Za-z])([A-Za-z']*)/g, (_w, a: string, b: string) => a.toUpperCase() + b.toLowerCase());

/** The value of this kind inside a piece of text, with where it starts; null when there is none. */
export function readValue(field: RuleField, text: string): { value: string; at: number } | null {
  if (field === 'amount') {
    // A figure marked as money wins over a bare number such as a quantity.
    const marked = /(?:\$|\bUSD)\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?|(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})/i.exec(text);
    const match = marked ?? MONEY.exec(text);
    if (!match) return null;
    const number = Number(`${(match[1] ?? match[3]).replace(/,/g, '')}${match[2] ?? match[4] ?? ''}`);
    return number > 0 ? { value: number.toFixed(2), at: match.index } : null;
  }
  if (field === 'domain') {
    const match = EMAIL_DOMAIN.exec(text);
    return match ? { value: match[1].toLowerCase(), at: match.index } : null;
  }
  if (field === 'load') {
    // A run with at least four digits that is not part of a date.
    const match = /(?<![\w/])([A-Za-z]{0,4}-?\d{4,}[A-Za-z0-9-]*|[A-Za-z]{1,4}-\d{3,}[A-Za-z0-9-]*)(?![\w/])/.exec(text);
    return match ? { value: match[1], at: match.index } : null;
  }
  if (field === 'pickup' || field === 'delivery') {
    const match = PLACE.exec(text);
    if (!match) return null;
    const [city, state, zip] = [match[1] ?? match[4], match[2] ?? match[5], match[3]];
    return {
      // A "City, State, Zip" label can run into the city.
      value: `${capitalise(city.trim().replace(/^zip(\s*code)?\s+/i, ''))}, ${state.toUpperCase()}${zip ? ` ${zip}` : ''}`,
      at: match.index,
    };
  }
  const trimmed = text.replace(/^[\s:|-]+/, '').trim();
  if (!/[A-Za-z]{2}/.test(trimmed) || trimmed.length > 80) return null;
  return { value: trimmed, at: text.indexOf(trimmed) };
}

/** Labels are compared without case, spacing or figures, which change from load to load. */
export const normaliseLabel = (text: string) => text.toLowerCase().replace(/\d/g, '#').replace(/\s+/g, ' ').trim();

const hasWords = (text: string) => /[A-Za-z]{2}/.test(text);
const looksLikeLabel = (text: string) => hasWords(text) && text.length <= 50 && (/:\s*$/.test(text) || !/\d{2}/.test(text));
const STOP_HEADING: Partial<Record<RuleField, RegExp>> = {
  pickup: /pick\s*-?\s*up|shipper|origin|load\s+at/i,
  delivery: /deliver|consignee|receiver|destination|drop/i,
};

/** What to remember after someone clicks `clicked` as the value of `field`. Null when it holds no such value. */
export function teachRule(field: RuleField, page: TeachPage, clicked: Segment): Rule | null {
  const found = readValue(field, clicked.text);
  if (!found) return null;
  const rule: Rule = { label: null, inline: false, dx: 0, dy: 0, x: clicked.x, y: clicked.y, page: page.position };
  if (field === 'domain') return { ...rule, value: found.value };

  // "Total Rate: $1,400" — the label is in front of the value in the same run.
  const names = field === 'broker' || field === 'carrier';
  const colon = clicked.text.lastIndexOf(':');
  const prefix = names ? (colon > 0 ? clicked.text.slice(0, colon + 1) : '') : clicked.text.slice(0, found.at);
  if (hasWords(prefix) && prefix.trim().length <= 60 && readValue(field, clicked.text.slice(prefix.length))) {
    return { ...rule, label: normaliseLabel(prefix), inline: true };
  }

  const others = page.segments.filter((s) => s !== clicked);
  const left = others
    .filter((s) => Math.abs(s.y - clicked.y) < clicked.h * 0.7 && s.x < clicked.x)
    .sort((a, b) => b.x - a.x);
  const above = others
    .filter((s) => s.y < clicked.y && clicked.y - s.y < 0.15 && s.x < clicked.x + clicked.w && s.x + s.w > clicked.x - 0.05)
    .sort((a, b) => b.y - a.y);

  // An amount under a "Total" column heading means that column's total, however many rows come above it.
  if (field === 'amount') {
    const head = totalHeading(page, clicked);
    if (head) return { ...rule, label: normaliseLabel(head.text), column: true, dx: clicked.x - head.x, dy: clicked.y - head.y };
  }

  // Stops sit under a heading, often with a company name and street in between that change every load.
  const heading = STOP_HEADING[field];
  const anchor =
    (heading
      ? [...left, ...above, ...others.filter((s) => s.y <= clicked.y && clicked.y - s.y < 0.15 && s.x < clicked.x)]
          .filter((s) => heading.test(s.text) && s.text.length <= 40)
          .sort((a, b) => b.y - a.y)[0]
      : undefined) ??
    left.find((s) => looksLikeLabel(s.text)) ??
    above.find((s) => clicked.y - s.y < 0.06 && looksLikeLabel(s.text));

  return anchor ? { ...rule, label: normaliseLabel(anchor.text), dx: clicked.x - anchor.x, dy: clicked.y - anchor.y } : rule;
}

/** What one place reads on these pages: every match for fields that can have several, else the first. */
function readPlace(field: RuleField, place: Rule, pages: TeachPage[]): string[] {
  if (field === 'domain') {
    const text = pages.flatMap((p) => p.segments.map((s) => s.text.toLowerCase())).join(' ');
    return (place.value ?? '')
      .split(',')
      .filter(Boolean)
      .filter((d) => new RegExp(`@${d.replace(/\./g, '\\.')}(?![a-z0-9.-]*[a-z0-9])`).test(text));
  }
  const many = MANY.includes(field);
  const found: string[] = [];
  // The page it was taught on is tried first.
  const ordered = [...pages].sort((a, b) => Number(b.position === place.page) - Number(a.position === place.page));
  for (const page of ordered) {
    /** The value nearest to a spot, within the given tolerance. */
    const nearest = (x: number, y: number, maxX: number, maxY: number, skip?: Segment) => {
      let best: { value: string; distance: number; segment: Segment } | null = null;
      for (const segment of page.segments) {
        const off = { x: Math.abs(segment.x - x), y: Math.abs(segment.y - y) };
        if (segment === skip || off.x > maxX || off.y > maxY) continue;
        const value = readValue(field, segment.text);
        const distance = off.x + off.y * 3;
        if (value && (!best || distance < best.distance)) best = { value: value.value, distance, segment };
      }
      if (!best || field !== 'amount') return best;
      // A row of a "Total" column stands for the column's total, also for places saved row by row.
      const head = totalHeading(page, best.segment);
      return head ? { ...best, value: columnTotal(page, head) ?? best.value } : best;
    };
    if (place.column) {
      for (const head of page.segments.filter((s) => normaliseLabel(s.text) === place.label)) {
        const total = columnTotal(page, head);
        if (total) found.push(total);
      }
    } else if (place.label && place.inline) {
      for (const segment of page.segments) {
        if (!normaliseLabel(segment.text).startsWith(place.label)) continue;
        // Blanking digits keeps the length, so the label ends at the same place in the original text.
        const rest = segment.text.replace(/\s+/g, ' ').trim().slice(place.label.length);
        const value = readValue(field, rest);
        if (value) found.push(value.value);
      }
    } else if (place.label) {
      const matches = page.segments
        .filter((s) => normaliseLabel(s.text) === place.label)
        .map((anchor) => nearest(anchor.x + place.dx, anchor.y + place.dy, 0.2, 0.05, anchor))
        .filter((m): m is NonNullable<typeof m> => m != null)
        .map((m) => ({
          ...m,
          // The same label can head several boxes ("Name" for the broker's contact and the carrier). Boxes that
          // fit alike are told apart by how near they sit to where the value was taught.
          rank: m.distance + (page.position === place.page ? 0.25 * (Math.abs(m.segment.x - place.x) + Math.abs(m.segment.y - place.y)) : 0),
        }));
      // A field with one value takes the closest fit; one with several takes the fit under each label.
      if (!many) matches.sort((a, b) => a.rank - b.rank);
      found.push(...matches.map((m) => m.value));
    } else if (page.position === place.page) {
      // With no label the place must be nearly exact, or the wrong figure could be taken.
      const match = nearest(place.x, place.y, 0.08, 0.012);
      if (match) found.push(match.value);
    }
    if (!many && found.length) return found.slice(0, 1);
  }
  return [...new Set(found)];
}

/** Between the values of a field that has several, such as two pickups. */
export const joinValues = (field: RuleField, values: string[]) => values.join(field === 'domain' ? ',' : ' | ');

/**
 * The value a rule reads on these pages, or null when none of its places is there. Places are tried in the
 * order taught; fields that can have several values collect them from every place.
 */
export function applyRule(field: RuleField, rule: Rule, pages: TeachPage[]): string | null {
  if (MANY.includes(field)) {
    const out = excludedValues(field, rule, pages);
    const all = [
      ...new Set(
        placesOf(rule)
          .filter((place) => !place.exclude)
          .flatMap((place) => readPlace(field, place, pages))
      ),
    ].filter((v) => !isExcluded(field, v, out));
    return all.length ? joinValues(field, all) : null;
  }
  for (const place of placesOf(rule).filter((p) => !p.exclude)) {
    const [value] = readPlace(field, place, pages);
    if (value != null) return value;
  }
  return null;
}

/** What the rule's exclude places read on these pages: values that are not wanted. */
export function excludedValues(field: RuleField, rule: Rule | undefined, pages: TeachPage[]): string[] {
  return [...new Set(placesOf(rule).filter((p) => p.exclude).flatMap((place) => readPlace(field, place, pages)))];
}

/** Stops are compared by "City, ST", without the zip, which is not always written. */
const sameThing = (field: RuleField, a: string, b: string) => {
  const plain = (v: string) => (field === 'pickup' || field === 'delivery' ? v.replace(/\s+\d{5}$/, '') : v).toLowerCase().replace(/[^a-z0-9]/g, '');
  return plain(a) === plain(b);
};

/** Whether a value is one the rule's exclude places read. */
export const isExcluded = (field: RuleField, value: string, excluded: string[]) => excluded.some((e) => sameThing(field, e, value));

/** A stored rule, if it has the right shape. Further places that do not are left out. */
export function parseRule(raw: unknown): Rule | null {
  const r = raw as Partial<Rule> | null;
  const numbers = [r?.dx, r?.dy, r?.x, r?.y, r?.page];
  if (!r || !numbers.every((n) => Number.isFinite(n)) || !(r.label === null || typeof r.label === 'string')) return null;
  if (r.value !== undefined && typeof r.value !== 'string') return null;
  if (r.exclude !== undefined && typeof r.exclude !== 'boolean') return null;
  const { more, ...first } = r as Rule;
  const rest = Array.isArray(more) ? more.map(parseRule).filter((p): p is Rule => p != null) : [];
  return rest.length ? { ...first, more: rest } : first;
}

/** The key a broker's rules are filed under: its name without punctuation or company suffixes. */
export function brokerKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.']/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !['llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'ltd', 'the'].includes(w))
    .join(' ');
}
