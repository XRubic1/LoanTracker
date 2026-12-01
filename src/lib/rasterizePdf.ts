import type { GrayPage } from '@/lib/logoMatch';

/** Longest side of a drawn page, in pixels: about 200 DPI on Letter paper. */
const LONG_SIDE = 2200;
const QUALITY = 0.85;

export interface RasterPage {
  jpeg: Uint8Array;
  /** Page size in PDF points. */
  width: number;
  height: number;
}

/**
 * Every page of a PDF drawn as a JPEG with pdf.js (loaded only when needed). Used for encrypted PDFs:
 * pdf-lib cannot decrypt, so pages it copies from them come out blank, while pdf.js reads them.
 */
export async function rasterizePdf(bytes: Uint8Array, maxPages = Infinity): Promise<RasterPage[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    const pages: RasterPage[] = [];
    for (let number = 1; number <= Math.min(doc.numPages, maxPages); number += 1) {
      const page = await doc.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No canvas');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // "print" draws the page as it would be printed, including stamps and filled fields.
      await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
      if (!blob) throw new Error('Could not convert the page');
      pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: base.width, height: base.height });
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}

/** Chosen pages of a PDF drawn small in grey, for comparing pictures such as logos. */
export async function grayPages(bytes: Uint8Array, numbers: number[], width = 500): Promise<Map<number, GrayPage>> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  try {
    const pages = new Map<number, GrayPage>();
    for (const number of numbers) {
      if (number > doc.numPages) continue;
      const page = await doc.getPage(number);
      const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('No canvas');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
      const colour = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const data = new Uint8Array(canvas.width * canvas.height);
      for (let i = 0; i < data.length; i += 1) {
        data[i] = Math.round(0.299 * colour[i * 4] + 0.587 * colour[i * 4 + 1] + 0.114 * colour[i * 4 + 2]);
      }
      pages.set(number, { width: canvas.width, height: canvas.height, data });
    }
    return pages;
  } finally {
    await doc.destroy();
  }
}
