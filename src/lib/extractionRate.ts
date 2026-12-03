/**
 * How often the reader gets what it needs out of a rate confirmation. One row per invoice and nothing from its
 * pages: only which fields were found. Re-reading an invoice (after a rule was taught) replaces its row, so the
 * rate shows how the reader is doing now.
 */
import type { Reading } from '@/lib/batchReading';
import type { Stop } from '@/lib/rateCon';

export interface ExtractionRow {
  accountId: number;
  invoiceKey: number;
  brokerKey: string;
  brokerName: string;
  /** A rate confirmation with readable text was found. False for a scan, or when there is no rate con page. */
  textFound: boolean;
  amount: boolean;
  load: boolean;
  pickup: boolean;
  delivery: boolean;
  broker: boolean;
  /** The fields below are only known when `detailed`: rows saved before they were recorded have them all false. */
  carrier: boolean;
  domains: boolean;
  pickupDate: boolean;
  pickupTime: boolean;
  pickupRef: boolean;
  deliveryDate: boolean;
  deliveryTime: boolean;
  deliveryRef: boolean;
  /** The extra fields above were recorded for this row. */
  detailed: boolean;
  /** Shown when the rate con is inspected; not needed to count it. */
  invoiceNo?: string;
  clientName?: string;
}

/** A saved row, with when it was read. */
export type ExtractionRecord = ExtractionRow & { readAt: string };

/** The fields a rate con can be read for. */
export type FieldKey =
  | 'textFound'
  | 'amount'
  | 'load'
  | 'broker'
  | 'carrier'
  | 'domains'
  | 'pickup'
  | 'delivery'
  | 'pickupDate'
  | 'pickupTime'
  | 'pickupRef'
  | 'deliveryDate'
  | 'deliveryTime'
  | 'deliveryRef';

/**
 * `detail`: only rows recorded with the extra fields can say whether it was extracted.
 * `minor`: dates, times and reference numbers. They are shown but do not count towards a rate con being read
 * completely, nor towards what is worth reading again; what matters is the carrier, broker, load number, domain,
 * rate and the pickup and delivery places.
 */
export const FIELDS: { key: FieldKey; label: string; detail: boolean; minor?: boolean }[] = [
  { key: 'textFound', label: 'Readable rate con text', detail: false },
  { key: 'amount', label: 'Rate (amount)', detail: false },
  { key: 'load', label: 'Load number', detail: false },
  { key: 'broker', label: 'Broker name', detail: false },
  { key: 'carrier', label: 'Carrier name', detail: true },
  { key: 'domains', label: 'Email domains', detail: true },
  { key: 'pickup', label: 'Pickup', detail: false },
  { key: 'delivery', label: 'Delivery', detail: false },
  { key: 'pickupDate', label: 'Pickup date', detail: true, minor: true },
  { key: 'pickupTime', label: 'Pickup time', detail: true, minor: true },
  { key: 'pickupRef', label: 'Pickup reference #', detail: true, minor: true },
  { key: 'deliveryDate', label: 'Delivery date', detail: true, minor: true },
  { key: 'deliveryTime', label: 'Delivery time', detail: true, minor: true },
  { key: 'deliveryRef', label: 'Delivery reference #', detail: true, minor: true },
];

const needsDetail = (key: FieldKey) => FIELDS.find((f) => f.key === key)?.detail ?? false;

/** The rows a field can be judged on: those that recorded it. */
export const judged = <T extends ExtractionRow>(rows: T[], key: FieldKey): T[] =>
  needsDetail(key) ? rows.filter((r) => r.detailed) : rows;

export interface FieldStat {
  key: FieldKey;
  label: string;
  /** Rate cons the field was recorded for. */
  total: number;
  extracted: number;
  /** Null when there are none to judge. */
  rate: number | null;
}

export function fieldStats(rows: ExtractionRow[]): FieldStat[] {
  return FIELDS.map(({ key, label }) => {
    const of = judged(rows, key);
    const extracted = of.filter((r) => r[key]).length;
    return { key, label, total: of.length, extracted, rate: percent(extracted, of.length) };
  });
}

/** The rate cons a field was not extracted from, for inspection. */
export const missingRows = <T extends ExtractionRow>(rows: T[], key: FieldKey): T[] => judged(rows, key).filter((r) => !r[key]);

/** The rate cons worth reading again for a field: where it is missing, or was never recorded. */
export const rerunRows = <T extends ExtractionRow>(rows: T[], key: FieldKey): T[] =>
  rows.filter((r) => !r[key] || (needsDetail(key) && !r.detailed));

/** The rate cons with anything missing or never recorded. */
export const incompleteRows = <T extends ExtractionRow>(rows: T[]): T[] =>
  rows.filter((r) => FIELDS.some((f) => !f.minor && rerunRows([r], f.key).length > 0));

export const rowId = (r: Pick<ExtractionRow, 'accountId' | 'invoiceKey'>) => `${r.accountId}:${r.invoiceKey}`;

