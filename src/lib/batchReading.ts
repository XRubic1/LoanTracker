/** What the Batches page makes of one invoice's documents: automatic reading, then any taught rules. */
import {
  companyMentioned,
  extractRateCon,
  inReadingOrder,
  numberMentioned,
  rateConPages,
  sameCompany,
  type PdfPage,
  type RateCon,
  valuePages,
} from '@/lib/rateCon';
import {
  applyRule,
  brokerKey,
  excludedValues,
  isExcluded,
  readValue,
  ruleDomains,
  type Rule,
  type RuleField,
  type Segment,
  type TeachPage,
} from '@/lib/rateConRules';
import { joinSplitPlaces } from '@/lib/pdfText';
import { describeStops, extraDocuments, type ExtraDocuments } from '@/lib/stopDetails';

export type ReadPage = PdfPage & { segments: Segment[] };

/** Rules by broker key, then field. */
export type RuleBook = Record<string, Partial<Record<RuleField, Rule>>>;

export interface Reading {
  rateCon: RateCon;
  /** Fields whose value came from a taught rule. */
  taught: RuleField[];
  brokerOk: boolean;
  carrierOk: boolean;
  /** The load number against the portal's; null when the portal's is not known. */
  loadOk: boolean | null;
  /** The billed amount is written on the rate con, though no labelled rate was read. Null when not known. */
  amountOk?: boolean | null;
  /** The domains taught as this broker's, and whether any is on these pages; null when none are taught. */
  brokerDomains: { expected: string[]; present: string[] } | null;
  /** Walmart, Costco and Target stops, which need additional documents. */
  extraDocs: ExtraDocuments;
  /** Saved broker logos seen on the pages: the billed broker's, or only another's. */
  logo?: { billed: boolean; broker: string };
  /** Fields the AI filled in because the reader found none. */
  ai?: string[];
  /** Fields the AI confirmed against the billing after the reader called them wrong. */
  aiChecked?: string[];
}

/** The pages teaching can point at, in reading order. */
export function teachPages(pages: ReadPage[]): (TeachPage & { file: string; page: number })[] {
  const usable = new Set<PdfPage>(valuePages(pages));
  return inReadingOrder(pages).filter((p) => usable.has(p.page)).map(({ page, position }) => {
    const read = page as ReadPage;
    // Invoices read before cities were joined to their state and zip are joined here, so they need no re-reading.
    return { file: read.file, page: read.page, position, segments: joinSplitPlaces(read.segments) };
  });
}

/**
 * The pages the teaching window shows: those with text to point at, then picture pages after the invoice,
 * where only a logo can be marked.
 */
export function shownPages(pages: ReadPage[]): ReturnType<typeof teachPages> {
  const pictures = inReadingOrder(pages)
    .slice(1)
    .filter(({ page }) => !page.invoice && page.lines.every((line) => line.trim() === ''))
    .map(({ page, position }) => ({ file: page.file, page: page.page, position, segments: [] }));
  return [...teachPages(pages), ...pictures];
}

/**
 * A reading with what the logos say: the billed broker's logo confirms the broker. Another broker's counts only
 * when nothing else confirms the billed one.
 */
export function withLogos(reading: Reading, found: { brokerName: string }[], billedBroker: string): Reading {
  if (found.length === 0) return reading;
  const mine = found.find((f) => sameCompany(f.brokerName, billedBroker));
  if (mine) return { ...reading, brokerOk: true, logo: { billed: true, broker: mine.brokerName } };
  return { ...reading, logo: { billed: false, broker: found[0].brokerName } };
}

/** A run of text on one of the teaching pages. */
export interface Spot {
  /** Which of the teaching pages. */
  page: number;
  segment: Segment;
}

const sameValue = (field: RuleField, found: string, wanted: string) => {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (field === 'pickup' || field === 'delivery') return plain(found).startsWith(plain(wanted));
  return plain(found) === plain(wanted);
};

/** How one page of an invoice's documents was treated, so a missing rate con page explains itself. */
export interface PageNote {
  number: number;
  file: string;
  kind: 'invoice' | 'rate con' | 'picture';
}

export function describePages(pages: ReadPage[]): PageNote[] {
  const rc = new Set<PdfPage>(rateConPages(pages));
  return inReadingOrder(pages).map(({ page }, index) => ({
    number: index + 1,
    file: page.file,
    kind: index === 0 || page.invoice ? 'invoice' : rc.has(page) ? 'rate con' : 'picture',
  }));
}

/** What was billed to the broker, as the portal has the invoice. */
export interface Billed {
  load: string;
  amount: number;
  broker: string;
  carrier: string;
}

export interface BillingCheck {
  /** `unverified`: nothing contradicts the billing, but not everything could be confirmed. */
  status: 'match' | 'mismatch' | 'unverified';
  /** Where the billing and the rate confirmation disagree. */
  problems: string[];
  /** What could not be compared. */
  unverified: string[];
}

