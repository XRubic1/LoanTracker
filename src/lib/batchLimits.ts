/** While working a batch: what each broker's claims and limits say once this batch's invoices are added to what is already open. */
import { isOver } from '@/lib/brokerPortfolio';
import { claimLine, claimTotal, openClaimsFor, type BrokerClaim } from '@/lib/brokerClaims';

export interface BrokerStanding {
  /** Open claims this broker has against the client of the batch. */
  claims: BrokerClaim[];
  /** The limit for this client with this broker, or null when none is set. */
  clientLimit: number | null;
  /** What this client already has open with the broker. */
  clientOpen: number;
  /** The broker's credit limit over all clients, or null. */
  ownLimit: number | null;
  /** What the broker has open over all clients. */
  ownOpen: number;
  /** The batch's invoices for this broker. */
  batch: number;
}

export interface StandingLine {
  tone: 'red' | 'yellow';
  text: string;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** The lines to show for one broker: claims first, then each limit the batch pushes it over (or already over). */
export function standingLines(s: BrokerStanding): StandingLine[] {
  const lines: StandingLine[] = [];
  const total = claimTotal(s.claims);
  if (s.claims.length) {
    const hold = s.claims.some((c) => c.accountOnHold);
    lines.push({ tone: 'red', text: s.claims.length === 1 ? claimLine(s.claims[0]) : `${s.claims.length} claims${total > 0 ? ` ${usd(total)}` : ''}${hold ? ', whole account on hold' : ''}` });
  }
  const check = (what: string, open: number, limit: number | null) => {
    if (limit == null || limit <= 0) return;
    const after = open + s.batch;
    if (isOver(open, limit)) lines.push({ tone: 'red', text: `Already over the ${what} limit: ${usd(open)} open, limit ${usd(limit)}` });
    else if (isOver(after, limit)) lines.push({ tone: 'red', text: `This batch goes over the ${what} limit: ${usd(open)} open + ${usd(s.batch)} = ${usd(after)}, limit ${usd(limit)}` });
    else if (after > limit * 0.9) lines.push({ tone: 'yellow', text: `Close to the ${what} limit: ${usd(after)} of ${usd(limit)} with this batch` });
  };
  check('client', s.clientOpen, s.clientLimit);
  check('credit', s.ownOpen, s.ownLimit);
  return lines;
}

/** The claims of one client against one broker, from every open claim. */
export const claimsAgainst = (all: BrokerClaim[], clientId: number | null | undefined, brokerKey: string): BrokerClaim[] =>
  clientId ? openClaimsFor(all, clientId).filter((c) => c.brokerKey === brokerKey) : [];
