import { describe, expect, it } from 'vitest';
import { fromRow, type FactorsoftRow } from '@/lib/brokerFactorsoft';
import { buildBrokerHub, filledSections, searchHub } from '@/lib/brokerHub';
import { brokerKey } from '@/lib/brokerSplit';

const row = (over: Partial<FactorsoftRow> = {}): FactorsoftRow => ({
  debtor_key: '241',
  broker_name: 'C.H. ROBINSON',
  mc: '131029',
  dot: '2211804',
  address: 'PO BOX 5550',
  city: 'CORAVILLE',
  state: 'IA',
  phones: ['8003269977'],
  emails: ['loaddocs@chrobinson.com', 'archivetru.cadence@gmail.com'],
  credit_limit: '8500000',
  warning: '',
  notes: 'Call 800-326-9977',
  fetched_at: '2026-12-15T12:00:00Z',
  credit: { rating: 'B', score: 91, paydex: 37, daysToPay: [37, 43, 43], invoices: [71607, 8741, 5914], noBuy: '', note: '', rateDate: '12/15/2026', expires: '' },
  credit_fetched_at: '2026-12-15T12:00:00Z',
  ...over,
});

describe('fromRow', () => {
  it('reads a stored row and keys it by the broker\'s name', () => {
    const b = fromRow(row())!;
    expect(b.key).toBe(brokerKey('C.H. Robinson'));
    expect(b.debtorKey).toBe(241);
    expect(b.creditLimit).toBe(8_500_000);
    expect(b.credit?.daysToPay).toEqual([37, 43, 43]);
  });

  it('leaves out a row with no name, and copes with a row that has no credit yet', () => {
    expect(fromRow(row({ broker_name: '  ' }))).toBeNull();
    const b = fromRow(row({ credit: null, credit_fetched_at: null, emails: null, phones: null }))!;
    expect(b.credit).toBeNull();
    expect(b.emails).toEqual([]);
  });
});

describe('the hub with FactorSoft records', () => {
  const key = brokerKey('C.H. Robinson');
  const records = buildBrokerHub({ directory: [{ key, name: 'C.H. Robinson' }], factorsoft: [fromRow(row())!] });

  it('joins the FactorSoft record to the broker already known by name', () => {
    expect(records).toHaveLength(1);
    expect(records[0].factorsoft?.mc).toBe('131029');
    expect(filledSections(records[0])).toBe(2); // FactorSoft + its credit
  });

  it('finds a broker by an email FactorSoft holds, and by MC number', () => {
    expect(searchHub(records, 'archivetru.cadence').map((r) => r.name)).toEqual(['C.H. Robinson']);
    expect(searchHub(records, 'MC 131029')).toHaveLength(1);
    expect(searchHub(records, '131029')).toHaveLength(1);
    expect(searchHub(records, '999999')).toHaveLength(0);
  });

  it('keeps the record read last when two FactorSoft brokers share a name', () => {
    const older = fromRow(row({ debtor_key: 1, fetched_at: '2026-12-01T00:00:00Z', mc: '111' }))!;
    const newer = fromRow(row({ debtor_key: 2, fetched_at: '2026-12-10T00:00:00Z', mc: '222' }))!;
    expect(buildBrokerHub({ factorsoft: [newer, older] })[0].factorsoft?.mc).toBe('222');
    expect(buildBrokerHub({ factorsoft: [older, newer] })[0].factorsoft?.mc).toBe('222');
  });

  it('shows a broker only FactorSoft knows', () => {
    expect(buildBrokerHub({ factorsoft: [fromRow(row())!] })).toHaveLength(1);
  });
});
