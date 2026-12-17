import { describe, expect, it } from 'vitest';
import { classifyPages, findMarks, type Term } from './reviewPages';

describe('findMarks', () => {
  const terms: Term[] = [
    { kind: 'billed', text: '750.00' },
    { kind: 'load', text: 'ABC123' },
    { kind: 'domain', text: 'broker.com' },
  ];
  it('marks the amount, load and domain inside text', () => {
    expect(findMarks('Total $750.00', terms).map((m) => m.kind)).toEqual(['billed']);
    expect(findMarks('Load ABC123', terms).map((m) => m.kind)).toEqual(['load']);
    expect(findMarks('ops@mail.broker.com', terms).map((m) => m.kind)).toEqual(['domain']);
  });
  it('does not mark part of a longer number or word', () => {
    expect(findMarks('$1,750.00', terms)).toEqual([]);
    expect(findMarks('$750.001', terms)).toEqual([]);
    expect(findMarks('XABC123', terms)).toEqual([]);
  });
});

describe('pictures after a rate con', () => {
  const page = (n: number, lines: string[], scanned = false) => ({ file: 'LOAD_1.pdf', page: n, lines, segments: [], scanned });
  const invoice = page(1, ['INVOICE', 'Bill to: Acme']);
  const rc = page(2, ['Rate Confirmation', 'Total rate $1,550.00']);
  it('does not call a photographed page part of the rate con', () => {
    expect(classifyPages([invoice, rc, page(3, ['AN Transport', '26 Bales'], true)])[2]).toBe('other');
    expect(classifyPages([invoice, rc, page(3, ['Terms and conditions for the carrier'])])[2]).toBe('rc');
  });
  it('knows a bill of lading by its shipping order wording', () => {
    expect(classifyPages([invoice, rc, page(3, ['This Shipping Order', 'must be legibly filled in'], true)])[2]).toBe('bol');
  });
});
