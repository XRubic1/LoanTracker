/** Dates, times and reference numbers as they are written on rate confirmations and bills of lading. */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NUMERIC = /(?<![\d/.-])(0?[1-9]|1[0-2])[/-](0?[1-9]|[12]\d|3[01])[/-](20\d{2}|\d{2})(?![\d/-])/;
const WORDS = new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b`, 'i');
const DAY_FIRST = new RegExp(`\\b(\\d{1,2})[- ](${MONTHS.join('|')})[a-z]*\\.?[- ,]+(20\\d{2})\\b`, 'i');

const iso = (year: number, month: number, day: number): string | null => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
};

/** Every date in a piece of text as YYYY-MM-DD, in the order written. Invalid dates such as 02/30 are left out. */
export function parseDates(text: string): string[] {
  const found: { at: number; date: string | null }[] = [];
  for (const match of text.matchAll(new RegExp(NUMERIC, 'g'))) {
    const year = Number(match[3]);
    found.push({ at: match.index ?? 0, date: iso(year < 100 ? 2000 + year : year, Number(match[1]), Number(match[2])) });
  }
  for (const match of text.matchAll(new RegExp(WORDS, 'gi'))) {
    found.push({ at: match.index ?? 0, date: iso(Number(match[3]), MONTHS.indexOf(match[1].toLowerCase().slice(0, 3)) + 1, Number(match[2])) });
  }
  for (const match of text.matchAll(new RegExp(DAY_FIRST, 'gi'))) {
    found.push({ at: match.index ?? 0, date: iso(Number(match[3]), MONTHS.indexOf(match[2].toLowerCase().slice(0, 3)) + 1, Number(match[1])) });
  }
  return found
    .filter((f): f is { at: number; date: string } => f.date != null)
    .sort((a, b) => a.at - b.at)
    .map((f) => f.date);
}

const CLOCK = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*[ap]\.?m\.?)?`;
const WINDOW = new RegExp(String.raw`(?<![\d:])(${CLOCK})(?:\s*(?:-|–|to)\s*(${CLOCK}))?(?![\d:])`, 'i');

/** The first time of day in a piece of text, or the window "08:00 - 16:00" when it is a range. */
export function parseTime(text: string): string | null {
  const found = WINDOW.exec(text.replace(/\s+/g, ' '));
  return found ? [found[1], found[2]].filter(Boolean).join(' - ').replace(/\s+/g, ' ').toUpperCase() : null;
}

export interface Reference {
  /** What the document calls it, such as "PO" or "Pickup #". */
  label: string;
  value: string;
}

const LABEL = String.raw`ref(?:erence)?|bol|b\/l|p\.?\s?o\.?|pu|pick\s*-?\s*up|del(?:ivery)?|drop|appt|appointment|confirmation|conf|shipment|order|pro|seal|trailer|stop`;
const WITH_MARK = new RegExp(String.raw`\b(${LABEL})\s*(?:#|no\.?|number|id)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,19})\b`, 'gi');
const WITH_COLON = new RegExp(String.raw`\b(ref(?:erence)?|bol|po|pro)\s*:\s*([A-Z0-9][A-Z0-9-]{3,19})\b`, 'gi');

const NAMES: [RegExp, string][] = [
  [/^p\.?o\.?$/, 'PO'],
  [/^(bol|b\/l)$/, 'BOL'],
  [/^ref/, 'Ref'],
  [/^(pu|pick)/, 'Pickup #'],
  [/^(del|drop)/, 'Delivery #'],
  [/^(appt|appointment)$/, 'Appt #'],
  [/^conf/, 'Confirmation #'],
];

/** Labelled reference numbers: "PO # 69089326", "BOL: 4471002". A value with no digit is not a number. */
export function parseReferences(text: string): Reference[] {
  const found: (Reference & { at: number })[] = [];
  for (const pattern of [WITH_MARK, WITH_COLON]) {
    for (const match of text.matchAll(pattern)) {
      const value = match[2].toUpperCase();
      if (!/\d/.test(value) || parseDates(value).length || /^\d{3}-?\d{3}-?\d{4}$/.test(value)) continue;
      const word = match[1].toLowerCase().replace(/[\s-]+/g, '');
      const label = NAMES.find(([test]) => test.test(word))?.[1] ?? match[1].replace(/\s+/g, ' ').toUpperCase();
      found.push({ label, value, at: match.index ?? 0 });
    }
  }
  const seen = new Set<string>();
  return found
    .sort((x, y) => x.at - y.at)
    .filter((f) => !seen.has(f.value) && !!seen.add(f.value))
    .map(({ label, value }) => ({ label, value }));
}

/** Every number-like token on a page, to see whether a reference is written anywhere on it. */
export const tokens = (text: string): Set<string> =>
  new Set(
    (text.toUpperCase().match(/[A-Z0-9][A-Z0-9-]{3,19}/g) ?? [])
      .filter((t) => /\d/.test(t))
      .map((t) => t.replace(/[^A-Z0-9]/g, ''))
  );

const SHORT_MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-11-29" as "Nov 29, 2026". */
export function showDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${SHORT_MONTH[month - 1]} ${day}, ${year}`;
}
