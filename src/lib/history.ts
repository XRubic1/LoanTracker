/**
 * What a broker's paid invoices have in common (email domains, load number format, logo), and how an invoice
 * still open differs from that. History only describes and flags: it approves nothing.
 */
import type { CarrierBroker, PortalInvoice } from '@/lib/portalUpload';
import { describeShape, loadShape } from '@/lib/brokerKnowledge';
import { resemblance, type FoundDomain } from '@/lib/brokerDomains';
import { brokerKey } from '@/lib/rateConRules';

/** The upload function keeps at most this many invoices of a search (the newest, for a search of the last year). */
export const SEARCH_LIMIT = 100;

const newest = (a: PortalInvoice, b: PortalInvoice) =>
  (b.invoiceDate ?? '').localeCompare(a.invoiceDate ?? '') || b.invoiceKey - a.invoiceKey;

/**
 * The brokers a client billed, each once: names that are the same broker written differently ("ACME LLC",
 * "Acme, Inc.") are added together. The most common spelling is kept, and the biggest come first.
 */
export function mergeCarrierBrokers(list: CarrierBroker[]): CarrierBroker[] {
  const merged = new Map<string, CarrierBroker & { top: number }>();
  for (const broker of list) {
    const key = brokerKey(broker.name);
    if (!key) continue;
    const seen = merged.get(key);
    if (!seen) {
      merged.set(key, { ...broker, top: broker.invoices });
      continue;
    }
    seen.invoices += broker.invoices;
    if (broker.latest && (!seen.latest || broker.latest > seen.latest)) seen.latest = broker.latest;
    if (broker.invoices > seen.top) {
      seen.name = broker.name;
      seen.top = broker.invoices;
    }
  }
  return [...merged.values()]
    .map(({ top: _top, ...broker }) => broker)
    .sort((a, b) => b.invoices - a.invoices || a.name.localeCompare(b.name));
}

/** Paid invoices older than this many months are left out: how a broker pays and writes changes over time. */
export const PAID_MONTHS = 6;

/** The first day, as the portal's dates are written (YYYY-MM-DD), whose paid invoices still count. */
export function paidSince(today: Date = new Date()): string {
  const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - PAID_MONTHS, today.getUTCDate()));
  return day.toISOString().slice(0, 10);
}

/**
 * One broker's invoices from a search by name, split by whether anything is still owed (a closed invoice shows
 * no balance). The portal matches part of a name, so only this broker's are kept; `others` holds the other
 * names the search found. Paid invoices older than six months are counted in `older` and set aside.
 */
export function splitInvoices(found: PortalInvoice[], broker: string, today: Date = new Date()) {
  const key = brokerKey(broker);
  const since = paidSince(today);
  const mine = found.filter((i) => brokerKey(i.debtorName) === key).sort(newest);
  const closed = mine.filter((i) => i.amount > 0 && i.balance < 0.005);
  // An invoice with no date cannot be shown too old, so it stays.
  const recent = closed.filter((i) => !i.invoiceDate || i.invoiceDate >= since);
  return {
    paid: recent,
    older: closed.length - recent.length,
    open: mine.filter((i) => i.balance >= 0.005),
    others: [...new Map(found.filter((i) => brokerKey(i.debtorName) !== key).map((i) => [brokerKey(i.debtorName), i.debtorName])).values()].sort(),
  };
}

/** What one invoice shows. */
export interface Evidence {
  invoiceKey: number;
  invoiceNo: string;
  /** The load number as the portal has it. */
  load: string;
  /** Whether the rate confirmation had text to read. */
  read: boolean;
  /**
   * Why there was no rate con text: the documents could not be downloaded or opened, the pages after the invoice
   * are pictures, or there is no page after the invoice.
   */
  why?: 'download' | 'scan' | 'none';
  /** Domains on the rate confirmation, leaving out the carrier's own. */
  domains: FoundDomain[];
  /** Whether the broker's saved logo is there; null when it was not looked for. */
  logo: boolean | null;
  /** What was billed, and the amount read on the rate confirmation (null when none was found). */
  amount?: { billed: number; read: number | null };
}

export interface Usual {
  value: string;
  invoices: number;
  /** An invoice number (for a domain) or a load number (for a format) that shows it. */
  example: string;
}

export interface History {
  /** Paid invoices whose rate confirmation was read. */
  read: number;
  domains: Usual[];
  formats: Usual[];
  logo: { checked: number; seen: number };
  /** How many paid rate cons gave an amount, and how many of those equal what was billed. */
  amounts: { read: number; matching: number };
}

function tally(items: { value: string; example: string }[]): Usual[] {
  const found = new Map<string, Usual>();
  for (const { value, example } of items) {
    const known = found.get(value);
    if (known) known.invoices += 1;
    else found.set(value, { value, invoices: 1, example });
  }
  return [...found.values()].sort((a, b) => b.invoices - a.invoices || a.value.localeCompare(b.value));
}

