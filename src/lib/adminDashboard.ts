/**
 * Super Admin dashboard: turns every team's loans, reserves, fuel and insurance into one picture.
 * Pure (no network); the page loads the rows once and these functions do the counting and the risk scoring.
 */
import type { AaaDue, Client, ClientInsurance, Loan, Reserve } from '@/types';
import type {
  AdminAaaDueRow,
  AdminAaaPaymentRow,
  AdminArRow,
  AdminClientRow,
  AdminInsuranceRow,
  AdminLoanRow,
  AdminReserveRow,
} from '@/lib/supabase-db';
import { aaaDueRemaining, aaaDueStatus } from '@/lib/aaaDues';
import { FAST_GROWTH_PERCENT, NEAR_LIMIT_PERCENT, REVIEW_MIN_BALANCE, SALES_DROP_PERCENT } from '@/lib/clientAnalysis';
import {
  getDaysUntilCancellation,
  isClientInsuranceCancellationWithDate,
  isClientInsuranceInactiveOrOut,
} from '@/lib/clientInsuranceUtils';
import { getLoanOverdueCount, getLoanRemaining, isReserveOverdue } from '@/lib/utils';

export type RiskLevel = 'high' | 'medium' | 'low';

/** A client with this share of its open A/R older than 60 days is flagged. */
export const AGED_SHARE_WARNING = 25;
export const HIGH_RISK_SCORE = 50;
export const MEDIUM_RISK_SCORE = 20;
/** Working days (Mon–Fri) of money-in shown in the chart. */
export const COLLECTION_DAYS = 10;

export interface DashboardInput {
  loans: AdminLoanRow[];
  reserves: AdminReserveRow[];
  clients: AdminClientRow[];
  insurance: AdminInsuranceRow[];
  dues: AdminAaaDueRow[];
  payments: AdminAaaPaymentRow[];
  /** Portal A/R and sales per client; leave out when not loaded. */
  ar?: AdminArRow[];
}

/** One reason a client is risky, with the points it adds. */
export interface RiskSignal {
  kind: 'loan' | 'reserve' | 'insurance' | 'fuel' | 'note' | 'new' | 'ar';
  label: string;
  points: number;
}

export interface ClientLoan {
  loan: Loan;
  remaining: number;
  overdueWeeks: number;
}

export interface ClientReserve {
  reserve: Reserve;
  /** Still to be deducted. */
  remaining: number;
  overdue: boolean;
}

export interface ClientDue {
  due: AaaDue;
  remaining: number;
  status: 'past_due' | 'due' | 'upcoming';
}

/** A client's A/R and sales from the portal. */
export interface ClientAr {
  asOf: string | null;
  balance: number;
  /** Change since about 30 days earlier; null without history. */
  change30: number | null;
  change30Percent: number | null;
  creditLimit: number;
  /** A/R as a share of the credit limit (0 without a limit). */
  usedPercent: number;
  cashReserves: number;
  escrowReserves: number;
  /** Open A/R by invoice age (current = up to 45 days, over45 includes over60); null when not saved yet. */
  aging: { current: number; over45: number; over60: number } | null;
  /** Newest month first. */
  months: { month: string; sales: number | null; invoiceCount: number | null }[];
  salesThisMonth: number | null;
  salesLastMonth: number | null;
  /** Last month against the month before it, in percent; null when either is missing. */
  salesChangePercent: number | null;
}

export interface ClientRisk {
  key: string;
  name: string;
  companyId: number | null;
  companyName: string | null;
  score: number;
  level: RiskLevel;
  signals: RiskSignal[];
  loans: ClientLoan[];
  reserves: ClientReserve[];
  dues: ClientDue[];
  insurance: ClientInsurance | null;
  registry: Client | null;
  ar: ClientAr | null;
  /** Web (portal) login: none, set up but nothing pulled yet, or set up with data. */
  portal: 'none' | 'login' | 'data';
  /** Open loan money still to collect. */
  loanOutstanding: number;
  reserveRemaining: number;
  fuelOwed: number;
  /** Mega Fuel payments the fuel company says it did not receive (not yet dismissed). */
  fuelNotReceived: number;
}

