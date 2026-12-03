/**
 * What rate confirmations look like, learned by counting. This is NOT AI and there is no model or language
 * service behind it: it keeps counts of short phrases (headings and field labels) per kind of page, and the
 * detector compares those counts. No page text is ever kept, only phrases and numbers.
 *
 * Field labels (the words before a colon) are stored with a trailing ":" so they can be told apart from
 * headings; everything else about a phrase is 1 to 4 lowercase words.
 */
import type { ReadPage } from '@/lib/batchReading';
import type { PageKind, PageSample, PageSignal } from '@/lib/learningTypes';
import { inReadingOrder, numberMentioned } from '@/lib/rateCon';

export { recordSamples } from '@/lib/rateConProfileDb';

// ---------- labelling one invoice's pages ----------

// Local copies of the matchers in rateCon.ts, which does not export them.
const TITLE =
  /rate\s*(con\b|confirmation|agreement)|load\s*(confirmation|tender)|carrier\s*(rate\s*|load\s*)?confirmation|confirmation\s*(and|&)\s*rate|rate\s*(and|&)\s*load|carrier\s*dispatch\b|dispatch\s*(sheet|confirmation)/i;
const NAMED = /(load|rate)[\s_-]*conf|rate[\s_-]*con(?![a-z])/i;

const hasText = (lines: string[]) => lines.some((l) => l.trim() !== '');
const isTitled = (lines: string[]) => TITLE.test(lines.slice(0, 6).join(' '));
const isInvoiceText = (lines: string[]) => {
  const text = lines.join('\n');
  return /bill(ed)?\s*to\b/i.test(text) && /invoice\s*(#|no\b|number|date)|\binvoice\b.*#/i.test(text);
};
/** A receipt or delivery paper says so in a heading: a short line near the top. */
const isDeliveryHeading = (lines: string[]) =>
  lines
    .slice(0, 8)
    .some(
      (line) =>
        line.length <= 45 &&
        /\b(bill of lading|proof of delivery|delivery receipt|packing (list|slip)|receipt)\b/i.test(line) &&
        !/\b(upon|of invoice|submit|send|require|must|within|and)\b/i.test(line)
    );

/** What a bill of lading or delivery receipt carries; a page with several is one, headed as such or not. */
const BOL_MARKERS = [
  /bill\s*of\s*lading|\bb\/?o\/?l\b/i,
  /shipper'?s?\s*signature/i,
  /(receiver|consignee)'?s?\s*signature/i,
  /carrier\s*signature/i,
  /handling\s*units?/i,
  /seal\s*(number|no\b)/i,
  /pro\s*number/i,
  /trailer\s*(loaded|number)/i,
  /\bscac\b/i,
  /freight\s*(charge\s*)?terms/i,
];
const looksLikeBol = (lines: string[]) => {
  const text = lines.join('\n');
  return BOL_MARKERS.filter((m) => m.test(text)).length >= 4;
};

const MONEY = /(?:(?:\$|\bUSD)\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?)|(?:\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})\s*USD\b)|(?:\b(\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\b)/gi;

/** Whether the billed amount is written on the page as money. */
function amountOnPage(lines: string[], billed: number): boolean {
  if (!(billed > 0)) return false;
  for (const line of lines) {
    for (const m of line.matchAll(MONEY)) {
      const value = Number(m[0].replace(/[^0-9.]/g, ''));
      if (Math.abs(value - billed) < 0.005) return true;
    }
  }
  return false;
}

export interface SamplesInput {
  pages: ReadPage[];
  brokerKey: string;
  /** Pages in the carrier's own invoice, from the Batches page's invoice length. */
  invoicePages: number;
  /** What the portal billed. */
  billedAmount: number;
  /** The portal's load number, or empty. */
  portalLoad: string;
  /** Pages a person taught the reader from: a taught page is a rate con page. */
  taught?: ReadPage[];
  /** The broker's, carrier's and client's names: wording that holds one is a name, not a heading or field label. */
  names?: string[];
}

/**
 * What the pages of one invoice showed, as samples for learning. A page is a rate con only on a signal that
 * does not come from the guess being learned; one that is merely after the invoice stays `other`.
 * No page text leaves this function.
 */
export function samplesFrom(input: SamplesInput): PageSample[] {
  const order = inReadingOrder(input.pages);
  const inDocument = new Map<string, number>();
  for (const p of order) inDocument.set(p.document, (inDocument.get(p.document) ?? 0) + 1);
  const taught = input.taught ?? [];
  const invoiceCount = Math.max(1, Math.floor(input.invoicePages) || 1);
  const load = input.portalLoad.trim();

  return order.map(({ page, document }, index): PageSample => {
    const lines = page.lines;
    const text = hasText(lines);
    const base = {
      brokerKey: input.brokerKey,
      position: index + 1,
      documentPages: inDocument.get(document) ?? 1,
      hasText: text,
    };
    const done = (kind: PageKind, signals: PageSignal[]): PageSample => ({
      ...base,
      kind,
      signals,
      phrases: kind === 'other' && !text ? [] : phrasesOf(lines, input.names),
    });

    if (index < invoiceCount || page.invoice) return done('invoice', ['invoice_pages']);
    const wasTaught = taught.some((t) => t === page || (t.file === page.file && t.page === page.page));
    const titled = text && isTitled(lines);
    if (wasTaught) return done('rate_con', ['taught', ...(titled ? (['title'] as const) : [])]);
    // A copy of the invoice, unless it is headed as a rate confirmation (which may explain how to bill).
    if (text && !titled && isInvoiceText(lines)) return done('invoice', []);
    if (text && isDeliveryHeading(lines)) return done('delivery_paper', ['delivery_heading']);
    // A bill of lading in the middle of a rate con packet carries the load number and so looks like a rate con page,
    // but it is a delivery paper: it has several of a bill of lading's fields and is not headed as a rate con.
    if (text && !titled && looksLikeBol(lines)) return done('delivery_paper', ['delivery_heading']);

    const signals: PageSignal[] = [];
    if (text && amountOnPage(lines, input.billedAmount)) signals.push('amount');
    if (text && load && numberMentioned(load, [page])) signals.push('load');
    if (titled) signals.push('title');
    if (NAMED.test(page.file)) signals.push('file_name');
    return signals.length ? done('rate_con', signals) : done('other', []);
  });
}

// ---------- phrases ----------

/** Words that make a short line a heading or a field label. Without one, 2+ words could be a name. */
const LEXICON = new Set(
  (
    'rate confirmation agreement carrier load tender dispatch broker shipper consignee receiver pickup pick up drop delivery stop stops ' +
    'origin destination equipment driver truck trailer tractor commodity weight pieces pallets description charges charge freight ' +
    'linehaul line haul fuel accessorial accessorials total amount payment pay paid terms conditions instructions notes note special ' +
    'reference ref po bol number no # date time appointment window contact phone fax email address city state zip name mc dot ' +
    'detention lumper tonu invoice bill billing remit signature signed sign authorized authorised proof receipt lading packing list ' +
    'miles mileage temperature temp seal quantity qty units dispatcher agent customer order pro shipment trip route fee fees deposit ' +
    'advance quick factoring insurance cargo liability claims accept acceptance confirm details information summary requirements ' +
    'tracking check calls tarp hazmat team lane type mode status pod page revised original copy deadhead contract agreed ' +
    'additional charges services service days week hours hour location facility details appt eta pu del bols load# temp ' +
    'handling unit policy process required rep tms toll base sub all only used ordered ticket ' +
    'package packages heavy haul ltl power usage id counted grand nbr'
  ).split(' ')
);
const SMALL = new Set('and of to for the or a in on by &'.split(' '));
const MAX_PHRASES = 40;
const MAX_WORDS = 4;
const COMPANY_WORD = /\b(llc|inc|incorporated|corp|corporation|ltd|company)\b/;

/** Words that open a line naming a person: "contact Sam Smith", "driver Bojan". */
const PERSON_LEAD = new Set('contact driver dispatcher attn attention agent rep signed by from sent prepared'.split(' '));
/** A company or place word after an unknown word: "Republic Services", "Sysco Food Service". */
const COMPANY_TAIL = new Set('services service logistics transport transportation trucking group express foods food solutions supply lines'.split(' '));

/**
 * Whether a phrase probably holds a person's, company's or place's name next to a heading word. A heading word
 * alone is not enough to keep it: "contact sam smith" and "republic services" are names, "contact phone" is not.
 */
export function leaksName(words: string[]): boolean {
  const unknown = (w: string) => !LEXICON.has(w) && !SMALL.has(w) && w !== '&';
  if (words.length < 2) return false;
  if (PERSON_LEAD.has(words[0]) && words.slice(1).some(unknown)) return true;
  if (words.filter(unknown).length >= 2) return true;
  return words.some((w, i) => unknown(w) && i + 1 < words.length && COMPANY_TAIL.has(words[i + 1]));
}

const isKnown = (w: string) => LEXICON.has(w) || SMALL.has(w) || w === '&';
const LEXICON_WORDS = [...LEXICON];

/** Whether two words differ by one letter: swapped, missing or extra. */
function oneApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.slice(i) === long.slice(i + 1);
}

