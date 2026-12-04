import { describe, expect, it } from 'vitest';
import {
  buildRows,
  concentration,
  escrowFor,
  fundsEmployed,
  compareLastMonth,
  monthlyAverage,
  overviewRow,
  type OverviewDay,
  position,
  totals,
  type DailyRow,
  type MonthRow,
} from './clientAnalysis';

/** Figures from a TruFunding Client Analysis report as of 2 December 2026, with the portal's own monthly numbers. */
const settings = { advance_rate: 98, hold_accounts: 0, active_debtors: 136 };
const month = (
  m: string,
  sales: number,
  invoices: number,
  manual: MonthRow['manual'],
  portal: Partial<MonthRow>
): MonthRow => ({
  month: `2026-${m}-01`,
  sales,
  invoice_count: invoices,
  collections: null,
  chargebacks: null,
  chargebacks_other: null,
  give_backs: null,
  manual,
  ...portal,
});

const months: MonthRow[] = [
  month('09', 194057, 119, { avg_balance: 234157.43, avg_funds: 229713.76, earnings: 3920.42, dilution: 1.55 }, {
    collections: 217175.75, chargebacks: 47.25, chargebacks_other: 3385, give_backs: -1650,
  }),
  month('10', 330250, 167, { avg_balance: 260538.35, avg_funds: 256568.55, earnings: 4021.11 }, {
    collections: 228153.25, chargebacks: 15.75, give_backs: -555,
  }),
  month('11', 409058.84, 223, { avg_balance: 405090.39, avg_funds: 396845.35, earnings: 3832.82 }, {
    collections: 245647, chargebacks: 171, give_backs: -568,
  }),
  month('12', 0, 0, { avg_balance: 449708.84, avg_funds: 439206.52, earnings: 641 }, {
    collections: 32046.5, chargebacks: 3.5, give_backs: null,
  }),
];

const rows = buildRows(months, [], settings, '2026-12-02');
const at = (i: number) => rows[i];

describe('Client Analysis report figures', () => {
  it('yield is earnings over average funds, times 12', () => {
    expect(at(0).yield.value).toBeCloseTo(20.48, 2);
    expect(at(1).yield.value).toBeCloseTo(18.81, 2);
    expect(at(2).yield.value).toBeCloseTo(11.59, 2);
    expect(at(3).yield.value).toBeCloseTo(1.75, 2);
  });

  it('days turn is average balance over sales, times 365/12', () => {
    expect(at(0).daysTurn.value).toBeCloseTo(36.7, 2);
    expect(at(1).daysTurn.value).toBeCloseTo(24.0, 2);
    expect(at(2).daysTurn.value).toBeCloseTo(30.12, 2);
    expect(at(3).daysTurn.value).toBe(0);
  });

  it('dilution is calculated when no other chargebacks were posted, and left to be typed in otherwise', () => {
    expect(at(0).dilution).toEqual({ value: 1.55, source: 'typed' });
    expect(at(1).dilution.value).toBeCloseTo(-0.24, 2);
    expect(at(2).dilution.value).toBeCloseTo(-0.16, 2);
    expect(at(3).dilution.value).toBeCloseTo(0.01, 2);
    const withoutTyped = buildRows([{ ...months[0], manual: {} }], [], settings, '2026-12-02');
    expect(withoutTyped[0].dilution.value).toBeNull();
  });

  it('average invoice is sales over invoices', () => {
    expect(at(0).avgInvoice.value).toBeCloseTo(1630.73, 2);
  });

  it('totals match the report', () => {
    const t = totals(rows);
    expect(t.sales).toBeCloseTo(233341.46, 2);
    expect(t.avgBalance).toBeCloseTo(337373.75, 2);
    expect(t.avgFunds).toBeCloseTo(330583.54, 1);
    expect(t.earnings).toBeCloseTo(3103.84, 2);
    expect(t.yield).toBeCloseTo(11.27, 2);
  });
});