export interface DayMoney {
  /** A weekday (YYYY-MM-DD). */
  day: string;
  loans: number;
  reserves: number;
  fuel: number;
  total: number;
}

export interface CountedAmount {
  count: number;
  amount: number;
}

export interface AdminDashboard {
  clients: ClientRisk[];
  totals: {
    /** Clients with a web login (and how many of them have data). */
    webLogin: number;
    webData: number;
    clients: number;
    atRisk: number;
    mediumRisk: number;
    newClients: number;
    companies: number;
  };
  loans: { open: number; outstanding: number; overdue: CountedAmount; worstLoanWeeks: number; closed: number };
  reserves: { open: number; remaining: number; overdue: CountedAmount };
  fuel: { owed: number; pastDue: CountedAmount; openDues: number; notReceived: CountedAmount; collected30: number };
  insurance: { out: number; cancelling: number; cancellingSoon: number; ok: number };
  /** Portal A/R and sales across the clients that have them. */
  ar: {
    clients: number;
    balance: number;
    change30: number | null;
    salesThisMonth: number;
    salesLastMonth: number;
    nearLimit: number;
    overLimit: number;
    salesDrops: number;
    /** Open A/R by invoice age across the clients that have it; null until the daily check has saved some. */
    aging: { clients: number; current: number; over45: number; over60: number; worst: { key: string; name: string; over60: number; share: number }[] } | null;
    /** Sales of all clients per month, oldest first (the portal keeps sales by month, not by day). */
    salesByMonth: { month: string; sales: number; invoices: number }[];
    /** Clients whose portal cash or escrow reserve is below zero, most negative first. */
    negativeReserves: { key: string; name: string; cash: number; escrow: number; amount: number }[];
    /** Biggest A/R balances first. */
    top: { key: string; name: string; balance: number; sales: number | null }[];
  };
  /** How clients pay: money in per week and the split by method / provider. */
  payments: {
    days: DayMoney[];
    last30: number;
    previous30: number;
    onTimeLoanRate: number | null;
    byMethod: { wire: number; ach: number; none: number };
    byProvider: { name: string; count: number; outstanding: number }[];
  };
  /** Where the risk and the exposure sit, biggest first. */
  companies: { id: number | null; name: string; clients: number; atRisk: number; exposure: number }[];
}

