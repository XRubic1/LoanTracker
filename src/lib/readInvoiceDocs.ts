/** Getting one batch invoice's documents from the portal and reading their text. */
import type { ReadPage } from '@/lib/batchReading';
import type { GrayPage } from '@/lib/logoMatch';
import { grayPages } from '@/lib/rasterizePdf';
import { inReadingOrder, isRateConComplete } from '@/lib/rateCon';
import { MAX_OCR_PAGES, ocrPdfPages, pageImages } from '@/lib/ocr';
import { hasBody, pdfPageText } from '@/lib/pdfText';
import { fetchInvoiceDocuments, searchPortalInvoices, type PortalBatchInvoiceRow } from '@/lib/portalUpload';

/** An invoice's text is kept, so newly taught rules apply at once without fetching it again. */
export type InvoiceRead = (
  | { kind: 'doc'; pages: ReadPage[]; unread: string; left: string[]; /** Pages still without text, drawn for the AI (only when asked for). */ images?: string[] }
  | { kind: 'skipped'; reason: string; /** Pages drawn for the AI (only when asked for). */ images?: string[] }
  | { kind: 'failed'; reason: string }
) & {
  /** Read from the portal's merged PDF, because it could not send the separate files. */
  portalMerged?: boolean;
  /** The first pages after the invoice drawn in grey, to look for broker logos on. */
  looks?: GrayPage[];
};

const isPdf = (file: { file_name: string }) => /\.pdf$/i.test(file.file_name);
export const isTiff = (file: { file_name: string }) => /\.tiff?$/i.test(file.file_name);
/** What can be read: PDFs, and TIFFs (scanned rate cons are often sent as these), which are turned into a scanned PDF first. */
export const isReadable = (file: { file_name: string }) => isPdf(file) || isTiff(file);

/** Longest a TIFF may take to turn into pages, so one huge scan cannot hold up the whole run. */
const TIFF_TIME_LIMIT_MS = 60_000;

/** A TIFF as a PDF of its pages (pictures, no text), which the rest of the reading then treats as any scan. */
export async function tiffAsPdf(file: { file_name: string; blob: Blob | null }): Promise<{ file_name: string; blob: Blob | null }> {
  if (!file.blob) return file;
  const { mergeIntoOnePdf } = await import('@/lib/mergeInvoicePdf');
  const limit = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('The TIFF took too long to open')), TIFF_TIME_LIMIT_MS));
  const merged = await Promise.race([mergeIntoOnePdf([{ fileName: file.file_name, blob: file.blob }]), limit]);
  if (merged.pages === 0) throw new Error('The TIFF has no pages that could be opened');
  return { file_name: `${file.file_name}.pdf`, blob: merged.blob };
}

export const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** Pages after the first that are drawn for the logo check; some of them may be the invoice's. */
const LOOK_AT = 6;

/** Those pages drawn, including ones with no text; a page that will not draw is simply left out. */
async function drawForLogos(pages: ReadPage[], files: { file_name: string; blob: Blob | null }[]): Promise<GrayPage[]> {
  const wanted = inReadingOrder(pages)
    .slice(1, 1 + LOOK_AT)
    .map((p) => p.page);
  const out: GrayPage[] = [];
  for (const name of new Set(wanted.map((p) => p.file))) {
    const blob = files.find((f) => f.file_name === name)?.blob;
    if (!blob) continue;
    try {
      const numbers = wanted.filter((p) => p.file === name).map((p) => p.page);
      for (const [page, gray] of await grayPages(await bytesOf(blob), numbers)) out.push({ ...gray, file: name, page });
    } catch {
      // The text was read; only the logo check misses this file.
    }
  }
  return out;
}

/** Fill pages that are only a picture with recognised text, up to what is left of the invoice's budget. */
async function readScans(read: { lines: string[] }[], blob: Blob, budget: { left: number }) {
  const wanted = read.flatMap((p, i) => (!hasBody(p.lines) ? [i + 1] : [])).slice(0, budget.left);
  if (wanted.length === 0) return;
  try {
    const found = await ocrPdfPages(await bytesOf(blob), wanted);
    for (const [number, text] of found) Object.assign(read[number - 1], text);
    budget.left -= wanted.length;
  } catch {
    // Recognition could not start (for instance, offline): the pages stay pictures.
  }
}

