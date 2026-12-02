import { describe, expect, it } from 'vitest';
import { compare, mergeCarrierBrokers, paidSince, splitInvoices, summarise, type Evidence } from '@/lib/history';
import type { PortalInvoice } from '@/lib/portalUpload';

// Made-up brokers and numbers.
const invoice = (key: number, debtorName: string, balance: number, date: string): PortalInvoice => ({
  invoiceKey: key,
  invoiceNo: `INV${key}`,
  debtorName,
  poId: `555000${key}`,
  amount: 900,
  balance,
  invoiceDate: date,
  batchNo: '12',
});
const evidence = (key: number, domains: string[], over: Partial<Evidence> = {}): Evidence => ({
  invoiceKey: key,
  invoiceNo: `INV${key}`,
  load: `555000${key}`,
  read: true,
  domains: domains.map((domain) => ({ domain, hosts: [domain] })),
  logo: null,
  ...over,
});

describe('a broker’s invoices', () => {
  it('splits paid from open, newest first, and sets other brokers aside', () => {
    const found = [
      invoice(1, 'ZORVEX LOGISTICS LLC', 0, '2026-01-01'),
      invoice(2, 'Zorvex Logistics, Inc.', 900, '2026-02-01'),
      invoice(3, 'ZORVEX LOGISTICS LLC', 0, '2026-03-01'),
      invoice(4, 'ZORVEX LOGISTICS WEST LLC', 0, '2026-03-01'),
    ];
    const split = splitInvoices(found, 'Zorvex Logistics LLC', new Date('2026-04-15T12:00:00Z'));
    expect(split.paid.map((i) => i.invoiceKey)).toEqual([3, 1]);
    expect(split.open.map((i) => i.invoiceKey)).toEqual([2]);
    expect(split.others).toEqual(['ZORVEX LOGISTICS WEST LLC']);
  });

  it('leaves out paid invoices older than six months, but never open ones', () => {
    const today = new Date('2026-12-01T12:00:00Z');
    expect(paidSince(today)).toBe('2026-06-01');
    const found = [
      invoice(1, 'ZORVEX', 0, '2026-05-31'),
      invoice(2, 'ZORVEX', 0, '2026-06-01'),
      invoice(3, 'ZORVEX', 900, '2025-01-01'),
      { ...invoice(4, 'ZORVEX', 0, '2026-11-01'), invoiceDate: null },
    ];
    const split = splitInvoices(found, 'Zorvex', today);
    expect(split.paid.map((i) => i.invoiceKey).sort()).toEqual([2, 4]);
    expect(split.older).toBe(1);
    expect(split.open.map((i) => i.invoiceKey)).toEqual([3]);
  });
});

describe('history of paid invoices', () => {
  const history = summarise(
    [
      evidence(1, ['zorvex.com', 'zorvex.com'], { logo: true }),
      evidence(2, ['zorvex.com', 'tracker.io'], { logo: true }),
      evidence(3, [], { read: false }),
    ],
    ['5550001', '5550002', 'T-99812', '']
  );

  it('counts each domain once per invoice, and load formats over every paid invoice', () => {
    expect(history.read).toBe(2);
    expect(history.domains.map((d) => [d.value, d.invoices])).toEqual([
      ['zorvex.com', 2],
      ['tracker.io', 1],
    ]);
    expect(history.formats[0]).toEqual({ value: '#######', invoices: 2, example: '5550001' });
    expect(history.logo).toEqual({ checked: 2, seen: 2 });
  });

  it('finds nothing wrong with an invoice like the paid ones', () => {
    expect(compare(evidence(9, ['zorvex.com'], { logo: true }), history)).toEqual([]);
  });

  it('flags an imitated domain as bad, and what else differs', () => {
    const found = compare(evidence(9, ['zorvx.com'], { load: 'AB12', logo: false }), history);
    expect(found.map((f) => f.tone)).toEqual(['warn', 'bad', 'warn', 'warn']);
    expect(found[1].text).toContain('zorvx.com looks like zorvex.com (on 2 paid invoices)');
    expect(found[2].text).toContain('usual domain zorvex.com');
  });

  it('flags a domain never paid on, and an unreadable rate con', () => {
    expect(compare(evidence(9, ['zorvex.com', 'brandnew.net']), history)).toEqual([
      { tone: 'warn', text: 'brandnew.net was never on a paid invoice' },
    ]);
    expect(compare(evidence(9, [], { read: false }), history)[0].text).toContain('No page after the invoice');
    expect(compare(evidence(9, [], { read: false, why: 'scan' }), history)[0].text).toContain('is a scan');
    expect(compare(evidence(9, [], { read: false, why: 'download' }), history)[0].text).toContain('could not be downloaded');
  });

  it('does not question a domain a person approved', () => {
    expect(compare(evidence(9, ['brandnew.net']), history, ['brandnew.net'])).toEqual([]);
  });

  it('sets what was billed against the rate con', () => {
    const billed = (read: number | null) => compare(evidence(9, ['zorvex.com'], { amount: { billed: 900, read } }), history);
    expect(billed(900)).toEqual([]);
    expect(billed(850)).toEqual([{ tone: 'bad', text: 'Billed $900.00, rate con $850.00 (billed $50.00 more)' }]);
    expect(billed(950)[0].tone).toBe('warn');
    expect(billed(null)[0].text).toContain('No amount found');
    const paid = [900, 800, null].map((read, i) => evidence(i, [], { amount: { billed: 900, read } }));
    expect(summarise(paid, []).amounts).toEqual({ read: 2, matching: 1 });
  });

  it('blames the reading, not the invoice, when paid amounts rarely agree', () => {
    const paid = [500, 500, 900].map((read, i) => evidence(i, ['zorvex.com'], { amount: { billed: 900, read } }));
    const found = compare(evidence(9, ['zorvex.com'], { amount: { billed: 900, read: 500 } }), summarise(paid, []));
    expect(found.map((f) => f.tone)).toEqual(['warn']);
    expect(found[0].text).toContain('equal to the billing on 1 of 3 paid');
  });

  it('claims nothing about domains without any history', () => {
    expect(compare(evidence(9, ['anything.com']), summarise([], []))).toEqual([]);
  });
});

describe('mergeCarrierBrokers', () => {
  it('adds together names that are the same broker and puts the busiest first', () => {
    const merged = mergeCarrierBrokers([
      { name: 'ACME LOGISTICS, LLC', invoices: 5, latest: '2026-03-01' },
      { name: 'Zed Freight Inc.', invoices: 9, latest: '2026-02-01' },
      { name: 'Acme Logistics Inc', invoices: 2, latest: '2026-08-01' },
      { name: '', invoices: 4, latest: null },
    ]);
    expect(merged).toEqual([
      { name: 'Zed Freight Inc.', invoices: 9, latest: '2026-02-01' },
      { name: 'ACME LOGISTICS, LLC', invoices: 7, latest: '2026-08-01' },
    ]);
  });
});
