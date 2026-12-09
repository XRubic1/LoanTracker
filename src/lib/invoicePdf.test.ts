import { describe, expect, it } from 'vitest';
import { addressLines, lineAmount, totalAmount, usDate } from './invoicePdf';

describe('invoice pdf text', () => {
  it('prints the line amount European style and the total US style, as the generator does', () => {
    expect(lineAmount(2250)).toBe('$2.250,00');
    expect(lineAmount(1234567.5)).toBe('$1.234.567,50');
    expect(totalAmount(2250)).toBe('$2,250.00');
  });
  it('turns a date into MM/DD/YYYY', () => {
    expect(usDate('2026-12-09')).toBe('12/09/2026');
    expect(usDate('2026-12-09T00:00:00')).toBe('12/09/2026');
    expect(usDate('')).toBe('');
  });
  it('splits an address over two lines', () => {
    expect(addressLines('PO BOX 137, SPRING CITY, PA, 19475')).toEqual(['PO BOX 137, SPRING CITY', 'PA, 19475']);
    expect(addressLines('1 MAIN ST, CHICAGO')).toEqual(['1 MAIN ST', 'CHICAGO']);
    expect(addressLines('')).toEqual(['', '']);
  });
});
