/**
 * Where an invoice's documents can really be fetched from. The portal sometimes lists a file at an address
 * that answers 404. A second spelling of its name is tried first; when a file is still missing, the
 * portal's own merged PDF (the invoice icon on its invoice page) stands in for all of them.
 *
 * Used by the function and the app, so only web-standard APIs belong here.
 */

/** Shown wherever the merged PDF was used. */
export const MERGED_NOTE = "The portal could not send the separate files (404), so its merged PDF was used.";

/** The same, where space is short. */
export const MERGED_SHORT = "Portal's merged PDF used";

export const MERGED_FAILED ="The portal could not send the separate files (404), and its merged PDF failed too";

export interface PortalDocument {
  /** Negative for the merged PDF, so it never clashes with one of the invoice's own files. */
  imageKey: number;
  fileName: string;
  url: string;
  /** A second spelling of the address. */
  altUrl?: string;
  /** The portal's merged PDF, standing in for the invoice's own files. */
  merged?: boolean;
  /** On the merged PDF: changes when the invoice's documents do, so a kept copy is not reused. */
  version?: string;
  /** Why this file cannot be fetched at all. */
  problem?: string;
}

export interface PortalDocumentSource {
  /** The status the address answers with, without downloading the file. */
  status(url: string): Promise<number>;
  /** The merged PDF the portal offers for the invoice, or null when it has none. */
  preview(): Promise<{ id: number; url: string } | null>;
}

const CHECKS_AT_ONCE = 4;

/** The file at an address that answers, or null when every spelling says 404. */
async function locate(file: PortalDocument, source: PortalDocumentSource): Promise<PortalDocument | null> {
  const { altUrl, ...found } = file;
  // Only a 404 means missing. Anything else is left to the download, which reports it.
  const missing = async (url: string) => (await source.status(url).catch(() => 0)) === 404;
  if (!(await missing(found.url))) return found;
  if (altUrl && !(await missing(altUrl))) return { ...found, url: altUrl };
  return null;
}

/**
 * The invoice's documents as they can be downloaded. When any file is missing, the answer is the merged PDF
 * alone, never mixed with separate files, so no page appears twice. When there is no merged PDF either, the
 * files that do exist stay as they are and the missing ones say why.
 */
export async function reachableDocuments(
  files: PortalDocument[],
  invoiceNo: string,
  source: PortalDocumentSource
): Promise<PortalDocument[]> {
  const located: (PortalDocument | null)[] = [];
  for (let i = 0; i < files.length; i += CHECKS_AT_ONCE) {
    located.push(...(await Promise.all(files.slice(i, i + CHECKS_AT_ONCE).map((file) => locate(file, source)))));
  }
  if (located.every((file) => file !== null)) return located as PortalDocument[];

  let reason = 'the portal has none for this invoice';
  try {
    const preview = await source.preview();
    if (preview) {
      return [
        {
          imageKey: -preview.id,
          fileName: `Invoice_${invoiceNo.replace(/[^A-Za-z0-9-]+/g, '_')}_portal_merged.pdf`,
          url: preview.url,
          merged: true,
          version: files.map((file) => file.imageKey).join('.'),
        },
      ];
    }
  } catch (err) {
    reason = err instanceof Error ? err.message : 'it could not be looked up';
  }
  return located.map((file, i) => {
    if (file) return file;
    const { altUrl: _unused, ...lost } = files[i];
    return { ...lost, problem: `${MERGED_FAILED} for ${lost.fileName}: ${reason}.` };
  });
}

/**
 * The PDF inside the portal's merged answer. Its page writes the file and then its own web page after it,
 * so everything past the last "%%EOF" is cut off. Null when the answer is not a whole PDF.
 */
export function pdfOnly(bytes: Uint8Array): Uint8Array | null {
  const starts = (at: number, text: string) => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
  if (!starts(0, '%PDF')) return null;
  for (let at = bytes.length - 5; at > 0; at -= 1) {
    if (starts(at, '%%EOF')) return bytes.subarray(0, at + 5);
  }
  return null;
}

/** The app's side: the merged PDF, however it travels, trimmed and checked. */
export async function fetchMergedPdf(fetchAnswer: () => Promise<Blob>): Promise<Blob> {
  let answer: Blob;
  try {
    answer = await fetchAnswer();
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'The download failed.';
    // The function's own message already says what happened.
    throw new Error(reason.startsWith(MERGED_FAILED) ? reason : `${MERGED_FAILED}. ${reason}`);
  }
  const pdf = pdfOnly(new Uint8Array(await answer.arrayBuffer()));
  if (!pdf) throw new Error(`${MERGED_FAILED}: it did not send a PDF.`);
  return new Blob([pdf.slice()], { type: 'application/pdf' });
}

/** "%23" read as "#". A "%" that is not an escape is left alone. */
const decodeEscapes = (name: string) =>
  name.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });

/**
 * The addresses a listed file may be at. The name in the portal's path is raw: it may hold characters such
 * as "%3A" literally, so it is encoded first, as the portal's own page does. Other names arrive with "%23"
 * standing for a "#" in the stored file, which that spelling (and the portal's own page) cannot find.
 */
export function fileAddresses(tmpPath: string): { url: string; altUrl?: string } {
  // The portal serves these over http; the same address works over https.
  const raw = tmpPath.trim().replace(/^http:\/\//i, 'https://');
  const nameStart = raw.lastIndexOf('/') + 1;
  const folder = raw.slice(0, nameStart);
  const name = raw.slice(nameStart);
  const url = folder + encodeURIComponent(name);
  const decoded = decodeEscapes(name);
  // A name that decodes to a path would point somewhere else.
  if (decoded === name || /[/\\]/.test(decoded) || decoded === '..' || decoded === '.') return { url };
  return { url, altUrl: folder + encodeURIComponent(decoded) };
}