/**
 * A word as the scan most likely meant it: one letter off a heading word ("fhone" is "phone", "sighature" is
 * "signature"), or the start of a long one cut short ("informa"). Anything else stays as it is.
 */
function repairWord(word: string): string {
  if (isKnown(word) || word.length < 5) return word;
  const near = LEXICON_WORDS.find((l) => l.length >= 5 && oneApart(word, l));
  if (near) return near;
  const cut = LEXICON_WORDS.find((l) => l.length >= 8 && word.length >= 6 && l.startsWith(word) && l.length - word.length <= 4);
  return cut ?? word;
}

/** Two words read as one ("shippercounted", "railernumber"): a scan missed the space. */
const runTogether = (word: string) =>
  word.length >= 10 && !LEXICON.has(word) && LEXICON_WORDS.some((l) => l.length >= 4 && (word.startsWith(l) || word.endsWith(l)) && word.length - l.length >= 4);

const NOT_LABELS = new Set(['http', 'https', 'www', 'mailto', 'ftp']);

/**
 * A phrase as it should be counted, or null when it is not worth counting: scan typos mended, and left out when it
 * is a link, two words run together, a name (a heading must be all heading words; a field label may have one word
 * of its own, but not one from the broker's, carrier's or client's name in `names`).
 */
export function tidyPhrase(phrase: string, names: string[] = []): string | null {
  const label = phrase.endsWith(':');
  const text = phrase
    .replace(/:$/, '')
    .replace(/#(?=[a-z])/g, '# ')
    .replace(/\b(dll|bll|bil)(?= of lading\b)/, 'bill')
    .trim();
  if (!text) return null;
  const words = text.split(/\s+/).map(repairWord);
  if (words.length > MAX_WORDS || words.some((w) => NOT_LABELS.has(w) || runTogether(w))) return null;
  const unknown = words.filter((w) => !isKnown(w));
  // A heading is heading words; at most one short abbreviation ("rxo requirements", "special reqs") may be its own.
  if (!label && (unknown.length > 1 || unknown.some((w) => w.length > 4))) return null;
  const mine = new Set(names.flatMap((n) => n.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length >= 3));
  if (unknown.some((w) => mine.has(w))) return null;
  return `${words.join(' ')}${label ? ':' : ''}`;
}

/**
 * A normalised phrase (1 to 4 lowercase words) or null when the text is not safe to keep: it holds digits,
 * an email, money, a link, a phone number, a company or is longer than four words. `lexicon` demands a
 * known heading/field word, which keeps names of people and places out.
 */
export function normalisePhrase(raw: string, lexicon: 'always' | 'long' = 'always'): string | null {
  const text = raw.trim();
  if (text.length < 2 || text.length > 48) return null;
  if (/\d|@|\$|https?:|www\.|\.(com|net|org|us|biz)\b|[,;()[\]{}<>=*"]/i.test(text)) return null;
  const phrase = text
    .toLowerCase()
    .replace(/[-_/‐-―]/g, ' ')
    .replace(/\./g, ' ')
    .replace(/[^a-z#&' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = phrase.split(' ');
  if (!phrase || words.length > MAX_WORDS || phrase.length < 2) return null;
  if (COMPANY_WORD.test(phrase)) return null;
  if (words.some((w) => w.length > 20)) return null;
  const known = words.some((w) => LEXICON.has(w));
  if (!known && (lexicon === 'always' || words.length >= 2)) return null;
  if (leaksName(words)) return null;
  return phrase;
}

/** Title Case or ALL CAPS and not a sentence: how a heading is written. */
function headingCase(raw: string): boolean {
  if (/[.!?]$/.test(raw.trim())) return false;
  return raw
    .trim()
    .split(/\s+/)
    .every((w) => SMALL.has(w.toLowerCase()) || /^[A-Z#&]/.test(w));
}

/**
 * The phrases a page shows: headings (short Title Case lines or table cells) and field labels (the words
 * before a colon, kept with a trailing ":"), in the order they appear, at most 40, no repeats.
 * Values are never kept.
 */
export function phrasesOf(lines: string[], names: string[] = []): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null) => {
    const phrase = raw && tidyPhrase(raw, names);
    if (phrase && !seen.has(phrase) && found.length < MAX_PHRASES) {
      seen.add(phrase);
      found.push(phrase);
    }
  };
  for (const line of lines) {
    if (found.length >= MAX_PHRASES) break;
    for (const cell of line.split('|')) {
      const text = cell.trim();
      const colon = text.indexOf(':');
      if (colon > 0) {
        const label = normalisePhrase(text.slice(0, colon), 'long');
        if (label) add(`${label}:`);
      } else if (colon < 0 && text.length <= 40 && headingCase(text)) {
        add(normalisePhrase(text, 'always'));
      }
    }
  }
  return found;
}

/** A phrase as stored: lowercase words, the field-label colon allowed, nothing else. */
const STORED = /^[a-z#&' ]{2,60}:?$/;
export const isStoredPhrase = (phrase: string) =>
  STORED.test(phrase) &&
  phrase.replace(/:$/, '').trim().split(' ').length <= MAX_WORDS &&
  // Names saved by an earlier version are left out when counting.
  !leaksName(phrase.replace(/:$/, '').trim().split(' ')) &&
  tidyPhrase(phrase) !== null;

// ---------- the profile ----------

export const PAGE_KINDS: PageKind[] = ['rate_con', 'invoice', 'delivery_paper', 'other'];
/** Positions 1 to 9 each, then "10 or later". */
export const POSITION_SLOTS = 10;
/** The detector says nothing until it has learned from this many pages of a kind and of the others. */
export const MIN_LEARNED_PAGES = 20;
/** A broker's own layout is described once this many of its invoices have been learned from. */
export const BROKER_READY_INVOICES = 3;

export interface KindCounts {
  pages: number;
  withText: number;
  invoices: number;
}
export interface PhraseCounts {
  pages: number;
  invoices: number;
  /** Brokers whose pages showed it. */
  brokers: number;
}
export interface BrokerProfile {
  kinds: Record<PageKind, KindCounts>;
  /** Rate con layouts seen (by their opening wording) with the invoices that showed each. */
  layouts: Record<string, number>;
}
export interface RateConProfile {
  kinds: Record<PageKind, KindCounts>;
  /** Phrases per kind across brokers. Pages of kind `other` are unsure, so their wording is not kept. */
  phrases: Record<PageKind, Record<string, PhraseCounts>>;
  /** Pages by place in the packet, index 0 being the first page. */
  positions: Record<PageKind, number[]>;
  brokers: Record<string, BrokerProfile>;
}

const perKind = <T,>(make: () => T): Record<PageKind, T> => ({
  rate_con: make(),
  invoice: make(),
  delivery_paper: make(),
  other: make(),
});
const noCounts = (): KindCounts => ({ pages: 0, withText: 0, invoices: 0 });

export const emptyProfile = (): RateConProfile => ({
  kinds: perKind(noCounts),
  phrases: perKind(() => ({})),
  positions: perKind(() => new Array<number>(POSITION_SLOTS).fill(0)),
  brokers: {},
});

/** The counts to add: the same rows the database keeps (see migration 20261202120000_rate_con_profile.sql). */
export interface ProfileRows {
  stats: { kind: PageKind; broker_key: string; pages: number; with_text: number; invoices: number }[];
  phrases: { kind: PageKind; broker_key: string; phrase: string; pages: number; invoices: number }[];
  positions: { kind: PageKind; position: number; pages: number }[];
  layouts: { broker_key: string; layout: string; invoices: number }[];
}

/** FNV-1a, 32 bits: a short fingerprint, not a secret. */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A rate con's layout: its first five phrases as a set. Pages that open the same way share one. */
export function layoutOf(phrases: string[]): string | null {
  const opening = phrases.slice(0, 5);
  return opening.length >= 3 ? fingerprint([...opening].sort().join('|')) : null;
}

/**
 * Add up one invoice's samples (all of them from the same invoice) into counts. Nothing but counts and
 * phrases comes out; phrases that are not safe to keep are dropped here too, whatever the caller sent.
 */
export function aggregate(samples: PageSample[]): ProfileRows {
  const stats = new Map<string, ProfileRows['stats'][number]>();
  const phrases = new Map<string, ProfileRows['phrases'][number]>();
  const positions = new Map<string, ProfileRows['positions'][number]>();
  const layouts = new Map<string, ProfileRows['layouts'][number]>();
  const firstRateCon = new Map<string, PageSample>();

  for (const s of samples) {
    if (!s.brokerKey) continue;
    const key = JSON.stringify([s.kind, s.brokerKey]);
    const stat = stats.get(key) ?? { kind: s.kind, broker_key: s.brokerKey, pages: 0, with_text: 0, invoices: 1 };
    stat.pages += 1;
    stat.with_text += s.hasText ? 1 : 0;
    stats.set(key, stat);

    const slot = Math.min(Math.max(Math.floor(s.position) || 1, 1), POSITION_SLOTS);
    const at = positions.get(`${s.kind}:${slot}`) ?? { kind: s.kind, position: slot, pages: 0 };
    at.pages += 1;
    positions.set(`${s.kind}:${slot}`, at);

    if (s.kind === 'other') continue;
    const safe = [...new Set(s.phrases.filter(isStoredPhrase))].slice(0, MAX_PHRASES);
    for (const phrase of safe) {
      const k = JSON.stringify([s.kind, s.brokerKey, phrase]);
      const row = phrases.get(k) ?? { kind: s.kind, broker_key: s.brokerKey, phrase, pages: 0, invoices: 1 };
      row.pages += 1;
      phrases.set(k, row);
    }
    if (s.kind === 'rate_con') {
      const before = firstRateCon.get(s.brokerKey);
      if (!before || s.position < before.position) firstRateCon.set(s.brokerKey, { ...s, phrases: safe });
    }
  }
  for (const [brokerKey, s] of firstRateCon) {
    const layout = layoutOf(s.phrases);
    if (layout) layouts.set(`${brokerKey}:${layout}`, { broker_key: brokerKey, layout, invoices: 1 });
  }
  return {
    stats: [...stats.values()],
    phrases: [...phrases.values()],
    positions: [...positions.values()],
    layouts: [...layouts.values()],
  };
}

/**
 * A profile from rows of counts, as the database holds them or `aggregate` makes them. Rows must be one per
 * kind, broker and phrase; the `brokers` count of a phrase is the number of broker rows it came from.
 */
export function profileFromRows(rows: ProfileRows): RateConProfile {
  const profile = emptyProfile();
  const broker = (key: string) => (profile.brokers[key] ??= { kinds: perKind(noCounts), layouts: {} });
  for (const r of rows.stats) {
    if (!(r.kind in profile.kinds)) continue;
    for (const counts of [profile.kinds[r.kind], broker(r.broker_key).kinds[r.kind]]) {
      counts.pages += Number(r.pages);
      counts.withText += Number(r.with_text);
      counts.invoices += Number(r.invoices);
    }
  }
  // Phrases saved by earlier versions are tidied as they are counted: scan typos joined to the real wording, and
  // names (the broker's among them, which the key spells) and links left out.
  const brokersOf = new Map<string, Set<string>>();
  for (const r of rows.phrases) {
    if (!(r.kind in profile.phrases)) continue;
    const phrase = tidyPhrase(r.phrase, [r.broker_key]);
    if (!phrase || !isStoredPhrase(phrase)) continue;
    const row = (profile.phrases[r.kind][phrase] ??= { pages: 0, invoices: 0, brokers: 0 });
    row.pages += Number(r.pages);
    row.invoices += Number(r.invoices);
    const seen = brokersOf.get(`${r.kind}|${phrase}`) ?? new Set<string>();
    if (!seen.has(r.broker_key)) row.brokers += 1;
    seen.add(r.broker_key);
    brokersOf.set(`${r.kind}|${phrase}`, seen);
  }
  for (const r of rows.positions) {
    if (!(r.kind in profile.positions)) continue;
    const slot = Math.min(Math.max(Number(r.position), 1), POSITION_SLOTS) - 1;
    profile.positions[r.kind][slot] += Number(r.pages);
  }
  for (const r of rows.layouts) {
    const layouts = broker(r.broker_key).layouts;
    layouts[r.layout] = (layouts[r.layout] ?? 0) + Number(r.invoices);
  }
  return profile;
}

// ---------- the detector ----------

export interface PageGuess {
  kind: PageKind;
  /** 0 to 1. Counts of wording are not proof: treat it as a rough measure. */
  confidence: number;
  why: string[];
  /** False when too little has been learned to say anything. */
  enough: boolean;
}

const GUESSABLE: PageKind[] = ['rate_con', 'invoice', 'delivery_paper'];
const KIND_NAME: Record<PageKind, string> = {
  rate_con: 'rate con',
  invoice: 'invoice',
  delivery_paper: 'delivery paper',
  other: 'other',
};
const SURE = 2;
const pct = (n: number, of: number) => `${Math.round((100 * n) / Math.max(of, 1))}%`;
const nameOf = (phrase: string) => (phrase.endsWith(':') ? `the field "${phrase.slice(0, -1)}"` : `the heading "${phrase}"`);

/**
 * What a page most likely is, by comparing how often its headings and field labels showed on each kind of
 * page learned so far (log-odds of one kind against the other kinds). This is counting, not understanding;
 * a page with no text, or with no wording seen before, is left `other`.
 */
export function classifyPage(page: { lines: string[] }, profile: RateConProfile): PageGuess {
  const learned = (k: PageKind) => profile.kinds[k].pages;
  const restOf = (k: PageKind) => GUESSABLE.filter((o) => o !== k).reduce((sum, o) => sum + learned(o), 0);
  const scored = GUESSABLE.filter((k) => learned(k) >= MIN_LEARNED_PAGES && restOf(k) >= MIN_LEARNED_PAGES);
  if (!scored.includes('rate_con')) {
    return {
      kind: 'other',
      confidence: 0,
      enough: false,
      why: [
        `Not enough learned yet: ${learned('rate_con')} rate con pages and ${restOf('rate_con')} other pages so far, and ${MIN_LEARNED_PAGES} of each are needed.`,
      ],
    };
  }
  const phrases = phrasesOf(page.lines);
  let best: { kind: PageKind; odds: number; top: { phrase: string; weight: number; a: number; b: number }[] } | null = null;
  let known = 0;
  for (const kind of scored) {
    const others = GUESSABLE.filter((o) => o !== kind);
    const n = learned(kind);
    const rest = restOf(kind);
    let odds = 0;
    const top: { phrase: string; weight: number; a: number; b: number }[] = [];
    for (const phrase of phrases) {
      const a = profile.phrases[kind][phrase]?.pages ?? 0;
      const b = others.reduce((sum, o) => sum + (profile.phrases[o][phrase]?.pages ?? 0), 0);
      // Wording seen on fewer than two pages in all says nothing yet.
      if (a + b < 2) continue;
      const weight = Math.log((a + 1) / (n + 2)) - Math.log((b + 1) / (rest + 2));
      odds += weight;
      top.push({ phrase, weight, a: a / n, b: b / rest });
    }
    if (kind === 'rate_con') known = top.length;
    if (!best || odds > best.odds) best = { kind, odds, top: top.sort((x, y) => y.weight - x.weight) };
  }
  if (known === 0 || !best) {
    return {
      kind: 'other',
      confidence: 0,
      enough: true,
      why: ['None of this page\'s headings or field labels have been learned, so it is left as other (a picture-only page cannot be judged).'],
    };
  }
  const sure = 1 / (1 + Math.exp(-best.odds));
  if (best.odds < SURE) {
    return {
      kind: 'other',
      confidence: Math.min(0.99, Math.max(0.01, 1 - sure)),
      enough: true,
      why: [`Its wording does not clearly match any kind learned (best was ${KIND_NAME[best.kind]}, not sure enough).`],
    };
  }
  return {
    kind: best.kind,
    confidence: Math.min(0.99, sure),
    enough: true,
    why: best.top
      .slice(0, 4)
      .filter((t) => t.weight > 0)
      .map(
        (t) => `${nameOf(t.phrase)} is on ${pct(t.a, 1)} of ${KIND_NAME[best.kind]} pages learned and ${pct(t.b, 1)} of the others`
      ),
  };
}

// ---------- describing it ----------

export interface UsualPhrase {
  phrase: string;
  /** Share of learned rate con pages that showed it, 0 to 1. */
  share: number;
  pages: number;
}
export interface ProfileSummary {
  enough: boolean;
  /** Invoices with a rate con learned from, and the pages that made. */
  rateCons: number;
  pages: number;
  headings: UsualPhrase[];
  fields: UsualPhrase[];
  /** Wording that shows on rate cons far more than on other pages: how to tell one. */
  telltale: UsualPhrase[];
  /** Share of rate con pages (0 to 1) by place in the packet, first page first. */
  positions: number[];
  /** The packet page a rate con most often starts on, 1-based, or null. */
  usualPosition: number | null;
  /** Share of rate con pages with no text, 0 to 1. */
  scanShare: number;
  brokers: { brokerKey: string; rateCons: number; layouts: number; /** Enough rate cons to describe its layout. */ ready: boolean }[];
  /** Pages that were not recognised as a rate con, an invoice or a delivery paper. */
  other: { pages: number; withText: number; usualPosition: number | null };
  /** The summary in plain sentences. */
  sentences: string[];
}

const join = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const quoted = (items: UsualPhrase[]) => items.map((i) => `"${i.phrase.replace(/:$/, '')}"`);

/** A plain-words summary of what a rate con usually contains. */
export function describeProfile(profile: RateConProfile): ProfileSummary {
  const rc = profile.kinds.rate_con;
  const rest = profile.kinds.invoice.pages + profile.kinds.delivery_paper.pages;
  const entries = Object.entries(profile.phrases.rate_con).map(([phrase, c]) => ({
    phrase,
    pages: c.pages,
    share: rc.pages ? c.pages / rc.pages : 0,
  }));
  const top = (list: UsualPhrase[], n: number) => [...list].sort((a, b) => b.pages - a.pages || a.phrase.localeCompare(b.phrase)).slice(0, n);
  const headings = top(entries.filter((e) => !e.phrase.endsWith(':')), 12);
  const fields = top(entries.filter((e) => e.phrase.endsWith(':')), 12);
  const telltale = entries
    .filter((e) => e.pages >= 2 && e.share >= 0.2)
    .map((e) => {
      const elsewhere = (['invoice', 'delivery_paper'] as const).reduce((s, k) => s + (profile.phrases[k][e.phrase]?.pages ?? 0), 0);
      return { ...e, lift: e.share / ((elsewhere + 1) / (rest + 2)) };
    })
    .filter((e) => e.lift >= 3)
    .sort((a, b) => b.lift - a.lift)
    .slice(0, 8);
  const slots = profile.positions.rate_con;
  const positions = slots.map((n) => (rc.pages ? n / rc.pages : 0));
  const most = Math.max(...slots);
  const usualPosition = most > 0 ? slots.indexOf(most) + 1 : null;
  const scanShare = rc.pages ? (rc.pages - rc.withText) / rc.pages : 0;
  const brokers = Object.entries(profile.brokers)
    .filter(([, b]) => b.kinds.rate_con.pages > 0)
    .map(([brokerKey, b]) => ({
      brokerKey,
      rateCons: b.kinds.rate_con.invoices,
      layouts: Object.keys(b.layouts).length,
      ready: b.kinds.rate_con.invoices >= BROKER_READY_INVOICES,
    }))
    .sort((a, b) => b.rateCons - a.rateCons || a.brokerKey.localeCompare(b.brokerKey));

  const sentences: string[] = [];
  const enough = rc.pages >= MIN_LEARNED_PAGES && rest >= MIN_LEARNED_PAGES;
  if (rc.pages === 0) {
    sentences.push('Nothing has been learned yet.');
  } else {
    sentences.push(
      `Learned from ${rc.invoices} invoice${rc.invoices === 1 ? '' : 's'} with a rate con (${rc.pages} page${rc.pages === 1 ? '' : 's'}), by counting wording, not by AI.`
    );
    if (!enough) {
      const needRc = Math.max(0, MIN_LEARNED_PAGES - rc.pages);
      const needRest = Math.max(0, MIN_LEARNED_PAGES - rest);
      const plural = (n: number, what: string) => `${n} more ${what}${n === 1 ? '' : 's'}`;
      const togo = [needRc && plural(needRc, 'rate con page'), needRest && plural(needRest, 'invoice or delivery page')].filter(Boolean).join(' and ');
      sentences.push(
        `That is not enough yet: ${MIN_LEARNED_PAGES} rate con pages and ${MIN_LEARNED_PAGES} invoice or delivery pages are needed before pages are judged${togo ? ` (${togo} to go)` : ''}.`
      );
    }
    const usualHeadings = headings.filter((h) => h.share >= 0.3).slice(0, 6);
    const usualFields = fields.filter((f) => f.share >= 0.3).slice(0, 8);
    if (usualHeadings.length) sentences.push(`A rate con usually has the headings ${join(quoted(usualHeadings))}.`);
    if (usualFields.length) sentences.push(`It usually has the fields ${join(quoted(usualFields))}.`);
    if (telltale.length) sentences.push(`Wording that mostly shows on rate cons and rarely on other pages: ${join(quoted(telltale.slice(0, 5)))}.`);
    if (usualPosition) {
      sentences.push(
        `It most often sits at page ${usualPosition === POSITION_SLOTS ? `${POSITION_SLOTS} or later` : usualPosition} of the packet (${Math.round(100 * positions[usualPosition - 1])}% of its pages).`
      );
    }
    sentences.push(
      scanShare > 0
        ? `${Math.round(100 * scanShare)}% of its pages are scans with no text. Those are only recognised from the file name or by being taught.`
        : 'None of its pages so far were scans without text.'
    );
    if (brokers.length) {
      const many = brokers.filter((b) => b.layouts > 1).length;
      sentences.push(`${brokers.length} broker${brokers.length === 1 ? '' : 's'} seen; ${many} use${many === 1 ? 's' : ''} more than one layout.`);
      const ready = brokers.filter((b) => b.ready).length;
      sentences.push(
        `${ready} of ${brokers.length} ${brokers.length === 1 ? 'has' : 'have'} ${BROKER_READY_INVOICES} or more rate cons learned from, enough to describe that broker's own layout.`
      );
    }
  }
  const otherSlots = profile.positions.other;
  const mostOther = Math.max(...otherSlots);
  const other = {
    pages: profile.kinds.other.pages,
    withText: profile.kinds.other.withText,
    usualPosition: mostOther > 0 ? otherSlots.indexOf(mostOther) + 1 : null,
  };
  if (other.pages > 0) {
    sentences.push(
      `${other.pages} page${other.pages === 1 ? ' was' : 's were'} not recognised as a rate con, invoice or delivery paper${other.usualPosition ? `, most often page ${other.usualPosition === POSITION_SLOTS ? `${POSITION_SLOTS} or later` : other.usualPosition}` : ''}; ${other.pages - other.withText} of them had no text. Their wording is not kept.`
    );
  }
  return { enough, rateCons: rc.invoices, pages: rc.pages, headings, fields, telltale, positions, usualPosition, scanShare, brokers, other, sentences };
}
