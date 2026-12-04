import { describe, expect, it } from 'vitest';
import { brokerOpen, buildAging } from './arAging';

const inv = (invoiceNo: string, date: string, balance: number) => ({ invoiceNo, broker: 'TQL', balance, date });

describe('A/R aging', () => {
  const aging = buildAging(
    [inv('A', '2026-12-01', 1000), inv('B', '2026-10-10', 2000), inv('C', '2026-09-20', 3000), inv('D', '2026-09-01', 0)],
    '2026-12-04'
  );
  it('splits open A/R into current, over 45 and over 60 days (paid invoices ignored)', () => {
    expect(aging.total).toMatchObject({ amount: 6000, count: 3 });
    expect(aging.current).toMatchObject({ amount: 1000, count: 1 });
    expect(aging.over45).toMatchObject({ amount: 5000, count: 2 });
    expect(aging.over60).toMatchObject({ amount: 3000, count: 1 });
    expect(aging.over60.percent).toBeCloseTo(50);
  });
  it('lists the oldest invoices first', () => {
    expect(aging.oldest.map((i) => i.invoiceNo)).toEqual(['C', 'B']);
    expect(aging.oldest[0].days).toBe(75);
  });
  it('adds up what is open with each broker', () => {
    const open = brokerOpen([inv('A', '2026-12-01', 1000), inv('B', '2026-10-10', 2000), { ...inv('C', '2026-09-20', 500), broker: 'tql ' }, inv('D', '2026-09-01', 0)]);
    expect(open.get('TQL')).toEqual({ amount: 3500, count: 3 });
  });
  it('handles no open invoices', () => {
    const none = buildAging([], '2026-12-04');
    expect(none.total.amount).toBe(0);
    expect(none.over45.percent).toBe(0);
  });
});