/** Where an invoice's time went, in milliseconds. */
export interface ReadTimes {
  files: number;
  text: number;
  scans: number;
}

/** Read the text of one invoice's PDF documents. Only the PDFs need their bytes. */
async function readFiles(
  files: { file_name: string; blob: Blob | null }[],
  logos: boolean,
  keepScans: boolean,
  ocr: boolean,
  times?: ReadTimes,
  ocrPages = MAX_OCR_PAGES,
  imageCount = 0
): Promise<InvoiceRead> {
  const turned: { file_name: string; blob: Blob | null }[] = [];
  const notTurned: string[] = [];
  for (const file of files) {
    if (!isTiff(file)) {
      turned.push(file);
      continue;
    }
    try {
      turned.push(await tiffAsPdf(file));
    } catch (err) {
      notTurned.push(`${file.file_name} (${err instanceof Error ? err.message : 'could not be opened'})`);
    }
  }
  files = turned;
  const pdfs = files.filter(isPdf);
  if (pdfs.length === 0) return notTurned.length ? { kind: 'failed', reason: `A TIFF could not be read: ${notTurned.join('; ')}` } : { kind: 'skipped', reason: 'No PDF on this invoice' };
  /** Files that gave no pages: not PDFs, or PDFs that would not open. */
  const left = files.filter((f) => !pdfs.includes(f)).map((f) => `${f.file_name} (not a PDF)`);
  left.push(...notTurned);
  let unreadable = 0;
  const budget = { left: ocrPages };
  const parts: { name: string; blob: Blob; read: Awaited<ReturnType<typeof pdfPageText>> }[] = [];
  for (const file of pdfs) {
    try {
      if (!file.blob) throw new Error('Not downloaded');
      const began = performance.now();
      const read = await pdfPageText(await bytesOf(file.blob));
      if (times) times.text += performance.now() - began;
      parts.push({ name: file.file_name, blob: file.blob, read });
    } catch {
      unreadable += 1;
      left.push(`${file.file_name} (could not be opened)`);
    }
  }
  const build = (): ReadPage[] => parts.flatMap(({ name, read }) => read.map((p, index) => ({ file: name, page: index + 1, ...p })));
  let pages = build();
  // Picture pages are read by recognition (slow) only when the text did not give the rate confirmation.
  if (ocr && pages.some((p) => !hasBody(p.lines)) && !isRateConComplete(pages)) {
    const scanning = performance.now();
    for (const part of parts) await readScans(part.read, part.blob, budget);
    if (times) times.scans += performance.now() - scanning;
    pages = build();
  }
  if (unreadable === pdfs.length) return { kind: 'failed', reason: 'The PDF could not be opened' };
  /** Pages that are only a picture: they look like text but hold none. */
  const pictures = pages.filter((p) => p.lines.length === 0).length;
  const looks = logos ? await drawForLogos(pages, pdfs) : undefined;
  // Pages still without a page's worth of text after recognition: the AI can be shown the first of them (never the invoice's own first page).
  let images: string[] | undefined;
  if (imageCount > 0 && pages.some((p) => !hasBody(p.lines))) {
    images = [];
    for (const [partIndex, part] of parts.entries()) {
      const numbers = part.read.flatMap((p, i) => (!hasBody(p.lines) && !(partIndex === 0 && i === 0 && part.read.length > 1) ? [i + 1] : [])).slice(0, imageCount - images.length);
      if (numbers.length === 0) continue;
      try {
        images.push(...(await pageImages(await bytesOf(part.blob), numbers)));
      } catch {
        // Without pictures the AI is simply not asked.
      }
      if (images.length >= imageCount) break;
    }
  }
  // A scanned packet can be kept so a logo on it can still be marked and matched.
  if (pictures === pages.length && !(keepScans && pages.length > 1)) {
    return { kind: 'skipped', reason: 'All pages are pictures, with no text to read', ...(images?.length ? { images } : {}) };
  }
  const unread = pictures ? `${pictures} of ${pages.length} pages are pictures and were not read` : '';
  return { kind: 'doc', pages, unread, left, looks, ...(images?.length ? { images } : {}) };
}

