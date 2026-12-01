/** An invoice's paperwork as the one PDF that gets downloaded or emailed. */
import { mergeIntoOnePdf, type MergeInput } from '@/lib/mergeInvoicePdf';
import { fetchNoaFile, listNoaDocuments } from '@/lib/portalUpload';
import { stampFirstPage, stampImage, type StampPlacement } from '@/lib/stamp';

export interface PaperworkPacket {
  blob: Blob;
  fileName: string;
  /** Every file that went in, for the history. */
  sourceNames: string[];
  includesNoa: boolean;
  stamped: boolean;
  /** Files that could not be added. */
  skipped: string[];
  /** Invoice documents that did go in (the NOA not counted). */
  added: number;
  pages: number;
  /** The documents are the portal's merged PDF, because it could not send the separate files. */
  portalMerged: boolean;
}

/** The client's newest Notice of Assignment. Throws when it cannot be had, so no packet goes without it. */
export async function fetchNewestNoa(accountId: number): Promise<MergeInput> {
  try {
    const { documents } = await listNoaDocuments(accountId);
    if (!documents[0]) throw new Error('No NOA found for this client.');
    return await fetchNoaFile(accountId, documents[0].doc_key, documents[0]);
  } catch (err) {
    throw new Error(
      `Could not get the NOA: ${err instanceof Error ? err.message : 'download failed'} Untick "Include NOA" to continue without it.`
    );
  }
}

/** Combine the invoice's documents, put the NOA at the end and the stamp on page one, as asked. */
export async function buildPaperworkPacket(input: {
  invoiceNo: string;
  customer: string;
  documents: (MergeInput & { merged?: boolean })[];
  noa: MergeInput | null;
  stamp: StampPlacement | null;
}): Promise<PaperworkPacket> {
  const { documents, noa } = input;
  if (documents.length === 0) throw new Error('This invoice has no documents attached.');
  const inputs = noa ? [...documents, noa] : documents;
  const merged = await mergeIntoOnePdf(inputs);
  if (noa && merged.skipped.includes(noa.fileName)) {
    throw new Error('The NOA could not be added to the PDF. Untick "Include NOA" to continue without it.');
  }
  const added = documents.length - merged.skipped.length;
  if (added === 0) throw new Error('None of the documents could be combined into a PDF.');

  let blob = merged.blob;
  if (input.stamp) {
    const bytes = await stampFirstPage(new Uint8Array(await blob.arrayBuffer()), stampImage().dataUrl, input.stamp);
    blob = new Blob([bytes], { type: 'application/pdf' });
  }
  const customer = input.customer.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return {
    blob,
    fileName: `Invoice_${input.invoiceNo}${customer ? `_${customer}` : ''}.pdf`,
    sourceNames: inputs.map((i) => i.fileName),
    includesNoa: noa != null,
    stamped: input.stamp != null,
    skipped: merged.skipped,
    added,
    pages: merged.pages,
    portalMerged: documents.some((d) => d.merged),
  };
}
