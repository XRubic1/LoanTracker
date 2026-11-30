/** The text of a PDF as lines, read with pdf.js. Scanned pages come back empty: no text recognition. */
import type { Segment } from '@/lib/rateConRules';

/** The part of a pdf.js text item used here. */
export interface TextPiece {
  str: string;
  /** [a, b, c, d, x, y] */
  transform: number[];
  width: number;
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
  for (const line of lines.sort((a, b) => a.y - b.y)) {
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
  return segments;
}

export interface PdfPageText {
  lines: string[];
  segments: Segment[];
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
      const view = page.getViewport({ scale: 1 });
      const items = (await page.getTextContent()).items.filter((i) => 'str' in i) as unknown as TextPiece[];
      const placed = items.map((item) => {
        // The same transform that draws the page, so runs line up with the picture of it.
        const t = pdfjs.Util.transform(view.transform, item.transform) as number[];
        return { text: item.str, x: t[4], y: t[5], width: item.width, height: Math.hypot(t[2], t[3]) };
      });
      pages.push({ lines: itemsToLines(items), segments: placedToSegments(placed, view.width, view.height) });
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
