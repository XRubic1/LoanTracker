import { describe, expect, it } from 'vitest';
import { claimIsActive, issueRows, issuesEmailHtml, issuesEmailText, issuesSubject, type InvoiceReview } from '@/lib/invoiceReviews';

const review = (invoiceKey: number, status: 'good' | 'hold', note = ''): InvoiceReview => ({ invoiceKey, transKey: 1, status, note, by: 'a@x.com', at: '2026-12-11T10:00:00Z' });
const invoices = [
  { invoice_key: 1, invoice_no: '1001', customer: 'Acme <Freight>', amount: 1925, po: '0734498' },
  { invoice_key: 2, invoice_no: '1002', customer: 'Beta', amount: 500 },
  { invoice_key: 3, invoice_no: '1003', customer: 'Gamma', amount: 75.5, po: ' ' },
];

describe('issues email', () => {
  const reviews = new Map([[1, review(1, 'hold', 'BOL is unsigned')], [2, review(2, 'good')], [3, review(3, 'hold')]]);
  it('lists only held invoices, with a default note when none was written', () => {
    const rows = issueRows(invoices, reviews);
    expect(rows.map((r) => [r.invoiceNo, r.note])).toEqual([['1001', 'BOL is unsigned'], ['1003', 'On hold']]);
    expect(rows[1].load).toBe('');
  });
  it('escapes names in the table and keeps a plain-text copy', () => {
    const rows = issueRows(invoices, reviews);
    expect(issuesEmailHtml(rows)).toContain('Acme &lt;Freight&gt;');
    expect(issuesEmailText(rows)).toContain('1001 | 0734498 | Acme <Freight> | $1,925.00 | BOL is unsigned');
  });
  it('names the batch in the subject', () => expect(issuesSubject(42)).toBe('Issues with batch #42'));
});

describe('claimIsActive', () => {
  const now = Date.parse('2026-12-11T10:10:00Z');
  it('is active for a few minutes after the last sign of life', () => {
    expect(claimIsActive('2026-12-11T10:08:00Z', now)).toBe(true);
    expect(claimIsActive('2026-12-11T10:00:00Z', now)).toBe(false);
  });
});
