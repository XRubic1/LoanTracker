import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildAdminDashboard,
  clientKey,
  reserveRemaining,
  riskLevel,
  scoreClient,
  weekBuckets,
  type DashboardInput,
} from './adminDashboard';
import type { AaaDue, AaaPayment, Client, ClientInsurance, Loan, Reserve } from '@/types';

const TODAY = '2026-12-06';
const tag = { companyId: 1, companyName: 'Team A' };

const loan = (over: Partial<Loan> = {}): Loan => ({
  id: 1,
  client: 'Acme Trucking',
  ref: '',
  total: 1000,
  installment: 100,
  paidCount: 0,
  totalInstallments: 10,
  startDate: '2026-12-07',
  freqDays: 7,
  paymentDates: [],
  paymentNotes: [],
  paymentAmounts: [],
  partialPaidAmount: 0,
  installmentPayments: [],
  note: '',
  providerType: 'TruFunding',
  providerName: '',
  factoringFee: 0,
  hidden: false,
  ...over,
});

const reserve = (over: Partial<Reserve> = {}): Reserve => ({
  id: 1,
  client: 'Acme Trucking',
  amount: 1000,
  installments: 10,
  date: '2026-12-07',
  freqDays: 7,
  note: '',
  paidCount: 0,
  deductionDates: [],
  deductionNotes: [],
  ...over,
});

const client = (over: Partial<Client> = {}): Client => ({
  id: 1,
  name: 'Acme Trucking',
  expenses: 'Wire',
  email: null,
  warning_note: null,
  is_new_client: false,
  started_date: null,
  new_client_reviewed: true,
  verification_days: 0,
  verification_always: false,
  ...over,
});

const insurance = (status: string, over: Partial<ClientInsurance> = {}): ClientInsurance => ({
  id: 1,
  client: 'Acme Trucking',
  mc: '1',
  dot: '1',
  status,
  expiration_date: null,
  last_cancellation_date: null,
  ...over,
});

const due = (over: Partial<AaaDue> = {}): AaaDue => ({
  id: 1,
  client: 'Acme Trucking',
  payee: 'AAA Mega Fuel',
  amount: 500,
  weekStart: '2026-11-16',
  deductions: [],
  closedAt: null,
  createdAt: '2026-11-16',
  ...over,
});

const payment = (over: Partial<AaaPayment> = {}): AaaPayment => ({
  id: 1,
  client: 'Acme Trucking',
  payee: 'AAA Mega Fuel',
  amount: 200,
  paymentDate: '2026-12-02',
  createdAt: '2026-12-02',
  ...over,
});

const empty = (): DashboardInput => ({ loans: [], reserves: [], clients: [], insurance: [], dues: [], payments: [] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-06T12:00:00'));
});
afterEach(() => vi.useRealTimers());

describe('risk scoring', () => {
  const calm = {
    loanOverdueWeeks: 0,
    loansOverdue: 0,
    reserveOverdue: 0,
    insuranceOut: false,
    insuranceCancelDays: null,
    fuelPastDue: 0,
    fuelNotReceived: 0,
    hasWarningNote: false,
    isNew: false,
  };

  it('scores a calm client at zero', () => {
    expect(scoreClient(calm)).toEqual({ score: 0, signals: [] });
  });

  it('adds points per signal and caps at 100', () => {
    const r = scoreClient({ ...calm, loansOverdue: 1, loanOverdueWeeks: 1, insuranceOut: true });
    expect(r.score).toBe(55);
    expect(r.signals.map((s) => s.kind)).toEqual(['loan', 'insurance']);
    const worst = scoreClient({
      loanOverdueWeeks: 9,
      loansOverdue: 2,
      reserveOverdue: 1,
      insuranceOut: true,
      insuranceCancelDays: null,
      fuelPastDue: 1,
      fuelNotReceived: 1,
      hasWarningNote: true,
      isNew: true,
    });
    expect(worst.score).toBe(100);
  });

  it('weighs a loan more the longer it is late', () => {
    const one = scoreClient({ ...calm, loansOverdue: 1, loanOverdueWeeks: 1 }).score;
    const three = scoreClient({ ...calm, loansOverdue: 1, loanOverdueWeeks: 3 }).score;
    expect(three).toBeGreaterThan(one);
  });

  it('treats a soon-cancelling policy as worse than a far one', () => {
    const soon = scoreClient({ ...calm, insuranceCancelDays: 3 }).score;
    const far = scoreClient({ ...calm, insuranceCancelDays: 20 }).score;
    expect(soon).toBeGreaterThan(far);
  });

  it('maps scores to levels', () => {
    expect(riskLevel(0)).toBe('low');
    expect(riskLevel(20)).toBe('medium');
    expect(riskLevel(50)).toBe('high');
  });
});

describe('helpers', () => {
  it('joins names ignoring case and spacing, per team', () => {
    expect(clientKey(1, ' Acme   Trucking ')).toBe(clientKey(1, 'acme trucking'));
    expect(clientKey(1, 'acme')).not.toBe(clientKey(2, 'acme'));
  });

  it('works out the reserve still to deduct', () => {
    expect(reserveRemaining(reserve({ paidCount: 4 }))).toBe(600);
    expect(reserveRemaining(reserve({ paidCount: 10 }))).toBe(0);
  });

  it('builds Monday weeks ending this week', () => {
    const weeks = weekBuckets(TODAY, 3);
    expect(weeks).toHaveLength(3);
    expect(weeks[2]).toBe('2026-11-30'); // Sunday 6 Dec belongs to the week of Mon 30 Nov
    expect(weeks[0]).toBe('2026-11-16');
  });
});

