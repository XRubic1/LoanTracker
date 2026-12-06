import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildAdminDashboard,
  fuelDetailRows,
  loanDetailRows,
  reserveDetailRows,
  salesDetailRows,
  clientKey,
  reserveRemaining,
  riskLevel,
  scoreClient,
  toWorkday,
  weekdayBuckets,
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

const empty = (): DashboardInput => ({ loans: [], reserves: [], clients: [], insurance: [], dues: [], payments: [], ar: [] });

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

  it('lists only working days, oldest first', () => {
    const days = weekdayBuckets(TODAY, 6); // today is Sunday 6 Dec
    expect(days).toEqual(['2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  });

  it('moves weekend dates to Monday', () => {
    expect(toWorkday('2026-12-05')).toBe('2026-12-07');
    expect(toWorkday('2026-12-06')).toBe('2026-12-07');
    expect(toWorkday('2026-12-03')).toBe('2026-12-03');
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

  it('sums money in per working day and for the last 30 days', () => {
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
    expect(d.payments.days.every((x) => ![0, 6].includes(new Date(x.day + 'T12:00:00').getDay()))).toBe(true);
    const at = (day: string) => d.payments.days.find((x) => x.day === day)!;
    expect(at('2026-12-01').loans).toBe(100);
    expect(at('2026-12-02').reserves).toBe(100);
    expect(at('2026-12-03').fuel).toBe(200);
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

describe('A/R and sales', () => {
  const arRow = (over = {}) => ({
    accountId: 1,
    clientId: 1,
    label: 'ACME TRUCKING LLC',
    ...tag,
    day: '2026-12-05',
    arBalance: 98000,
    arBefore: 60000,
    creditLimit: 100000,
    cashReserves: 1000,
    escrowReserves: 2000,
    aging: null,
    months: [
      { month: '2026-12-01', sales: 20000, invoiceCount: 10 },
      { month: '2026-11-01', sales: 30000, invoiceCount: 20 },
      { month: '2026-10-01', sales: 90000, invoiceCount: 40 },
    ],
    ...over,
  });

  it('attaches A/R and sales to the registry client and flags the risks', () => {
    const d = buildAdminDashboard({ ...empty(), clients: [{ client: client(), ...tag }], ar: [arRow()] }, TODAY);
    expect(d.clients).toHaveLength(1);
    const a = d.clients[0].ar!;
    expect(a.balance).toBe(98000);
    expect(a.usedPercent).toBe(98);
    expect(a.salesThisMonth).toBe(20000);
    expect(a.salesLastMonth).toBe(30000);
    expect(Math.round(a.salesChangePercent!)).toBe(-67);
    expect(d.clients[0].signals.map((s) => s.label)).toEqual(['Near credit limit', 'Sales down 67%', 'A/R up 63%']);
    expect(d.ar).toMatchObject({ clients: 1, balance: 98000, change30: 38000, nearLimit: 1, salesDrops: 1, salesThisMonth: 20000 });
  });

  it('flags a client over its credit limit', () => {
    const d = buildAdminDashboard({ ...empty(), ar: [arRow({ clientId: null, arBalance: 120000 })] }, TODAY);
    expect(d.ar.overLimit).toBe(1);
    expect(d.clients[0].name).toBe('ACME TRUCKING LLC');
  });

  it('tells who has a web login, with and without data', () => {
    const d = buildAdminDashboard(
      {
        ...empty(),
        clients: [1, 2, 3].map((id) => ({ client: client({ id, name: 'C' + id }), ...tag })),
        ar: [arRow({ accountId: 1, clientId: 1, label: 'C1' }), arRow({ accountId: 2, clientId: 2, label: 'C2', day: null, arBalance: 0 })],
      },
      TODAY
    );
    const by = (n: string) => d.clients.find((c) => c.name === n)!.portal;
    expect([by('C1'), by('C2'), by('C3')]).toEqual(['data', 'login', 'none']);
    expect(d.totals).toMatchObject({ webLogin: 2, webData: 1 });
  });

  it('lists clients with a negative reserve, worst first, and flags them', () => {
    const d = buildAdminDashboard(
      {
        ...empty(),
        clients: [{ client: client(), ...tag }, { client: client({ id: 2, name: 'Other' }), ...tag }],
        ar: [arRow({ cashReserves: -500, escrowReserves: 200 }), arRow({ accountId: 2, clientId: 2, label: 'Other', cashReserves: -100, escrowReserves: -900 })],
      },
      TODAY
    );
    expect(d.ar.negativeReserves.map((n) => [n.name, n.amount])).toEqual([['Other', -1000], ['Acme Trucking', -500]]);
    expect(d.clients.find((c) => c.name === 'Other')!.signals.map((s) => s.label)).toContain('Negative reserve');
  });

  it('adds up sales of all clients by month, oldest first', () => {
    const d = buildAdminDashboard({ ...empty(), ar: [arRow(), arRow({ accountId: 2, clientId: 2, label: 'B' })] }, TODAY);
    expect(d.ar.salesByMonth).toEqual([
      { month: '2026-10', sales: 180000, invoices: 80 },
      { month: '2026-11', sales: 60000, invoices: 40 },
      { month: '2026-12', sales: 40000, invoices: 20 },
    ]);
  });

  it('adds up A/R aging and flags clients with a lot of old invoices', () => {
    const aged = { day: '2026-12-05', current: 60000, over45: 40000, over60: 30000 };
    const d = buildAdminDashboard(
      { ...empty(), clients: [{ client: client(), ...tag }], ar: [arRow({ aging: aged }), arRow({ accountId: 2, clientId: null, label: 'B', aging: null })] },
      TODAY
    );
    expect(d.ar.aging).toMatchObject({ clients: 1, current: 60000, over45: 40000, over60: 30000 });
    expect(d.ar.aging!.worst[0]).toMatchObject({ name: 'Acme Trucking', over60: 30000 });
    expect(Math.round(d.ar.aging!.worst[0].share)).toBe(30);
    expect(d.clients.find((c) => c.name === 'Acme Trucking')!.signals.map((s) => s.label)).toContain('Old invoices');
  });

  it('has no aging until the daily check has saved some', () => {
    expect(buildAdminDashboard({ ...empty(), ar: [arRow()] }, TODAY).ar.aging).toBeNull();
  });
});

describe('detail lists', () => {
  const input = (): DashboardInput => ({
    ...empty(),
    loans: [
      { loan: loan({ id: 1, client: 'Late Co', startDate: '2026-10-05', paidCount: 2 }), ...tag },
      { loan: loan({ id: 2, client: 'Fine Co' }), ...tag },
      { loan: loan({ id: 3, client: 'Done Co', paidCount: 10 }), ...tag },
    ],
    reserves: [
      { reserve: reserve({ id: 1, client: 'Fine Co', paidCount: 4 }), ...tag },
      { reserve: reserve({ id: 2, client: 'Done Co', paidCount: 10 }), ...tag },
    ],
    dues: [
      { due: due({ id: 1, client: 'Fine Co', weekStart: '2026-12-07' }), ...tag },
      { due: due({ id: 2, client: 'Late Co', weekStart: '2026-11-16' }), ...tag },
    ],
  });

  it('lists open loans with the late ones first', () => {
    const rows = loanDetailRows(buildAdminDashboard(input(), TODAY).clients);
    expect(rows.map((r) => r.client)).toEqual(['Late Co', 'Fine Co']);
    expect(rows[0].lateWeeks).toBeGreaterThan(0);
    expect(rows[0].remaining).toBe(800);
  });

  it('lists running reserves only', () => {
    const rows = reserveDetailRows(buildAdminDashboard(input(), TODAY).clients);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client: 'Fine Co', remaining: 600, paid: 4, total: 10 });
  });

  it('lists open fuel with past due first', () => {
    const rows = fuelDetailRows(buildAdminDashboard(input(), TODAY).clients);
    expect(rows.map((r) => [r.client, r.status])).toEqual([['Late Co', 'past_due'], ['Fine Co', 'upcoming']]);
  });

  it('lists sales per client, biggest first', () => {
    const d = buildAdminDashboard(
      {
        ...empty(),
        ar: [
          { accountId: 1, clientId: null, label: 'Small', ...tag, day: '2026-12-05', arBalance: 1, arBefore: null, creditLimit: 0, cashReserves: 0, escrowReserves: 0, aging: null, months: [{ month: '2026-12-01', sales: 100, invoiceCount: 1 }] },
          { accountId: 2, clientId: null, label: 'Big', ...tag, day: '2026-12-05', arBalance: 1, arBefore: null, creditLimit: 0, cashReserves: 0, escrowReserves: 0, aging: null, months: [{ month: '2026-12-01', sales: 900, invoiceCount: 1 }] },
        ],
      },
      TODAY
    );
    expect(salesDetailRows(d.clients).map((r) => r.client)).toEqual(['Big', 'Small']);
  });
});
