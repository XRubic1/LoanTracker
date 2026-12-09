import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import templateUrl from '@/assets/invoiceTemplate.pdf?url';

/** What goes on the invoice. Same fields as the standalone invoice generator. */
export interface InvoiceFields {
  carrierName: string;
  invoiceNumber: string;
  /** YYYY-MM-DD */
  date: string;
  debtorName: string;
  debtorAddress: string;
  loadNumber: string;
  amount: number;
  /** Printed at the bottom; the amount when left out. */
  total?: number;
}

/** Where each value sits on the template page (PDF points), copied from the invoice generator. */
const POS = {
  carrierName: { x: 19.4, y: 773.8, size: 10 },
  invoiceNumber: { x: 481.3, y: 773, size: 10 },
  date: { x: 494.6, y: 755, size: 10 },
  billTo: { x: 49.5, y: 675.3, size: 10 },
  loadPo: { x: 478.7, y: 674.8, size: 10 },
  addressLine1: { x: 49.5, y: 656.8, size: 10 },
  addressLine2: { x: 49.5, y: 644, size: 10 },
  amount: { x: 494.4, y: 563.7, size: 10 },
  total: { x: 499.1, y: 89.7, size: 9 },
};

/** The line amount is European style ($2.250,00), as the generator prints it. */
export function lineAmount(value: number): string {
  const [whole, cents] = value.toFixed(2).split('.');
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents}`;
}

/** "2,250.00", "$2250" → 2250; NaN when it is not a number. */
export function parseMoney(text: string): number {
  const n = Number(text.replace(/[$,\s]/g, ''));
  return text.trim() && Number.isFinite(n) ? n : NaN;
}

/** The total is US style ($2,250.00). */
export const totalAmount = (value: number): string =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });

/** YYYY-MM-DD → MM/DD/YYYY. */
export function usDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${m}/${d}/${y}` : '';
}

/** Split an address into two lines the way the generator does. */
export function addressLines(address: string): [string, string] {
  const parts = address
    .split(/[\n,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 2) return [parts[0] ?? '', parts.slice(1).join(', ')];
  const half = Math.ceil(parts.length / 2);
  return [parts.slice(0, half).join(', '), parts.slice(half).join(', ')];
}

/** Fill the invoice template with one invoice's details. */
export async function buildInvoicePdf(fields: InvoiceFields): Promise<Uint8Array> {
  const template = await fetch(templateUrl).then((r) => {
    if (!r.ok) throw new Error('Could not load the invoice template.');
    return r.arrayBuffer();
  });
  const doc = await PDFDocument.load(template);
  const page = doc.getPage(0);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const [line1, line2] = addressLines(fields.debtorAddress);
  const items: { text: string; pos: { x: number; y: number; size: number }; bold?: boolean }[] = [
    { text: fields.carrierName, pos: POS.carrierName, bold: true },
    { text: fields.invoiceNumber ? `Invoice #: ${fields.invoiceNumber}` : '', pos: POS.invoiceNumber },
    { text: fields.date ? `Date: ${usDate(fields.date)}` : '', pos: POS.date },
    { text: fields.debtorName ? `Bill To: ${fields.debtorName}` : '', pos: POS.billTo },
    { text: fields.loadNumber ? `Po: ${fields.loadNumber}` : '', pos: POS.loadPo },
    { text: line1, pos: POS.addressLine1 },
    { text: line2, pos: POS.addressLine2 },
    { text: lineAmount(fields.amount), pos: POS.amount },
    { text: totalAmount(fields.total ?? fields.amount), pos: POS.total },
  ];
  for (const { text, pos, bold: isBold } of items) {
    if (!text.trim()) continue;
    page.drawText(text, { x: pos.x, y: pos.y, size: pos.size, font: isBold ? bold : regular, color: rgb(0, 0, 0) });
  }
  return doc.save();
}
