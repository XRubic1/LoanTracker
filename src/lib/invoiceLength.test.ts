import { describe, expect, it } from 'vitest';
import { describePages, readBatchInvoice, shownPages, type ReadPage } from '@/lib/batchReading';
import { markInvoicePages } from '@/lib/invoiceLength';

// Made-up companies and figures.
const page = (n: number, text: string): ReadPage => ({ file: 'a.pdf', page: n, lines: text ? text.split('\n') : [], segments: [] });
const packet = [
  page(1, 'Invoice #1\nBill To: Acme Brokerage LLC'),
  page(2, 'Invoice #1 continued\nTotal Rate: $9,999.00'),
  page(3, 'Rate Confirmation\nCarrier: Blue Road Transport LLC\nTotal Rate: $1,000.00'),
];
const read = (pages: ReadPage[]) => readBatchInvoice(pages, 'Acme Brokerage LLC', 'Blue Road Transport LLC', {})!;

describe('invoice length per carrier', () => {
  it('leaves a one-page invoice as it is', () => {
    expect(markInvoicePages(packet, 1)).toBe(packet);
    expect(describePages(packet).map((p) => p.kind)).toEqual(['invoice', 'rate con', 'rate con']);
  });

  it('keeps later invoice pages out of the rate con', () => {
    const marked = markInvoicePages(packet, 2);
    expect(describePages(marked).map((p) => p.kind)).toEqual(['invoice', 'invoice', 'rate con']);
    expect(read(marked).rateCon.amount).toBe(1000);
    expect(read(marked).rateCon.pages.map((p) => p.number)).toEqual([3]);
    expect(shownPages(marked).map((p) => p.page)).toEqual([3]);
    // The pages as fetched are untouched, so the count can be changed back.
    expect(packet.some((p) => p.invoice)).toBe(false);
  });

  it('counts across documents, and leaves nothing to read when the packet is all invoice', () => {
    const split = [
      { ...page(1, 'Invoice'), file: 'x_2.pdf' },
      { ...page(1, 'Invoice'), file: 'x_1.pdf' },
      { ...page(1, ''), file: 'x_3.pdf' },
    ];
    expect(markInvoicePages(split, 2).map((p) => Boolean(p.invoice))).toEqual([true, true, false]);
    expect(shownPages(markInvoicePages(split, 3))).toEqual([]);
    expect(readBatchInvoice(markInvoicePages(packet, 3), 'A', 'B', {})).toBeNull();
  });
});
