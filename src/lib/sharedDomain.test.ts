import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import type { PdfPage } from '@/lib/rateCon';

const invoices: Record<string, { invoiceKey: number; debtorName: string; amount: number; balance: number; invoiceDate: string; poId: string; invoiceNo: string }[]> = {};
vi.mock('@/lib/portalUpload', () => ({
  searchPortalInvoices: async ({ debtorName }: { debtorName: string }) => ({ invoices: invoices[debtorName] ?? [] }),
}));
vi.mock('@/lib/brokerLedgerDb', () => ({ brokerLedger: async () => ({ reads: [], loads: [] }) }));
vi.mock('@/lib/supabase', () => ({ getSupabase: () => null }));

const fact = (brokerName: string, value: string, status: BrokerFact['status'] = 'confirmed'): BrokerFact => ({
  brokerKey: brokerName.toLowerCase().replace(/[^a-z]/g, ''),
  brokerName,
  kind: 'domain',
  value,
  status,
  invoices: 3,
  batches: 2,
  example: null,
  reviewedBy: null,
});

const BILLED = 'RXO FREIGHT FORWARDING, INC (RXODO)';
const RIGHT = 'RXO CAPACITY SOLUTIONS fka XPO LOGISTICS LLC (CONBLY)';
const facts = [fact(BILLED, 'rxo.com'), fact(RIGHT, 'rxo.com'), fact('ACME BROKERS LLC', 'acme.com')];
const outcome: InvoiceOutcome = { invoiceNo: '77', broker: BILLED, level: 'ok', kind: 'matches', label: 'Matches', message: '', compared: true, expected: ['rxo.com'], found: ['rxo.com'] };
const pages: PdfPage[] = [{ file: '0_invoice.pdf', page: 1, lines: ['Invoice #77', 'Bill To: RXO Freight Forwarding'] }, { file: 'rc.pdf', page: 2, lines: ['Carrier Rate Confirmation', 'RXO Capacity Solutions', 'Total rate $1,000.00', 'dispatch@rxo.com'] }];
const ctx = (customer = BILLED) => ({
  account: { id: 1, label: 'Kanone' },
  row: { invoice_key: 5, invoice_no: '77', customer, amount: 1000 },
  outcome,
  pages,
  facts,
  accounts: [{ id: 1, label: 'Kanone' }],
  history: { byBroker: new Map(), domains: new Map() },
});
const sold = (name: string, n: number) => (invoices[name] = Array.from({ length: n }, (_, i) => ({ invoiceKey: 100 + i, debtorName: name, amount: 500, balance: 0, invoiceDate: '2026-10-01', poId: `${i}`, invoiceNo: `${i}` })));

beforeEach(() => {
  for (const k of Object.keys(invoices)) delete invoices[k];
});

describe('a domain shared by two brokers', () => {
  it('finds the other brokers that use the domain, never the billed one', async () => {
    const { sharedDomainBrokers } = await import('@/lib/deepCheckRun');
    expect(sharedDomainBrokers(BILLED, ['rxo.com'], facts).map((b) => b.name)).toEqual([RIGHT]);
    expect(sharedDomainBrokers(BILLED, ['acme.com'], facts).map((b) => b.name)).toEqual(['ACME BROKERS LLC']);
    expect(sharedDomainBrokers(BILLED, ['other.com'], facts)).toEqual([]);
    expect(sharedDomainBrokers(BILLED, ['rxo.com'], [fact(RIGHT, 'rxo.com', 'rejected')])).toEqual([]);
  });

  it('warns when the client has never billed the broker on the invoice', async () => {
    const { sharedDomainLook } = await import('@/lib/deepCheckRun');
    sold(RIGHT, 12);
    const checked = await sharedDomainLook(ctx());
    expect(checked.level).toBe('warning');
    expect(checked.kind).toBe('shared_domain');
    expect(checked.message).toContain('rxo.com is shared with');
    expect(checked.message).toContain('no other invoice to RXO FREIGHT FORWARDING');
    expect(checked.message).toContain('12 invoices with this client');
    expect(checked.message).toContain('double check');
    expect(checked.message).toContain('its name is on the rate con');
  });

  it('stays quiet when the client has billed the broker before', async () => {
    const { sharedDomainLook } = await import('@/lib/deepCheckRun');
    sold(BILLED, 4);
    expect(await sharedDomainLook(ctx())).toBe(outcome);
  });
});
