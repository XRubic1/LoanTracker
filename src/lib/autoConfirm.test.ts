import { describe, expect, it } from 'vitest';
import { approvalsFor, AUTO_APPROVE_MIN, AUTO_APPROVE_SHARE } from '@/lib/autoConfirm';
import type { BrokerFact, FactStatus } from '@/lib/brokerKnowledge';
import type { InvoiceRead } from '@/lib/learningTypes';
import { brokerKey } from '@/lib/rateConRules';

// Made-up carrier and brokers.
const CARRIER = 'BLUE ROAD TRANSPORT LLC';
const ZORVEX = { key: 'zorvex logistics', name: 'ZORVEX LOGISTICS LLC' };
const QUILL = { key: 'quillhaul', name: 'QUILLHAUL INC' };

let next = 1;
/** `n` invoices of a broker, all showing the given domains. */
const reads = (broker: { key: string; name: string }, n: number, domains: string[], more: Partial<InvoiceRead> = {}): InvoiceRead[] =>
  Array.from({ length: n }, () => ({
    accountId: 1,
    invoiceKey: next++,
    invoiceNo: `INV${next}`,
    brokerKey: broker.key,
    brokerName: broker.name,
    paid: true,
    readable: true,
    domains,
    ...more,
  }));
const fact = (broker: { key: string; name: string }, value: string, status: FactStatus = 'candidate'): BrokerFact => ({
  brokerKey: broker.key,
  brokerName: broker.name,
  kind: 'domain',
  value,
  status,
  invoices: 3,
  batches: 1,
  example: null,
  reviewedBy: null,
});
const run = (all: InvoiceRead[], facts: BrokerFact[] = []) => approvalsFor(all, facts, CARRIER);

describe('automatic domain approval', () => {
  it('keeps the thresholds from the rule', () => {
    expect(AUTO_APPROVE_MIN).toBe(8);
    expect(AUTO_APPROVE_SHARE).toBe(0.8);
  });

  it('approves a domain on exactly 8 of 10 paid invoices', () => {
    const all = [...reads(ZORVEX, 8, ['zorvex.com']), ...reads(ZORVEX, 2, [])];
    expect(run(all)).toEqual([{ brokerKey: ZORVEX.key, brokerName: ZORVEX.name, domain: 'zorvex.com', invoices: 8, of: 10 }]);
  });

  it('does not approve 7 of 10', () => {
    expect(run([...reads(ZORVEX, 7, ['zorvex.com']), ...reads(ZORVEX, 3, [])])).toEqual([]);
  });

  it('does not approve 8 of 12, under 80%', () => {
    expect(run([...reads(ZORVEX, 8, ['zorvex.com']), ...reads(ZORVEX, 4, [])])).toEqual([]);
  });

  it('counts only paid, readable invoices', () => {
    const all = [
      ...reads(ZORVEX, 8, ['zorvex.com']),
      // Unreadable and unpaid ones count for nothing and against nothing.
      ...reads(ZORVEX, 20, [], { readable: false }),
      ...reads(ZORVEX, 20, [], { paid: false }),
    ];
    expect(run(all)).toHaveLength(1);
    // And they cannot make up the 8.
    const padded = [
      ...reads(ZORVEX, 7, ['zorvex.com']),
      ...reads(ZORVEX, 5, ['zorvex.com'], { paid: false }),
      ...reads(ZORVEX, 5, ['zorvex.com'], { readable: false }),
    ];
    expect(run(padded)).toEqual([]);
  });

  it('counts an invoice read twice once', () => {
    const once = reads(ZORVEX, 7, ['zorvex.com']);
    expect(run([...once, ...once, ...once])).toEqual([]);
  });

  it.each(['rejected', 'ignored', 'confirmed'] as const)('never promotes a %s domain', (status) => {
    expect(run(reads(ZORVEX, 10, ['zorvex.com']), [fact(ZORVEX, 'zorvex.com', status)])).toEqual([]);
  });

  it('promotes a candidate domain', () => {
    expect(run(reads(ZORVEX, 10, ['zorvex.com']), [fact(ZORVEX, 'zorvex.com')])).toHaveLength(1);
  });

  it('skips a domain that qualifies for two brokers', () => {
    expect(run([...reads(ZORVEX, 10, ['shared-service.com']), ...reads(QUILL, 10, ['shared-service.com'])])).toEqual([]);
  });

  it('still approves each broker\'s own domain', () => {
    const all = [...reads(ZORVEX, 10, ['zorvex.com']), ...reads(QUILL, 10, ['quillhaul.com'])];
    expect(run(all).map((a) => a.domain)).toEqual(['quillhaul.com', 'zorvex.com']);
  });

  it('skips a domain confirmed for another broker', () => {
    expect(run(reads(ZORVEX, 10, ['quillhaul.com']), [fact(QUILL, 'quillhaul.com', 'confirmed')])).toEqual([]);
  });

  it('skips free mail and the carrier\'s own domain', () => {
    expect(run(reads(ZORVEX, 10, ['gmail.com']))).toEqual([]);
    expect(run(reads(ZORVEX, 10, ['blueroadtransport.com']))).toEqual([]);
  });

  it('promotes neither of two domains that both qualify for one broker', () => {
    expect(run(reads(ZORVEX, 10, ['zorvex.com', 'zorvexship.com']))).toEqual([]);
  });

  it('skips a lookalike of a confirmed domain', () => {
    expect(run(reads(ZORVEX, 10, ['zorvx.com']), [fact(ZORVEX, 'zorvex.com', 'confirmed')])).toEqual([]);
  });

  it('skips a domain rejected for another broker', () => {
    expect(run(reads(ZORVEX, 10, ['bad-actor.com']), [fact(QUILL, 'bad-actor.com', 'rejected')])).toEqual([]);
  });
});

describe('a service on every rate con', () => {
  it('does not hide a broker\'s real domain, and is not approved itself', () => {
    const read = (brokerName: string, invoiceKey: number, domains: string[]): InvoiceRead => ({
      accountId: 1,
      invoiceKey,
      invoiceNo: String(invoiceKey),
      brokerKey: brokerKey(brokerName),
      brokerName,
      paid: true,
      readable: true,
      domains,
    });
    const reads = [
      ...Array.from({ length: 10 }, (_, i) => read('Axle Logistics', 100 + i, ['tracking.example', 'axlefreight.example'])),
      ...Array.from({ length: 10 }, (_, i) => read('Zed Freight', 200 + i, ['tracking.example'])),
    ];
    expect(approvalsFor(reads, [], 'Blue Road Trucking').map((a) => `${a.brokerName}:${a.domain}`)).toEqual([
      'Axle Logistics:axlefreight.example',
    ]);
  });
});

describe('a domain already seen with another broker', () => {
  it('is not approved, even though that broker has not confirmed it', () => {
    const sighting = (value: string) => ({ ...fact(QUILL, value), invoices: 4 });
    expect(run(reads(ZORVEX, 10, ['zorvexfreight.example']), [sighting('zorvexfreight.example')])).toEqual([]);
    // Facts for the broker itself do not block it.
    expect(run(reads(ZORVEX, 10, ['zorvexfreight.example']), [{ ...fact(ZORVEX, 'zorvexfreight.example'), invoices: 4 }])).toHaveLength(1);
    // A domain a person rejected for another broker stays out as well.
    expect(run(reads(ZORVEX, 10, ['zorvexfreight.example']), [{ ...sighting('zorvexfreight.example'), status: 'rejected' as FactStatus }])).toEqual([]);
  });
});
