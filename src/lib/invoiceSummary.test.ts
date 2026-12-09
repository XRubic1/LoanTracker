import { describe, expect, it } from 'vitest';
import { buildUserMessage, emptySummary, lastNoteDate, parseSummary, paymentStatusOf, type SummaryFacts, type SummaryNote } from './invoiceSummary';

const facts: SummaryFacts = { invoiceNo: '77', broker: 'ACME', amount: 1000, balance: 1000, purchaseDate: '2026-09-01', ageDays: 100, paidDate: null, categoryNames: [] };
const notes: SummaryNote[] = [
  { date: '2026-10-01', note: 'Called broker', response: '', by: 'Ann' },
  { date: '2026-11-05', note: 'Broker says POD missing', response: '', by: '' },
  { date: null, note: 'undated', response: '', by: '' },
];
const cats = [{ id: 1, name: 'Claim' }, { id: 2, name: 'Missing Documents' }];

describe('invoice summary', () => {
  it('takes the last note date from the notes, not the AI', () => {
    expect(lastNoteDate(notes)).toBe('2026-11-05');
    expect(lastNoteDate([])).toBeNull();
    const s = parseSummary('{"whatIsWrong":"POD missing","lastNoteDate":"2000-01-01"}', facts, notes, cats);
    expect(s.lastNoteDate).toBe('2026-11-05');
  });
  it('derives payment status and actual payment date from the records', () => {
    expect(paymentStatusOf(1000, 1000)).toBe('open');
    expect(paymentStatusOf(1000, 400)).toBe('partially_paid');
    expect(paymentStatusOf(1000, 0)).toBe('paid');
    const paid = parseSummary('{}', { ...facts, balance: 0, paidDate: '2026-12-01' }, notes, cats);
    expect(paid.actualPaymentDate).toBe('2026-12-01');
    expect(parseSummary('{}', facts, notes, cats).actualPaymentDate).toBeNull();
  });
  it('only suggests categories that exist in the list and never invents ones', () => {
    const s = parseSummary('{"suggestedCategories":["missing documents","Fraud","Claim","Claim"]}', facts, notes, cats);
    expect(s.suggestedCategories.map((c) => c.id)).toEqual([2, 1]);
  });
  it('does not accept an unconfirmed or undated payment date', () => {
    expect(parseSummary('{"paymentDateConfirmed":false,"confirmedPaymentDate":"2026-12-20"}', facts, notes, cats).confirmedPaymentDate).toBeNull();
    expect(parseSummary('{"paymentDateConfirmed":true,"confirmedPaymentDate":"soon"}', facts, notes, cats).paymentDateConfirmed).toBe(false);
    const ok = parseSummary('{"paymentDateConfirmed":true,"confirmedPaymentDate":"2026-12-20"}', facts, notes, cats);
    expect(ok.paymentDateConfirmed).toBe(true);
    expect(ok.confirmedPaymentDate).toBe('2026-12-20');
  });
  it('says unknown when the answer is garbage', () => {
    const s = parseSummary('not json at all', facts, notes, cats);
    expect(s.whatIsWrong).toBe('Unknown');
    expect(s.paymentExpected).toBe('unknown');
    expect(s.suggestedCategories).toEqual([]);
  });
  it('makes an all-unknown summary without notes', () => {
    const s = emptySummary(facts, []);
    expect(s.noNotes).toBe(true);
    expect(s.paymentExpected).toBe('unknown');
    expect(s.lastNoteDate).toBeNull();
  });
  it('keeps the newest notes when cutting long text', () => {
    const long: SummaryNote[] = [{ date: '2026-01-01', note: 'OLD'.repeat(5000), response: '', by: '' }, { date: '2026-12-01', note: 'NEWEST', response: '', by: '' }];
    const msg = buildUserMessage(facts, long, ['Claim'], 200);
    expect(msg).toContain('NEWEST');
  });
});
