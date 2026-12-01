import { describe, expect, it } from 'vitest';
import { compare, splitInvoices, summarise, type Evidence } from '@/lib/history';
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
    const split = splitInvoices(found, 'Zorvex Logistics LLC');
    expect(split.paid.map((i) => i.invoiceKey)).toEqual([3, 1]);
    expect(split.open.map((i) => i.invoiceKey)).toEqual([2]);
    expect(split.others).toEqual(['ZORVEX LOGISTICS WEST LLC']);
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
    expect(compare(evidence(9, [], { read: false }), history)).toEqual([{ tone: 'warn', text: 'The rate con could not be read' }]);
    expect(compare(evidence(9, [], { read: false, failed: true }), history)[0].text).toContain('could not be downloaded');
  });

  it('does not question a domain a person approved', () => {
    expect(compare(evidence(9, ['brandnew.net']), history, ['brandnew.net'])).toEqual([]);
  });

  it('claims nothing about domains without any history', () => {
    expect(compare(evidence(9, ['anything.com']), summarise([], []))).toEqual([]);
  });
});
