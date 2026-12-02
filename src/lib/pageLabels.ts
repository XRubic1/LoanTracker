/**
 * What each page of an invoice's documents is, for the person to see: the invoice, the rate confirmation (RC),
 * the bill of lading (BOL), another delivery paper, a scan with no text, or something else. By headings and
 * wording, so a scan reads as one only once its text was recognised.
 */
import type { PdfPage } from '@/lib/rateCon';
import { inReadingOrder, isDeliveryPaper, isInvoiceCopy, TITLE } from '@/lib/rateCon';

export type PageLabel = 'Invoice' | 'RC' | 'BOL' | 'POD' | 'Scan' | 'Other';

const BOL = /bill\s+of\s+lading|straight\s+bill|\bB\/L\b|\bBOL\b/i;
const RATE_CON = /rate\s*(con|confirmation)|load\s*confirmation|carrier\s*confirmation/i;

/** The label of one page from its own wording, or null when its wording does not say. */
function ownLabel(page: PdfPage): PageLabel | null {
  const head = page.lines.slice(0, 8).join(' ');
  if (BOL.test(head) && !RATE_CON.test(head)) return 'BOL';
  if (isDeliveryPaper(page.lines)) return 'POD';
  if (TITLE.test(page.lines.slice(0, 6).join(' ')) || /\bcarrier\b/i.test(head) && TITLE.test(page.lines.join('\n'))) return 'RC';
  if (isInvoiceCopy(page)) return 'Invoice';
  return null;
}

const key = (file: string, page: number) => `${file}#${page}`;

/** A label for every page, by file and page number (see `labelOf`). */
export function labelPages(pages: PdfPage[]): Map<string, PageLabel> {
  const out = new Map<string, PageLabel>();
  let before: { document: string; label: PageLabel } | null = null;
  inReadingOrder(pages).forEach(({ page, document }, index) => {
    let label: PageLabel;
    if (index === 0 || page.invoice) label = 'Invoice';
    else if (page.lines.every((line) => line.trim() === '')) label = 'Scan';
    else {
      label = ownLabel(page) ?? 'Other';
      // A page with no heading of its own goes on from the page before it in the same document.
      if (label === 'Other' && before && before.document === document && (before.label === 'RC' || before.label === 'BOL')) {
        label = before.label;
      }
    }
    out.set(key(page.file, page.page), label);
    before = { document, label };
  });
  return out;
}

export const labelOf = (labels: Map<string, PageLabel>, file: string, page: number): PageLabel | undefined => labels.get(key(file, page));

/** "RC 2 · BOL 1 · Scan 3": how many pages of each kind, leaving out the invoice and kinds with none. */
export function labelSummary(pages: PdfPage[]): { label: PageLabel; count: number; numbers: number[] }[] {
  const order: PageLabel[] = ['RC', 'BOL', 'POD', 'Scan', 'Other'];
  const found = new Map<PageLabel, number[]>();
  const labels = labelPages(pages);
  inReadingOrder(pages).forEach(({ page }, index) => {
    const label = labels.get(key(page.file, page.page));
    if (label && label !== 'Invoice') found.set(label, [...(found.get(label) ?? []), index + 1]);
  });
  return order.flatMap((label) => (found.has(label) ? [{ label, count: found.get(label)!.length, numbers: found.get(label)! }] : []));
}

/** What the label stands for, to show on hover. */
export const LABEL_NAME: Record<PageLabel, string> = {
  Invoice: 'The carrier’s invoice',
  RC: 'Rate confirmation',
  BOL: 'Bill of lading',
  POD: 'Delivery paper (receipt, proof of delivery, packing list)',
  Scan: 'A scan with no text, not read yet (tick Read scans to recognise it)',
  Other: 'Not recognised as any of these',
};