/** Percent of a client's open A/R that is older than 60 days. */
function agedShare(a: { current: number; over45: number; over60: number }): number {
  const total = a.current + a.over45;
  return total > 0 ? (a.over60 / total) * 100 : 0;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const num = (n: unknown) => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** Same client name from the same team (or none) joins loans, reserves, fuel and insurance together. */
export function clientKey(companyId: number | null, name: string): string {
  return `${companyId ?? 'x'}|${name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

export function riskLevel(score: number): RiskLevel {
  return score >= HIGH_RISK_SCORE ? 'high' : score >= MEDIUM_RISK_SCORE ? 'medium' : 'low';
}

const isLoanClosed = (l: Loan) => l.paidCount >= l.totalInstallments;
const isReserveClosed = (r: Reserve) => r.paidCount >= r.installments;

export function reserveRemaining(r: Reserve): number {
  if (r.installments <= 0) return 0;
  return cents(Math.max(0, (r.amount * (r.installments - r.paidCount)) / r.installments));
}

/** Risk points for one client from its facts. Pure so it can be tested on its own. */
export function scoreClient(facts: {
  loanOverdueWeeks: number;
  loansOverdue: number;
  reserveOverdue: number;
  insuranceOut: boolean;
  insuranceCancelDays: number | null;
  fuelPastDue: number;
  fuelNotReceived: number;
  hasWarningNote: boolean;
  isNew: boolean;
  /** Share of the client's open A/R older than 60 days (0-100). */
  agedOver60Percent?: number;
  /** Optional A/R facts. */
  arUsedPercent?: number;
  salesDropPercent?: number | null;
  arGrowthPercent?: number | null;
  /** Sum of the negative portal reserves (0 when none). */
  negativeReserve?: number;
}): { score: number; signals: RiskSignal[] } {
  const signals: RiskSignal[] = [];
  const add = (kind: RiskSignal['kind'], label: string, points: number) => points > 0 && signals.push({ kind, label, points });

  if (facts.loansOverdue > 0) {
    // 25 for being late, +10 for each extra week behind (capped).
    add('loan', `Loan ${facts.loanOverdueWeeks}w late`, 25 + Math.min(25, Math.max(0, facts.loanOverdueWeeks - 1) * 10));
  }
  if ((facts.negativeReserve ?? 0) < 0) add('reserve', 'Negative reserve', 25);
  if (facts.reserveOverdue > 0) add('reserve', 'Reserve deduction late', 20);
  if (facts.insuranceOut) add('insurance', 'Insurance out', 30);
  else if (facts.insuranceCancelDays != null) {
    if (facts.insuranceCancelDays < 0) add('insurance', 'Insurance cancelled', 30);
    else if (facts.insuranceCancelDays <= 7) add('insurance', `Insurance cancels in ${facts.insuranceCancelDays}d`, 20);
    else add('insurance', 'Insurance cancelling', 10);
  }
  if (facts.fuelPastDue > 0) add('fuel', 'Fuel past due', 15);
  if (facts.fuelNotReceived > 0) add('fuel', 'Fuel payment not received', 10);
  if ((facts.arUsedPercent ?? 0) > 100) add('ar', 'Over credit limit', 20);
  else if ((facts.arUsedPercent ?? 0) >= NEAR_LIMIT_PERCENT) add('ar', 'Near credit limit', 10);
  if (facts.salesDropPercent != null && facts.salesDropPercent <= -SALES_DROP_PERCENT) add('ar', `Sales down ${Math.abs(Math.round(facts.salesDropPercent))}%`, 10);
  if (facts.arGrowthPercent != null && facts.arGrowthPercent >= FAST_GROWTH_PERCENT) add('ar', `A/R up ${Math.round(facts.arGrowthPercent)}%`, 5);
  if ((facts.agedOver60Percent ?? 0) >= AGED_SHARE_WARNING) add('ar', 'Old invoices', 10);
  if (facts.hasWarningNote) add('note', 'Warning note', 10);
  if (facts.isNew) add('new', 'New client', 5);

  const score = Math.min(100, signals.reduce((sum, s) => sum + s.points, 0));
  return { score, signals };
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};

/** The last `count` working days (Mon–Fri), oldest first, ending today or the latest weekday. */
export function weekdayBuckets(today: string, count = COLLECTION_DAYS): string[] {
  const d = parse(today);
  const out: string[] = [];
  while (out.length < count) {
    if (d.getDay() !== 0 && d.getDay() !== 6) out.unshift(iso(d));
    d.setDate(d.getDate() - 1);
  }
  return out;
}

/** Weekend money is shown on the Monday after it, so the chart only has Mon–Fri. */
export function toWorkday(day: string): string {
  const d = parse(day);
  if (d.getDay() === 6) d.setDate(d.getDate() + 2);
  else if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return iso(d);
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

export function buildAdminDashboard(input: DashboardInput, today: string): AdminDashboard {
  const byKey = new Map<string, ClientRisk>();
  const ensure = (name: string, companyId: number | null, companyName: string | null) => {
    const key = clientKey(companyId, name);
    let row = byKey.get(key);
    if (!row) {
      row = {
        key,
        name: name.trim(),
        companyId,
        companyName,
        score: 0,
        level: 'low',
        signals: [],
        loans: [],
        reserves: [],
        dues: [],
        insurance: null,
        registry: null,
        ar: null,
        portal: 'none',
        loanOutstanding: 0,
        reserveRemaining: 0,
        fuelOwed: 0,
        fuelNotReceived: 0,
      };
      byKey.set(key, row);
    }
    return row;
  };

  for (const c of input.clients) {
    ensure(c.client.name, c.companyId, c.companyName).registry = c.client;
  }
  for (const i of input.insurance) {
    ensure(i.insurance.client, i.companyId, i.companyName).insurance = i.insurance;
  }

  const loans = { open: 0, outstanding: 0, overdue: { count: 0, amount: 0 }, worstLoanWeeks: 0, closed: 0 };
  const providers = new Map<string, { count: number; outstanding: number }>();
  for (const l of input.loans) {
    const row = ensure(l.loan.client, l.companyId, l.companyName);
    const closed = isLoanClosed(l.loan);
    let overdueWeeks = 0;
    let remaining = 0;
    if (closed) loans.closed += 1;
    else {
      remaining = getLoanRemaining(l.loan);
      try {
        overdueWeeks = getLoanOverdueCount(l.loan);
      } catch {
        overdueWeeks = 0;
      }
      loans.open += 1;
      loans.outstanding += remaining;
      row.loanOutstanding += remaining;
      if (overdueWeeks > 0) {
        loans.overdue.count += 1;
        loans.overdue.amount += remaining;
        loans.worstLoanWeeks = Math.max(loans.worstLoanWeeks, overdueWeeks);
      }
      const p = l.loan.providerType === 'Other' ? l.loan.providerName?.trim() || 'Other' : 'TruFunding';
      const agg = providers.get(p) ?? { count: 0, outstanding: 0 };
      agg.count += 1;
      agg.outstanding += remaining;
      providers.set(p, agg);
    }
    row.loans.push({ loan: l.loan, remaining, overdueWeeks });
  }

  const reserves = { open: 0, remaining: 0, overdue: { count: 0, amount: 0 } };
  for (const r of input.reserves) {
    const row = ensure(r.reserve.client, r.companyId, r.companyName);
    const closed = isReserveClosed(r.reserve);
    const remaining = closed ? 0 : reserveRemaining(r.reserve);
    let overdue = false;
    if (!closed) {
      try {
        overdue = isReserveOverdue(r.reserve);
      } catch {
        overdue = false;
      }
      reserves.open += 1;
      reserves.remaining += remaining;
      row.reserveRemaining += remaining;
      if (overdue) {
        reserves.overdue.count += 1;
        reserves.overdue.amount += remaining;
      }
    }
    row.reserves.push({ reserve: r.reserve, remaining, overdue });
  }

  const todayDate = new Date(today + 'T12:00:00');
  const fuel = {
    owed: 0,
    pastDue: { count: 0, amount: 0 },
    openDues: 0,
    notReceived: { count: 0, amount: 0 },
    collected30: 0,
  };
  for (const d of input.dues) {
    if (d.due.closedAt) continue;
    const remaining = aaaDueRemaining(d.due);
    if (remaining <= 0) continue;
    const status = aaaDueStatus(d.due, todayDate);
    const row = ensure(d.due.client, d.companyId, d.companyName);
    row.dues.push({ due: d.due, remaining, status });
    row.fuelOwed += remaining;
    fuel.owed += remaining;
    fuel.openDues += 1;
    if (status === 'past_due') {
      fuel.pastDue.count += 1;
      fuel.pastDue.amount += remaining;
    }
  }
  for (const p of input.payments) {
    const row = ensure(p.payment.client, p.companyId, p.companyName);
    if (p.payment.notReceivedAt && !p.payment.notReceivedAckAt) {
      row.fuelNotReceived += 1;
      fuel.notReceived.count += 1;
      fuel.notReceived.amount += num(p.payment.amount);
    }
    if (daysBetween(p.payment.paymentDate, today) <= 30 && daysBetween(p.payment.paymentDate, today) >= 0) {
      fuel.collected30 += num(p.payment.amount);
    }
  }

  // Portal A/R and sales, matched to a client by its registry id, else by name.
  const registryById = new Map(input.clients.map((c) => [c.client.id, c]));
  const ar = { clients: 0, balance: 0, changeSum: 0, hasChange: false, thisMonth: 0, lastMonth: 0, near: 0, over: 0, drops: 0 };
  const currentMonth = today.slice(0, 7);
  const monthOf = (m: string) => m.slice(0, 7);
  for (const r of input.ar ?? []) {
    const reg = r.clientId != null ? registryById.get(r.clientId) : undefined;
    const row = reg ? ensure(reg.client.name, reg.companyId, reg.companyName) : ensure(r.label, r.companyId, r.companyName);
    row.portal = r.day == null ? 'login' : 'data';
    if (r.day == null) continue;
    const sales = (offset: number) => {
      const d = parse(currentMonth + '-01');
      d.setMonth(d.getMonth() - offset);
      const key = iso(d).slice(0, 7);
      return r.months.find((m) => monthOf(m.month) === key)?.sales ?? null;
    };
    const thisM = sales(0);
    const lastM = sales(1);
    const prevM = sales(2);
    const change = r.arBefore == null ? null : cents(r.arBalance - r.arBefore);
    row.ar = {
      asOf: r.day,
      balance: r.arBalance,
      change30: change,
      change30Percent: change != null && r.arBefore! > 0 ? (change / r.arBefore!) * 100 : null,
      creditLimit: r.creditLimit,
      usedPercent: r.creditLimit > 0 ? (r.arBalance / r.creditLimit) * 100 : 0,
      cashReserves: r.cashReserves,
      escrowReserves: r.escrowReserves,
      aging: r.aging ? { current: r.aging.current, over45: r.aging.over45, over60: r.aging.over60 } : null,
      months: r.months,
      salesThisMonth: thisM,
      salesLastMonth: lastM,
      salesChangePercent: lastM != null && prevM != null && prevM >= REVIEW_MIN_BALANCE ? ((lastM - prevM) / prevM) * 100 : null,
    };
    ar.clients += 1;
    ar.balance += r.arBalance;
    if (change != null) {
      ar.changeSum += change;
      ar.hasChange = true;
    }
    ar.thisMonth += thisM ?? 0;
    ar.lastMonth += lastM ?? 0;
    if (row.ar.usedPercent > 100) ar.over += 1;
    else if (row.ar.usedPercent >= NEAR_LIMIT_PERCENT) ar.near += 1;
    if (row.ar.salesChangePercent != null && row.ar.salesChangePercent <= -SALES_DROP_PERCENT) ar.drops += 1;
  }

  // Score every client.
  const insurance = { out: 0, cancelling: 0, cancellingSoon: 0, ok: 0 };
  let newClients = 0;
  const clients = [...byKey.values()];
  for (const c of clients) {
    const ins = c.insurance;
    const out = ins ? isClientInsuranceInactiveOrOut(ins) : false;
    const cancelling = ins && !out ? isClientInsuranceCancellationWithDate(ins) : false;
    const days = ins && cancelling ? getDaysUntilCancellation(ins) : null;
    if (ins) {
      if (out) insurance.out += 1;
      else if (cancelling) {
        insurance.cancelling += 1;
        if (days != null && days >= 0 && days <= 7) insurance.cancellingSoon += 1;
      } else insurance.ok += 1;
    }
    const isNew = !!c.registry?.is_new_client && !c.registry.new_client_reviewed;
    if (isNew) newClients += 1;
    const overdueLoans = c.loans.filter((l) => l.overdueWeeks > 0);
    const { score, signals } = scoreClient({
      loanOverdueWeeks: Math.max(0, ...overdueLoans.map((l) => l.overdueWeeks)),
      loansOverdue: overdueLoans.length,
      reserveOverdue: c.reserves.filter((r) => r.overdue).length,
      insuranceOut: out,
      insuranceCancelDays: cancelling ? days ?? 0 : null,
      fuelPastDue: c.dues.filter((d) => d.status === 'past_due').length,
      fuelNotReceived: c.fuelNotReceived,
      hasWarningNote: !!c.registry?.warning_note?.trim(),
      isNew,
      negativeReserve: c.ar ? Math.min(0, c.ar.cashReserves) + Math.min(0, c.ar.escrowReserves) : 0,
      agedOver60Percent: c.ar?.aging ? agedShare(c.ar.aging) : undefined,
      arUsedPercent: c.ar?.usedPercent,
      salesDropPercent: c.ar?.salesChangePercent,
      arGrowthPercent: c.ar && c.ar.balance - (c.ar.change30 ?? 0) >= REVIEW_MIN_BALANCE ? c.ar.change30Percent : null,
    });
    c.score = score;
    c.signals = signals;
    c.level = riskLevel(score);
  }
  clients.sort((a, b) => b.score - a.score || b.loanOutstanding - a.loanOutstanding || a.name.localeCompare(b.name));

  // Money in per week: loan instalments, reserve deductions, fuel payments.
  const days: DayMoney[] = weekdayBuckets(today).map((day) => ({ day, loans: 0, reserves: 0, fuel: 0, total: 0 }));
  const idx = new Map(days.map((w, i) => [w.day, i]));
  const put = (date: string | undefined, amount: number, field: 'loans' | 'reserves' | 'fuel') => {
    if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return;
    const i = idx.get(toWorkday(date.slice(0, 10)));
    if (i != null) days[i][field] += amount;
  };
  let last30 = 0;
  let previous30 = 0;
  const count30 = (date: string | undefined, amount: number) => {
    if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return;
    const age = daysBetween(date.slice(0, 10), today);
    if (age < 0) return;
    if (age < 30) last30 += amount;
    else if (age < 60) previous30 += amount;
  };
  for (const l of input.loans) {
    for (const list of l.loan.installmentPayments ?? []) {
      for (const p of list ?? []) {
        put(p.date, num(p.amount), 'loans');
        count30(p.date, num(p.amount));
      }
    }
  }
  for (const r of input.reserves) {
    const each = r.reserve.installments > 0 ? r.reserve.amount / r.reserve.installments : 0;
    for (const date of r.reserve.deductionDates ?? []) {
      put(date, each, 'reserves');
      count30(date, each);
    }
  }
  for (const p of input.payments) {
    put(p.payment.paymentDate, num(p.payment.amount), 'fuel');
    count30(p.payment.paymentDate, num(p.payment.amount));
  }
  for (const w of days) {
    w.loans = cents(w.loans);
    w.reserves = cents(w.reserves);
    w.fuel = cents(w.fuel);
    w.total = cents(w.loans + w.reserves + w.fuel);
  }

  const byMethod = { wire: 0, ach: 0, none: 0 };
  for (const c of input.clients) {
    if (c.client.expenses === 'Wire') byMethod.wire += 1;
    else if (c.client.expenses === 'ACH') byMethod.ach += 1;
    else byMethod.none += 1;
  }

  const openLoanCount = loans.open;
  const onTimeLoanRate = openLoanCount > 0 ? (openLoanCount - loans.overdue.count) / openLoanCount : null;

  const companyMap = new Map<string, { id: number | null; name: string; clients: number; atRisk: number; exposure: number }>();
  for (const c of clients) {
    const k = String(c.companyId ?? 'x');
    const row = companyMap.get(k) ?? { id: c.companyId, name: c.companyName ?? 'No team', clients: 0, atRisk: 0, exposure: 0 };
    row.clients += 1;
    if (c.level === 'high') row.atRisk += 1;
    row.exposure += c.loanOutstanding + c.reserveRemaining + c.fuelOwed;
    companyMap.set(k, row);
  }

  return {
    clients,
    totals: {
      webLogin: clients.filter((c) => c.portal !== 'none').length,
      webData: clients.filter((c) => c.portal === 'data').length,
      clients: clients.length,
      atRisk: clients.filter((c) => c.level === 'high').length,
      mediumRisk: clients.filter((c) => c.level === 'medium').length,
      newClients,
      companies: new Set(clients.map((c) => c.companyId)).size,
    },
    loans: {
      open: loans.open,
      outstanding: cents(loans.outstanding),
      overdue: { count: loans.overdue.count, amount: cents(loans.overdue.amount) },
      worstLoanWeeks: loans.worstLoanWeeks,
      closed: loans.closed,
    },
    reserves: {
      open: reserves.open,
      remaining: cents(reserves.remaining),
      overdue: { count: reserves.overdue.count, amount: cents(reserves.overdue.amount) },
    },
    fuel: {
      owed: cents(fuel.owed),
      pastDue: { count: fuel.pastDue.count, amount: cents(fuel.pastDue.amount) },
      openDues: fuel.openDues,
      notReceived: { count: fuel.notReceived.count, amount: cents(fuel.notReceived.amount) },
      collected30: cents(fuel.collected30),
    },
    insurance,
    ar: {
      clients: ar.clients,
      balance: cents(ar.balance),
      change30: ar.hasChange ? cents(ar.changeSum) : null,
      salesThisMonth: cents(ar.thisMonth),
      salesLastMonth: cents(ar.lastMonth),
      nearLimit: ar.near,
      overLimit: ar.over,
      salesDrops: ar.drops,
      aging: (() => {
        const have = clients.filter((c) => c.ar?.aging);
        if (have.length === 0) return null;
        const sum = (f: (a: { current: number; over45: number; over60: number }) => number) => cents(have.reduce((t, c) => t + f(c.ar!.aging!), 0));
        return {
          clients: have.length,
          current: sum((a) => a.current),
          over45: sum((a) => a.over45),
          over60: sum((a) => a.over60),
          worst: have
            .filter((c) => c.ar!.aging!.over60 > 0)
            .sort((a, b) => b.ar!.aging!.over60 - a.ar!.aging!.over60)
            .slice(0, 5)
            .map((c) => ({ key: c.key, name: c.name, over60: c.ar!.aging!.over60, share: agedShare(c.ar!.aging!) })),
        };
      })(),
      salesByMonth: [...(input.ar ?? []).filter((r) => r.day != null).reduce((m, r) => {
        for (const x of r.months) {
          const key = x.month.slice(0, 7);
          const cur = m.get(key) ?? { month: key, sales: 0, invoices: 0 };
          cur.sales += x.sales ?? 0;
          cur.invoices += x.invoiceCount ?? 0;
          m.set(key, cur);
        }
        return m;
      }, new Map<string, { month: string; sales: number; invoices: number }>()).values()]
        .sort((a, b) => a.month.localeCompare(b.month))
        .slice(-4)
        .map((x) => ({ ...x, sales: cents(x.sales) })),
      negativeReserves: clients
        .filter((c) => c.ar && (c.ar.cashReserves < 0 || c.ar.escrowReserves < 0))
        .map((c) => ({
          key: c.key,
          name: c.name,
          cash: c.ar!.cashReserves,
          escrow: c.ar!.escrowReserves,
          amount: cents(Math.min(0, c.ar!.cashReserves) + Math.min(0, c.ar!.escrowReserves)),
        }))
        .sort((a, b) => a.amount - b.amount),
      top: clients
        .filter((c) => c.ar)
        .sort((a, b) => b.ar!.balance - a.ar!.balance)
        .slice(0, 8)
        .map((c) => ({ key: c.key, name: c.name, balance: c.ar!.balance, sales: c.ar!.salesThisMonth ?? c.ar!.salesLastMonth })),
    },
    payments: {
      days,
      last30: cents(last30),
      previous30: cents(previous30),
      onTimeLoanRate,
      byMethod,
      byProvider: [...providers.entries()]
        .map(([name, v]) => ({ name, count: v.count, outstanding: cents(v.outstanding) }))
        .sort((a, b) => b.outstanding - a.outstanding),
    },
    companies: [...companyMap.values()]
      .map((c) => ({ ...c, exposure: cents(c.exposure) }))
      .sort((a, b) => b.atRisk - a.atRisk || b.exposure - a.exposure),
  };
}


// ---- Detail lists behind the dashboard panels ----

export interface LoanDetailRow {
  key: string;
  client: string;
  team: string;
  provider: string;
  ref: string;
  paid: number;
  total: number;
  remaining: number;
  lateWeeks: number;
}

/** Every open loan, latest first, then biggest balance. */
export function loanDetailRows(clients: ClientRisk[]): LoanDetailRow[] {
  const rows: LoanDetailRow[] = [];
  for (const c of clients) {
    for (const { loan, remaining, overdueWeeks } of c.loans) {
      if (loan.paidCount >= loan.totalInstallments) continue;
      rows.push({
        key: c.key,
        client: c.name,
        team: c.companyName ?? 'No team',
        provider: loan.providerType === 'Other' ? loan.providerName?.trim() || 'Other' : 'TruFunding',
        ref: loan.ref || `#${loan.id}`,
        paid: loan.paidCount,
        total: loan.totalInstallments,
        remaining,
        lateWeeks: overdueWeeks,
      });
    }
  }
  return rows.sort((a, b) => b.lateWeeks - a.lateWeeks || b.remaining - a.remaining);
}

