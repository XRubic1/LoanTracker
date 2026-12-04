import { describe, expect, it } from 'vitest';
import { batchDaysOverview, clientPattern, dayDollars, dailyTotalAr, weekdayIndex, weeklyBatchCounts, type BatchRow } from './batchPattern';

const b = (account_id: number, post_date: string, amount = 100): BatchRow => ({ account_id, post_date, amount, invoice_count: 1 });
const TODAY = '2026-12-04'; // a Friday

describe('weekday', () => {
  it('counts Monday as 0', () => {
    expect(weekdayIndex('2026-12-07')).toBe(0);
    expect(weekdayIndex('2026-12-04')).toBe(4);
    expect(weekdayIndex('2026-12-06')).toBe(6);
  });
});

describe('one client pattern', () => {
  it('finds the usual day', () => {
    const rows = [b(1, '2026-11-03'), b(1, '2026-11-10'), b(1, '2026-11-17'), b(1, '2026-11-24'), b(1, '2026-12-01'), b(1, '2026-11-26')]; // 5 Tuesdays, 1 Thursday
    const p = clientPattern(rows, TODAY);
    expect(p.counts).toEqual([0, 5, 0, 1, 0, 0, 0]);
    expect(p.usual).toMatchObject({ name: 'Tuesday', share: 83 });
    expect(p.steady).toBe(true);
    expect(p.last).toBe('2026-12-01');
    expect(p.daysLabel).toBe('Tue');
    expect(p.sentence).toContain('Sends batches: Tue (6 batches');
  });
  it('says there is no fixed day when it is spread out', () => {
    const p = clientPattern([b(1, '2026-11-02'), b(1, '2026-11-04'), b(1, '2026-11-06')], TODAY);
    expect(p.steady).toBe(false);
    expect(p.daysLabel).toBe('Mon, Wed, Fri');
  });
  it('handles no batches', () => {
    expect(clientPattern([], TODAY).usual).toBeNull();
  });
});

describe('dollars per day', () => {
  const rows = [b(1, '2026-11-30', 10000), b(1, '2026-11-30', 500), b(1, '2026-12-02', 4000), b(1, '2026-11-24', 7000)];
  const d = dayDollars(rows, TODAY, 3);
  it('adds up each weekday of each week, newest week first', () => {
    expect(d.weeks.map((w) => w.start)).toEqual(['2026-11-30', '2026-11-23', '2026-11-16']);
    expect(d.weeks[0].amounts).toEqual([10500, 0, 4000, 0, 0, 0, 0]);
    expect(d.weeks[1].amounts[1]).toBe(7000);
    expect(d.weeks[0].total).toBe(14500);
  });
  it('gives totals, the average week and the best day', () => {
    expect(d.total).toBe(21500);
    expect(d.count).toBe(4);
    expect(d.avgPerWeek).toBeCloseTo(7166.67, 1);
    expect(d.bestDay).toBe('Monday');
    expect(d.totals[0]).toBe(10500);
  });
});

describe('sending every weekday', () => {
  it('says every weekday when all five days are used', () => {
    const rows = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'].map((d) => b(1, d));
    expect(clientPattern(rows, TODAY).daysLabel).toBe('Every weekday');
  });
});

describe('all clients', () => {
  const rows = [b(1, '2026-11-03'), b(1, '2026-11-10'), b(2, '2026-11-05'), b(2, '2026-11-12')];
  const o = batchDaysOverview([{ id: 1, label: 'Alpha' }, { id: 2, label: 'Beta' }, { id: 3, label: 'Gamma' }], rows, TODAY);
  it('lists who submits on which day', () => {
    expect(o.groups).toEqual([
      { label: 'Thu', clients: ['Beta'] },
      { label: 'Tue', clients: ['Alpha'] },
    ]);
    expect(o.noBatches).toEqual(['Gamma']);
    expect(o.totals).toEqual([0, 2, 0, 2, 0, 0, 0]);
  });
  it('counts batches per week, oldest first', () => {
    const w = weeklyBatchCounts(rows, TODAY, 5);
    expect(w.map((x) => x.value)).toEqual([2, 2, 0, 0, 0]);
    expect(w[w.length - 1].label).toBe('11/30');
  });
});

describe('daily total A/R', () => {
  it('adds the clients up and shows the change', () => {
    const rows = [
      { account_id: 1, day: '2026-12-02', ar_balance: 100 },
      { account_id: 2, day: '2026-12-02', ar_balance: 50 },
      { account_id: 1, day: '2026-12-03', ar_balance: 120 },
      { account_id: 2, day: '2026-12-03', ar_balance: 40 },
    ];
    const t = dailyTotalAr(rows);
    expect(t.map((d) => d.total)).toEqual([150, 160]);
    expect(t[1].dayChange).toBe(10);
    expect(t[0].dayChange).toBeNull();
  });
  it('leaves out a day with most clients missing', () => {
    const rows = [
      ...[1, 2, 3, 4, 5].map((id) => ({ account_id: id, day: '2026-12-02', ar_balance: 10 })),
      { account_id: 1, day: '2026-12-03', ar_balance: 10 },
    ];
    expect(dailyTotalAr(rows).map((d) => d.day)).toEqual(['2026-12-02']);
  });
});
