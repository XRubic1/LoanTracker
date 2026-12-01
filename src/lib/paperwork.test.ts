import { describe, expect, it } from 'vitest';
import type { ReadPage } from '@/lib/batchReading';
import type { Stop } from '@/lib/rateCon';
import { checkPaperwork, paperworkNotes } from '@/lib/paperwork';

// Made-up documents.
const page = (n: number, text: string): ReadPage => ({ file: 'a.pdf', page: n, lines: text ? text.split('\n') : [], segments: [] });
const invoice = page(1, 'Invoice #1\nBill To: Acme');
const rateCon = page(2, 'Rate Confirmation\nCarrier: Blue Road Transport LLC\nLoad # 5551001');
const stops: Stop[] = [
  { type: 'pickup', place: 'Dayton, OH', zip: '', date: '2026-11-19', refs: [{ label: 'PO', value: '69089326' }] },
  { type: 'delivery', place: 'Reno, NV', zip: '', date: '2026-11-21' },
];

describe('rate con against the BOL', () => {
  it('matches a reference written on the BOL, however punctuated', () => {
    const bol = page(3, 'STRAIGHT BILL OF LADING\nShipper Ref: 6908-9326\nDate: 11/20/2026');
    const work = checkPaperwork([invoice, rateCon, bol], stops, ['5551001']);
    expect(work.status).toBe('matched');
    expect(work.matched).toEqual(['69089326']);
    expect(work.missing).toEqual(['5551001']);
    expect(work.dates).toBeUndefined();
    expect(paperworkNotes(work)).toEqual([{ tone: 'ok', text: "BOL carries the rate con's 69089326" }]);
  });

  it('warns when none of the references is there, or the dates do not fit', () => {
    const bol = page(3, 'BILL OF LADING\nPRO 99887766\nShip date 10/02/2026');
    const work = checkPaperwork([invoice, rateCon, bol], stops, ['5551001']);
    expect(work.status).toBe('mismatch');
    expect(work.dates).toEqual({ bol: ['2026-10-02'], from: '2026-11-18', to: '2026-11-22' });
    expect(paperworkNotes(work).map((n) => n.tone)).toEqual(['warn', 'warn']);
  });

  it('says so when the BOL is a scan, or absent, or the rate con gave no reference', () => {
    expect(checkPaperwork([invoice, rateCon, page(3, '')], stops, []).status).toBe('scan');
    expect(checkPaperwork([invoice, rateCon], stops, []).status).toBe('none');
    expect(paperworkNotes(checkPaperwork([invoice, rateCon], stops, []))).toEqual([]);
    const bol = page(3, 'BILL OF LADING\nSeal 1234567');
    expect(checkPaperwork([invoice, rateCon, bol], [{ type: 'pickup', place: 'Dayton, OH', zip: '' }], []).status).toBe('norefs');
  });

  it('does not take a rate con that mentions a bill of lading for one', () => {
    const terms = page(2, 'Rate Confirmation\nSign the bill of lading at each stop');
    expect(checkPaperwork([invoice, terms], stops, []).bolPages).toBe(0);
  });
});