const dollars = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Whether what was billed agrees with the rate confirmation. */
export function checkBilling(reading: Reading, billed: Billed): BillingCheck {
  const { rateCon } = reading;
  const problems: string[] = [];
  const unverified: string[] = [];

  if (rateCon.amount == null) {
    // Not read from a label, but the billed figure is written on the rate con.
    if (!reading.amountOk) unverified.push('amount');
  }
  else {
    const cents = Math.round(billed.amount * 100) - Math.round(rateCon.amount * 100);
    if (cents !== 0) {
      problems.push(
        `Amount: billed ${dollars(billed.amount)}, RC ${dollars(rateCon.amount)} (billed ${dollars(Math.abs(cents) / 100)} ${cents > 0 ? 'more' : 'less'})`
      );
    }
  }
  if (!reading.loadOk) {
    if (reading.loadOk === false && rateCon.load) problems.push(`Load #: billed ${billed.load}, RC ${rateCon.load}`);
    else unverified.push('load #');
  }
  for (const [name, ok, found, expected] of [
    // A different broker's logo stands for the broker's name where none was read.
    ['Broker', reading.brokerOk, reading.logo && !reading.logo.billed ? `the logo of ${reading.logo.broker}` : rateCon.broker, billed.broker],
    ['Carrier', reading.carrierOk, rateCon.carrier, billed.carrier],
  ] as const) {
    if (ok) continue;
    if (found) problems.push(`${name}: billed ${expected}, RC ${found}`);
    else unverified.push(name.toLowerCase());
  }
  if (reading.brokerDomains && reading.brokerDomains.present.length === 0) {
    problems.push(`Broker email domain ${reading.brokerDomains.expected.join(', ')} is not on the RC`);
  }

  return { status: problems.length ? 'mismatch' : unverified.length ? 'unverified' : 'match', problems, unverified };
}

/**
 * The broker's email domain as best known: those taught and present, or else the likeliest one read, which
 * is a business domain that is not the carrier's, preferably carrying the broker's name.
 */
export function brokerDomainGuess(reading: Reading, brokerName: string): string[] {
  if (reading.brokerDomains) return reading.brokerDomains.present;
  const business = reading.rateCon.domains.filter((d) => !d.free && !d.carrier);
  const named = business.find((d) => companyMentioned(brokerName, [], [d]));
  const guess = named ?? business[0];
  return guess ? [guess.domain] : [];
}

/**
 * A value the batch view counts as found although no labelled field was read: the billed load number, broker
 * or carrier written somewhere on the rate con. Empty when the field was read, or nothing confirms it.
 */
export function foundInText(
  field: RuleField,
  reading: Reading | undefined,
  billed: { load: string; broker: string; carrier: string; amount?: number }
): string {
  // No amount was read, but the billed figure may be written on the rate con: it is a good place to teach from.
  if (field === 'amount') return reading && reading.rateCon.amount == null && billed.amount ? billed.amount.toFixed(2) : '';
  if (!reading || (field !== 'load' && field !== 'broker' && field !== 'carrier') || reading.rateCon[field]) return '';
  const confirmed = { load: reading.loadOk, broker: reading.brokerOk, carrier: reading.carrierOk }[field];
  return confirmed ? billed[field].trim() : '';
}

/**
 * Where the value read for a field sits on the pages, to show it as already picked. Empty when not found.
 * `mentioned` is a value from `foundInText`, looked for in the text itself.
 */
export function findSpots(
  field: RuleField,
  reading: Reading | undefined,
  pages: ReturnType<typeof teachPages>,
  brokerName = '',
  mentioned = ''
): Spot[] {
  if (!reading) return [];
  const { rateCon } = reading;
  if (mentioned) {
    for (const [page, { segments }] of pages.entries()) {
      const segment = segments.find((s) => {
        if (field === 'amount') return readValue('amount', s.text)?.value === mentioned;
        const text: PdfPage = { file: '', page: 1, lines: [s.text] };
        return field === 'load' ? numberMentioned(mentioned, [text]) : companyMentioned(mentioned, [text], []);
      });
      if (segment) return [{ page, segment }];
    }
    return [];
  }
  const wanted: string[] =
    field === 'amount'
      ? rateCon.amount == null
        ? []
        : [rateCon.amount.toFixed(2)]
      : field === 'pickup' || field === 'delivery'
        ? rateCon.stops.filter((s) => s.type === field).map((s) => s.place)
        : field === 'domain'
          ? brokerDomainGuess(reading, brokerName)
          : [rateCon[field] ?? ''].filter(Boolean);

  // Pages the automatic reading used come first, as the value was most likely taken from them.
  const used = (index: number) => rateCon.pages.some((p) => p.file === pages[index].file && p.page === pages[index].page);
  const order = pages.map((_, index) => index).sort((a, b) => Number(used(b)) - Number(used(a)));

  return wanted.flatMap((value) => {
    const matches: Spot[] = [];
    for (const page of order) {
      for (const segment of pages[page].segments) {
        const hit =
          field === 'broker' || field === 'carrier'
            ? segment.text.toLowerCase().includes(value.toLowerCase())
            : field === 'domain'
              ? segment.text.toLowerCase().includes(`@${value}`)
              : sameValue(field, readValue(field, segment.text)?.value ?? '', value);
        if (hit) matches.push({ page, segment });
      }
    }
    // The same figure can appear more than once; the line it was read from settles which.
    const fromLine = field === 'amount' ? matches.find((m) => rateCon.amountLine?.includes(m.segment.text)) : undefined;
    return matches.length ? [fromLine ?? matches[0]] : [];
  });
}