describe('position under the table', () => {
  const day: DailyRow = {
    day: '2026-12-02',
    ar_balance: 449708.84,
    cash_reserves: 2512.26,
    escrow_reserves: 0,
    total_loan: 441712.25,
    advanced_balance: 428170.66,
    credit_limit: 700000,
  };

  it('estimates escrowed reserves from the advance rate when the portal has none', () => {
    expect(escrowFor(day, 98)).toBe(8994.17);
    expect(escrowFor({ ...day, escrow_reserves: 5000 }, 98)).toBe(5000);
  });

  it('funds employed, additional loan and total loan', () => {
    expect(fundsEmployed(day, 98)).toBe(438202.41);
    const p = position(day, settings);
    expect(p.adjustedFunds).toBe(438202.41);
    expect(p.additionalLoan).toBe(3509.84);
    expect(p.totalLoan).toBe(441712.25);
  });

  it('debtor concentration is each balance over A/R', () => {
    const top = concentration(
      [
        { name: 'LANDSTAR RANGER', balance: 22600 },
        { name: 'TRAFFIX', balance: 15000 },
        { name: 'PRIORITY 1 INC', balance: 14567.5 },
        { name: 'ECHO GLOBAL LOGISTICS INC', balance: 14150 },
        { name: 'AXLE LOGISTICS, LLC', balance: 14075 },
      ],
      449708.84
    );
    expect(top.map((d) => d.percent.toFixed(2))).toEqual(['5.03', '3.34', '3.24', '3.15', '3.13']);
  });
});

