import { describe, expect, it } from 'vitest';
import type { OverviewDay, OverviewMonth } from './clientAnalysis';
import { overviewRow } from './clientAnalysis';
import { directionOf, filterCounts, filterRows, overLimit, portfolioRow, reviewOrder, sortRows } from './clientPortfolio';

const asOf = '2026-12-02';
const day = (id: number, iso: string, ar: number, limit = 0): OverviewDay => ({ account_id: id, day: iso, ar_balance: ar, total_loan: 0, credit_limit: limit });

/** A client whose balance went from `before` (30 days ago) to `now`, with an optional credit limit. */
const client = (id: number, label: string, before: number, now: number, limit = 0, months: OverviewMonth[] = []) =>
  portfolioRow({ id, label }, [day(id, '2026-11-02', before, limit), day(id, '2026-12-02', now, limit)], months, asOf);

describe('portfolioRow', () => {
  it('reports the balance, the credit limit and how much of it is used', () => {
    const row = client(1, 'Acme', 100000, 100000, 200000);
    expect(row.balance).toBe(100000);
    expect(row.creditLimit).toBe(200000);
    expect(row.limitUsed).toBe(50);
    expect(row.signals).toEqual([]);
    expect(row.needsReview).toBe(false);
  });

  it('has no limit figure when the portal gave no limit', () => {
    const row = client(1, 'Acme', 100000, 100000, 0);
    expect(row.creditLimit).toBeNull();
    expect(row.limitUsed).toBeNull();
  });

  it('flags over and near the limit, over first', () => {
    expect(client(1, 'A', 280000, 330000, 300000).signals.map((s) => s.id)).toEqual(['over']);
    expect(client(1, 'A', 280000, 290000, 300000).signals.map((s) => s.id)).toEqual(['near']);
  });

  it('flags fast growth and ranks it below the limit signals', () => {
    const row = client(1, 'A', 100000, 290000, 300000);
    expect(row.signals.map((s) => s.id)).toEqual(['near', 'growth']);
    expect(row.severity).toBe(3);
    expect(row.signals[1].label).toBe('A/R +190%');
  });

  it('ignores fast growth on a tiny balance', () => {
    expect(client(1, 'A', 1000, 3000).signals).toEqual([]);
  });

  it('flags last month sales that collapsed', () => {
    const months: OverviewMonth[] = [
      { account_id: 1, month: '2026-08-01', sales: 300000, invoice_count: 10 },
      { account_id: 1, month: '2026-09-01', sales: 300000, invoice_count: 10 },
      { account_id: 1, month: '2026-10-01', sales: 300000, invoice_count: 10 },
      { account_id: 1, month: '2026-11-01', sales: 100000, invoice_count: 4 },
    ];
    const daily = ['2026-08-15', '2026-09-15', '2026-10-15', '2026-11-15', '2026-12-02'].map((d) => day(1, d, 400000));
    const row = portfolioRow({ id: 1, label: 'A' }, daily, months, asOf);
    expect(row.signals.map((s) => s.id)).toEqual(['sales']);
  });

  it('does not treat falling A/R as a review reason', () => {
    const row = client(1, 'A', 400000, 200000);
    expect(row.direction).toBe('falling');
    expect(row.needsReview).toBe(false);
  });

  it('needs review exactly when the existing manual-review rules say so', () => {
    const cases = [
      [100000, 100000, 200000],
      [280000, 330000, 300000],
      [280000, 290000, 300000],
      [100000, 290000, 0],
      [400000, 200000, 0],
      [1000, 3000, 0],
    ];
    for (const [before, now, limit] of cases) {
      const daily = [day(1, '2026-11-02', before, limit), day(1, '2026-12-02', now, limit)];
      const old = overviewRow({ id: 1, label: 'A' }, daily, [], asOf);
      expect(portfolioRow({ id: 1, label: 'A' }, daily, [], asOf).needsReview).toBe(old.review.length > 0);
    }
  });
});

describe('directionOf', () => {
  it('calls a move of 10% or more growing or falling, smaller steady, none unknown', () => {
    expect(directionOf({ amount: 10, percent: 12 })).toBe('growing');
    expect(directionOf({ amount: -10, percent: -12 })).toBe('falling');
    expect(directionOf({ amount: 1, percent: 3 })).toBe('steady');
    expect(directionOf(null)).toBeNull();
    expect(directionOf({ amount: 5, percent: null })).toBeNull();
  });
});

describe('filters and sorting', () => {
  const rows = [
    client(1, 'Acme Freight', 100000, 290000, 300000),
    client(2, 'Bolt Haulers', 100000, 130000, 400000),
    client(3, 'Cargo Co', 200000, 100000, 0),
    client(4, 'Delta', 280000, 330000, 300000),
    client(5, 'Echo', 50000, 50500, 0),
  ];

  it('counts what each chip would show', () => {
    expect(filterCounts(rows)).toEqual({ review: 2, growing: 3, falling: 1, near: 2, over: 1 });
  });

  it('shows everything with no filter and only matches with a search', () => {
    expect(filterRows(rows, [], '')).toHaveLength(5);
    expect(filterRows(rows, [], ' bolt ').map((r) => r.id)).toEqual([2]);
  });

  it('combines chips: every chosen one must match', () => {
    expect(filterRows(rows, ['growing', 'near'], '').map((r) => r.id)).toEqual([1, 4]);
    expect(filterRows(rows, ['near', 'over'], '').map((r) => r.id)).toEqual([4]);
    expect(filterRows(rows, ['falling', 'near'], '')).toEqual([]);
  });

  it('sorts by a column and puts rows without a value last either way', () => {
    expect(sortRows(rows, 'limit', true).map((r) => r.id)).toEqual([4, 1, 2, 3, 5]);
    expect(sortRows(rows, 'limit', false).map((r) => r.id)).toEqual([2, 1, 4, 3, 5]);
    expect(sortRows(rows, 'label', false).map((r) => r.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('sorts by the chosen change window', () => {
    expect(sortRows(rows, 'change', true, 30).map((r) => r.id)[0]).toBe(1);
    expect(sortRows(rows, 'change', false, 30).map((r) => r.id)[0]).toBe(3);
  });

  it('lists the clients needing review most serious first', () => {
    expect(reviewOrder(rows).map((r) => r.id)).toEqual([4, 1]);
  });
});

describe('overLimit', () => {
  it('finds the day the client went over and stayed over', () => {
    const daily = [day(1, '2026-11-28', 290000, 300000), day(1, '2026-11-29', 310000, 300000), day(1, '2026-11-30', 305000, 300000), day(1, '2026-12-02', 330000, 300000)];
    expect(overLimit(daily)).toEqual({ since: '2026-11-29', days: 4, overBy: 30000 });
  });

  it('starts a new run after a day back under the limit', () => {
    const daily = [day(1, '2026-11-28', 310000, 300000), day(1, '2026-11-29', 290000, 300000), day(1, '2026-12-02', 320000, 300000)];
    expect(overLimit(daily)?.since).toBe('2026-12-02');
  });

  it('is null when under the limit or with no limit', () => {
    expect(overLimit([day(1, '2026-12-02', 100000, 300000)])).toBeNull();
    expect(overLimit([day(1, '2026-12-02', 100000, 0)])).toBeNull();
    expect(overLimit([])).toBeNull();
  });
});
