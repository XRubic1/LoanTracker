import { describe, expect, it } from 'vitest';
import { reserveBreakdownHtml } from './reserveBreakdownReport';

const b = {
  closing: 3512,
  release: { date: '2026-10-28', released: 700, balanceAfter: 800 },
  carried: 800,
  carriedUnattributed: 600,
  carriedInvoices: [{ invNo: 'B', invoiceKey: 2, loadNo: 'L-77', broker: 'BOLT <LLC>', net: 200, invoiceAmount: 2000 }],
  since: [{ date: '2026-12-03', activity: 'Held', description: '', invNo: 'C', loadNo: 'L-9', broker: 'CARGO', amount: 2712 }],
};

describe('reserve breakdown report', () => {
  const html = reserveBreakdownHtml('Lex Freight', '2026-12-04', b, false);
  it('shows the balance after the release, the movements since, and a total that adds up', () => {
    expect(html).toContain('Current reserve balance: $3,512.00');
    expect(html).toContain('After the last reserve release on 10/28/2026 ($700.00 released), $800.00 remained.');
    expect(html).toContain('12/03/2026');
    expect(html).toContain('$2,712.00');
    expect(html).toContain('L-77');
    expect(html).toContain('$600.00 of this balance comes from invoices older');
  });
  it('escapes broker names and does not print by itself when told not to', () => {
    expect(html).toContain('BOLT &lt;LLC&gt;');
    expect(html).not.toContain('window.print');
  });
});
