/**
 * How a broker's name becomes its key. Companies are normally filed under their name without INC, LLC and the
 * like, so one company spelled both ways stays one broker. When both spellings of a name have been billed,
 * "Trinity Logistics" and "Trinity Logistics INC", they are two companies and are filed apart.
 */

/** Endings dropped from the key of a broker that is not split. */
const DROPPED = new Set(['llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'ltd', 'the']);
/** Endings that tell two companies apart once both spellings were seen, as the one spelling of each. */
const ENDINGS = new Map([
  ['inc', 'inc'],
  ['incorporated', 'inc'],
  ['llc', 'llc'],
  ['corp', 'corp'],
  ['corporation', 'corp'],
  ['ltd', 'ltd'],
]);

const tokens = (name: string) =>
  name
    .toLowerCase()
    .replace(/[.']/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The key every spelling of a company shares: its name without INC, LLC and the like. */
export const plainKey = (name: string): string => tokens(name).filter((w) => !DROPPED.has(w)).join(' ');

/** The key of one exact spelling: the plain key, then its ending when it has one. */
export function exactKey(name: string): string {
  const words = tokens(name);
  const ending = [...words].reverse().find((w) => ENDINGS.has(w));
  return [plainKey(name), ending ? ENDINGS.get(ending) : ''].filter(Boolean).join(' ');
}

/** Plain keys that more than one company is billed under. */
let apart = new Set<string>();

/** Set from the names of every broker billed so far: a plain key with two or more exact keys is split. */
export function setSplitBrokers(names: string[]): void {
  const found = new Map<string, Set<string>>();
  for (const name of names) {
    const plain = plainKey(name);
    if (!plain) continue;
    found.set(plain, (found.get(plain) ?? new Set()).add(exactKey(name)));
  }
  apart = new Set([...found].filter(([, exact]) => exact.size > 1).map(([plain]) => plain));
}

/** The names that are split, for showing. */
export const splitBrokers = (): string[] => [...apart];

/**
 * A broker's key. Names that are split into several companies are filed under their exact spelling, so the
 * one without an ending keeps its key and the others get a key of their own.
 */
export function brokerKey(name: string): string {
  const plain = plainKey(name);
  return apart.has(plain) ? exactKey(name) : plain;
}

/** Whether two spellings are different companies: same name, split, with different endings. */
export function apartByEnding(a: string, b: string): boolean {
  const plain = plainKey(a);
  return plain !== '' && plain === plainKey(b) && apart.has(plain) && exactKey(a) !== exactKey(b);
}
