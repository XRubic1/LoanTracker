import { describe, expect, it } from 'vitest';
import { joinSplitPlaces, placedToSegments, textTurn } from '@/lib/pdfText';
import { stopsInArea } from '@/lib/stopDetails';
import type { Segment } from '@/lib/rateConRules';

const run = (text: string, x: number, y: number, w = 0.1): Segment => ({ text, x, y, w, h: 0.01 });

describe('a city and its state set in columns', () => {
  // "HUMBLE      TX  77338", as the AXLE load confirmation sets it.
  const split = [run('Name:', 0.1, 0.2), run('SRS Building Products', 0.2, 0.2, 0.2), run('19054 Kenswick Dr', 0.2, 0.22, 0.15), run('HUMBLE', 0.2, 0.24, 0.07), run('TX  77338', 0.4, 0.24, 0.07)];

  it('is joined into one city line', () => {
    const joined = joinSplitPlaces(split);
    expect(joined.map((s) => s.text)).toContain('HUMBLE, TX 77338');
    expect(joined).toHaveLength(split.length - 1);
    const city = joined.find((s) => s.text.startsWith('HUMBLE'))!;
    expect(city.x).toBeCloseTo(0.2);
    expect(city.w).toBeCloseTo(0.27);
  });

  it('leaves other runs alone: another row, or a state with no zip far away', () => {
    const other = [run('HUMBLE', 0.2, 0.24, 0.07), run('TX  77338', 0.4, 0.3, 0.07)];
    expect(joinSplitPlaces(other)).toEqual(other);
    const far = [run('HUMBLE', 0.1, 0.24, 0.07), run('TX', 0.6, 0.24, 0.02)];
    expect(joinSplitPlaces(far)).toEqual(far);
  });

  it('is also done when text is placed on the page', () => {
    const placed = [
      { text: 'HUMBLE', x: 120, y: 200, width: 40, height: 8 },
      { text: 'TX  77338', x: 250, y: 200, width: 45, height: 8 },
    ];
    expect(placedToSegments(placed, 600, 800).map((s) => s.text)).toEqual(['HUMBLE, TX 77338']);
  });

  it('is found as a stop by selecting the area', () => {
    const area = { x: 0.05, y: 0.18, w: 0.6, h: 0.12, page: 1 };
    const found = stopsInArea(joinSplitPlaces(split), area as never, 'pickup');
    expect(found).toHaveLength(1);
    expect(found[0].stop).toMatchObject({ place: 'Humble, TX', zip: '77338' });
  });
});

describe('an invoice read before cities were joined', () => {
  it('is joined when its pages are shown for teaching', async () => {
    const { teachPages } = await import('@/lib/batchReading');
    const pages = [
      { file: 'a.pdf', page: 1, lines: ['Invoice #1', 'Bill To: Acme'], segments: [] },
      {
        file: 'a.pdf',
        page: 2,
        lines: ['Rate Confirmation', 'Carrier: A', 'HUMBLE | TX 77338'],
        segments: [run('Rate Confirmation', 0.1, 0.1, 0.3), run('HUMBLE', 0.2, 0.24, 0.07), run('TX  77338', 0.4, 0.24, 0.07)],
      },
    ];
    const shown = teachPages(pages as never);
    expect(shown[0].segments.map((s) => s.text)).toContain('HUMBLE, TX 77338');
  });
});

import { hasBody } from '@/lib/pdfText';
describe('hasBody', () => {
  it('is false for a scanned page that only carries a footer', () => {
    expect(hasBody(['KANONE LLC Created by:Andjela - 6 LoadIO https://www.loadio.app/ Page 3 of 6'])).toBe(false);
    expect(hasBody([])).toBe(false);
  });
  it('is true for a page of text', () => {
    expect(hasBody(['Watco Supply Chain Services LLC DBA Watco Logistics 621 W Apple Blossom Ave Lowell, AR 72745 Phone: 479-358-9884'])).toBe(true);
  });
});

describe('textTurn', () => {
  const at = (angle: number, str = 'Bill of lading shipper consignee') => ({ str, transform: [Math.round(Math.cos((angle * Math.PI) / 180)), Math.round(Math.sin((angle * Math.PI) / 180)), 0, 0, 0, 0] });
  it('is 0 for upright text', () => expect(textTurn([at(0), at(0)])).toBe(0));
  it('turns text running up the page clockwise a quarter', () => expect(textTurn([at(90), at(90)])).toBe(90));
  it('turns upside-down text half a turn', () => expect(textTurn([at(180)])).toBe(180));
  it('counts the page own rotation', () => expect(textTurn([at(90)], 90)).toBe(0));
  it('leaves a page with almost no text alone', () => expect(textTurn([at(90, 'p1')])).toBe(0));
  it('needs a clear majority', () => expect(textTurn([at(0), at(90)])).toBe(0));
});
