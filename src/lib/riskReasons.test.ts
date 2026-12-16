import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, scoreBroker } from './riskScoring';
import { riskReasons } from './riskReasons';

const history = (paidDate: string | null, balance: number) => ({ amount: 1000, balance, purchaseDate: '2026-09-01', paidDate });

describe('riskReasons', () => {
  it('leaves out the measures with nothing in them', () => {
    const score = scoreBroker({ brokerKey: 'A', brokerName: 'A', aging: [], history: Array.from({ length: 6 }, () => history('2026-09-20', 0)) }, DEFAULT_CONFIG, '2026-12-16');
    const details = riskReasons(score.parameters).map((p) => p.detail);
    expect(details.length).toBeGreaterThan(0);
    expect(details.filter((d) => /^(0 invoices|\$0|Nothing)/.test(d))).toEqual([]);
  });
  it('keeps a zero that is bad news', () => {
    const score = scoreBroker({ brokerKey: 'B', brokerName: 'B', aging: [], history: Array.from({ length: 6 }, () => history('2026-12-10', 0)) }, DEFAULT_CONFIG, '2026-12-16');
    expect(riskReasons(score.parameters).some((p) => p.detail.startsWith('0 of 6'))).toBe(true);
  });
});

describe('age groups', () => {
  it('judges late money against how much is bought from the broker', () => {
    const paid = Array.from({ length: 100 }, () => ({ amount: 10_000, balance: 0, purchaseDate: '2026-09-01', paidDate: '2026-09-25' }));
    const late = { balance: 30_000, purchaseDate: '2026-10-25', categoryNames: [] };
    const score = scoreBroker({ brokerKey: 'C', brokerName: 'C', history: paid, aging: [late] }, DEFAULT_CONFIG, '2026-12-16');
    // $30,000 of $1,000,000 is 3% against a 15% limit: 80, however large the dollar figure is on its own.
    expect(score.parameters.find((p) => p.key === 'bucket_46_60')!.score).toBe(80);
  });
});