/** The saved rows with newer readings put in place of the old ones. */
export function replaceRows<T extends ExtractionRow>(rows: T[], fresh: Map<string, ExtractionRow>): T[] {
  return rows.map((r) => {
    const next = fresh.get(rowId(r));
    // Who and what the invoice is stays; what was read is replaced.
    return next ? { ...r, ...next, invoiceNo: r.invoiceNo || next.invoiceNo, clientName: r.clientName || next.clientName } : r;
  });
}

/**
 * Whether the reader got what matters: the rate, load number, broker, a pickup and a delivery, and, for rows that
 * recorded them, the carrier and an email domain. Dates, times and reference numbers are not needed.
 */
export const isComplete = (
  row: Pick<ExtractionRow, 'textFound' | 'amount' | 'load' | 'pickup' | 'delivery' | 'broker'> &
    Partial<Pick<ExtractionRow, 'carrier' | 'domains' | 'detailed'>>
) =>
  row.textFound &&
  row.amount &&
  row.load &&
  row.broker &&
  row.pickup &&
  row.delivery &&
  (!row.detailed || (Boolean(row.carrier) && Boolean(row.domains)));

/**
 * What was extracted from one invoice's documents. `reading` is null when no rate confirmation text was found.
 * Invoices whose documents could not be downloaded are not counted at all: nothing was tried.
 */
export function extractionOf(
  who: Pick<ExtractionRow, 'accountId' | 'invoiceKey' | 'brokerKey' | 'brokerName' | 'invoiceNo' | 'clientName'>,
  reading: Reading | null
): ExtractionRow {
  const rateCon = reading?.rateCon;
  /** Every stop of that kind has it, and there is at least one. */
  const every = (type: Stop['type'], has: (s: Stop) => boolean) => {
    const stops = rateCon?.stops.filter((s) => s.type === type) ?? [];
    return stops.length > 0 && stops.every(has);
  };
  const hasRef = (s: Stop) => (s.refs?.length ?? 0) > 0;
  return {
    ...who,
    textFound: Boolean(reading),
    amount: rateCon?.amount != null || reading?.amountOk === true,
    // Read from a label, or the portal's number was found on the pages (how the billing check reads it).
    load: Boolean(rateCon?.load) || reading?.loadOk === true,
    pickup: Boolean(rateCon?.stops.some((s) => s.type === 'pickup')),
    delivery: Boolean(rateCon?.stops.some((s) => s.type === 'delivery')),
    // Found in a letterhead, or named on the pages or by one of their email domains: a rate con that carries only the
    // broker's logo still shows who it is, which is how the billing check matches it too.
    broker: Boolean(rateCon?.broker) || Boolean(reading?.brokerOk),
    carrier: Boolean(rateCon?.carrier) || Boolean(reading?.carrierOk),
    domains: (rateCon?.domains?.length ?? 0) > 0,
    pickupDate: every('pickup', (s) => Boolean(s.date)),
    pickupTime: every('pickup', (s) => Boolean(s.time)),
    pickupRef: every('pickup', hasRef),
    deliveryDate: every('delivery', (s) => Boolean(s.date)),
    deliveryTime: every('delivery', (s) => Boolean(s.time)),
    deliveryRef: every('delivery', hasRef),
    detailed: true,
  };
}

/** The counts per broker. */
export interface ExtractionCounts {
  invoices: number;
  textFound: number;
  amount: number;
  load: number;
  pickup: number;
  delivery: number;
  broker: number;
  complete: number;
}

export const noExtraction = (): ExtractionCounts => ({
  invoices: 0,
  textFound: 0,
  amount: 0,
  load: 0,
  pickup: 0,
  delivery: 0,
  broker: 0,
  complete: 0,
});

export const addCounts = (a: ExtractionCounts, b: ExtractionCounts): ExtractionCounts => ({
  invoices: a.invoices + b.invoices,
  textFound: a.textFound + b.textFound,
  amount: a.amount + b.amount,
  load: a.load + b.load,
  pickup: a.pickup + b.pickup,
  delivery: a.delivery + b.delivery,
  broker: a.broker + b.broker,
  complete: a.complete + b.complete,
});

/** Counts per broker key, and for everything together. */
export interface ExtractionSummary {
  total: ExtractionCounts;
  byBroker: Record<string, ExtractionCounts>;
}

export function summariseExtraction(perBroker: Record<string, ExtractionCounts>): ExtractionSummary {
  return { total: Object.values(perBroker).reduce(addCounts, noExtraction()), byBroker: perBroker };
}

/** Counts per broker, from saved rows. */
export function summariseRows(rows: ExtractionRow[]): ExtractionSummary {
  const perBroker: Record<string, ExtractionCounts> = {};
  for (const r of rows) {
    perBroker[r.brokerKey] = addCounts(perBroker[r.brokerKey] ?? noExtraction(), {
      invoices: 1,
      textFound: Number(r.textFound),
      amount: Number(r.amount),
      load: Number(r.load),
      pickup: Number(r.pickup),
      delivery: Number(r.delivery),
      broker: Number(r.broker),
      complete: Number(isComplete(r)),
    });
  }
  return summariseExtraction(perBroker);
}

/** A share as a whole percent, or null when there is nothing to divide. */
export const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);
