import { describe, expect, it } from 'vitest';
import { wordsToPage, type OcrWord } from '@/lib/ocr';

const word = (text: string, x0: number, y0: number, x1: number, y1: number, confidence = 90): OcrWord => ({
  text,
  confidence,
  box: { x0, y0, x1, y1 },
});

describe('recognised words', () => {
  // Drawn at 2 pixels per point on a 600 x 800 point page.
  const read = (...words: OcrWord[]) => wordsToPage(words, 2, 600, 800);

  it('makes lines top to bottom, with words left to right', () => {
    const page = read(
      word('Reno,', 100, 400, 180, 420),
      word('Consignee', 100, 300, 260, 320),
      word('NV', 190, 401, 230, 421),
      word('89501', 240, 400, 320, 420)
    );
    expect(page.lines).toEqual(['Consignee', 'Reno, NV 89501']);
  });

  it('places runs as fractions of the page, so clicks and rules can use them', () => {
    const [run] = read(word('Total', 120, 200, 240, 224)).segments;
    expect(run.text).toBe('Total');
    expect(run.x).toBeCloseTo(60 / 600);
    expect(run.w).toBeCloseTo(60 / 600);
    expect(run.y).toBeCloseTo((112 - 12) / 800);
  });

  it('drops blanks and words it is unsure of', () => {
    const page = read(word('Shipper', 0, 0, 100, 20), word('~', 120, 0, 130, 20, 12), word(' ', 140, 0, 150, 20));
    expect(page.lines).toEqual(['Shipper']);
  });

  it('gives nothing for a page with no words', () => {
    expect(read()).toEqual({ lines: [], segments: [] });
  });
});
