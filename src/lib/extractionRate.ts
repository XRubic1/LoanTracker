/**
 * How often the reader gets what it needs out of a rate confirmation. One row per invoice and nothing from its
 * pages: only which fields were found. Re-reading an invoice (after a rule was taught) replaces its row, so the
 * rate shows how the reader is doing now.
 */
import type { Reading } from '@/lib/batchReading';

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
}

/** Whether the reader got the amount, the load number, a pickup and a delivery: what a billing check needs. */
export const isComplete = (row: Pick<ExtractionRow, 'textFound' | 'amount' | 'load' | 'pickup' | 'delivery'>) =>
  row.textFound && row.amount && row.load && row.pickup && row.delivery;

/**
 * What was extracted from one invoice's documents. `reading` is null when no rate confirmation text was found.
 * Invoices whose documents could not be downloaded are not counted at all: nothing was tried.
 */
export function extractionOf(
  who: Pick<ExtractionRow, 'accountId' | 'invoiceKey' | 'brokerKey' | 'brokerName'>,
  reading: Reading | null
): ExtractionRow {
  const rateCon = reading?.rateCon;
  return {
    ...who,
    textFound: Boolean(reading),
    amount: rateCon?.amount != null,
    load: Boolean(rateCon?.load),
    pickup: Boolean(rateCon?.stops.some((s) => s.type === 'pickup')),
    delivery: Boolean(rateCon?.stops.some((s) => s.type === 'delivery')),
    broker: Boolean(rateCon?.broker),
  };
}

/** The counts the database keeps per broker (the view `rate_con_extraction_summary`). */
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

/** A share as a whole percent, or null when there is nothing to divide. */
export const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);
