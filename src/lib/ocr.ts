/**
 * Reading pages that are only a picture (scans) with text recognition (tesseract.js, loaded only when used).
 * The result has the same shape as pdf.js text, so every rule, check and teaching click works on it as on real text.
 */
import { itemsToLines, placedToSegments, type PdfPageText } from '@/lib/pdfText';

/** A recognised word, its box in pixels of the drawn page. */
export interface OcrWord {
  text: string;
  confidence: number;
  box: { x0: number; y0: number; x1: number; y1: number };
  /** Bottom of the line the word sits on, so letters with tails ("y", "g") stay on their line. */
  lineBottom?: number;
}

/** Words below this confidence are noise from stamps, lines and specks. */
const MIN_CONFIDENCE = 40;
/** Longest side of a page drawn for recognition, in pixels: about 130 DPI on Letter paper. */
const LONG_SIDE = 1500;
/** Scanned pages read per invoice; a scanned packet beyond this is left as pictures. */
export const MAX_OCR_PAGES = 4;

/** Recognised words placed on the page, as lines and runs in PDF points like pdf.js gives. */
export function wordsToPage(words: OcrWord[], pixelsPerPoint: number, widthPt: number, heightPt: number): PdfPageText {
  const kept = words.filter((w) => w.text.trim() && w.confidence >= MIN_CONFIDENCE);
  const placed = kept.map((w) => ({
    text: w.text.trim(),
    x: w.box.x0 / pixelsPerPoint,
    // The baseline: the bottom of the box, counted from the top of the page.
    y: (w.lineBottom ?? w.box.y1) / pixelsPerPoint,
    width: (w.box.x1 - w.box.x0) / pixelsPerPoint,
    height: (w.box.y1 - w.box.y0) / pixelsPerPoint,
  }));
  const pieces = placed.map((p) => ({ str: p.text, width: p.width, transform: [1, 0, 0, 1, p.x, heightPt - p.y] }));
  return { lines: itemsToLines(pieces), segments: placedToSegments(placed, widthPt, heightPt) };
}

type Recogniser = {
  recognize: (image: HTMLCanvasElement, options: object, output: object) => Promise<{
    data: {
      blocks: {
        paragraphs: { lines: { bbox: OcrWord['box']; words: { text: string; confidence: number; bbox: OcrWord['box'] }[] }[] }[];
      }[] | null;
    };
  }>;
};
let worker: Promise<Recogniser> | null = null;

async function recogniser(): Promise<Recogniser> {
  worker ??= import('tesseract.js').then(({ createWorker }) => createWorker('eng')).catch((err) => {
    worker = null;
    throw err;
  }) as Promise<Recogniser>;
  return worker;
}

/** Let go of the recogniser (it holds tens of megabytes) once a read is done. */
export async function stopOcr(): Promise<void> {
  const open = worker;
  worker = null;
  if (open) await (await open.catch(() => null) as { terminate?: () => Promise<unknown> } | null)?.terminate?.();
}

/** Read the chosen pages of a PDF by recognition. Pages that cannot be read are left out. */
export async function ocrPdfPages(bytes: Uint8Array, numbers: number[]): Promise<Map<number, PdfPageText>> {
  const out = new Map<number, PdfPageText>();
  if (numbers.length === 0) return out;
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    const engine = await recogniser();
    for (const number of numbers) {
      if (number > doc.numPages) continue;
      try {
        const page = await doc.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const scale = LONG_SIDE / Math.max(base.width, base.height);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
        const { data } = await engine.recognize(canvas, {}, { blocks: true });
        const words = (data.blocks ?? []).flatMap((b) =>
          b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words.map((w) => ({ text: w.text, confidence: w.confidence, box: w.bbox, lineBottom: l.bbox.y1 }))))
        );
        out.set(number, wordsToPage(words, scale, base.width, base.height));
      } catch {
        // This page stays a picture; the others are still read.
      }
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

/** Draw pages of a PDF as small JPEG pictures (base64) for the AI to look at. Pages that cannot be drawn are left out. */
export async function pageImages(bytes: Uint8Array, numbers: number[], longSide = 1100): Promise<string[]> {
  const out: string[] = [];
  if (numbers.length === 0) return out;
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    for (const number of numbers) {
      if (number > doc.numPages) continue;
      try {
        const page = await doc.getPage(number);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: longSide / Math.max(base.width, base.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
        out.push(canvas.toDataURL('image/jpeg', 0.7).split(',')[1]);
      } catch {
        // This page is left out.
      }
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

const SETTING = 'opsdesk.readScans';

/** Whether scanned pages are read by recognition, as chosen on any screen that reads invoices; kept in this browser. */
export function readScansSetting(fallback = false): boolean {
  try {
    const saved = localStorage.getItem(SETTING);
    return saved === null ? fallback : saved === '1';
  } catch {
    return fallback;
  }
}

export function setReadScansSetting(on: boolean): void {
  try {
    localStorage.setItem(SETTING, on ? '1' : '0');
  } catch {
    // Not remembered; it still applies to what is open.
  }
}
