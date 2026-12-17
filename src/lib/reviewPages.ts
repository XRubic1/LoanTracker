/**
 * Review window helpers: which kind of document each page of an invoice's packet is (invoice, rate con, BOL, other = unsure or a scan),
 * and which words on a page are what the batch check looks at (amount, load number, domains, stops, broker).
 */
import { inReadingOrder, isDeliveryPaper, isInvoiceCopy, scanKind, TITLE, type PdfPage, type RateCon } from '@/lib/rateCon';

export type PageKind = 'invoice' | 'rc' | 'bol' | 'other';

const BOL_FILE = /(^|[^a-z])(bol|b[._-]?o[._-]?l|bill[\s_-]*of[\s_-]*lading|pod)([^a-z]|$)/i;
const BOL_HEAD = /bill\s+of\s+lading|straight\s+bill|\bB\/L\b|\bBOL\b|proof\s+of\s+delivery/i;
/** The wording printed on a straight bill of lading, often the only part of a photographed one that reads well. */
const SHIPPING_ORDER = /this\s+shipping\s+order/i;
const RC_FILE = /(load|rate)[\s_-]*conf|rate[\s_-]*con(?![a-z])/i;

/** The kind of each page, in the order the pages were given. The first `invoiceLength` pages of the packet are the carrier's invoice. */
export function classifyPages(pages: (PdfPage & { /** A picture read by text recognition. */ scanned?: boolean })[], invoiceLength = 1): PageKind[] {
  const ordered = inReadingOrder(pages);
  const kinds = new Map<PdfPage, PageKind>();
  let previous: { document: string; kind: PageKind } | null = null;
  ordered.forEach(({ page, document }, index) => {
    let kind: PageKind;
    const hasText = page.lines.some((l) => l.trim() !== '');
    if (index < Math.max(1, invoiceLength) || page.invoice) kind = 'invoice';
    else if (hasText && isInvoiceCopy(page)) kind = 'invoice';
    // A page headed "Rate Confirmation" / "Load Confirmation" is the rate con, even when it also has shipper and consignee lines.
    else if (hasText && TITLE.test(page.lines.slice(0, 10).join(' ')) && !BOL_HEAD.test(page.lines.slice(0, 10).join(' '))) kind = 'rc';
    else {
      const scan = hasText ? scanKind(page) : null;
      if (scan === 'BOL' || (hasText && isDeliveryPaper(page.lines)) || SHIPPING_ORDER.test(page.lines.join(' '))) kind = 'bol';
      else if (scan === 'RC') kind = 'rc';
      else if (BOL_FILE.test(page.file)) kind = 'bol';
      else if (RC_FILE.test(page.file)) kind = 'rc';
      // A following page of the same file carries on. Not a picture after a rate con: that is usually the signed BOL.
      else if (previous && previous.document === document && (previous.kind === 'bol' || (previous.kind === 'rc' && !(page as { scanned?: boolean }).scanned))) kind = previous.kind;
      // Nothing says what this page is: leave it unsure ('other') so it shows up as a "?" to check, instead of hiding a BOL among the rate con pages.
      else kind = 'other';
    }
    kinds.set(page, kind);
    previous = { document, kind };
  });
  return pages.map((p) => kinds.get(p) ?? 'other');
}

export type MarkKind = 'carrier' | 'amount' | 'billed' | 'load' | 'domain' | 'stop' | 'broker' | 'invoice' | 'policy';

export const MARKS: Record<MarkKind, { label: string; color: string; key?: string }> = {
  load: { label: 'Load #', color: 'rgba(80,140,220,0.30)', key: '1' },
  amount: { label: 'Rate con amount', color: 'rgba(214,170,50,0.34)', key: '2' },
  carrier: { label: 'Carrier', color: 'rgba(60,165,155,0.28)', key: '3' },
  domain: { label: 'Email domain', color: 'rgba(165,115,170,0.26)', key: '4' },
  stop: { label: 'Pickup / delivery', color: 'rgba(200,135,80,0.26)', key: '5' },
  policy: { label: 'Asked for by a policy', color: 'rgba(250,204,21,0.45)', key: '7' },
  billed: { label: 'Billed amount', color: 'rgba(80,165,110,0.30)', key: '6' },
  broker: { label: 'Broker', color: 'rgba(135,115,190,0.22)' },
  invoice: { label: 'Invoice #', color: 'rgba(140,150,165,0.28)' },
};

export interface Term {
  kind: MarkKind;
  text: string;
}

export interface Mark {
  start: number;
  end: number;
  kind: MarkKind;
}

const moneyForms = (n: number): string[] => {
  const [whole, cents] = Math.abs(n).toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const forms = new Set([`${grouped}.${cents}`, `${whole}.${cents}`]);
  if (cents === '00') {
    forms.add(grouped);
    forms.add(whole);
  }
  return [...forms];
};

/** What to look for on the pages of one invoice: what the system billed and what the reader took from the rate con. */
export function termsFor(input: { rateCon: RateCon | null; billedAmount: number; invoiceNo: string; portalLoad?: string }): Term[] {
  const out: Term[] = [];
  const add = (kind: MarkKind, text: string | null | undefined, min = 3) => {
    const t = (text ?? '').trim().replace(/^#\s*/, '');
    if (t.length >= min) out.push({ kind, text: t });
  };
  const rc = input.rateCon;
  if (input.billedAmount > 0) for (const m of moneyForms(input.billedAmount)) add('billed', m);
  if (rc?.amount) for (const m of moneyForms(rc.amount)) add('amount', m);
  add('load', input.portalLoad);
  add('load', rc?.load);
  for (const d of rc?.domains ?? []) add('domain', d.domain, 4);
  for (const s of rc?.stops ?? []) {
    add('stop', s.place.split(',')[0], 4);
    add('stop', s.zip, 5);
  }
  add('broker', rc?.broker, 5);
  add('carrier', rc?.carrier, 5);
  return out;
}

const isWord = (c: string | undefined) => c !== undefined && /[A-Za-z0-9]/.test(c);
const isDigit = (c: string | undefined) => c !== undefined && /[0-9]/.test(c);
const isSep = (c: string | undefined) => c === ',' || c === '.';

/** Where the terms occur in one piece of page text. Earlier terms win where two overlap. */
export function findMarks(text: string, terms: Term[]): Mark[] {
  const lower = text.toLowerCase();
  const found: Mark[] = [];
  for (const term of terms) {
    const needle = term.text.toLowerCase();
    const numeric = term.kind === 'amount' || term.kind === 'billed';
    for (let from = 0; ; ) {
      const at = lower.indexOf(needle, from);
      if (at < 0) break;
      from = at + needle.length;
      const before = lower[at - 1];
      const after = lower[at + needle.length];
      let inside: boolean;
      if (numeric) {
        // A number is not the end or start of a longer number.
        inside = isDigit(before) || (isSep(before) && isDigit(lower[at - 2])) || isDigit(after) || (isSep(after) && isDigit(lower[at + needle.length + 1]));
      } else if (term.kind === 'domain') {
        inside = isWord(after);
      } else {
        inside = isWord(before) || isWord(after);
      }
      if (!inside) found.push({ start: at, end: at + needle.length, kind: term.kind });
    }
  }
  const kept: Mark[] = [];
  for (const m of found.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start))) {
    if (!kept.some((k) => m.start < k.end && m.end > k.start)) kept.push(m);
  }
  return kept;
}