describe('daily averages', () => {
  const day = (d: string, ar: number): DailyRow => ({
    day: d,
    ar_balance: ar,
    cash_reserves: 0,
    escrow_reserves: 0,
    total_loan: ar,
    advanced_balance: 0,
    credit_limit: 0,
  });

  it('carries a missed day forward and marks a month that started late as partial', () => {
    const rows = [day('2026-12-01', 100), day('2026-12-03', 200)];
    const full = monthlyAverage(rows, '2026-12-01', (d) => d.ar_balance, '2026-12-03');
    expect(full).toMatchObject({ value: 133.33, days: 3, partial: true });
    const late = monthlyAverage([day('2026-12-02', 100)], '2026-12-01', (d) => d.ar_balance, '2026-12-03');
    expect(late.partial).toBe(true);
    expect(late.value).toBe(100);
  });

  it('is complete for a finished month with data from the first day to the last', () => {
    const all = Array.from({ length: 30 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, '0')}`, 100 + i));
    const figure = monthlyAverage(all, '2026-11-01', (d) => d.ar_balance, '2026-12-02');
    expect(figure.partial).toBe(false);
    expect(figure.days).toBe(30);
  });

  it('has nothing for a month with no snapshots', () => {
    expect(monthlyAverage([], '2026-10-01', (d) => d.ar_balance, '2026-12-02').value).toBeNull();
  });
});

describe('all clients at a glance', () => {
  const d = (account_id: number, day: string, ar_balance: number): OverviewDay => ({
    account_id,
    day,
    ar_balance,
    total_loan: 0,
    credit_limit: 0,
  });

  /** Every day of a month at one balance. */
  const month = (account_id: number, key: string, balance: number): OverviewDay[] => {
    const year = Number(key.slice(0, 4));
    const mon = Number(key.slice(5, 7));
    const length = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    return Array.from({ length }, (_, i) => d(account_id, `${key.slice(0, 7)}-${String(i + 1).padStart(2, '0')}`, balance));
  };
  const sales = (account_id: number, key: string, amount: number) => ({ account_id, month: key, sales: amount, invoice_count: 100 });

  it('shows the latest balance and how it moved over 7 and 30 days', () => {
    const daily = [d(1, '2026-11-02', 400000), d(1, '2026-11-25', 440000), d(1, '2026-12-01', 460000), d(1, '2026-12-02', 449708.84), d(2, '2026-12-02', 10)];
    const months = [
      { account_id: 1, month: '2026-12-01', sales: 0, invoice_count: 0 },
      { account_id: 1, month: '2026-11-01', sales: 409058.84, invoice_count: 225 },
    ];
    const row = overviewRow({ id: 1, label: 'PSFR' }, daily, months, '2026-12-02');
    expect(row.balance).toBe(449708.84);
    expect(row.asOf).toBe('2026-12-02');
    // A week before 2 December is 25 November (440,000); a month before is the 2 November snapshot.
    expect(row.change7?.amount).toBe(9708.84);
    expect(row.change30?.amount).toBe(49708.84);
    expect(row.change30?.percent).toBeCloseTo(12.43, 2);
    expect(row.salesThisMonth).toBe(0);
    expect(row.salesLastMonth).toBe(409058.84);
    // No invoices bought yet this month, so last month's average is shown.
    expect(row.avgInvoice).toBeCloseTo(1818.04, 2);
    // Weeks end 7 days apart on the latest day; the history starts 2 November, so Week 1 (28 October) has no balance.
    expect(row.weeks).toEqual([null, 400000, 400000, 400000, 440000, 449708.84]);
    expect(row.changeWeeks).toBeNull();
    expect(row.trend).toEqual([400000, 400000, 400000, 440000, 449708.84]);
    expect(row.monthTrend).toEqual([400000, 440000, 460000, 449708.84]);
    expect(row.review).toEqual([]);
  });

  it('sets this month and last month against the earlier months', () => {
    const key = (m: string) => ({ account_id: 1, month: m, invoice_count: 10 });
    const months = [
      { ...key('2026-12-01'), sales: 60000 },
      { ...key('2026-11-01'), sales: 150000 },
      { ...key('2026-10-01'), sales: 100000 },
      { ...key('2026-09-01'), sales: 200000 },
      { ...key('2026-08-01'), sales: 150000 },
    ];
    const row = overviewRow({ id: 1, label: 'Sales' }, [d(1, '2026-12-02', 100)], months, '2026-12-02');
    expect(row.sales4).toEqual([60000, 150000, 100000, 200000]);
    // December so far (60,000) against the average of Nov, Oct, Sep, Aug (150,000).
    expect(row.vsAverage).toMatchObject({ current: 60000, baseline: 150000, amount: -90000, basedOn: 4, partial: true, verdict: 'falling' });
    expect(row.vsAverage?.percent).toBeCloseTo(-60, 5);
    // November (150,000) against October (100,000).
    expect(row.lastVsPrev).toMatchObject({ current: 150000, baseline: 100000, amount: 50000, partial: false, verdict: 'growing' });
  });

  it('has no sales comparison without the months to compare with', () => {
    const row = overviewRow({ id: 1, label: 'New' }, [d(1, '2026-12-02', 100)], [{ account_id: 1, month: '2026-12-01', sales: 5, invoice_count: 1 }], '2026-12-02');
    expect(row.vsAverage).toBeNull();
    expect(row.lastVsPrev).toBeNull();
  });

  it('shows six weekly balances, Week 1 the oldest and Week 6 now, and the trend follows them', () => {
    const daily = [
      d(1, '2026-10-28', 100),
      d(1, '2026-11-04', 120),
      d(1, '2026-11-11', 110),
      d(1, '2026-11-18', 130),
      d(1, '2026-11-25', 150),
      d(1, '2026-12-02', 180),
    ];
    const row = overviewRow({ id: 1, label: 'Grow' }, daily, [], '2026-12-02');
    expect(row.weeks).toEqual([100, 120, 110, 130, 150, 180]);
    expect(row.trend).toEqual([100, 120, 110, 130, 150, 180]);
    expect(row.changeWeeks).toEqual({ amount: 80, percent: 80 });
  });

  it('has no change until there is an earlier balance to compare with', () => {
    const row = overviewRow({ id: 1, label: 'New' }, [d(1, '2026-12-02', 100)], [], '2026-12-02');
    expect(row.change7).toBeNull();
    expect(row.change30).toBeNull();
    expect(row.avgInvoice).toBeNull();
    expect(row.compare).toBeNull();
  });

  it('a client with no data yet is listed without figures', () => {
    const row = overviewRow({ id: 9, label: 'Empty' }, [], [], '2026-12-02');
    expect(row.balance).toBeNull();
    expect(row.trend).toEqual([]);
    expect(row.review).toEqual([]);
  });

  describe('last month against the months before', () => {
    const history = (last: number) => [
      ...month(1, '2026-08-01', 400000),
      ...month(1, '2026-09-01', 400000),
      ...month(1, '2026-10-01', 400000),
      ...month(1, '2026-11-01', last),
    ];
    const monthly = (last: number) => [
      sales(1, '2026-08-01', 300000),
      sales(1, '2026-09-01', 300000),
      sales(1, '2026-10-01', 300000),
      sales(1, '2026-11-01', last),
    ];

    it('says growing, steady or falling by the average A/R balance', () => {
      expect(compareLastMonth(history(440000), monthly(330000), '2026-12-02')?.verdict).toBe('growing');
      expect(compareLastMonth(history(410000), monthly(300000), '2026-12-02')?.verdict).toBe('steady');
      expect(compareLastMonth(history(350000), monthly(240000), '2026-12-02')?.verdict).toBe('falling');
    });

    it('gives the balance and sales moves in percent', () => {
      const result = compareLastMonth(history(350000), monthly(240000), '2026-12-02');
      expect(result?.balance?.percent).toBeCloseTo(-12.5, 1);
      expect(result?.sales?.percent).toBeCloseTo(-20, 1);
      expect(result?.basedOn).toBe(3);
      expect(result?.partial).toBe(false);
    });

    it('uses as many earlier months as there are, and needs at least one', () => {
      const two = [...month(1, '2026-10-01', 400000), ...month(1, '2026-11-01', 200000)];
      expect(compareLastMonth(two, [], '2026-12-02')?.balance?.percent).toBeCloseTo(-50, 1);
      expect(compareLastMonth(month(1, '2026-11-01', 200000), [], '2026-12-02')).toBeNull();
    });

    it('marks a last month whose balances start part way through as partial', () => {
      const late = [...month(1, '2026-10-01', 400000), ...month(1, '2026-11-01', 300000).slice(14)];
      expect(compareLastMonth(late, [], '2026-12-02')?.partial).toBe(true);
    });
  });

  describe('manual review warning', () => {
    const asOf = '2026-12-02';
    const rowFor = (last: number, now = last) =>
      overviewRow(
        { id: 1, label: 'Client' },
        [
          ...month(1, '2026-08-01', 400000),
          ...month(1, '2026-09-01', 400000),
          ...month(1, '2026-10-01', 400000),
          ...month(1, '2026-11-01', last),
          d(1, '2026-12-01', now),
          d(1, '2026-12-02', now),
        ],
        [],
        asOf
      );

    it('flags a client whose last month average fell by more than 30%', () => {
      const row = rowFor(250000, 250000);
      expect(row.review.length).toBeGreaterThan(0);
      expect(row.review.join(' ')).toContain('Last month');
    });

    it('flags a balance down more than 30% in 30 days', () => {
      // November held at 400,000 on average, but the balance on 2 December is 270,000 (-32.5% on 2 November).
      const row = rowFor(400000, 270000);
      expect(row.review.join(' ')).toContain('30 days');
    });

    it('does not flag a smaller fall, or a growing client', () => {
      expect(rowFor(300000, 300000).review).toEqual([]);
      expect(rowFor(450000, 450000).review).toEqual([]);
    });

    it('flags a client at or over its credit limit', () => {
      const at = (loan: number) =>
        overviewRow(
          { id: 1, label: 'Client' },
          [{ ...d(1, '2026-12-02', 300000), total_loan: loan, credit_limit: 300000 }],
          [],
          asOf
        ).review.join(' ');
      expect(at(250000)).toBe('');
      expect(at(290000)).toContain('Close to the credit limit');
      expect(at(330000)).toContain('Over the credit limit');
    });

    it('flags a steady slide that no single month shows', () => {
      const daily = [
        d(1, '2026-09-03', 500000),
        d(1, '2026-11-02', 440000),
        d(1, '2026-11-25', 410000),
        d(1, '2026-12-02', 380000),
      ];
      const row = overviewRow({ id: 1, label: 'Client' }, daily, [], asOf);
      expect(row.review.join(' ')).toContain('keeps falling');
    });

    it('flags sales that collapsed even when A/R has not moved', () => {
      const months = [
        { account_id: 1, month: '2026-08-01', sales: 300000, invoice_count: 10 },
        { account_id: 1, month: '2026-09-01', sales: 300000, invoice_count: 10 },
        { account_id: 1, month: '2026-10-01', sales: 300000, invoice_count: 10 },
        { account_id: 1, month: '2026-11-01', sales: 100000, invoice_count: 4 },
      ];
      const daily = [
        ...month(1, '2026-08-01', 400000),
        ...month(1, '2026-09-01', 400000),
        ...month(1, '2026-10-01', 400000),
        ...month(1, '2026-11-01', 400000),
        d(1, '2026-12-02', 400000),
      ];
      expect(overviewRow({ id: 1, label: 'Client' }, daily, months, asOf).review.join(' ')).toContain('sales are down');
    });

    it('flags A/R that grew very fast', () => {
      const row = overviewRow({ id: 1, label: 'Client' }, [d(1, '2026-11-02', 100000), d(1, '2026-12-02', 180000)], [], asOf);
      expect(row.review.join(' ')).toContain('grew 80%');
    });

    it('ignores balances too small to matter', () => {
      const tiny = overviewRow(
        { id: 1, label: 'Tiny' },
        [...month(1, '2026-10-01', 2000), ...month(1, '2026-11-01', 500), d(1, '2026-12-02', 500)],
        [],
        asOf
      );
      expect(tiny.review).toEqual([]);
    });
  });
});
