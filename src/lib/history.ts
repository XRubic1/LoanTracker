/**
 * What a broker's paid invoices have in common (email domains, load number format, logo), and how an invoice
 * still open differs from that. History only describes and flags: it approves nothing.
 */
import type { PortalInvoice } from '@/lib/portalUpload';
import { describeShape, loadShape } from '@/lib/brokerKnowledge';
import { resemblance, type FoundDomain } from '@/lib/brokerDomains';
import { brokerKey } from '@/lib/rateConRules';

/** The upload function keeps at most this many invoices of a search, in whatever order the portal sends. */
export const SEARCH_LIMIT = 100;

const newest = (a: PortalInvoice, b: PortalInvoice) =>
  (b.invoiceDate ?? '').localeCompare(a.invoiceDate ?? '') || b.invoiceKey - a.invoiceKey;

/**
 * One broker's invoices from a search by name, split by whether anything is still owed. The portal matches
 * part of a name, so only this broker's are kept; `others` holds the other names the search found.
 */
export function splitInvoices(found: PortalInvoice[], broker: string) {
  const key = brokerKey(broker);
  const mine = found.filter((i) => brokerKey(i.debtorName) === key).sort(newest);
  return {
    paid: mine.filter((i) => i.amount > 0 && i.balance < 0.005),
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
  /** The documents could not be downloaded or opened. */
  failed?: boolean;
  /** Domains on the rate confirmation, leaving out the carrier's own. */
  domains: FoundDomain[];
  /** Whether the broker's saved logo is there; null when it was not looked for. */
  logo: boolean | null;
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
  };
}

export interface Finding {
  /** `bad`: looks like an imitation. `warn`: unlike the history, worth a look. */
  tone: 'bad' | 'warn';
  text: string;
}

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
  if (open.failed) return [...findings, { tone: 'warn', text: 'The documents could not be downloaded or opened' }];
  if (!open.read) return [...findings, { tone: 'warn', text: 'The rate con could not be read' }];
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