/** Null when neither the automatic reading nor a taught rule finds anything. */
export function readBatchInvoice(
  pages: ReadPage[],
  brokerName: string,
  carrierName: string,
  rules: RuleBook,
  portalLoad = '',
  billedAmount?: number
): Reading | null {
  const automatic = extractRateCon(pages, carrierName);
  const mine = rules[brokerKey(brokerName)] ?? {};
  const candidates = teachPages(pages);

  const found: Partial<Record<RuleField, string>> = {};
  for (const [field, rule] of Object.entries(mine) as [RuleField, Rule][]) {
    const value = applyRule(field, rule, candidates);
    if (value != null) found[field] = value;
  }
  const taught = Object.keys(found) as RuleField[];
  if (!automatic && taught.length === 0) return null;

  const rateCon: RateCon = automatic
    ? { ...automatic }
    : { pages: [], amount: null, amountLine: null, carrier: null, load: null, broker: null, stops: [], domains: [] };
  if (found.load != null) rateCon.load = found.load;
  const present = found.domain?.split(',') ?? [];
  // A taught domain seen outside the pages read automatically is still listed.
  rateCon.domains = [
    ...rateCon.domains,
    ...present.filter((d) => !rateCon.domains.some((x) => x.domain === d)).map((domain) => ({ domain, free: false, carrier: false })),
  ];
  if (found.amount != null) {
    rateCon.amount = Number(found.amount);
    rateCon.amountLine = 'Read with your taught rule';
  }
  if (found.broker != null) rateCon.broker = found.broker;
  if (found.carrier != null) rateCon.carrier = found.carrier;
  for (const type of ['pickup', 'delivery'] as const) {
    const value = found[type];
    if (value == null) {
      // Stops a person said are not one (or are the other kind) go from what was read automatically.
      const out = excludedValues(type, mine[type], candidates);
      if (out.length) {
        rateCon.stops = rateCon.stops.filter((s) => s.type !== type || !isExcluded(type, `${s.place} ${s.zip}`.trim(), out));
      }
      continue;
    }
    const taughtStops = value.split(' | ').map((one) => {
      const stop = /^(.*?, [A-Z]{2})(?: (\d{5}))?$/.exec(one);
      return { type, place: stop?.[1] ?? one, zip: stop?.[2] ?? '' };
    });
    rateCon.stops = [...rateCon.stops.filter((s) => s.type !== type), ...taughtStops].sort(
      (a, b) => Number(a.type === 'delivery') - Number(b.type === 'delivery')
    );
  }

  const chosen = valuePages(pages);
  // Automatic and taught stops alike get the facility name and street written with them.
  // A kind a person taught is left as taught: no stop is moved into it or out of it.
  rateCon.stops = describeStops(
    rateCon.stops,
    candidates,
    (['pickup', 'delivery'] as const).filter((type) => found[type] != null)
  );
  const wanted = ruleDomains(mine.domain);
  const asNumber = (n: string) => n.toLowerCase().replace(/[^a-z0-9]/g, '');
  return {
    rateCon,
    taught,
    extraDocs: extraDocuments(rateCon.stops, chosen.flatMap((p) => p.lines)),
    amountOk: billedAmount ? candidates.some((p) => p.segments.some((seg) => { const v = readValue('amount', seg.text); return v != null && Math.abs(Number(v.value) - billedAmount) < 0.005; })) : null,
    loadOk: portalLoad.trim()
      ? (rateCon.load != null && asNumber(rateCon.load) === asNumber(portalLoad)) || numberMentioned(portalLoad, chosen)
      : null,
    brokerDomains: wanted.length ? { expected: wanted, present } : null,
    brokerOk:
      (rateCon.broker != null && sameCompany(rateCon.broker, brokerName)) ||
      companyMentioned(brokerName, chosen, rateCon.domains),
    carrierOk:
      rateCon.carrier != null ? sameCompany(rateCon.carrier, carrierName) : companyMentioned(carrierName, chosen, []),
  };
}

/** What looks wrong about the pickups and deliveries read: empty when they look fine. */
export function doubtfulStops(stops: RateCon['stops']): string[] {
  const pickups = stops.filter((s) => s.type === 'pickup');
  const deliveries = stops.filter((s) => s.type === 'delivery');
  const out: string[] = [];
  if (pickups.length > 2) out.push(`${pickups.length} pickups`);
  if (deliveries.length > 5) out.push(`${deliveries.length} deliveries`);
  const same = pickups.find((p) => deliveries.some((d) => d.place.toLowerCase() === p.place.toLowerCase()));
  if (same) out.push(`${same.place} is both a pickup and a delivery`);
  const unnamed = stops.find((s) => !s.name && !s.address);
  if (unnamed) out.push(`no name or street for ${unnamed.place}`);
  return out;
}
