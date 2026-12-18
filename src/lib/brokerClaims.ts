/** Broker claims against a client, the pure part: what is shown on the worksheet and how an edit is checked. */
import { parseLimit } from '@/lib/brokerPortfolio';

export interface BrokerClaim {
  /** null for a claim not saved yet. */
  id: number | null;
  brokerKey: string;
  brokerName: string;
  clientId: number;
  clientName: string;
  /** What the broker claims; null when only the hold is known. */
  amount: number | null;
  /** The client's whole account is on hold. */
  accountOnHold: boolean;
  resolved: boolean;
  note: string;
  /** YYYY-MM-DD */
  claimDate: string;
  updatedBy?: string;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** The claims still open for one client, biggest first (a claim with no amount last). */
export function openClaimsFor(claims: BrokerClaim[], clientId: number): BrokerClaim[] {
  return claims.filter((c) => c.clientId === clientId && !c.resolved).sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1));
}

export const claimTotal = (claims: BrokerClaim[]): number => claims.reduce((sum, c) => sum + (c.amount ?? 0), 0);
export const anyOnHold = (claims: BrokerClaim[]): boolean => claims.some((c) => c.accountOnHold);

/** One line for the claim, for example "Acme Freight claims $4,200, whole account on hold". */
export function claimLine(c: BrokerClaim): string {
  const parts = [c.amount != null ? `${c.brokerName} claims ${usd(c.amount)}` : `${c.brokerName} has a claim`];
  if (c.accountOnHold) parts.push('whole account on hold');
  return parts.join(', ');
}

/** What is wrong with the claims in an edit, or null. Every claim needs a client; an amount, when given, must be a plain amount. */
export function validateClaims(claims: { clientId: number; clientName: string; amountText: string }[]): string | null {
  for (const [i, c] of claims.entries()) {
    if (!c.clientId) return `Claim ${i + 1}: pick a client, or remove it.`;
    if (parseLimit(c.amountText) === undefined) return `Claim for ${c.clientName}: the amount must be a plain amount.`;
  }
  const seen = new Set<number>();
  for (const c of claims) {
    if (seen.has(c.clientId)) return `${c.clientName} has two claims from this broker. Keep one.`;
    seen.add(c.clientId);
  }
  return null;
}
