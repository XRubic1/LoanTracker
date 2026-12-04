import { describe, expect, it } from 'vitest';
import { matchAccount, profileFacts, reserveLeft } from './clientProfile';
import type { AaaDue, ClientInsurance, Loan, Reserve } from '@/types';

const loan = (over: Partial<Loan>): Loan =>
  ({
    id: 1, client: 'Pure Logistics', ref: 'L1', total: 1000, installment: 250, paidCount: 1, totalInstallments: 4,
    startDate: '2026-11-01', freqDays: 7, paymentDates: [], paymentNotes: [], paymentAmounts: [], partialPaidAmount: 0,
    installmentPayments: [], note: '', providerType: 'TruFunding', providerName: '', factoringFee: 0, hidden: false, ...over,
  }) as Loan;
const reserve = (over: Partial<Reserve>): Reserve =>
  ({ id: 1, client: 'Pure Logistics LLC', amount: 1000, installments: 4, date: '2026-11-01', freqDays: 7, note: '', paidCount: 1, deductionDates: [], deductionNotes: [], ...over }) as Reserve;
const due = (over: Partial<AaaDue>): AaaDue =>
  ({ id: 1, client: 'pure logistics', payee: 'AAA Mega Fuel', amount: 500, weekStart: '2026-11-30', deductions: [{ amount: 100, date: '2026-12-01' }], closedAt: null, createdAt: '', ...over }) as AaaDue;

describe('client profile facts', () => {
  const facts = profileFacts('Pure Logistics LLC', {
    loans: [loan({}), loan({ id: 2, paidCount: 4 }), loan({ id: 3, hidden: true }), loan({ id: 4, client: 'Other' })],
    reserves: [reserve({}), reserve({ id: 2, paidCount: 4 })],
    aaaDues: [due({}), due({ id: 2, closedAt: '2026-12-02' }), due({ id: 3, client: 'Other' })],
    clientInsurance: [{ id: 1, client: 'PURE LOGISTICS', mc: '1', dot: '2', status: 'OK', expiration_date: null, last_cancellation_date: null } as ClientInsurance],
  });
  it('matches a client by name ignoring LLC and case', () => {
    expect(facts.loans.map((l) => l.id)).toEqual([1]);
    expect(facts.closedLoans).toBe(1);
    expect(facts.insurance).toHaveLength(1);
  });
  it('adds up what is owed on loans, reserves and fuel', () => {
    expect(facts.loanOwed).toBe(750);
    expect(facts.reserves).toHaveLength(1);
    expect(facts.reserveLeft).toBe(750);
    expect(facts.dues).toHaveLength(1);
    expect(facts.fuelOwed).toBe(400);
  });
  it('works out what is left of a reserve', () => {
    expect(reserveLeft({ amount: 1000, installments: 4, paidCount: 3 })).toBe(250);
    expect(reserveLeft({ amount: 1000, installments: 0, paidCount: 0 })).toBe(0);
  });
});

describe('matching the portal account', () => {
  const accounts = [
    { id: 10, label: 'Alpha Freight', client_id: null },
    { id: 11, label: 'Totally Different Label', client_id: 5 },
  ];
  it('prefers the linked client id, then the name', () => {
    expect(matchAccount(accounts, { id: 5, name: 'Beta' }, 'Beta')?.id).toBe(11);
    expect(matchAccount(accounts, { id: 6, name: 'Alpha Freight LLC' }, 'Alpha Freight LLC')?.id).toBe(10);
    expect(matchAccount(accounts, null, 'Nobody')).toBeNull();
  });
});
