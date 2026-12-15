/**
 * Reading broker rate confirmations out of PDF text. Every broker lays theirs out differently, so these are
 * rules of thumb: a field that is not clearly labelled is reported as not found rather than guessed.
 */

import { apartByEnding } from '@/lib/brokerSplit';
import type { Reference } from '@/lib/stopTimes';

export interface PdfPage {
  file: string;
  page: number;
  lines: string[];
  /** Part of the carrier's own invoice, beyond its first page. */
  invoice?: boolean;
}

export interface Stop {
  type: 'pickup' | 'delivery';
  /** "City, ST" */
  place: string;
  zip: string;
  /** The facility, and its street, when they are written with the city. */
  name?: string;
  address?: string;
  /** The appointment: a date as YYYY-MM-DD, its time or window, and reference numbers written beside the stop. */
  date?: string;
  time?: string;
  refs?: Reference[];
}

export interface EmailDomain {
  domain: string;
  /** A free mail service such as gmail. */
  free: boolean;
  /** Looks like the carrier's own domain. */
  carrier: boolean;
}

export interface RateCon {
  /** `position` counts through its document, `number` through all the invoice's pages. */
  pages: { file: string; page: number; position: number; number: number }[];
  amount: number | null;
  /** The line the amount was read from. */
  amountLine: string | null;
  carrier: string | null;
  /** The broker's load (or order) number. */
  load: string | null;
  /** The company named in the letterhead. */
  broker: string | null;
  stops: Stop[];
  domains: EmailDomain[];
}

export const TITLE =
  /rate\s*(con\b|confirmation|agreement)|load\s*(confirmation|tender)|carrier\s*(rate\s*|load\s*)?confirmation|confirmation\s*(and|&)\s*rate|rate\s*(and|&)\s*load|carrier\s*dispatch\b|dispatch\s*(sheet|confirmation)/i;
/** Uploaded files are often named for what they are, e.g. "LoadConfirmation123_signed". */
const NAMED = /(load|rate)[\s_-]*conf|rate[\s_-]*con(?![a-z])/i;
const MONEY = /\$\s?\d|\d\.\d{2}\s*USD/i;
const COMPANY =
  /\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co|ltd|transport|transportation|trans|trucking|logistics|express|carriers?|freight|lines?|brokerage|worldwide)\b/i;

