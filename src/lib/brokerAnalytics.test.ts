import { describe, expect, it } from 'vitest';
import { monthKeys, paymentPerformance, sixMonthSeries, type HistoryRow } from './brokerAnalytics';

const TODAY = '2026-12-10';
let n = 0;
const row = (purchaseDate: string, paidDate: string | null, o: Partial<HistoryRow> = {}): HistoryRow => ({
  accountId: 1, invoiceKey: ++n, invoiceNo: String(n), clientLabel: 'C', amount: 1000, balance: paidDate ? 0 : 1000, purchaseDate, paidDate, ...o,
});

describe('monthKeys', () => {
  it('lists six months ending with the current one, across a year boundary', () => {
    expect(monthKeys('2026-12-10', 6)).toEqual(['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
    expect(monthKeys('2026-02-03', 4)).toEqual(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01']);
  });
});

describe('sixMonthSeries', () => {
  // Bought in October: one paid in 30 days (in November), one paid in 60 days (in December), one still open.
  const rows = [row('2026-10-05', '2026-11-04'), row('2026-10-10', '2026-12-09'), row('2026-10-20', null), row('2026-11-02', '2026-11-20')];
  it('keeps purchase cohorts and payments received apart', () => {
    const s = sixMonthSeries(rows, 'all', TODAY);
    const oct = s.find((m) => m.month === '2026-10-01')!;
    const nov = s.find((m) => m.month === '2026-11-01')!;
    const dec = s.find((m) => m.month === '2026-12-01')!;
    expect([oct.purchased, oct.paid, oct.unpaid, oct.paidPct]).toEqual([3, 2, 1, 66.7]);
    expect(oct.avgDays).toBe(45);
    expect(oct.paymentsReceived).toBe(0);
    // November got two payments (one October invoice, one November invoice) although only one invoice was bought then.
    expect([nov.purchased, nov.paymentsReceived]).toEqual([1, 2]);
    expect(dec.purchased).toBe(0);
    expect(dec.paymentsReceived).toBe(1);
    expect(dec.paidPct).toBeNull();
  });
  it('filters paid and unpaid, and the figures follow', () => {
    const paid = sixMonthSeries(rows, 'paid', TODAY).find((m) => m.month === '2026-10-01')!;
    expect([paid.purchased, paid.unpaid, paid.paidPct]).toEqual([2, 0, 100]);
    const unpaid = sixMonthSeries(rows, 'unpaid', TODAY).find((m) => m.month === '2026-10-01')!;
    expect([unpaid.purchased, unpaid.paid, unpaid.paidPct, unpaid.avgDays, unpaid.paymentsReceived]).toEqual([1, 0, 0, null, 0]);
    expect(unpaid.unpaidAmount).toBe(1000);
  });
  it('gives the invoices behind a month for drill-down', () => {
    const oct = sixMonthSeries(rows, 'all', TODAY).find((m) => m.month === '2026-10-01')!;
    expect(oct.cohortRows).toHaveLength(3);
    const nov = sixMonthSeries(rows, 'all', TODAY).find((m) => m.month === '2026-11-01')!;
    expect(nov.paymentRows).toHaveLength(2);
  });
  it('ignores a payment dated before the purchase in the timing figures', () => {
    const bad = [row('2026-11-10', '2026-11-01')];
    const nov = sixMonthSeries(bad, 'all', TODAY).find((m) => m.month === '2026-11-01')!;
    expect(nov.paid).toBe(1);
    expect(nov.avgDays).toBeNull();
  });
});

describe('paymentPerformance', () => {
  it('uses only completed payments for timing and counts open invoices separately', () => {
    const rows = [row('2026-01-01', '2026-01-21'), row('2026-01-01', '2026-02-10'), row('2026-01-01', '2026-03-05'), row('2026-01-01', '2026-04-20'), row('2026-05-01', null), row('2026-05-01', null)];
    const p = paymentPerformance(rows);
    expect(p.total).toBe(6);
    expect(p.completed).toBe(4);
    expect(p.avgDays).toBe(58);
    expect(p.medianDays).toBe(51.5);
    expect([p.within30, p.within45, p.within60, p.after60]).toEqual([25, 50, 50, 50]);
    expect(p.outstandingPct).toBe(33.3);
    expect(p.outstandingCount).toBe(2);
    expect(p.thin).toBe(true);
  });
  it('reports nothing it cannot support', () => {
    const p = paymentPerformance([row('2026-05-01', null)]);
    expect([p.avgDays, p.medianDays, p.within30, p.after60]).toEqual([null, null, null, null]);
    expect(p.outstandingPct).toBe(100);
    expect(paymentPerformance([]).outstandingPct).toBeNull();
  });
  it('counts a paid invoice without a payment date but leaves it out of timing', () => {
    const p = paymentPerformance([row('2026-05-01', null, { balance: 0 })]);
    expect(p.paidWithoutDate).toBe(1);
    expect(p.completed).toBe(0);
    expect(p.outstandingCount).toBe(0);
  });
});
