import { describe, expect, it } from 'vitest';
import type { BolReport } from './bolCheck';
import { bolSection, buildChecklist, countChecks, type InvoiceFacts, type Knowledge } from './invoiceChecklist';
import type { BrokerFact } from './brokerKnowledge';
import { buildPairs } from './pairs';

const facts = (over: Partial<InvoiceFacts['rc']> = {}, verdict: Partial<InvoiceFacts['verdict']> = {}): InvoiceFacts => ({
  invoiceNo: '77',
  broker: 'ACME BROKERS',
  carrier: 'FAST TRUCKING LLC',
  billed: { amount: 1500, load: 'L-5551' },
  rc: { state: 'read', amount: 1500, load: 'L-5551', carrier: 'Fast Trucking LLC', broker: 'Acme Brokers', loadOk: true, amountOk: null, carrierOk: true, ...over },
  verdict: { level: 'ok', message: '', compared: true, ...verdict },
});
const row = (f: InvoiceFacts, label: string) => buildChecklist(f)[0].rows.find((r) => r.label === label)!;

describe('system against rate con', () => {
  it('passes everything that agrees', () => {
    const c = countChecks(buildChecklist(facts()));
    expect(c).toEqual({ pass: 5, fail: 0, look: 0, nodata: 0 });
  });
  it('fails an amount that differs and says by how much', () => {
    const r = row(facts({ amount: 1400 }), 'Amount');
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('$100.00 more');
    expect(r.left).toBe('$1,500.00');
    expect(r.right).toBe('$1,400.00');
  });
  it('fails a different carrier or load, and shows no data when the RC has none', () => {
    expect(row(facts({ carrierOk: false, carrier: 'Other Haulers' }), 'Carrier').status).toBe('fail');
    expect(row(facts({ loadOk: false, load: 'X-1' }), 'Load number').status).toBe('fail');
    expect(row(facts({ amount: null, amountOk: null }), 'Amount').status).toBe('nodata');
    expect(row(facts({ carrier: null, carrierOk: false }), 'Carrier').status).toBe('nodata');
  });
  it('has no data for the load when the system has none', () => {
    const f = facts();
    f.billed.load = '';
    expect(row(f, 'Load number').status).toBe('nodata');
  });
  it('shows no data for everything compared when the rate con was not read, and a missing RC fails', () => {
    expect(row(facts({ state: 'scan' }), 'Amount').status).toBe('nodata');
    expect(row(facts({ state: 'no_rate_con' }), 'Rate con in documents').status).toBe('fail');
  });
  it('puts failed lines first and turns the broker verdict into a line', () => {
    const rows = buildChecklist(facts({ amount: 1, }, { level: 'error', message: 'Wrong broker?', found: ['other.com'] }))[0].rows;
    expect(rows[0].status).toBe('fail');
    expect(rows.find((r) => r.label === 'Broker')).toMatchObject({ status: 'fail', right: 'other.com', detail: 'Wrong broker?' });
  });
  it('lists the broker checks as their own section', () => {
    const sections = buildChecklist(facts({}, { level: 'warning', message: 'x', audit: [{ title: 'Domain on the RC', status: 'fail', detail: 'not there' }, { title: 'Logo', status: 'skipped', detail: '' }] }));
    expect(sections[1].title).toBe('Broker checks');
    expect(sections[1].rows.map((r) => r.status)).toEqual(['fail', 'info']);
  });
});

