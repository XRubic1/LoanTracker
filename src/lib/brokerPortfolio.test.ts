import { describe, expect, it } from 'vitest';
import { ccContacts, isOver, limitWarnings, mainContact, normalizeContacts, parseLimit, usage, validateEdit, type BrokerContact } from '@/lib/brokerPortfolio';

const c = (id: number, patch: Partial<BrokerContact> = {}): BrokerContact => ({ id, name: `N${id}`, email: '', phone: '', title: '', isMain: false, isCc: false, ...patch });

describe('broker contacts', () => {
  it('keeps one main contact and takes it off CC', () => {
    const list = normalizeContacts([c(1, { isMain: true }), c(2, { isMain: true, isCc: true }), c(3, { isCc: true })]);
    expect(list.filter((x) => x.isMain).map((x) => x.id)).toEqual([1]);
    expect(list.find((x) => x.id === 2)).toMatchObject({ isMain: false, isCc: true });
    expect(list.map((x) => x.id)).toEqual([1, 2, 3]);
  });
  it('never makes a main contact CC and lists CC contacts', () => {
    const list = [c(1, { isMain: true, isCc: true }), c(2, { isCc: true }), c(3)];
    expect(mainContact(list)?.isCc).toBe(false);
    expect(ccContacts(list).map((x) => x.id)).toEqual([2]);
    expect(mainContact([c(3)])).toBeNull();
  });
});

describe('limits', () => {
  it('reads what a person types', () => {
    expect(parseLimit('$12,500.50')).toBe(12500.5);
    expect(parseLimit('  ')).toBeNull();
    expect(parseLimit('-5')).toBeUndefined();
    expect(parseLimit('12k')).toBeUndefined();
  });
  it('warns only above a limit that is set', () => {
    expect(isOver(1000.01, 1000)).toBe(true);
    expect(isOver(1000, 1000)).toBe(false);
    expect(isOver(5000, null)).toBe(false);
    expect(isOver(5000, 0)).toBe(false);
  });
  it('names the broker and client that went over, worst first', () => {
    const w = limitWarnings({
      brokerKey: 'ACME', brokerName: 'Acme Freight', ownLimit: null, ownBalance: null,
      clientLimits: [{ accountId: 1, client: 'Fast Trucking', limit: 1000 }, { accountId: 2, client: 'Slow Haul', limit: 1000 }, { accountId: 3, client: 'Quiet', limit: 10 }],
      balances: [{ accountId: 1, client: 'Fast Trucking', balance: 1500 }, { accountId: 2, client: 'Slow Haul', balance: 3000 }],
    });
    expect(w.map((x) => x.text)).toEqual([
      'Acme Freight went over the limit with Slow Haul: $3,000 open, limit $1,000',
      'Acme Freight went over the limit with Fast Trucking: $1,500 open, limit $1,000',
    ]);
  });
  it('warns on the own limit, and not while the balance is unknown', () => {
    const base = { brokerKey: 'ACME', brokerName: 'Acme', ownLimit: 2000, clientLimits: [], balances: [] };
    expect(limitWarnings({ ...base, ownBalance: null })).toEqual([]);
    expect(limitWarnings({ ...base, ownBalance: 2000 })).toEqual([]);
    expect(limitWarnings({ ...base, ownBalance: 2500 })[0]).toMatchObject({ kind: 'own', text: 'Acme went over your credit limit: $2,500 open, limit $2,000' });
  });
});

describe('validateEdit', () => {
  const ok = { ownText: '', clientTexts: [], contacts: [{ name: 'Ann', email: 'ann@acme.com' }] };
  it('accepts a good edit', () => expect(validateEdit(ok)).toBeNull());
  it('names what is wrong', () => {
    expect(validateEdit({ ...ok, ownText: 'lots' })).toMatch(/credit limit/);
    expect(validateEdit({ ...ok, clientTexts: [{ client: 'Fast', text: '' }] })).toMatch(/Fast/);
    expect(validateEdit({ ...ok, contacts: [{ name: '', email: ' ' }] })).toMatch(/Contact 1/);
    expect(validateEdit({ ...ok, contacts: [{ name: 'Bo', email: 'bo@' }] })).toMatch(/not an email/);
  });
});

describe('usage', () => {
  it('measures how much of a limit is used', () => {
    expect(usage(250, 1000)).toEqual({ pct: 25, bar: 25, over: false });
    expect(usage(1500, 1000)).toEqual({ pct: 150, bar: 100, over: true });
    expect(usage(0, 1000)?.bar).toBe(0);
    expect(usage(500, null)).toBeNull();
    expect(usage(500, 0)).toBeNull();
  });
});
