import { concentration } from '@/lib/clientAnalysis';

/** A client with more than this share (percent) of its A/R owed by one broker gets a warning. */
export const CONCENTRATION_WARNING_PERCENT = 20;
/** How many brokers are listed for each client. */
export const BROKERS_SHOWN = 5;

export interface ConcentrationClient {
  id: number;
  label: string;
  /** The client's newest snapshot of balances and debtors; null until one has been taken. */
  snapshot: {
    day: string;
    ar_balance: number;
    top_debtors: { name: string; balance: number }[];
  } | null;
}

export interface BrokerLine {
  name: string;
  balance: number;
  /** Percent of the client's A/R balance. */
  percent: number;
  over: boolean;
}

export interface ConcentrationRow {
  id: number;
  label: string;
  arBalance: number | null;
  /** The day of the snapshot behind these figures. */
  asOf: string | null;
  brokers: BrokerLine[];
  /** One line for each broker over the limit; empty when the client is fine. */
  warnings: string[];
  /** The biggest single broker share, for sorting. */
  largest: number | null;
}

/** One client's biggest brokers with how much of its A/R each one owes, and a warning when any is over the limit. */
export function concentrationRow(client: ConcentrationClient): ConcentrationRow {
  const snap = client.snapshot;
  if (!snap) {
    return { id: client.id, label: client.label, arBalance: null, asOf: null, brokers: [], warnings: [], largest: null };
  }
  const brokers = concentration(
    [...snap.top_debtors].sort((a, b) => b.balance - a.balance).slice(0, BROKERS_SHOWN),
    snap.ar_balance
  ).map((b): BrokerLine => ({ ...b, over: b.percent > CONCENTRATION_WARNING_PERCENT }));

  return {
    id: client.id,
    label: client.label,
    arBalance: snap.ar_balance,
    asOf: snap.day,
    brokers,
    warnings: brokers
      .filter((b) => b.over)
      .map((b) => `${b.name} is ${b.percent.toFixed(1)}% of A/R (limit ${CONCENTRATION_WARNING_PERCENT}%).`),
    largest: brokers.length ? Math.max(...brokers.map((b) => b.percent)) : null,
  };
}

/** Clients with a warning first, then by their biggest broker share, then clients with no data. */
export function sortConcentration(rows: ConcentrationRow[]): ConcentrationRow[] {
  return [...rows].sort((a, b) => {
    const flagged = Number(b.warnings.length > 0) - Number(a.warnings.length > 0);
    if (flagged) return flagged;
    if (a.largest == null && b.largest == null) return a.label.localeCompare(b.label);
    if (a.largest == null) return 1;
    if (b.largest == null) return -1;
    return b.largest - a.largest;
  });
}