/** `loads` are the load numbers of every paid invoice, whether or not its documents were read. */
export function summarise(paid: Evidence[], loads: string[]): History {
  const read = paid.filter((p) => p.read);
  const looked = paid.filter((p) => p.logo != null);
  return {
    read: read.length,
    domains: tally(read.flatMap((p) => [...new Set(p.domains.map((d) => d.domain))].map((value) => ({ value, example: p.invoiceNo })))),
    formats: tally(
      loads.flatMap((load) => {
        const value = loadShape(load);
        return value ? [{ value, example: load.trim() }] : [];
      })
    ),
    logo: { checked: looked.length, seen: looked.filter((p) => p.logo).length },
    amounts: {
      read: read.filter((p) => p.amount?.read != null).length,
      matching: read.filter((p) => p.amount?.read != null && sameAmount(p.amount.billed, p.amount.read)).length,
    },
  };
}

export interface Finding {
  /** `bad`: looks like an imitation. `warn`: unlike the history, worth a look. */
  tone: 'bad' | 'warn';
  text: string;
}

const sameAmount = (a: number, b: number) => Math.round(a * 100) === Math.round(b * 100);
const dollars = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Billing set against the rate con: more than agreed is the serious direction. */
function amountFinding(amount: Evidence['amount'], paid: History['amounts']): Finding[] {
  if (!amount) return [];
  // Where paid invoices' amounts mostly differ from their billing, the reading is at fault, not the invoice.
  if (paid.read > 0 && paid.matching * 2 < paid.read) {
    if (amount.read != null && sameAmount(amount.billed, amount.read)) return [];
    return [
      {
        tone: 'warn',
        text: `The amount reading looks wrong for this broker (equal to the billing on ${paid.matching} of ${paid.read} paid). Teach it where it is.`,
      },
    ];
  }
  if (amount.read == null) return [{ tone: 'warn', text: 'No amount found on the rate con. Teach it where it is.' }];
  if (sameAmount(amount.billed, amount.read)) return [];
  const more = amount.billed > amount.read;
  return [
    {
      tone: more ? 'bad' : 'warn',
      text: `Billed ${dollars(amount.billed)}, rate con ${dollars(amount.read)} (billed ${dollars(Math.abs(amount.billed - amount.read))} ${more ? 'more' : 'less'})`,
    },
  ];
}

/** What is said when there was no rate con text to compare. */
export const WHY = {
  download: 'The documents could not be downloaded or opened',
  scan: 'The rate con is a scan, so there is no text to read. Only a logo can be checked.',
  none: 'No page after the invoice, so no rate con is on this invoice',
} as const;

const onPaid = (count: number) => `on ${count} paid invoice${count === 1 ? '' : 's'}`;

/**
 * How an open invoice differs from the paid ones. Empty when nothing does. A domain a person approved is not
 * questioned for being new.
 */
export function compare(open: Evidence, history: History, approved: string[] = []): Finding[] {
  const findings: Finding[] = [];
  if (open.load && history.formats.length > 0) {
    const shape = loadShape(open.load);
    if (!shape || !history.formats.some((f) => f.value === shape)) {
      findings.push({
        tone: 'warn',
        text: `Load # ${open.load} is unlike paid ones (usually ${describeShape(history.formats[0].value)})`,
      });
    }
  }
  if (!open.read) return [...findings, { tone: 'warn', text: WHY[open.why ?? 'none'] }];
  findings.push(...amountFinding(open.amount, history.amounts));
  if (history.read === 0) return findings;
  const known = new Set(history.domains.map((d) => d.value));
  for (const found of open.domains) {
    if (known.has(found.domain) || approved.includes(found.domain)) continue;
    const imitated = history.domains
      .map((usual) => ({ usual, why: resemblance(found, usual.value, true) }))
      .find((m) => m.why);
    findings.push(
      imitated
        ? {
            tone: 'bad',
            text: `${found.domain} looks like ${imitated.usual.value} (${onPaid(imitated.usual.invoices)}): ${imitated.why}`,
          }
        : { tone: 'warn', text: `${found.domain} was never on a paid invoice` }
    );
  }
  // A domain on most paid rate cons is expected on a new one.
  const main = history.domains[0];
  if (main && main.invoices * 2 >= history.read && !open.domains.some((d) => known.has(d.domain) || approved.includes(d.domain))) {
    findings.push({ tone: 'warn', text: `The usual domain ${main.value} is not on this rate con` });
  }
  if (open.logo === false && history.logo.checked > 0 && history.logo.seen * 2 >= history.logo.checked) {
    findings.push({ tone: 'warn', text: 'The broker’s logo, usual on paid invoices, was not found' });
  }
  return findings;
}