/** The carrier's own invoice to the broker, which often mentions the rate confirmation too. */
const isInvoicePage = (text: string) =>
  /bill(ed)?\s*to\b/i.test(text) && /invoice\s*(#|no\b|number|date)|\binvoice\b.*#/i.test(text);
/** An invoice page, unless it is headed as a rate confirmation (which may explain how to bill). */
export const isInvoiceCopy = (page: PdfPage) =>
  isInvoicePage(page.lines.join('\n')) && !TITLE.test(page.lines.slice(0, 6).join(' '));

/**
 * A receipt or delivery paper says so in a heading: a short line near the top. Payment terms that merely
 * mention "upon receipt of invoice" or ask for the proof of delivery do not count.
 */
/** Wording only a bill of lading or delivery receipt carries; two of them make a page one even without a heading. */
const PAPER_MARKS = [
  /seal\s*(number|#|no\b)/i,
  /shipper.?s?\s*signature/i,
  /received,?\s+subject\s+to/i,
  /freight\s+counted|trailer\s+loaded|trailer\s+counted/i,
  /\bpro\s*(number|#|no\b)/i,
  /signature\s+date/i,
  /bill\s+of\s+lading\s*(number|#|no\b)/i,
];
const looksLikePaper = (lines: string[]): boolean => {
  const text = lines.join('\n');
  return (
    PAPER_MARKS.filter((m) => m.test(text)).length >= 2 ||
    lines
      .slice(0, 8)
      .some(
        (line) =>
          line.length <= 45 &&
          /\b(bill of lading|proof of delivery|delivery receipt|packing (list|slip)|receipt)\b/i.test(line) &&
          !/\b(upon|of invoice|submit|send|require|must|within|and)\b/i.test(line)
      )
  );
};
/** Answers are kept per page: the same pages are asked about again and again while a batch is shown. */
const paperAnswers = new WeakMap<string[], boolean>();
export const isDeliveryPaper = (lines: string[]): boolean => {
  let known = paperAnswers.get(lines);
  if (known === undefined) {
    known = looksLikePaper(lines);
    paperAnswers.set(lines, known);
  }
  return known;
};

/**
 * A quick scan of one page: is it a rate confirmation (RC) or a bill of lading (BOL)? Headings, the file name
 * and the wording each add to a score. Only a clear winner is named; a page that could be either is null, so a
 * rate confirmation that merely tells the driver to bring the BOL is never taken for one.
 */
const BOL_HEADING = /bill\s+of\s+lading|straight\s+bill|\bB\/L\b|\bBOL\b/i;
const BOL_FILE = /(^|[^a-z])(bol|b[._-]?o[._-]?l|bill[\s_-]*of[\s_-]*lading|pod)([^a-z]|$)/i;
const BOL_WORDS = [/\bconsignee\b/i, /\bshipper\b/i, /\bnmfc\b|\bhazmat\b|\bhm\b/i, /no\.?\s*of\s*(pieces|pkgs|units|handling)|\bpallets?\b.*\bweight\b/i, /freight\s+charges?\s*(prepaid|collect)|\bprepaid\b|\bcollect\b/i, /carrier\s*signature|driver\s*signature|received\s+by/i];
const RC_WORDS = [/total\s+(carrier\s+)?(rate|pay|cost)|agreed\s+(rate|amount)|carrier\s+pay|line\s*haul|flat\s+rate/i, /\bdispatch\b/i, /\bbroker\b.*\bcarrier\b|\bcarrier\b.*\bbroker\b/is, /\bMC\s*(#|no\.?)?\s*:?\s*\d{4,}/i, /pick\s*-?\s*up.*deliver/is, /rate\s*(con|confirmation)/i];
export function scanKind(page: PdfPage): 'RC' | 'BOL' | null {
  const text = page.lines.join('\n');
  if (text.trim() === '') return null;
  const head = page.lines.slice(0, 8).join(' ');
  let rc = (TITLE.test(page.lines.slice(0, 6).join(' ')) ? 3 : 0) + (NAMED.test(page.file) ? 3 : 0);
  rc += RC_WORDS.filter((m) => m.test(text)).length;
  let bol = (BOL_HEADING.test(head) ? 3 : 0) + (BOL_FILE.test(page.file) ? 3 : 0);
  bol += PAPER_MARKS.filter((m) => m.test(text)).length + BOL_WORDS.filter((m) => m.test(text)).length;
  if (bol >= 3 && bol > rc) return 'BOL';
  if (rc >= 3 && rc > bol) return 'RC';
  return null;
}

/**
 * The pages in reading order, each with its document and place in it. The portal often splits one document
 * into a file per page ("name_1.pdf", "name_2.pdf"), so those are read as one document again.
 */
export function inReadingOrder(pages: PdfPage[]): { page: PdfPage; document: string; position: number }[] {
  const placed = pages.map((page) => {
    const part = /^(.*)_(\d{1,3})\.pdf$/i.exec(page.file);
    return { page, document: part ? part[1] : page.file, part: part ? Number(part[2]) : 0 };
  });
  // Documents stay in the order they came in; only the parts of each are sorted.
  const documents = [...new Set(placed.map((p) => p.document))];
  placed.sort(
    (a, b) => documents.indexOf(a.document) - documents.indexOf(b.document) || a.part - b.part || a.page.page - b.page.page
  );
  let position = 0;
  return placed.map(({ page, document }, index) => {
    position = index > 0 && placed[index - 1].document === document ? position + 1 : 1;
    return { page, document, position };
  });
}

/** The pages with any bill of lading moved to the end, for reading in the order that matters (the rate confirmation first). */
export const rateConFirst = (pages: PdfPage[]): PdfPage[] => [...pages.filter((p) => scanKind(p) !== 'BOL'), ...pages.filter((p) => scanKind(p) === 'BOL')];

/**
 * The rate confirmation: every page with text after the invoice. The first page of an invoice's documents is
 * always the invoice itself; a carrier with a longer invoice has its further pages flagged.
 */
export function rateConPages(pages: PdfPage[]): PdfPage[] {
  return inReadingOrder(pages)
    .slice(1)
    .map((p) => p.page)
    .filter((p) => !p.invoice && p.lines.some((line) => line.trim() !== ''));
}

/**
 * The rate confirmation pages in the order figures are looked for: titled ones, then the rest, and last any
 * that look like a receipt, delivery paper or copy of the invoice. A figure is taken from a later group only
 * when the earlier ones have none, so a lumper receipt's total does not replace the agreed rate.
 */
function valueGroups(pages: PdfPage[]): [titled: PdfPage[], plain: PdfPage[], other: PdfPage[]] {
  const all = rateConPages(pages);
  const titled = new Set(titledPages(pages));
  const other = (p: PdfPage) => isInvoiceCopy(p) || isDeliveryPaper(p.lines) || scanKind(p) === 'BOL';
  return [
    all.filter((p) => titled.has(p)),
    all.filter((p) => !titled.has(p) && !other(p)),
    all.filter((p) => !titled.has(p) && other(p)),
  ];
}

/** Every rate confirmation page, the most telling first. */
const valueAnswers = new WeakMap<PdfPage[], PdfPage[]>();
export const valuePages = (pages: PdfPage[]): PdfPage[] => {
  let known = valueAnswers.get(pages);
  if (!known) {
    // A bill of lading is left out whenever anything else was found: its emails and figures are not the broker's.
    const flat = valueGroups(pages).flat();
    known = flat.some((p) => scanKind(p) !== 'BOL') ? flat.filter((p) => scanKind(p) !== 'BOL') : flat;
    valueAnswers.set(pages, known);
  }
  return known;
};

/** Pages headed as a rate confirmation, and the pages that carry on after them. */
function titledPages(pages: PdfPage[]): PdfPage[] {
  const chosen: PdfPage[] = [];
  let following: { document: string; position: number; left: number } | null = null;
  for (const { page, document, position } of inReadingOrder(pages)) {
    const text = page.lines.join('\n');
    const usable = text.trim() !== '' && !isInvoiceCopy(page) && !isDeliveryPaper(page.lines) && scanKind(page) !== 'BOL';
    // A page headed as a rate confirmation, or from a file named as one, counts even when its figures come
    // on a later page.
    const headed = TITLE.test(page.lines.slice(0, 6).join(' ')) || NAMED.test(page.file);
    if (usable && /carrier/i.test(text) && (headed || (TITLE.test(text) && MONEY.test(text)))) {
      chosen.push(page);
      following = { document, position, left: 4 };
    } else if (usable && following && document === following.document && position === following.position + 1 && following.left > 0) {
      chosen.push(page);
      following = { document, position, left: following.left - 1 };
    } else {
      following = null;
    }
  }
  return chosen;
}

// ---- amount ----

/** Most telling label first. A bare "Total" counts only when it starts its line or follows a divider. */
const AMOUNT_LABELS = [
  // "Total Payments" alone is left out: receipts in the packet use it for what was paid, such as a lumper fee.
  /total\s+(carrier\s+)?(rate|pay|cost|charges?|amount|compensation|price)\b|total\s+carrier\s+payments?\b|total\s+agreed(\s+to)?(\s+charges)?|amount\s+to\s+invoice\b[^:|]*[:|]/i,
  /total\s*\(?\s*usd\s*\)?/i,
  /\b(agreed\s+(rate|amount)|carrier\s+(pay|rate|freight\s+pay)|grand\s+total|net\s+freight\s+charges|total\s+to\s+(be\s+)?paid)\b/i,
  /(^|\|)\s*total\s*(:|\||(?=\$))/i,
];
const NOT_AN_AMOUNT = /miles|weight|pieces|pallets?|cargo|insur|\bvalue\b|penalt|violation|\bfine\b/i;
/** "$1,050.00", "$5952.42", "USD 820.00" or "1,800.00 USD". */
const AMOUNT =
  /(?:(?:\$|\bUSD)\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?)|(?:\b(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})\s*USD\b)/i;

function toAmount(match: RegExpExecArray): number {
  const whole = match[1] ?? match[3];
  const cents = match[2] ?? match[4] ?? '';
  return Math.round(Number(`${whole.replace(/,/g, '')}${cents}`) * 100) / 100;
}

function findAmount(pages: PdfPage[]): { amount: number; line: string } | null {
  for (const label of AMOUNT_LABELS) {
    for (const page of pages) {
      for (let i = 0; i < page.lines.length; i += 1) {
        const line = page.lines[i];
        const at = label.exec(line);
        if (!at || NOT_AN_AMOUNT.test(line)) continue;
        // The figure follows its label, or sits alone on the next line.
        let match = AMOUNT.exec(line.slice(at.index));
        const next = page.lines[i + 1] ?? '';
        if (!match && /^\W*(\$|USD)?\s?[\d,]+(\.\d{2})?\s*(USD)?\W*$/i.test(next)) match = AMOUNT.exec(next);
        if (match && toAmount(match) > 0) return { amount: toAmount(match), line };
      }
    }
  }
  // A charges table headed "... | Total" often puts the total alone on the row under its charges.
  for (const page of pages) {
    const head = page.lines.findIndex((l) => /\|\s*total$/i.test(l));
    if (head < 0) continue;
    for (let i = head + 1; i < Math.min(page.lines.length, head + 15); i += 1) {
      const alone = /^(\$|USD)\s?[\d,]+\.\d{2}$/i.test(page.lines[i]) ? AMOUNT.exec(page.lines[i]) : null;
      // Only after at least one row of charges, so a stray figure under the heading is not taken.
      const rows = page.lines.slice(head + 1, i).filter((l) => /\|.*\$\s?[\d,]+\.\d{2}$/.test(l));
      if (alone && rows.length) return { amount: toAmount(alone), line: `${page.lines[i]} (total of the charges table)` };
    }
  }
  // Some tables leave the total unlabelled: it stands alone under an "Amount | Description | Total" table.
  for (const page of pages) {
    if (!page.lines.some((l) => /amount \| description \| total/i.test(l))) continue;
    for (let i = 0; i < page.lines.length - 1; i += 1) {
      const match = /^\$[\d,]+\.\d{2}$/.test(page.lines[i]) && page.lines[i + 1] === 'USD' ? AMOUNT.exec(page.lines[i]) : null;
      if (match) return { amount: toAmount(match), line: `${page.lines[i]} USD (under the charges table)` };
    }
  }
  return null;
}

// ---- load number ----

/**
 * An identifier with at least four digits in it, such as "5551234" or "T00123456", or one that opens with a digit
 * and letters, such as J.B. Hunt's "8KF9413".
 */
const ID = String.raw`([A-Z]{0,4}-?\d{4,}[A-Z0-9-]*|[A-Z]{1,4}-\d{3,}[A-Z0-9-]*|\d{1,2}[A-Z]{1,3}\d{3,}[A-Z0-9-]*)(?![\d/])`;
/** Most telling wording first: a "Load #" beats an order or PO number. */
const LOAD_LABELS = [
  String.raw`\bload\s*(?:#|number|no\.?)\s*[:|]?\s*#?\s*`,
  String.raw`\b(?:order|pro|route|trip|shipment)\s*(?:#|number|no\.?)\s*[:|]?\s*#?\s*`,
  String.raw`\border\b\s*[:|]?\s*#?\s*`,
  String.raw`\b(?:load\s*confirmation|confirmation)\b[^\d#]{0,20}#\s*`,
  String.raw`\bp\.?o\.?\s*(?:#|number|no\.?)\s*[:|]?\s*#?\s*`,
].map((label) => new RegExp(label + ID, 'i'));

function findLoad(pages: PdfPage[]): string | null {
  for (const label of LOAD_LABELS) {
    for (const page of pages) {
      for (const line of page.lines) {
        const match = label.exec(line);
        if (match) return match[1];
      }
    }
  }
  return null;
}

/** Whether the portal's load number appears on these pages, ignoring spaces and punctuation. */
export function numberMentioned(number: string, pages: PdfPage[]): boolean {
  const wanted = number.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (wanted.length < 4) return false;
  return pages.some((p) => p.lines.some((line) => line.toLowerCase().replace(/[^a-z0-9]/g, '').includes(wanted)));
}

// ---- names ----

const FILLER = new Set('llc inc incorporated corp corporation co ltd company dba the of and group services solutions usa'.split(' '));
const GENERIC = new Set('logistics transport transportation trans trucking freight express carrier carriers systems lines worldwide integrated global national american'.split(' '));

const words = (name: string) =>
  name
    .toLowerCase()
    .replace(/[.']/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !FILLER.has(w));
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** What to look for to recognise a company: its first two words together, or one distinctive word. */
function marks(name: string): string[] {
  const all = words(name);
  const out: string[] = [];
  if (all.length >= 2) out.push(all[0] + all[1]);
  const distinct = all.find((w) => w.length >= 5 && !GENERIC.has(w));
  if (distinct) out.push(distinct);
  if (all.length === 1) out.push(all[0]);
  return out;
}

/** Whether two spellings mean the same company. */
export function sameCompany(a: string, b: string): boolean {
  // "Trinity Logistics" and "Trinity Logistics INC" are two companies once both have been billed.
  if (apartByEnding(a, b)) return false;
  const [left, right] = [words(a).join(''), words(b).join('')];
  if (!left || !right) return false;
  // "3 ML" and "3ML TRANSPORTATION LLC": one name is the other's opening words, and what follows is only a generic word.
  const [wa, wb] = [words(a), words(b)];
  const [short, long] = wa.join('').length <= wb.join('').length ? [wa, wb] : [wb, wa];
  for (let k = 1; k < long.length; k++) {
    if (long.slice(0, k).join('') === short.join('') && short.join('').length >= 3 && long.slice(k).every((w) => GENERIC.has(w))) return true;
  }
  if (left === right || (Math.min(left.length, right.length) >= 6 && (left.includes(right) || right.includes(left)))) return true;
  return marks(a).some((m) => m.length >= 5 && squash(b).includes(m));
}

/** Whether the company is named anywhere on the pages, or owns one of the email domains. */
export function companyMentioned(name: string, pages: PdfPage[], domains: EmailDomain[]): boolean {
  const text = squash(pages.map((p) => p.lines.join(' ')).join(' ').replace(/[.']/g, ''));
  const wanted = marks(name).filter((m) => m.length >= 4);
  return wanted.some((m) => text.includes(m) || domains.some((d) => !d.free && squash(d.domain).includes(m)));
}

function findCarrier(pages: PdfPage[]): string | null {
  // "Carrier: 12345 Blue Road LLC", "Carrier | Blue Road LLC | Equipment", "Carrier Name: ...". A short number is part of the name ("015 Logistics Inc") unless a dash follows it.
  const label = /\bcarrier(?:\s+name)?\s*(?::|\|)\s*(?:\|\s*)?(?:#?\d{5,}\s*[-–]?\s*|#?\d{3,4}\s*[-–]\s*)?([^|:]{3,60})/gi;
  for (const page of pages) {
    for (const line of page.lines) {
      for (const match of line.matchAll(label)) {
        const name = match[1].replace(/\b(phone|contact|mc|dot|equipment|attn|fax)\b.*$/i, '').trim();
        if (COMPANY.test(name) && !/\b(information|signature|confirmation|must|shall|will|agrees?)\b/i.test(name)) return name;
      }
    }
  }
  return null;
}

function findBroker(first: PdfPage, carrierName: string | null): string | null {
  for (const line of first.lines.slice(0, 8)) {
    for (const part of line.split('|').map((p) => p.trim())) {
      if (part.length < 4 || part.length > 70 || !COMPANY.test(part)) continue;
      // Titles, labels and sentences are not letterheads.
      if (/:|@|www\.|confirmation|agreement|carrier|contact|please|must|page \d|\bpo\b|\bload\b|\border\b/i.test(part)) continue;
      if (carrierName && sameCompany(part, carrierName)) continue;
      return part;
    }
  }
  return null;
}

// ---- email domains ----

const FREE = /^(gmail|yahoo|outlook|hotmail|aol|icloud|live|msn|protonmail|comcast)\./i;

function findDomains(pages: PdfPage[], carrierName: string): EmailDomain[] {
  const found = new Set<string>();
  for (const page of pages) {
    for (const match of page.lines.join('\n').matchAll(/[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g)) {
      found.add(match[1].toLowerCase());
    }
  }
  const own = marks(carrierName).filter((m) => m.length >= 4);
  return [...found].sort().map((domain) => ({
    domain,
    free: FREE.test(domain),
    carrier: own.some((m) => squash(domain).includes(m)),
  }));
}

// ---- stops ----

const STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NL|NS|ON|PE|QC|SK';
const PLACE = new RegExp(`([A-Za-z][A-Za-z.'\\- ]{1,28}?)\\s*[,|]\\s*(${STATES})\\b\\.?(?:\\s+(\\d{5}))?`, 'g');
const PICKUP = /\b(shipper|ship\s*from|pick\s*-?\s*up|origin|load\s+at)\b|^\s*\d+\s+pick\b|\bpick\s*#?\s*\d\b|\bPU\s*\d\b|(?<![\w,])PU\b(?:\s*#?\d+)?\s*(?:[:|]|-\s|$)/i;
const DELIVERY = /\b(consignee|ship\s*to|receiver|delivery|deliver to|destination|drop\s*off|consignment)\b|^\s*\d+\s+drop\b|\bdrop\s*#?\s*\d\b|\bSO\s*\d\b|^\s*SO\s*(?:\||$)|\bdeliver\s*:|(?<![\w,])DEL\b(?:\s*#?\d+)?\s*(?:[:|]|-\s|$)/i;
/** Headings after which an address no longer belongs to a stop. */
const OTHER = /\b(bill(ing)?\s*to|freight\s*bill|bill\s*address|remit|payment|invoic|overnight|rate details|carrier information|terms and conditions)\b/i;
/** Office addresses (the broker's own, or where to send bills), not stops. */
const NOT_A_STOP = /p\.?\s*o\.?\s*box|\battn\b|\bbldg\b|\bsuite\b|\bste\b/i;

/** Headings of the carrier's or broker's own details: addresses under them are not stops. */
const PARTY = /^\s*(carrier|broker|dispatch(er)?|driver)\b[^|]{0,40}$/i;

/**
 * A load has at least one pickup and one delivery. When only one kind was found, the stops were most likely
 * mislabelled: the first of several deliveries is the pickup, the last of several pickups is the delivery.
 */
export function balanceStops(stops: Stop[]): Stop[] {
  if (stops.length < 2) return stops;
  const kinds = new Set(stops.map((s) => s.type));
  if (kinds.size > 1) return stops;
  return stops.map((s, i) => {
    if (kinds.has('delivery') && i === 0) return { ...s, type: 'pickup' as const };
    if (kinds.has('pickup') && i === stops.length - 1) return { ...s, type: 'delivery' as const };
    return s;
  });
}

/**
 * `loose`: used when headings gave no pickup or no delivery. Every place on the rate con counts, except the
 * letterhead, the carrier and the billing and carrier sections; the first is then the pickup and the last the delivery.
 */
function readStops(pages: PdfPage[], carrierName: string, loose: boolean): Stop[] {
  const own = carrierName ? marks(carrierName).filter((m) => m.length >= 4) : [];
  const stops: Stop[] = [];
  // Addresses in the letterhead are the broker's office, wherever else they are repeated.
  const offices = pages[0].lines.slice(0, 4).flatMap((line) => [...line.matchAll(PLACE)].map((m) => ({ state: m[2], zip: m[3] })));
  for (const page of pages) {
    let type: Stop['type'] | null = loose ? 'pickup' : null;
    let since = 0;
    let blocked = 0;
    for (const line of page.lines) {
      blocked -= 1;
      if (loose && type === null && blocked <= 0) type = 'pickup';
      // Only short lines are headings; long ones are instructions that merely mention a delivery.
      if (line.length < 90) {
        const pickup = PICKUP.exec(line);
        const delivery = DELIVERY.exec(line);
        if (OTHER.test(line)) {
          type = null;
          blocked = 6;
        }
        else if (pickup || delivery) {
          type = !delivery || (pickup && pickup.index <= delivery.index) ? 'pickup' : 'delivery';
          since = 0;
        } else if (PARTY.test(line)) {
          type = null;
          blocked = 6;
        }
      }
      const flat = own.length ? squash(line) : '';
      // The carrier's own name starts the carrier's address block, which is not a stop.
      if (own.length && !PICKUP.test(line) && !DELIVERY.test(line) && own.some((m) => flat.includes(m))) {
        type = null;
        blocked = 3;
        continue;
      }
      since += 1;
      // An address far below its heading probably belongs to something else.
      if (!type || (!loose && since > 10) || NOT_A_STOP.test(line)) continue;
      // A line naming the carrier is the carrier's own address.
      if (own.some((m) => flat.includes(m))) continue;
      for (const match of line.matchAll(PLACE)) {
        // Drop labels and street names that run into the city.
        const city = match[1]
          // A label has the city after it, so "Salt Lake City" keeps its last word.
          .replace(/^.*\b(address|city|location|lane|origin|destination|shipper|consignee|receiver)\b\s*(?=\S)/i, '')
          .replace(/^.*\s(rd|road|ave|avenue|blvd|dr|drive|hwy|pkwy|street|ln)\.?\s+/i, '')
          // "City, State, Zip DAYTON, OH" matches from the word "Zip".
          .replace(/^(zip(\s*code)?|to)\s+/i, '')
          .trim();
        if (city.length < 2 || /\b(miles?|before|after|from|between|via|near)\b/i.test(city)) continue;
        if (match[3] && offices.some((o) => o.zip === match[3] && o.state === match[2])) continue;
        const place = `${city.replace(/\b([A-Za-z])([A-Za-z']*)/g, (_w, a: string, b: string) => a.toUpperCase() + b.toLowerCase())}, ${match[2]}`;
        const zip = match[3] ?? '';
        const known = stops.find((s) => s.type === type && s.place === place);
        if (!known) stops.push({ type, place, zip });
        else if (!known.zip) known.zip = zip;
      }
    }
  }
  return balanceStops(tidyStops(stops));
}

/**
 * A place is one stop: it is not both a pickup and a delivery (the first reading stands), and a city that is only
 * the tail of another stop's city in the same state ("Nooka" in "Minooka") is a cut-off copy of it.
 */
export function tidyStops(stops: Stop[]): Stop[] {
  const split = (place: string) => {
    const at = place.lastIndexOf(',');
    return { city: place.slice(0, at).trim().toLowerCase(), state: place.slice(at + 1).trim() };
  };
  return stops.filter((stop, index) => {
    const mine = split(stop.place);
    return !stops.some((other, at) => {
      if (at === index) return false;
      const theirs = split(other.place);
      if (theirs.state !== mine.state) return false;
      if (theirs.city === mine.city) return at < index;
      return theirs.city.length > mine.city.length && theirs.city.endsWith(mine.city) && /[a-z]/.test(theirs.city[theirs.city.length - mine.city.length - 1] ?? '');
    });
  });
}

function findStops(pages: PdfPage[], carrierName = '', allowLoose = true): Stop[] {
  const stops = readStops(pages, carrierName, false);
  const both = (list: Stop[]) => list.some((s) => s.type === 'pickup') && list.some((s) => s.type === 'delivery');
  // Without headings every place counts, so only on rate con pages, never on a bill of lading or receipt.
  if (both(stops) || !allowLoose) return stops;
  const loose = readStops(pages, carrierName, true);
  const kept = stops.every((s) => loose.some((l) => l.place === s.place));
  return both(loose) && kept ? loose : stops;
}

/** Everything read from the rate confirmation among these pages, or null when no page after the first has text. */
export function extractRateCon(pages: PdfPage[], carrierName: string): RateCon | null {
  const all = rateConPages(pages);
  if (all.length === 0) return null;
  const groups = valueGroups(pages);
  const read = groups.flat();
  /** The first group of pages that has the value. */
  const first = <T,>(find: (group: PdfPage[]) => T | null): T | null =>
    groups.reduce<T | null>((found, group) => found ?? (group.length ? find(group) : null), null);
  const amount = first(findAmount);
  const carrier = first(findCarrier);
  const rateConOnly = [...groups[0], ...groups[1]];
  const order = inReadingOrder(pages);
  return {
    pages: all.map((page) => {
      const index = order.findIndex((p) => p.page === page);
      return { file: page.file, page: page.page, position: order[index].position, number: index + 1 };
    }),
    amount: amount?.amount ?? null,
    amountLine: amount?.line ?? null,
    carrier,
    load: first(findLoad),
    broker: findBroker(read[0], carrier ?? carrierName),
    // Delivery papers list addresses of their own, so they give stops only when nothing else is there.
    stops: findStops(rateConOnly.length ? rateConOnly : read, carrier ?? carrierName, rateConOnly.length > 0),
    // A bill of lading carries the shipper's and receiver's emails, not the broker's.
    domains: findDomains(read.some((p) => scanKind(p) !== 'BOL') ? read.filter((p) => scanKind(p) !== 'BOL') : read, carrierName),
  };
}

/**
 * Whether the text alone gave the rate, the load number and a pickup and a delivery: when it did, reading
 * the picture pages (slow) cannot add what matters.
 */
export function isRateConComplete(pages: PdfPage[]): boolean {
  try {
    const rc = extractRateCon(pages, '');
    return Boolean(rc && rc.amount != null && rc.load && rc.stops.some((s) => s.type === 'pickup') && rc.stops.some((s) => s.type === 'delivery'));
  } catch {
    return false;
  }
}
