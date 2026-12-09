import { describe, expect, it } from 'vitest';
import { findMarks, type Term } from './reviewPages';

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
