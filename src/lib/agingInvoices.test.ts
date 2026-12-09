import { describe, expect, it } from 'vitest';
import { ageInDays, cleanCategoryName, planSync, queryList, type ListRow, type SyncInvoice } from './agingInvoices';

const TODAY = '2026-12-10';
const inv = (o: Partial<SyncInvoice>): SyncInvoice => ({
  invoiceKey: 1, invoiceNo: 'A1', debtorName: 'ACME', debtorKey: 9, amount: 1000, balance: 1000, invoiceDate: '2026-09-01', batchNo: '10', ...o,
});
const batches = new Map([['10', '2026-10-01'], ['11', '2026-11-20'], ['12', '2026-10-26']]);

describe('planSync', () => {
  it('ages from the purchase date, not the invoice date', () => {
    // Invoice dated long ago but purchased 20 days ago: not aging. Invoice dated recently but purchased 70 days ago: aging.
    const p = planSync([inv({ invoiceKey: 1, batchNo: '11', invoiceDate: '2026-01-01' }), inv({ invoiceKey: 2, batchNo: '10', invoiceDate: '2026-12-01' })], batches, new Set(), TODAY);
    expect(p.upserts.map((r) => r.invoice_key)).toEqual([2]);
  });
  it('excludes invoices exactly 45 days old and includes 46', () => {
    expect(ageInDays('2026-10-26', TODAY)).toBe(45);
    expect(planSync([inv({ batchNo: '12' })], batches, new Set(), TODAY).upserts).toHaveLength(0);
    expect(planSync([inv({ batchNo: '12' })], batches, new Set(), '2026-12-11').upserts).toHaveLength(1);
  });
  it('drops paid invoices that were in the list, ignores other paid ones', () => {
    const p = planSync([inv({ invoiceKey: 1, balance: 0 }), inv({ invoiceKey: 2, balance: 0 })], batches, new Set([1]), TODAY);
    expect(p.paidKeys).toEqual([1]);
    expect(p.upserts).toHaveLength(0);
  });
  it('keeps invoices with an unknown purchase date out and counts them', () => {
    const p = planSync([inv({ batchNo: '999' })], batches, new Set(), TODAY);
    expect(p.upserts).toHaveLength(0);
    expect(p.noPurchaseDate).toBe(1);
  });
  it('does not mark a tracked invoice paid when the portal did not return it', () => {
    expect(planSync([], batches, new Set([5]), TODAY).paidKeys).toEqual([]);
  });
});

const row = (o: Partial<ListRow>): ListRow => ({ accountId: 1, invoiceKey: 1, brokerKey: 'ACME', brokerName: 'Acme', invoiceNo: '1', clientLabel: 'C', amount: 10, balance: 10, purchaseDate: '2026-10-01', categoryIds: [], ...o });

describe('queryList', () => {
  const rows = [row({ invoiceKey: 1, categoryIds: [1, 2] }), row({ invoiceKey: 2, brokerKey: 'B', brokerName: 'Beta', balance: 500, purchaseDate: '2026-09-01' }), row({ invoiceKey: 3, categoryIds: [2] })];
  it('filters by any selected category and by "no category"', () => {
    expect(queryList(rows, { categoryIds: [2] }, TODAY).rows.map((r) => r.invoiceKey).sort()).toEqual([1, 3]);
    expect(queryList(rows, { categoryIds: [0] }, TODAY).rows.map((r) => r.invoiceKey)).toEqual([2]);
  });
  it('sorts by age and paginates', () => {
    const r = queryList(rows, { sort: 'age', pageSize: 2 }, TODAY);
    expect(r.rows.map((x) => x.invoiceKey)).toEqual([2, 1]);
    expect(r.pages).toBe(2);
    expect(r.totalBalance).toBe(520);
  });
  it('searches broker and invoice number, and filters by age', () => {
    expect(queryList(rows, { search: 'beta' }, TODAY).total).toBe(1);
    expect(queryList(rows, { minAge: 80 }, TODAY).total).toBe(1);
  });
});

describe('cleanCategoryName', () => {
  it('trims and rejects empty or long names', () => {
    expect(cleanCategoryName('  Late   pay ')).toBe('Late pay');
    expect(cleanCategoryName('   ')).toBeNull();
    expect(cleanCategoryName('x'.repeat(61))).toBeNull();
  });
});