export interface ReserveDetailRow {
  key: string;
  client: string;
  team: string;
  paid: number;
  total: number;
  remaining: number;
  late: boolean;
}

/** Every reserve still being deducted, late first. */
export function reserveDetailRows(clients: ClientRisk[]): ReserveDetailRow[] {
  const rows: ReserveDetailRow[] = [];
  for (const c of clients) {
    for (const { reserve, remaining, overdue } of c.reserves) {
      if (reserve.paidCount >= reserve.installments) continue;
      rows.push({ key: c.key, client: c.name, team: c.companyName ?? 'No team', paid: reserve.paidCount, total: reserve.installments, remaining, late: overdue });
    }
  }
  return rows.sort((a, b) => Number(b.late) - Number(a.late) || b.remaining - a.remaining);
}

export interface FuelDetailRow {
  key: string;
  client: string;
  team: string;
  payee: string;
  weekStart: string;
  owed: number;
  remaining: number;
  status: 'past_due' | 'due' | 'upcoming';
}

/** Every open fuel payment, past due first. */
export function fuelDetailRows(clients: ClientRisk[]): FuelDetailRow[] {
  const order = { past_due: 0, due: 1, upcoming: 2 } as const;
  const rows: FuelDetailRow[] = [];
  for (const c of clients) {
    for (const { due, remaining, status } of c.dues) {
      rows.push({ key: c.key, client: c.name, team: c.companyName ?? 'No team', payee: due.payee, weekStart: due.weekStart, owed: due.amount, remaining, status });
    }
  }
  return rows.sort((a, b) => order[a.status] - order[b.status] || b.remaining - a.remaining);
}

export interface SalesDetailRow {
  key: string;
  client: string;
  team: string;
  thisMonth: number | null;
  lastMonth: number | null;
  /** Last month against the month before it, in percent. */
  changePercent: number | null;
  arBalance: number;
}

/** Sales per client, biggest this month first (last month when this month has none). */
export function salesDetailRows(clients: ClientRisk[]): SalesDetailRow[] {
  return clients
    .filter((c) => c.ar && (c.ar.salesThisMonth != null || c.ar.salesLastMonth != null))
    .map((c) => ({
      key: c.key,
      client: c.name,
      team: c.companyName ?? 'No team',
      thisMonth: c.ar!.salesThisMonth,
      lastMonth: c.ar!.salesLastMonth,
      changePercent: c.ar!.salesChangePercent,
      arBalance: c.ar!.balance,
    }))
    .sort((a, b) => (b.thisMonth ?? b.lastMonth ?? 0) - (a.thisMonth ?? a.lastMonth ?? 0));
}
