import { describe, expect, it } from 'vitest';
import { canReadChangesOnly, changesSince, differs, goneInvoices, lookupsNeeded, searchFrom } from './deltaSync';

const now = new Date('2026-12-16T12:00:00Z');
const state = { full_read_at: '2026-12-12T00:00:00Z', read_at: '2026-12-15T12:00:00Z', username: 'Acme' };

describe('canReadChangesOnly', () => {
  it('reads changes only after a recent full read of the same login', () => {
    expect(canReadChangesOnly(state, 'acme', now)).toBe(true);
  });
  it('reads in full for a new client, another login or a week-old full read', () => {
    expect(canReadChangesOnly(null, 'acme', now)).toBe(false);
    expect(canReadChangesOnly(state, 'other', now)).toBe(false);
    expect(canReadChangesOnly({ ...state, full_read_at: '2026-12-08T11:00:00Z' }, 'acme', now)).toBe(false);
  });
});

describe('how far back', () => {
  it('asks for changes from three days before the last read', () => {
    expect(changesSince(state.read_at).toISOString()).toBe('2026-12-12T12:00:00.000Z');
  });
  it('searches 45 days back, ignoring a few older invoices that are looked up alone', () => {
    expect(searchFrom(state.read_at, ['2026-12-01', '2026-06-01', null]).toISOString().slice(0, 10)).toBe('2026-10-31');
  });
  it('reaches back to the oldest when many older invoices moved', () => {
    const many = Array.from({ length: 9 }, (_, i) => `2026-08-${String(i + 10).padStart(2, '0')}`);
    expect(searchFrom(state.read_at, many).toISOString().slice(0, 10)).toBe('2026-08-09');
  });
});

describe('lookupsNeeded', () => {
  const saved = new Map([[1, { invoice_no: 'A1' }], [2, { invoice_no: 'A2' }]]);
  it('asks only for what the search missed', () => {
    const out = lookupsNeeded([{ key: 1, invoiceNo: 'x' }, { key: 3, invoiceNo: 'C' }], [{ key: 2, invoiceNo: 'A2' }, { key: 4, invoiceNo: 'D' }, { key: 5, invoiceNo: 'E' }], saved, new Set([5]));
    expect(out).toEqual([{ key: 1, invoiceNo: 'A1', mustFind: true }, { key: 3, invoiceNo: 'C', mustFind: false }, { key: 4, invoiceNo: 'D', mustFind: true }]);
  });
  it('gives up when there are too many', () => {
    expect(lookupsNeeded(Array.from({ length: 26 }, (_, i) => ({ key: i + 10, invoiceNo: 'n' })), [], saved, new Set())).toBeNull();
  });
});

describe('differs', () => {
  const row = { invoice_no: 'A', amount: 100, balance: 100, purchase_date: '2026-11-01', paid_date: null };
  it('skips an invoice that did not change', () => {
    expect(differs(row, { amount: 100, balance: 100 }, true, false)).toBe(false);
  });
  it('writes a new one, a payment and a first purchase date', () => {
    expect(differs(undefined, { amount: 1, balance: 1 }, false, false)).toBe(true);
    expect(differs(row, { amount: 100, balance: 0 }, true, true)).toBe(true);
    expect(differs({ ...row, purchase_date: null }, { amount: 100, balance: 100 }, true, false)).toBe(true);
  });
});

describe('goneInvoices', () => {
  const rows = [
    { invoice_key: 1, balance: 50, invoice_date: '2026-11-01' },
    { invoice_key: 2, balance: 0, invoice_date: '2026-11-01' },
    { invoice_key: 3, balance: 50, invoice_date: '2025-12-17' },
    { invoice_key: 4, balance: 50, invoice_date: '2026-10-01' },
  ];
  it('lists open ones the portal no longer returns, not paid or year-old ones', () => {
    expect(goneInvoices(rows, new Set([4]), now)).toEqual([1]);
  });
  it('lists nothing when the portal answered with nothing', () => {
    expect(goneInvoices(rows, new Set(), now)).toEqual([]);
  });
});
