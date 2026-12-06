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

import { brokerRecords, mixups } from '@/lib/verdicts';
describe('the record per broker', () => {
  const r = (over: Partial<VerdictRow>): VerdictRow => ({ accountId: 1, batchNo: 1, invoiceNo: '1', day: '2026-12-05', accountLabel: 'A', broker: 'AFN', source: 'flagged', kind: 'not_on_rc', level: 'error', aiChecked: false, note: null, verdict: null, ...over });
  const rows = [
    r({ verdict: 'wrong' }),
    r({ invoiceNo: '2', accountId: 2, day: '2026-12-07', verdict: 'wrong', kind: 'other_company' }),
    r({ invoiceNo: '3', verdict: 'ok' }),
    r({ invoiceNo: '4', source: 'sample', level: 'ok', verdict: 'wrong' }),
    r({ invoiceNo: '5', source: 'sample', level: 'ok', verdict: 'ok' }),
    r({ invoiceNo: '6', broker: 'ARRIVE', verdict: 'ok' }),
    r({ invoiceNo: '7', broker: 'ARRIVE', verdict: null }),
  ];
  it('counts wrong, false alarms, misses and the clients each was wrong at', () => {
    const afn = brokerRecords(rows, (n) => n.toLowerCase()).find((b) => b.name === 'AFN')!;
    expect(afn).toMatchObject({ wrong: 2, falseAlarms: 1, sampled: 2, missed: 1, clients: 2, lastWrong: '2026-12-07' });
    expect(afn.topKind).toBe('not_on_rc');
  });
  it('leaves out a broker nobody decided on', () => {
    expect(brokerRecords(rows.filter((x) => x.broker === 'ARRIVE' && x.verdict === null), (n) => n)).toEqual([]);
  });
  it('lists the pairs with their decisions, most wrong first', () => {
    const list = mixups([
      r({ brokerKey: 'afn', signature: 'globaltranz.com', verdict: 'wrong' }),
      r({ invoiceNo: '2', brokerKey: 'afn', signature: 'globaltranz.com', verdict: 'wrong' }),
      r({ invoiceNo: '3', brokerKey: 'arrive', signature: 'x.com', verdict: 'ok' }),
    ]);
    expect(list[0]).toMatchObject({ brokerKey: 'afn', wrong: 2, ok: 0 });
    expect(list).toHaveLength(2);
  });
});
