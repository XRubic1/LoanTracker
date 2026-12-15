import { describe, expect, it } from 'vitest';
import { checkBilling, findSpots, foundInText, readBatchInvoice, teachPages, type ReadPage } from '@/lib/batchReading';

const page = (file: string, text: string): ReadPage => ({ file, page: 1, lines: text.split('\n'), segments: [] });

// Made-up companies and figures. The first page of an invoice's documents is the invoice.
const invoice = page('0.pdf', 'Invoice #1\nBill To: Acme Brokerage LLC\nTotal $1,000.00');
const rc = page('a.pdf', 'Acme Brokerage LLC\nRate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5566778\nTotal Rate: $1,000.00');
const billed = { load: '5566778', amount: 1000, broker: 'ACME BROKERAGE LLC', carrier: 'BLUE ROAD TRANSPORT LLC' };
const read = (pages: ReadPage[], load = billed.load) =>
  readBatchInvoice([invoice, ...pages], billed.broker, billed.carrier, {}, load)!;

describe('carrier name', () => {
  it('keeps a number that is part of the name, and drops a long id in front of it', () => {
    const named = (line: string) => read([page('a.pdf', `Acme Brokerage LLC\nRate Confirmation\n${line}\nLoad #: 5566778\nTotal Rate: $1,000.00`)]).rateCon.carrier;
    expect(named('Carrier Name: 015 LOGISTICS INC')).toBe('015 LOGISTICS INC');
    expect(named('Carrier: 12345 Blue Road LLC')).toBe('Blue Road LLC');
    expect(named('Carrier: 123 - Blue Road LLC')).toBe('Blue Road LLC');
  });
});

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

describe('values the batch view finds in the text', () => {
  // The load number and names are written, but no labelled field holds them.
  const loose = page(
    'a.pdf',
    'Rate Confirmation\nReference 5566778 for this trip\nThank you Acme Brokerage\nHauled by Blue Road Transport\nTotal Rate: $1,000.00'
  );
  const placed: ReadPage = {
    ...loose,
    segments: loose.lines.map((text, i) => ({ text, x: 0.1, y: 0.1 + i * 0.05, w: 0.5, h: 0.01 })),
  };

  it('gives the teaching window the same value and where it is', () => {
    const reading = readBatchInvoice([invoice, placed], billed.broker, billed.carrier, {}, billed.load)!;
    expect(reading.rateCon.load).toBeNull();
    expect(reading.loadOk).toBe(true);
    const load = foundInText('load', reading, billed);
    expect(load).toBe('5566778');
    const [spot] = findSpots('load', reading, teachPages([invoice, placed]), billed.broker, load);
    expect(spot.segment.text).toBe('Reference 5566778 for this trip');
    const broker = foundInText('broker', reading, billed);
    expect(findSpots('broker', reading, teachPages([invoice, placed]), billed.broker, broker)[0].segment.text).toBe(
      'Thank you Acme Brokerage'
    );
  });

  it('gives nothing for a field that was read, or one that is not there', () => {
    expect(foundInText('load', read([rc]), billed)).toBe('');
    const other = readBatchInvoice([invoice, placed], 'Zephyr Freight', billed.carrier, {}, '999999')!;
    expect(foundInText('load', other, { ...billed, load: '999999' })).toBe('');
    expect(foundInText('amount', other, billed)).toBe('');
  });
});

describe('the billed amount as a place to teach from', () => {
  const bare = page('a.pdf', 'Rate Confirmation\nCarrier: Blue Road Transport LLC\nAgreed sum: $1,000.00');
  const placed: ReadPage = {
    ...bare,
    segments: bare.lines.map((text, i) => ({ text, x: 0.1, y: 0.1 + i * 0.05, w: 0.5, h: 0.01 })),
  };

  it('points at the billed figure when no amount was read, and not otherwise', () => {
    const reading = readBatchInvoice([invoice, placed], billed.broker, billed.carrier, {}, billed.load)!;
    expect(reading.rateCon.amount).toBeNull();
    const amount = foundInText('amount', reading, { ...billed, load: '', carrier: '', amount: 1000 });
    expect(amount).toBe('1000.00');
    expect(findSpots('amount', reading, teachPages([invoice, placed]), billed.broker, amount)[0].segment.text).toBe(
      'Agreed sum: $1,000.00'
    );
    expect(foundInText('amount', read([rc]), { ...billed, load: '', carrier: '', amount: 1000 })).toBe('');
  });
});

import { doubtfulStops } from '@/lib/batchReading';
describe('doubtfulStops', () => {
  const s = (type: 'pickup' | 'delivery', place: string, name = 'Acme') => ({ type, place, zip: '', name });
  it('says nothing about a pickup and a delivery', () => {
    expect(doubtfulStops([s('pickup', 'Dayton, OH'), s('delivery', 'Dallas, TX')])).toEqual([]);
  });
  it('flags many pickups, a repeated place and a stop with no name', () => {
    expect(doubtfulStops([s('pickup', 'A, OH'), s('pickup', 'B, OH'), s('pickup', 'C, OH'), s('delivery', 'A, OH')])).toEqual(['3 pickups', 'A, OH is both a pickup and a delivery']);
    expect(doubtfulStops([{ type: 'pickup', place: 'X, TX', zip: '' }])).toEqual(['no name or street for X, TX']);
  });
});
