/** Domains ignored for every broker, with made-up brokers. */
import { afterEach, describe, expect, it } from 'vitest';
import { defaultDomain } from '@/components/RateConProfilePanel';
import { approvalsFor } from '@/lib/autoConfirm';
import { findPageDomains, isIgnoredDomain, setIgnoredDomains } from '@/lib/brokerDomains';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { brokerRows } from '@/lib/brokerRows';
import type { InvoiceRead } from '@/lib/learningTypes';

const page = (...lines: string[]) => ({ file: 'rc.pdf', page: 2, lines, segments: [] });
const fact = (brokerKey: string, value: string, more: Partial<BrokerFact> = {}): BrokerFact => ({
  brokerKey,
  brokerName: brokerKey.toUpperCase(),
  kind: 'domain',
  value,
  status: 'candidate',
  invoices: 5,
  batches: 1,
  example: null,
  reviewedBy: null,
  ...more,
});

afterEach(() => setIgnoredDomains([]));

describe('domains ignored for every broker', () => {
  it('are left out of what is read from a page, subdomains and email addresses included', () => {
    const lines = ['Remit to pay@triumphpay.com', 'Questions: ops@mail.triumphpay.com or www.quillhaul.example'];
    expect(findPageDomains([page(...lines)]).map((d) => d.domain)).toEqual(['quillhaul.example', 'triumphpay.com']);
    setIgnoredDomains(['TriumphPay.com ']);
    expect(isIgnoredDomain('triumphpay.com')).toBe(true);
    expect(findPageDomains([page(...lines)]).map((d) => d.domain)).toEqual(['quillhaul.example']);
  });

  it('come back when the list is emptied', () => {
    setIgnoredDomains(['triumphpay.com']);
    setIgnoredDomains([]);
    expect(findPageDomains([page('pay@triumphpay.com')]).map((d) => d.domain)).toEqual(['triumphpay.com']);
  });

  it('are never approved automatically, even from reads saved before they were ignored', () => {
    const reads: InvoiceRead[] = Array.from({ length: 10 }, (_, i) => ({
      accountId: 1,
      invoiceKey: i + 1,
      invoiceNo: String(i + 1),
      brokerKey: 'quillhaul',
      brokerName: 'QUILLHAUL INC',
      paid: true,
      readable: true,
      domains: ['triumphpay.com'],
    }));
    expect(approvalsFor(reads, [], 'BLUE ROAD TRANSPORT LLC')).toHaveLength(1);
    setIgnoredDomains(['triumphpay.com']);
    expect(approvalsFor(reads, [], 'BLUE ROAD TRANSPORT LLC')).toEqual([]);
  });

  it('are not asked about on the Brokers tab', () => {
    const facts = [fact('quillhaul', 'triumphpay.com'), fact('quillhaul', 'quillhaul.example', { invoices: 2 })];
    setIgnoredDomains(['triumphpay.com']);
    const [row] = brokerRows([], facts, {});
    expect(row.pending.map((f) => f.value)).toEqual(['quillhaul.example']);
  });
});

describe('default domain of a broker', () => {
  const row = (facts: BrokerFact[]) => brokerRows([], facts, {})[0];

  it('is the approved one, with a note when it was approved automatically', () => {
    expect(defaultDomain(row([fact('quillhaul', 'quillhaul.example', { status: 'confirmed' })]))).toEqual({
      domain: 'quillhaul.example',
      state: 'approved',
      more: 0,
    });
    expect(defaultDomain(row([fact('quillhaul', 'quillhaul.example', { status: 'confirmed', auto: true })]))?.state).toBe('auto');
  });

  it('falls back to the one seen most, marked as not approved, and is empty when nothing was seen', () => {
    const seen = defaultDomain(row([fact('quillhaul', 'a.example', { invoices: 2 }), fact('quillhaul', 'b.example', { invoices: 9 })]));
    expect(seen).toEqual({ domain: 'b.example', state: 'unapproved', more: 1 });
    expect(defaultDomain(undefined)).toBeNull();
    expect(defaultDomain(row([fact('quillhaul', 'z.example', { status: 'rejected' })]))).toBeNull();
  });
});
