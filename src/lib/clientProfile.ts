/**
 * Everything the app already knows about one client, gathered for the client profile panel: loans, reserves,
 * fuel / AAA payments and insurance, matched to the client by name (ignoring LLC, INC and punctuation).
 * Pure: no network, no DOM.
 */
import { aaaDueRemaining } from './aaaDues';
import { getLoanRemaining, isLoanPastDue } from './utils';
import { nameKey } from './watchList';
import type { AaaDue, Client, ClientInsurance, Loan, Reserve } from '@/types';

export interface ProfileFacts {
  /** Active (not fully paid, not hidden) loans, biggest balance first. */
  loans: Loan[];
  closedLoans: number;
  loanOwed: number;
  loansPastDue: number;
  /** Reserve deductions still running, and what is left to deduct. */
  reserves: Reserve[];
  reserveLeft: number;
  /** Open fuel / AAA payments. */
  dues: AaaDue[];
  fuelOwed: number;
  insurance: ClientInsurance[];
}

const same = (a: string, b: string) => nameKey(a) === nameKey(b);

export function reserveLeft(r: Pick<Reserve, 'amount' | 'installments' | 'paidCount'>): number {
  if (r.installments <= 0) return 0;
  return Math.max(0, Math.round(r.amount * ((r.installments - r.paidCount) / r.installments) * 100) / 100);
}

export function profileFacts(
  name: string,
  data: { loans: Loan[]; reserves: Reserve[]; aaaDues: AaaDue[]; clientInsurance: ClientInsurance[] }
): ProfileFacts {
  const mine = data.loans.filter((l) => !l.hidden && same(l.client, name));
  const loans = mine.filter((l) => l.paidCount < l.totalInstallments).sort((a, b) => getLoanRemaining(b) - getLoanRemaining(a));
  const reserves = data.reserves.filter((r) => same(r.client, name) && r.paidCount < r.installments);
  const dues = data.aaaDues.filter((d) => d.closedAt == null && same(d.client, name) && aaaDueRemaining(d) > 0);
  return {
    loans,
    closedLoans: mine.length - loans.length,
    loanOwed: loans.reduce((sum, l) => sum + getLoanRemaining(l), 0),
    loansPastDue: loans.filter(isLoanPastDue).length,
    reserves,
    reserveLeft: reserves.reduce((sum, r) => sum + reserveLeft(r), 0),
    dues,
    fuelOwed: dues.reduce((sum, d) => sum + aaaDueRemaining(d), 0),
    insurance: data.clientInsurance.filter((c) => same(c.client, name)),
  };
}

/** The client-analysis (portal login) account that belongs to a client: by its client id, else by name. */
export function matchAccount<T extends { id: number; label: string; client_id: number | null }>(
  accounts: T[],
  client: Pick<Client, 'id' | 'name'> | null,
  name: string
): T | null {
  if (client) {
    const byId = accounts.find((a) => a.client_id === client.id);
    if (byId) return byId;
  }
  return accounts.find((a) => same(a.label, name)) ?? null;
}
