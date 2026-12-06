/**
 * How well the Daily check works, from what people decided: of the invoices it flagged, how many were really billed
 * to the wrong broker, and of a few it passed, how many were wrong all the same.
 */
export type Verdict = 'wrong' | 'ok';

export interface VerdictRow {
  accountId: number;
  batchNo: number;
  invoiceNo: string;
  day: string;
  accountLabel: string;
  broker: string;
  source: 'flagged' | 'sample';
  kind: string | null;
  level: 'ok' | 'warning' | 'error' | null;
  aiChecked: boolean;
  note: string | null;
  verdict: Verdict | null;
  /** The billed broker's key and what the rate con showed, so the decision can teach (see pairs.ts). */
  brokerKey?: string | null;
  signature?: string | null;
}

export interface Stats {
  /** Red flags a person has decided on, and how many of them were real. */
  redDecided: number;
  redReal: number;
  /** Amber flags a person has decided on, and how many were real. */
  amberDecided: number;
  amberReal: number;
  /** Invoices it passed that were spot-checked, and how many of those were wrong brokers (misses). */
  sampled: number;
  sampledWrong: number;
  /** Spot checks still waiting. */
  sampleWaiting: number;
}

export function verdictStats(rows: VerdictRow[]): Stats {
  const s: Stats = { redDecided: 0, redReal: 0, amberDecided: 0, amberReal: 0, sampled: 0, sampledWrong: 0, sampleWaiting: 0 };
  for (const r of rows) {
    if (r.source === 'sample') {
      if (r.verdict === null) s.sampleWaiting += 1;
      else {
        s.sampled += 1;
        if (r.verdict === 'wrong') s.sampledWrong += 1;
      }
      continue;
    }
    if (r.verdict === null) continue;
    if (r.level === 'error') {
      s.redDecided += 1;
      if (r.verdict === 'wrong') s.redReal += 1;
    } else {
      s.amberDecided += 1;
      if (r.verdict === 'wrong') s.amberReal += 1;
    }
  }
  return s;
}

/** Whether a spot check should be taken from this batch: about one batch in seven. */
export const takeSample = (random: () => number = Math.random): boolean => random() < 1 / 7;

// ---- the record per broker ----

export interface BrokerRecord {
  brokerKey: string;
  name: string;
  /** Invoices the check flagged for this broker and a person decided on: confirmed wrong, and marked fine. */
  wrong: number;
  falseAlarms: number;
  /** Spot checks of invoices it passed: how many were decided, and how many were wrong (a miss). */
  sampled: number;
  missed: number;
  /** Clients this broker was wrong (or missed) at. */
  clients: number;
  lastWrong: string | null;
  /** The commonest flag among the wrong ones. */
  topKind: string | null;
}

/** What people decided about each broker, from the decisions of a period. Brokers nobody decided on are left out. */
export function brokerRecords(rows: VerdictRow[], keyOf: (name: string) => string): BrokerRecord[] {
  const by = new Map<string, BrokerRecord & { accounts: Set<number>; kinds: Map<string, number> }>();
  for (const r of rows) {
    if (r.verdict === null) continue;
    const key = r.brokerKey ?? keyOf(r.broker);
    if (!key) continue;
    const one = by.get(key) ?? { brokerKey: key, name: r.broker.trim(), wrong: 0, falseAlarms: 0, sampled: 0, missed: 0, clients: 0, lastWrong: null, topKind: null, accounts: new Set<number>(), kinds: new Map<string, number>() };
    if (r.source === 'sample') {
      one.sampled += 1;
      if (r.verdict === 'wrong') one.missed += 1;
    } else if (r.verdict === 'wrong') one.wrong += 1;
    else one.falseAlarms += 1;
    if (r.verdict === 'wrong') {
      one.accounts.add(r.accountId);
      if (!one.lastWrong || r.day > one.lastWrong) one.lastWrong = r.day;
      if (r.kind) one.kinds.set(r.kind, (one.kinds.get(r.kind) ?? 0) + 1);
    }
    by.set(key, one);
  }
  return [...by.values()].map(({ accounts, kinds, ...rest }) => ({
    ...rest,
    clients: accounts.size,
    topKind: [...kinds].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
  }));
}

export interface Mixup {
  brokerKey: string;
  name: string;
  /** What the rate con showed: domains, or "name:…" for another company. */
  signature: string;
  wrong: number;
  ok: number;
}

/** The pairs people decided on (a billed broker, and what its rate con showed), most confirmed wrong first. */
export function mixups(rows: VerdictRow[]): Mixup[] {
  const by = new Map<string, Mixup>();
  for (const r of rows) {
    if (!r.brokerKey || !r.signature || r.verdict === null) continue;
    const k = `${r.brokerKey}\u0000${r.signature}`;
    const one = by.get(k) ?? { brokerKey: r.brokerKey, name: r.broker.trim(), signature: r.signature, wrong: 0, ok: 0 };
    if (r.verdict === 'wrong') one.wrong += 1;
    else one.ok += 1;
    by.set(k, one);
  }
  return [...by.values()].sort((a, b) => b.wrong - a.wrong || b.ok - a.ok);
}