describe('BOL against rate con', () => {
  const report = (over: Partial<BolReport> = {}): BolReport => ({
    invoiceNo: '77',
    broker: 'ACME',
    status: 'matches',
    rc: [
      { field: 'Pickup', reader: '', ai: '', used: 'Dallas, TX · 2026-12-01', status: 'agree' },
      { field: 'Delivery', reader: '', ai: '', used: 'Miami, FL · 2026-12-04', status: 'agree' },
      { field: 'Load #', reader: '', ai: '', used: 'L-5551', status: 'agree' },
      { field: 'Other numbers', reader: '', ai: '', used: '–', status: 'missing' },
      { field: 'Weight', reader: '', ai: '', used: '42,000 lb', status: 'filled' },
      { field: 'Pieces', reader: '', ai: '', used: '22', status: 'filled' },
      { field: 'Commodity', reader: '', ai: '', used: 'paper', status: 'filled' },
    ],
    pictures: [{ isBol: true, shipper: { city: 'Dallas', state: 'TX' }, consignee: { city: 'Miami', state: 'FL' }, shipDate: '2026-12-01', deliveryDate: '2026-12-04', references: ['L-5551'], weight: 41800, pieces: 22, commodity: 'Paper', shipperSigned: true, receiverSigned: true }],
    findings: [],
    ...over,
  });
  it('passes what agrees, with the values on both sides', () => {
    const s = bolSection(report())!;
    expect(s.rows.every((r) => r.status === 'pass')).toBe(true);
    const w = s.rows.find((r) => r.label === 'Weight')!;
    expect([w.left, w.right]).toEqual(['42,000 lb', '41,800 lb']);
  });
  it('fails a finding on its own line and leaves the others as passes', () => {
    const s = bolSection(report({ status: 'differs', findings: [{ level: 'warning', topic: 'pieces', text: 'The BOL has 40 pieces; the RC says 22.' }] }))!;
    expect(s.rows[0]).toMatchObject({ label: 'Pieces', status: 'fail' });
    expect(s.rows.filter((r) => r.status === 'fail')).toHaveLength(1);
  });
  it('is one no-data line when there was no comparison', () => {
    const s = bolSection(report({ status: 'no_bol', pictures: [] }))!;
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0].status).toBe('nodata');
  });
  it('has no section when the BOL check was not made', () => {
    expect(bolSection(null)).toBeNull();
  });
});

describe('what was learned about the rate con domains', () => {
  const fact = (value: string, status: 'candidate' | 'confirmed' | 'rejected' | 'ignored', extra: Partial<BrokerFact> = {}): BrokerFact => ({
    brokerKey: 'trinity logistics',
    brokerName: 'TRINITY LOGISTICS',
    kind: 'domain',
    value,
    status,
    invoices: 3,
    batches: 2,
    example: null,
    reviewedBy: null,
    ...extra,
  });
  const f = (): InvoiceFacts => {
    const x = facts({}, { level: 'warning', message: 'm', kind: 'new_domain', found: ['trinitylogistics.com', 'shiptrinity.com', 'newone.com', 'bad.com', 'gmail.com'], expected: ['shiptrinity.com'] });
    x.broker = 'TRINITY LOGISTICS';
    return x;
  };
  const section = (k: Knowledge) => buildChecklist(f(), null, k).find((s) => s.title === 'Learned about this broker')!;

  it('says where each domain stands and offers approval only for the unsettled ones', () => {
    const s = section({ facts: [fact('trinitylogistics.com', 'candidate'), fact('bad.com', 'rejected')] });
    const by = (d: string) => s.rows.find((r) => r.label === d)!;
    expect(by('shiptrinity.com')).toMatchObject({ status: 'pass', left: 'In the system for this broker' });
    expect(by('trinitylogistics.com')).toMatchObject({ status: 'look', left: 'Candidate · 3 invoices · 2 batches' });
    expect(by('trinitylogistics.com').action?.domain).toBe('trinitylogistics.com');
    expect(by('newone.com')).toMatchObject({ status: 'look', left: 'New: not seen before for this broker' });
    expect(by('bad.com')).toMatchObject({ status: 'fail' });
    expect(by('bad.com').action).toBeUndefined();
    expect(s.rows.find((r) => r.label === 'gmail.com')).toBeUndefined();
  });
  it('shows confirmed domains as passed, noting an automatic confirmation', () => {
    const s = section({ facts: [fact('trinitylogistics.com', 'confirmed', { auto: true })] });
    expect(s.rows.find((r) => r.label === 'trinitylogistics.com')).toMatchObject({ status: 'pass', left: 'Confirmed automatically' });
  });
  it('counts how often this pairing was marked fine', () => {
    const pairs = buildPairs([
      { brokerKey: 'trinity logistics', signature: 'bad.com,gmail.com,newone.com,shiptrinity.com,trinitylogistics.com', verdict: 'ok' },
    ]);
    const s = section({ facts: [], pairs });
    expect(s.rows.find((r) => r.label === 'Marked fine before')).toMatchObject({ left: '1× fine · 0× wrong', status: 'look' });
    const settled = buildPairs([1, 2].map(() => ({ brokerKey: 'trinity logistics', signature: 'bad.com,gmail.com,newone.com,shiptrinity.com,trinitylogistics.com', verdict: 'ok' as const })));
    expect(section({ facts: [], pairs: settled }).rows.find((r) => r.label === 'Marked fine before')?.status).toBe('pass');
  });
  it('has no section without knowledge', () => {
    expect(buildChecklist(f()).some((s) => s.title === 'Learned about this broker')).toBe(false);
  });
});