/**
 * Draw an invoice's pages for the logo check after its text was read, from the documents already downloaded.
 * The drawings are for the caller to use and let go.
 */
export async function drawLogoPages(
  accountId: number,
  invoice: { invoiceKey: number; invoiceNo: string },
  pages: ReadPage[]
): Promise<GrayPage[]> {
  const files = await fetchInvoiceDocuments({ accountId, invoice, want: isReadable, reuse: true });
  return drawForLogos(pages, files);
}

/** Download one invoice's PDFs and read their text. A failure comes back as a `failed` result. */
export async function readInvoiceFiles(
  accountId: number,
  invoice: { invoiceKey: number; invoiceNo: string },
  { logos = false, keepScans = logos, reuse = false, ocr = false, ocrPages, images = 0 }: { logos?: boolean; keepScans?: boolean; reuse?: boolean; ocr?: boolean; /** Pages without text to draw for the AI. */ images?: number; /** Scanned pages read per invoice; more than usual when the rate con may sit deep in a packet. */ ocrPages?: number } = {}
): Promise<{ result: InvoiceRead; viaSupabase: boolean; times: ReadTimes }> {
  let viaSupabase = false;
  const times: ReadTimes = { files: 0, text: 0, scans: 0 };
  try {
    const fetching = performance.now();
    const files = await fetchInvoiceDocuments({ accountId, invoice, want: isReadable, reuse });
    times.files = performance.now() - fetching;
    viaSupabase = files.length > 0 && !files.some((f) => f.url);
    const result = await readFiles(files, logos, keepScans, ocr, times, ocrPages, images);
    return { result: files.some((f) => f.merged) ? { ...result, portalMerged: true } : result, viaSupabase, times };
  } catch (err) {
    return { result: { kind: 'failed', reason: err instanceof Error ? err.message : 'Could not get the documents' }, viaSupabase, times };
  }
}

/**
 * One invoice's text, and its load number as the portal has it (the batch list does not carry it). A load
 * number that could not be looked up is empty, with `loadFailed` set. `viaSupabase` means the documents came
 * through Supabase, not the file relay.
 */
export async function readPortalInvoice(
  accountId: number,
  row: PortalBatchInvoiceRow,
  { logos = false, keepScans = logos, ocr = false }: { logos?: boolean; keepScans?: boolean; ocr?: boolean } = {}
): Promise<{ result: InvoiceRead; portalLoad: string; loadFailed: boolean; viaSupabase: boolean; times: ReadTimes }> {
  let loadFailed = false;
  const portalLoad = searchPortalInvoices({ accountId, invoice: row.invoice_no })
    .then(({ invoices }) => invoices.find((m) => m.invoiceKey === row.invoice_key)?.poId ?? '')
    .catch(() => {
      loadFailed = true;
      return '';
    });
  const { result, viaSupabase, times } = await readInvoiceFiles(accountId, { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no }, { logos, keepScans, ocr });
  return { result, portalLoad: await portalLoad, loadFailed, viaSupabase, times };
}

/** Longest side of a BOL picture: larger than the others, so handwriting can be read. */
const BOL_PICTURE_SIDE = 1800;

/**
 * Draw the pages that may be bills of lading, from the documents already downloaded, for the AI to read.
 * Pages from a TIFF are looked up under the name the reader gave them (the TIFF's name plus .pdf).
 */
export async function drawBolPages(accountId: number, invoice: { invoiceKey: number; invoiceNo: string }, pages: { file: string; page: number }[]): Promise<string[]> {
  const files = await fetchInvoiceDocuments({ accountId, invoice, want: isReadable, reuse: true });
  const out: string[] = [];
  for (const name of new Set(pages.map((p) => p.file))) {
    let file: { file_name: string; blob: Blob | null } | undefined = files.find((f) => f.file_name === name);
    const tiff = !file ? files.find((f) => `${f.file_name}.pdf` === name) : undefined;
    if (!file && tiff) file = await tiffAsPdf(tiff);
    if (!file?.blob) continue;
    const numbers = pages.filter((p) => p.file === name).map((p) => p.page);
    out.push(...(await pageImages(await bytesOf(file.blob), numbers, BOL_PICTURE_SIDE)));
  }
  return out;
}
