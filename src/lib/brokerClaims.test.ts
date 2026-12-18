import { describe, expect, it } from 'vitest';
import { anyOnHold, claimLine, claimTotal, openClaimsFor, validateClaims, type BrokerClaim } from '@/lib/brokerClaims';

const claim = (patch: Partial<BrokerClaim>): BrokerClaim => ({ id: 1, brokerKey: 'ACME', brokerName: 'Acme Freight', clientId: 7, clientName: 'Fast Trucking', amount: 1000, accountOnHold: false, resolved: false, note: '', claimDate: '2026-12-18', ...patch });

describe('broker claims', () => {
  it('lists the open claims of one client, biggest first', () => {
    const list = [claim({ id: 1, amount: 500 }), claim({ id: 2, amount: 4200 }), claim({ id: 3, amount: null }), claim({ id: 4, resolved: true }), claim({ id: 5, clientId: 9 })];
    expect(openClaimsFor(list, 7).map((c) => c.id)).toEqual([2, 1, 3]);
  });
  it('adds up and flags a hold', () => {
    expect(claimTotal([claim({ amount: 500 }), claim({ amount: null }), claim({ amount: 250 })])).toBe(750);
    expect(anyOnHold([claim({}), claim({ accountOnHold: true })])).toBe(true);
    expect(anyOnHold([claim({})])).toBe(false);
  });
  it('words the claim', () => {
    expect(claimLine(claim({ amount: 4200, accountOnHold: true }))).toBe('Acme Freight claims $4,200, whole account on hold');
    expect(claimLine(claim({ amount: null, accountOnHold: true }))).toBe('Acme Freight has a claim, whole account on hold');
  });
  it('checks an edit', () => {
    expect(validateClaims([{ clientId: 7, clientName: 'Fast', amountText: '1,200' }])).toBeNull();
    expect(validateClaims([{ clientId: 7, clientName: 'Fast', amountText: '' }])).toBeNull();
    expect(validateClaims([{ clientId: 0, clientName: '', amountText: '' }])).toMatch(/pick a client/);
    expect(validateClaims([{ clientId: 7, clientName: 'Fast', amountText: 'lots' }])).toMatch(/plain amount/);
    expect(validateClaims([{ clientId: 7, clientName: 'Fast', amountText: '1' }, { clientId: 7, clientName: 'Fast', amountText: '2' }])).toMatch(/two claims/);
  });
});
