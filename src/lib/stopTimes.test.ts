import { describe, expect, it } from 'vitest';
import { parseDates, parseReferences, parseTime, showDate, tokens } from '@/lib/stopTimes';

describe('dates', () => {
  it('reads the ways rate cons and BOLs write them', () => {
    expect(parseDates('Pick Up Date: 11/29/2026')).toEqual(['2026-11-29']);
    expect(parseDates('Delivery 12-1-26 by noon')).toEqual(['2026-12-01']);
    expect(parseDates('Nov 24, 2026 and December 3rd, 2026')).toEqual(['2026-11-24', '2026-12-03']);
    expect(parseDates('Ship 24-Nov-2026')).toEqual(['2026-11-24']);
    expect(parseDates('11/20/2026 - 8:00 AM - 4:00 PM')).toEqual(['2026-11-20']);
  });

  it('leaves out what is not a date', () => {
    expect(parseDates('02/30/2026')).toEqual([]);
    expect(parseDates('Invoice 13/45/2026, PO 69089326, 555-123-4567')).toEqual([]);
    expect(parseDates('1.5.2026 weight 12/2026')).toEqual([]);
  });
});

describe('times', () => {
  it('reads a time or a window', () => {
    expect(parseTime('Pick Up Time: 02:30 - 18:00')).toBe('02:30 - 18:00');
    expect(parseTime('11/20/2026 - 8:00 AM - 4:00 PM')).toBe('8:00 AM - 4:00 PM');
    expect(parseTime('appt 4:00 pm')).toBe('4:00 PM');
    expect(parseTime('Total $1,200.00')).toBeNull();
  });
});

describe('references', () => {
  it('reads labelled numbers and ignores dates, phones and words', () => {
    expect(parseReferences('PO # 69089326 | BOL: 4471002 | Pickup # A1234-9')).toEqual([
      { label: 'PO', value: '69089326' },
      { label: 'BOL', value: '4471002' },
      { label: 'Pickup #', value: 'A1234-9' },
    ]);
    expect(parseReferences('Pick Up Date: 11/29/2026')).toEqual([]);
    expect(parseReferences('Ref # 555-123-4567')).toEqual([]);
    expect(parseReferences('Order number: ABCDEF')).toEqual([]);
  });

  it('lists the number-like tokens of a page without punctuation', () => {
    expect(tokens('BOL 4471-002, seal A12345 and words')).toEqual(new Set(['4471002', 'A12345']));
  });
});

describe('showing a date', () => {
  it('writes it out', () => expect(showDate('2026-11-29')).toBe('Nov 29, 2026'));
});
