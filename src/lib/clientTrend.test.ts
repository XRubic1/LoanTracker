import { describe, expect, it } from 'vitest';
import { buildTrendModel, PRINT_COLORS, trendCharts, trendReportHtml } from './clientTrend';
import type { DailyRow, MonthRow } from './clientAnalysis';

const day = (iso: string, ar: number): DailyRow => ({
  day: iso,
  ar_balance: ar,
  cash_reserves: 0,
  escrow_reserves: 0,
  total_loan: 0,
  advanced_balance: 0,
  credit_limit: 0,
});
const month = (m: string, sales: number): MonthRow => ({
  month: m,
  sales,
  invoice_count: 10,
  collections: null,
  chargebacks: null,
  chargebacks_other: null,
  give_backs: null,
  manual: {},
});
const settings = { advance_rate: 98, hold_accounts: 0, active_debtors: null };

const daily = ['2026-10-28', '2026-11-04', '2026-11-11', '2026-11-18', '2026-11-25', '2026-12-02'].map((d, i) => day(d, [100000, 120000, 110000, 130000, 150000, 180000][i]));
const months = [month('2026-09-01', 200000), month('2026-10-01', 100000), month('2026-11-01', 150000), month('2026-12-01', 60000)];

describe('client trend analysis', () => {
  const model = buildTrendModel('Acme <Freight>', { daily, months, settings }, '2026-12-02');

  it('says what the weekly balances did', () => {
    expect(model.weekly.map((p) => p.value)).toEqual([100000, 120000, 110000, 130000, 150000, 180000]);
    expect(model.findings[0]).toContain('growing');
    expect(model.findings[0]).toContain('+80.0%');
  });

  it('compares this month so far and last month with the months before', () => {
    expect(model.findings.join(' ')).toMatch(/Dec sales so far are 60,000, behind the average of the previous 3 months/);
    expect(model.findings.join(' ')).toMatch(/Nov sales are 150,000, ahead of Oct \(100,000\)/);
  });

  it('draws the charts with real numbers and escapes the client name in the report', () => {
    const charts = trendCharts(model, PRINT_COLORS);
    expect(charts.length).toBeGreaterThanOrEqual(3);
    for (const c of charts) expect(c.svg).not.toMatch(/NaN|undefined|Infinity/);
    const html = trendReportHtml(model);
    expect(html).toContain('Acme &lt;Freight&gt;');
    expect(html).not.toContain('<Freight>');
  });

  it('copes with no data at all', () => {
    const empty = buildTrendModel('New', { daily: [], months: [], settings }, '2026-12-02');
    expect(empty.weekly).toEqual([]);
    expect(trendCharts(empty, PRINT_COLORS)).toEqual([]);
    expect(empty.findings).toHaveLength(1);
  });
});
