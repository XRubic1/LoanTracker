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
