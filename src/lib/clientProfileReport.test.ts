import { describe, expect, it } from 'vitest';
import { dayDollars } from './batchPattern';
import { profileReportHtml, type ProfileReport } from './clientProfileReport';

const base: ProfileReport = {
  name: 'Pure <Logistics> LLC',
  subtitle: 'Pays by ACH',
  asOf: '12/04/2026',
  alerts: ['Insurance cancels in 5 days.'],
  kpis: [{ label: 'A/R now', value: '$300,000', sub: '▼ $100,000 in 30 days' }],
  charts: [{ title: 'A/R, last 90 days', svg: '<svg></svg>' }],
  salesMonths: [{ month: 'November 2026', sales: '$500,000', invoices: '40 invoices' }],
  brokers: [{ name: 'TQL', percent: 31.2, balance: 93600, over: true }],
  insurance: ['Status: OK · DOT 123'],
  loans: [{ loan: 'L1', provider: 'TruFunding', left: '$750.00', installment: '$250.00', paid: '1/4', next: '12/08/2026' }],
  reserves: [],
  fuel: [],
  batches: { sentence: 'Sends batches: Tue.', days: dayDollars([{ account_id: 1, post_date: '2026-12-01', amount: 10000, invoice_count: 1 }], '2026-12-04', 2) },
};

describe('client report', () => {
  const html = profileReportHtml(base);
  it('escapes the client name and shows the figures', () => {
    expect(html).toContain('Pure &lt;Logistics&gt; LLC');
    expect(html).not.toContain('<Logistics>');
    expect(html).toContain('$300,000');
    expect(html).toContain('Insurance cancels in 5 days.');
  });
  it('writes the sections that have something in them and skips the empty ones', () => {
    expect(html).toContain('Biggest brokers');
    expect(html).toContain('TQL  (over 20%)');
    expect(html).toContain('Loans');
    expect(html).not.toContain('Reserve deductions');
    expect(html).not.toContain('Fuel / AAA payments');
  });
  it('writes the open A/R ages when they are known', () => {
    const withAging = profileReportHtml({
      ...base,
      aging: { parts: [{ label: 'Over 60 days', amount: '$3,000', count: 1, percent: '50%' }], oldest: [{ invoice: 'C', broker: 'TQL', open: '$3,000', age: '75 days' }] },
    });
    expect(withAging).toContain('Over 60 days');
    expect(withAging).toContain('75 days');
    expect(html).not.toContain('Open A/R by age');
  });
  it('writes the 12-week batch dollars', () => {
    expect(html).toContain('Week of');
    expect(html).toContain('$10K');
  });
});
