import { describe, expect, it } from 'vitest';
import { checkBilling, readBatchInvoice, type ReadPage } from '@/lib/batchReading';

const page = (file: string, text: string): ReadPage => ({ file, page: 1, lines: text.split('\n'), segments: [] });

// Made-up companies and figures. The first page of an invoice's documents is the invoice.
const invoice = page('0.pdf', 'Invoice #1\nBill To: Acme Brokerage LLC\nTotal $1,000.00');
const rc = page('a.pdf', 'Acme Brokerage LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\nTotal Rate: $1,000.00');
const billed = { load: '5566778', amount: 1000, broker: 'ACME BROKERAGE LLC', carrier: 'BLUE ROAD TRANSPORT LLC' };
const read = (pages: ReadPage[], load = billed.load) =>
  readBatchInvoice([invoice, ...pages], billed.broker, billed.carrier, {}, load)!;

describe('checkBilling', () => {
  it('passes when everything billed is on the rate con', () => {
    expect(checkBilling(read([rc]), billed)).toEqual({ status: 'match', problems: [], unverified: [] });
  });

  it('says what differs and by how much', () => {
    const check = checkBilling(read([rc], '999999'), { ...billed, load: '999999', amount: 1150.5 });
    expect(check.status).toBe('mismatch');
    expect(check.problems).toEqual([
      'Amount: billed $1,150.50, RC $1,000.00 (billed $150.50 more)',
      'Load #: billed 999999, RC 5566778',
    ]);
  });

  it('does not call it a match when something could not be read', () => {
    const bare = page('a.pdf', 'Acme Brokerage LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nSee attached');
    const check = checkBilling(read([bare], ''), billed);
    expect(check.status).toBe('unverified');
    expect(check.unverified).toEqual(['amount', 'load #']);
  });
});
