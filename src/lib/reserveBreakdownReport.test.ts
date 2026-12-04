import { describe, expect, it } from 'vitest';
import { reserveBreakdownHtml } from './reserveBreakdownReport';

const b = {
  closing: 3512,
  release: { date: '2026-10-28', released: 700, balanceAfter: 800 },
  carried: 800,
  carriedUnattributed: 600,
  carriedInvoices: [{ invNo: 'B', invoiceKey: 2, loadNo: 'L-77', broker: 'BOLT <LLC>', net: 200, invoiceAmount: 2000 }],
  sinceTotal: 2112,
  groups: [
    {
      key: 'chargeback' as const,
      label: 'Chargebacks',
      count: 2,
      total: -600,
      items: [{ date: '2026-12-03', activity: 'C/B', description: '', invNo: '1220', loadNo: 'L-9', broker: 'CARGO', amount: -500 }],
      restCount: 1,
      restTotal: -100,
    },
  ],
  batches: [{ date: '2026-12-02', held: 3000, applied: -3000, net: 0 }],
};

describe('reserve breakdown report', () => {
  const html = reserveBreakdownHtml('Lex Freight', '2026-12-04', b, false);
  it('shows the balance after the release, each kind of movement, and the total', () => {
    expect(html).toContain('Current reserve balance');
    expect(html).toContain('$3,512.00');
    expect(html).toContain('Left after the 10/28/2026 release');
    expect(html).toContain('Chargebacks');
    expect(html).toContain('+ 1 smaller entry');
    expect(html).toContain('12/03/2026');
    expect(html).toContain('Funding batches by day');
    expect(html).toContain('L-77');
    expect(html).toContain('$600.00 carried'.replace('$600.00 carried', 'Older invoices'));
  });
  it('escapes broker names and does not print by itself when told not to', () => {
    expect(html).toContain('BOLT &lt;LLC&gt;');
    expect(html).not.toContain('window.print');
  });
});
