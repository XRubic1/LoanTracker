import { describe, expect, it } from 'vitest';
import { examplePhrases, labelOf, labelPages, labelSummary } from '@/lib/pageLabels';
import type { PdfPage } from '@/lib/rateCon';

const page = (n: number, text: string, file = 'doc.pdf'): PdfPage => ({ file, page: n, lines: text.split('\n').filter(Boolean) });

const packet = [
  page(1, 'Invoice #77\nBill To: Acme Brokerage LLC\nTotal $1,250.00'),
  page(2, 'Acme Brokerage LLC\nCarrier Rate Confirmation\nCarrier: Blue Road Transport LLC\nTotal $1,250.00'),
  page(3, 'Terms and conditions\nPayment within 30 days'),
  page(4, 'STRAIGHT BILL OF LADING\nShipper: Warehouse One\nConsignee: 500 Dock Road'),
  page(5, 'Signature of consignee\nReceived in good order'),
  page(6, ''),
];

describe('page labels', () => {
  const labels = labelPages(packet);
  const of = (n: number) => labelOf(labels, 'doc.pdf', n);

  it('marks the invoice, the rate con and the bill of lading', () => {
    expect([1, 2, 3, 4, 5, 6].map(of)).toEqual(['Invoice', 'RC', 'RC', 'BOL', 'BOL', 'Scan']);
  });

  it('does not call a rate con that mentions a BOL a BOL', () => {
    const [first] = packet;
    const mention = page(2, 'Rate Confirmation\nCarrier: A\nSend the bill of lading with your invoice');
    expect(labelOf(labelPages([first, mention]), 'doc.pdf', 2)).toBe('RC');
  });

  it('calls other delivery papers POD, and unknown pages Other', () => {
    const pages = [packet[0], page(2, 'Proof of Delivery\nReceived by: J'), page(3, 'Photo notes')];
    expect([2, 3].map((n) => labelOf(labelPages(pages), 'doc.pdf', n))).toEqual(['POD', 'Other']);
  });

  it('counts pages of each kind with their numbers in the packet, without the invoice', () => {
    expect(labelSummary(packet)).toEqual([
      { label: 'RC', count: 2, numbers: [2, 3] },
      { label: 'BOL', count: 2, numbers: [4, 5] },
      { label: 'Scan', count: 1, numbers: [6] },
    ]);
  });
});

describe('labels a person taught', () => {
  // A broker's own paperwork that the wording rules call Other.
  const sheet = (file = 'doc.pdf') => page(3, 'Delivery Ticket\nTicket #: 5521\nShipper:\nReceiver:\nSigned By:\nPieces:\nWeight:', file);
  const invoice = packet[0];
  const examples = (label: 'BOL' | 'RC', brokerKey = 'acme brokerage') => [
    { id: 1, brokerKey, label, phrases: examplePhrases(sheet().lines) },
  ];
  const labelled = (taught: ReturnType<typeof examples>, broker = 'Acme Brokerage') =>
    labelOf(labelPages([invoice, sheet()], { examples: taught, broker }), 'doc.pdf', 3);

  it('has phrases to learn from', () => {
    expect(examplePhrases(sheet().lines).length).toBeGreaterThan(2);
  });

  it('is not recognised without teaching, and follows it once taught', () => {
    expect(labelOf(labelPages([invoice, sheet()]), 'doc.pdf', 3)).toBe('Other');
    expect(labelled(examples('BOL'))).toBe('BOL');
  });

  it('beats the wording rules, so a wrong guess can be corrected', () => {
    const rc = page(2, 'Carrier Rate Confirmation\nCarrier: Blue Road\nTotal: $900.00');
    const taught = [{ id: 2, brokerKey: 'acme brokerage', label: 'BOL' as const, phrases: examplePhrases(rc.lines) }];
    expect(labelOf(labelPages([invoice, rc], { examples: taught, broker: 'Acme Brokerage' }), 'doc.pdf', 2)).toBe('BOL');
  });

  it('applies to other brokers only when this broker has no better example, and not to unlike pages', () => {
    expect(labelled(examples('BOL', 'other broker'), 'Acme Brokerage')).toBe('BOL');
    const unlike = page(3, 'Photos of damage\nDriver notes');
    expect(labelOf(labelPages([invoice, unlike], { examples: examples('BOL'), broker: 'Acme Brokerage' }), 'doc.pdf', 3)).toBe('Other');
  });

  it('prefers this broker’s example and the newest', () => {
    const both = [...examples('RC', 'other broker'), { ...examples('BOL')[0], id: 5 }];
    expect(labelled(both)).toBe('BOL');
  });
});
