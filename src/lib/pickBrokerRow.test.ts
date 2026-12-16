import { describe, expect, it } from 'vitest';
import { pickBrokerRow } from '../../supabase/functions/_shared/debtorRecord';

const rows = [
  { DebtorKey: 1, company: 'C.H. ROBINSON' },
  { DebtorKey: 2, company: 'C.H. ROBINSON' },
];

describe('pickBrokerRow', () => {
  it('takes the record our invoices were billed to when two share a name', () => {
    expect(pickBrokerRow(rows, 'C.H. ROBINSON', [2, 1])).toBe(rows[1]);
  });
  it('takes neither when nothing says which', () => {
    expect(pickBrokerRow(rows, 'C.H. ROBINSON', [])).toBe('ambiguous');
    expect(pickBrokerRow(rows, 'Someone Else', [])).toBe('missing');
  });
  it('takes the only record of the name', () => {
    expect(pickBrokerRow(rows.slice(0, 1), 'C.H. ROBINSON', [])).toBe(rows[0]);
  });
});
