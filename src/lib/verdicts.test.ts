import { describe, expect, it } from 'vitest';
import { takeSample, verdictStats, type VerdictRow } from '@/lib/verdicts';

const row = (over: Partial<VerdictRow>): VerdictRow => ({ accountId: 1, batchNo: 1, invoiceNo: '1', day: '2026-12-05', accountLabel: 'A', broker: 'B', source: 'flagged', kind: null, level: 'error', aiChecked: false, note: null, verdict: null, ...over });

describe('verdictStats', () => {
  it('counts real and false flags, spot checks and the misses among them', () => {
    const s = verdictStats([
      row({ verdict: 'wrong' }),
      row({ invoiceNo: '2', verdict: 'ok' }),
      row({ invoiceNo: '3', level: 'warning', verdict: 'ok' }),
      row({ invoiceNo: '4', verdict: null }),
      row({ invoiceNo: '5', source: 'sample', level: 'ok', verdict: 'wrong' }),
      row({ invoiceNo: '6', source: 'sample', level: 'ok', verdict: 'ok' }),
      row({ invoiceNo: '7', source: 'sample', level: 'ok', verdict: null }),
    ]);
    expect(s).toEqual({ redDecided: 2, redReal: 1, amberDecided: 1, amberReal: 0, sampled: 2, sampledWrong: 1, sampleWaiting: 1 });
  });
  it('takes a spot check from about one batch in seven', () => {
    expect(takeSample(() => 0.1)).toBe(true);
    expect(takeSample(() => 0.5)).toBe(false);
  });
});
