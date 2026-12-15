/** The text of a PDF as lines, read with pdf.js. Scanned pages come back empty: no text recognition. */
import type { Segment } from '@/lib/rateConRules';

/** The part of a pdf.js text item used here. */
export interface TextPiece {
  str: string;
  /** [a, b, c, d, x, y] */
  transform: number[];
  width: number;
}

/**
 * Whether a page's text is a page's worth of text. A scanned page often still carries a line or two of real text
 * (a "Created by LoadIO, page 3 of 6" footer), which would pass for a rate con with nothing in it.
 */
export function hasBody(lines: string[]): boolean {
  return lines.join('').replace(/\s/g, '').length >= 90;
}

/** Rebuild lines from positioned pieces: top to bottom, left to right, with " | " across wide gaps. */
export function itemsToLines(items: TextPiece[]): string[] {
  const lines: { y: number; parts: { x: number; width: number; text: string }[] }[] = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const [x, y] = [item.transform[4], item.transform[5]];
    let line = lines.find((l) => Math.abs(l.y - y) < 3);
    if (!line) lines.push((line = { y, parts: [] }));
    line.parts.push({ x, width: item.width, text: item.str });
  }
  return lines
    .sort((a, b) => b.y - a.y)
    .map((line) => {
      let out = '';
      let end: number | null = null;
      for (const part of line.parts.sort((a, b) => a.x - b.x)) {
        if (end != null) out += part.x - end > 12 ? ' | ' : part.x - end > 1 ? ' ' : '';
        out += part.text;
        end = part.x + part.width;
      }
      return out.replace(/\s+/g, ' ').trim();
    });
}

/**
 * Runs of text with where they sit, for pieces already placed on the page as seen (x from the left, y of the
 * baseline from the top, in page units). A wide gap ends a run, as it adds " | " to a line.
 */
export function placedToSegments(
  pieces: { text: string; x: number; y: number; width: number; height: number }[],
  pageWidth: number,
  pageHeight: number
): Segment[] {
  const lines: { y: number; parts: typeof pieces }[] = [];
  for (const piece of pieces) {
    if (!piece.text.trim()) continue;
    let line = lines.find((l) => Math.abs(l.y - piece.y) < 3);
    if (!line) lines.push((line = { y: piece.y, parts: [] }));
    line.parts.push(piece);
  }
  const segments: Segment[] = [];
  const sorted = lines.sort((a, b) => a.y - b.y);
  for (const line of sorted) {
    let run: { text: string; x: number; end: number; height: number } | null = null;
    const close = () => {
      if (!run) return;
      segments.push({
        text: run.text.replace(/\s+/g, ' ').trim(),
        x: run.x / pageWidth,
        y: (line.y - run.height) / pageHeight,
        w: (run.end - run.x) / pageWidth,
        h: run.height / pageHeight,
      });
    };
    for (const part of line.parts.sort((a, b) => a.x - b.x)) {
      if (run && part.x - run.end <= 12) {
        run.text += `${part.x - run.end > 1 ? ' ' : ''}${part.text}`;
        run.end = part.x + part.width;
        run.height = Math.max(run.height, part.height);
      } else {
        close();
        run = { text: part.text, x: part.x, end: part.x + part.width, height: part.height };
      }
    }
    close();
  }
  return joinSplitPlaces(segments);
}

const STATE_CODES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|AB|BC|MB|NB|NL|NS|ON|PE|QC|SK';
/** "TX 77338" or "TX": a state, with its zip when there is one. */
const STATE_ZIP = new RegExp(`^(?:${STATE_CODES})\\.?(?:[\\s,]+(\\d{5})(?:-\\d{4})?)?$`);
const CITY_ONLY = /^[A-Za-z][A-Za-z.'\- ]{1,28}$/;

/**
 * A city and its state and zip are often set in columns, with a wide gap that splits them into two runs
 * ("HUMBLE", then "TX  77338"). Where a city is followed on the same row by a state, they are one run again,
 * written "City, ST zip". Runs are only joined when close enough to be one address line.
 */
export function joinSplitPlaces(segments: Segment[]): Segment[] {
  const taken = new Set<Segment>();
  const out: Segment[] = [];
  for (const left of segments) {
    if (taken.has(left)) continue;
    if (CITY_ONLY.test(left.text.trim())) {
      const right = segments
        .filter((s) => s !== left && !taken.has(s) && Math.abs(s.y - left.y) < left.h * 0.7 && s.x >= left.x + left.w - 0.005)
        .sort((a, b) => a.x - b.x)[0];
      const match = right && STATE_ZIP.exec(right.text.trim());
      // With a zip a wider gap is fine; a state alone has to sit close.
      if (right && match && right.x - (left.x + left.w) <= (match[1] ? 0.2 : 0.08)) {
        taken.add(right);
        out.push({
          text: `${left.text.trim()}, ${right.text.trim().replace(/\s+/g, ' ')}`,
          x: left.x,
          y: Math.min(left.y, right.y),
          w: right.x + right.w - left.x,
          h: Math.max(left.h, right.h),
        });
        continue;
      }
    }
    out.push(left);
  }
  return out;
}

export interface PdfPageText {
  lines: string[];
  segments: Segment[];
  /** Extra clockwise degrees (90, 180, 270) that stand a sideways or upside-down page upright, on top of the page's own rotation. */
  turn?: number;
}

/**
 * How far a page has to be turned clockwise, on top of its own rotation, for its text to read upright: from the
 * direction most of the text runs. 0 when there is too little text to tell, or no clear majority.
 */
export function textTurn(items: { str: string; transform: number[] }[], pageRotate = 0): number {
  const weight = [0, 0, 0, 0];
  let total = 0;
  for (const item of items) {
    const length = item.str.replace(/\s/g, '').length;
    if (!length) continue;
    const angle = (Math.atan2(item.transform[1], item.transform[0]) * 180) / Math.PI;
    const quarter = ((Math.round((angle - pageRotate) / 90) % 4) + 4) % 4;
    weight[quarter] += length;
    total += length;
  }
  if (total < 20) return 0;
  const best = weight.indexOf(Math.max(...weight));
  return weight[best] / total >= 0.6 ? best * 90 : 0;
}

/** The text of each page (up to `maxPages`), as lines and as placed runs. */
export async function pdfPageText(bytes: Uint8Array, maxPages = 40): Promise<PdfPageText[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    const pages: PdfPageText[] = [];
    for (let number = 1; number <= Math.min(doc.numPages, maxPages); number += 1) {
      const page = await doc.getPage(number);
      const items = (await page.getTextContent()).items.filter((i) => 'str' in i) as unknown as TextPiece[];
      // A sideways page is read as if it stood upright, so its lines and runs make sense.
      const turn = textTurn(items, page.rotate);
      const view = page.getViewport({ scale: 1, rotation: (page.rotate + turn) % 360 });
      const placed = items.map((item) => {
        // The same transform that draws the page, so runs line up with the picture of it.
        const t = pdfjs.Util.transform(view.transform, item.transform) as number[];
        return { text: item.str, x: t[4], y: t[5], width: item.width, height: Math.hypot(t[2], t[3]) };
      });
      const upright = turn === 0 ? items : items.map((item, i) => ({ ...item, transform: [1, 0, 0, 1, placed[i].x, view.height - placed[i].y] }));
      pages.push({ lines: itemsToLines(upright), segments: placedToSegments(placed, view.width, view.height), ...(turn ? { turn } : {}) });
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