describe('dashboard', () => {
  it('flags an overdue loan client and counts the money', () => {
    const late = loan({ startDate: '2026-10-05', paidCount: 2 });
    const input = { ...empty(), loans: [{ loan: late, ...tag }, { loan: loan({ id: 2, client: 'Calm Co' }), ...tag }] };
    const d = buildAdminDashboard(input, TODAY);
    expect(d.loans.open).toBe(2);
    expect(d.loans.overdue.count).toBe(1);
    expect(d.payments.onTimeLoanRate).toBe(0.5);
    expect(d.clients[0].name).toBe('Acme Trucking');
    expect(d.clients[0].signals[0].kind).toBe('loan');
    expect(d.clients[0].score).toBeGreaterThanOrEqual(25);
    expect(d.loans.outstanding).toBe(d.clients.reduce((s, c) => s + c.loanOutstanding, 0));
  });

  it('ignores closed loans and reserves for exposure', () => {
    const input = {
      ...empty(),
      loans: [{ loan: loan({ paidCount: 10 }), ...tag }],
      reserves: [{ reserve: reserve({ paidCount: 10 }), ...tag }],
    };
    const d = buildAdminDashboard(input, TODAY);
    expect(d.loans.open).toBe(0);
    expect(d.loans.closed).toBe(1);
    expect(d.reserves.open).toBe(0);
    expect(d.reserves.remaining).toBe(0);
  });

  it('joins loans, reserve, fuel and insurance into one client', () => {
    const input: DashboardInput = {
      loans: [{ loan: loan(), ...tag }],
      reserves: [{ reserve: reserve({ paidCount: 5 }), ...tag }],
      clients: [{ client: client({ warning_note: 'slow payer' }), ...tag }],
      insurance: [{ insurance: insurance('OUT'), ...tag }],
      dues: [{ due: due({ deductions: [{ amount: 100, date: '2026-11-17' }] }), ...tag }],
      payments: [],
    };
    const d = buildAdminDashboard(input, TODAY);
    expect(d.clients).toHaveLength(1);
    const c = d.clients[0];
    expect(c.reserveRemaining).toBe(500);
    expect(c.fuelOwed).toBe(400);
    expect(c.signals.map((s) => s.kind).sort()).toEqual(['fuel', 'insurance', 'note']);
    expect(c.level).toBe('high');
    expect(d.insurance.out).toBe(1);
    expect(d.fuel.pastDue.count).toBe(1);
    expect(d.totals.atRisk).toBe(1);
  });

  it('keeps teams apart and ranks the worst client first', () => {
    const input: DashboardInput = {
      ...empty(),
      insurance: [
        { insurance: insurance('OUT', { client: 'Same Name' }), companyId: 1, companyName: 'A' },
        { insurance: insurance('OK', { client: 'Same Name' }), companyId: 2, companyName: 'B' },
      ],
    };
    const d = buildAdminDashboard(input, TODAY);
    expect(d.clients).toHaveLength(2);
    expect(d.clients[0].companyId).toBe(1);
    expect(d.companies[0].name).toBe('A');
    expect(d.clients[0].level).toBe('medium');
    expect(d.totals.mediumRisk).toBe(1);
  });

  it('sums money in per week and for the last 30 days', () => {
    const input: DashboardInput = {
      ...empty(),
      loans: [
        {
          loan: loan({
            installmentPayments: [[{ amount: 100, date: '2026-12-01', note: '' }], [{ amount: 50, date: '2026-10-01', note: '' }]],
          }),
          ...tag,
        },
      ],
      reserves: [{ reserve: reserve({ deductionDates: ['2026-12-02'] }), ...tag }],
      payments: [{ payment: payment({ amount: 200, paymentDate: '2026-12-03' }), ...tag }],
    };
    const d = buildAdminDashboard(input, TODAY);
    const thisWeek = d.payments.weeks[d.payments.weeks.length - 1];
    expect(thisWeek.week).toBe('2026-11-30');
    expect(thisWeek.loans).toBe(100);
    expect(thisWeek.reserves).toBe(100);
    expect(thisWeek.fuel).toBe(200);
    expect(thisWeek.total).toBe(400);
    expect(d.payments.last30).toBe(400);
    expect(d.fuel.collected30).toBe(200);
  });

  it('counts undismissed not-received fuel payments as a risk', () => {
    const input: DashboardInput = {
      ...empty(),
      payments: [
        { payment: payment({ notReceivedAt: '2026-12-04T10:00:00Z' }), ...tag },
        { payment: payment({ id: 2, notReceivedAt: '2026-12-04T10:00:00Z', notReceivedAckAt: '2026-12-05T10:00:00Z' }), ...tag },
      ],
    };
    const d = buildAdminDashboard(input, TODAY);
    expect(d.fuel.notReceived.count).toBe(1);
    expect(d.clients[0].signals.map((s) => s.label)).toContain('Fuel payment not received');
  });

  it('splits registry clients by how they pay', () => {
    const input: DashboardInput = {
      ...empty(),
      clients: [
        { client: client({ id: 1, name: 'A', expenses: 'Wire' }), ...tag },
        { client: client({ id: 2, name: 'B', expenses: 'ACH' }), ...tag },
        { client: client({ id: 3, name: 'C', expenses: null }), ...tag },
      ],
    };
    expect(buildAdminDashboard(input, TODAY).payments.byMethod).toEqual({ wire: 1, ach: 1, none: 1 });
  });
});
