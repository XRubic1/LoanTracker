import { describe, expect, it } from 'vitest';
import { bucketOf, bucketize, overdueSum } from './agingBuckets';

describe('aging buckets', () => {
  it('puts days in the right bucket', () => {
    expect([0, 30, 31, 45, 46, 60, 61, 90, 91].map(bucketOf)).toEqual(['0-30', '0-30', '31-45', '31-45', '46-60', '46-60', '61-90', '61-90', '90+']);
  });
  it('sums open invoices only', () => {
    const b = bucketize(
      [
        { balance: 100, date: '2026-12-01' },
        { balance: 50, date: '2026-10-01' },
        { balance: 0, date: '2026-01-01' },
      ],
      '2026-12-08'
    );
    expect(b['0-30']).toEqual({ amount: 100, count: 1 });
    expect(b['61-90']).toEqual({ amount: 50, count: 1 });
    expect(overdueSum(b)).toEqual({ amount: 50, count: 1 });
  });
});

import { arGap, bucketize, GAP_MIN } from '@/lib/agingBuckets';
describe('the gap between the saved A/R and the open invoices', () => {
  const invoices = [
    { balance: 700, date: '2026-12-01' },
    { balance: 300.5, date: '2026-10-01' },
  ] as unknown as Parameters<typeof bucketize>[0];
  it('is the saved figure minus the open invoices, to the cent', () => {
    const buckets = bucketize(invoices, '2026-12-11');
    expect(arGap(1000.5, buckets)).toBe(0);
    expect(arGap(1250.5, buckets)).toBe(250);
    expect(arGap(900, buckets)).toBe(-100.5);
  });
  it('lets small differences pass', () => {
    expect(Math.abs(arGap(1010, bucketize(invoices, '2026-12-11')))).toBeLessThan(GAP_MIN);
  });
});
