import { describe, expect, it } from 'vitest';
import { byBroker, creditDue } from '@/lib/batchBrokers';
import { fromRow, namePattern, type FactorsoftRow } from '@/lib/brokerFactorsoft';

const row = (patch: Partial<FactorsoftRow>): FactorsoftRow => ({
  debtor_key: 1, broker_name: 'Acme Freight LLC', mc: null, dot: null, address: null, city: null, state: null, phones: null, emails: null,
  credit_limit: null, warning: null, notes: null, fetched_at: null, credit: null, credit_fetched_at: null, ...patch,
});
const now = Date.parse('2026-12-17T12:00:00Z');

describe('batch brokers', () => {
  it('never lets a second record of a name hide a No buy', () => {
    const stopped = fromRow(row({ debtor_key: 1, credit: { noBuy: 'NO BUY' } }))!;
    const clean = fromRow(row({ debtor_key: 2, credit: { noBuy: '' } }))!;
    expect(byBroker([stopped, clean])[stopped.key].credit?.noBuy).toBe('NO BUY');
    expect(byBroker([clean, stopped])[stopped.key].credit?.noBuy).toBe('NO BUY');
  });

  it('asks again for a missing or day old credit record only', () => {
    const fresh = fromRow(row({ credit: {}, credit_fetched_at: '2026-12-17T01:00:00Z' }))!;
    expect(creditDue(['Acme Freight LLC'], { [fresh.key]: fresh }, now)).toEqual([]);
    const old = { ...fresh, creditFetchedAt: '2026-12-15T01:00:00Z' };
    expect(creditDue(['Acme Freight LLC'], { [fresh.key]: old }, now)).toEqual(['Acme Freight LLC']);
    expect(creditDue(['Acme Freight LLC', 'Acme Freight LLC'], {}, now)).toEqual(['Acme Freight LLC']);
  });
});

describe('broker name search', () => {
  it('is not defeated by case or punctuation', () => {
    expect(namePattern('FREIGHT TECH CARTAGE, INC.')).toBe('FREIGHT%TECH%CARTAGE%INC%');
  });
});
