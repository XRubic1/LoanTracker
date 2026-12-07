/**
 * A 0 to 100 risk score for a client from what the app already knows (no portal reads): insurance, accidents,
 * loans, fuel / AAA dues, the warning note and verification. Points add up and stop at 100. Pure.
 */
import { getDaysUntilCancellation, isInsuranceCancellationStatus } from './clientInsuranceUtils';
import type { ProfileFacts } from './clientProfile';
import type { Client } from '@/types';

/** Sales in the last 30 days up this much (percent) on the usual 30 days lowers the score. */
const RISING_PERCENT = 20;

export interface RiskInput {
  client: Pick<Client, 'warning_note'>;
  facts: Pick<ProfileFacts, 'insurance' | 'loansPastDue' | 'fuelOwed'>;
  fatalAccident: boolean;
  /** In the verification period and not yet reviewed. */
  needsReview: boolean;
  /** Inside the verification period. */
  newClient: boolean;
  alwaysVerified: boolean;
  /** Open invoices older than 45 and 60 days, when the A/R has been read for this client. */
  aging?: { over45: number; over60: number } | null;
  /** Batch submissions against the usual pace: none for a while ('quiet') or fewer than usual ('slowed'). */
  batches?: { kind: 'quiet' | 'slowed' | null; daysSince: number | null } | null;
  /** Sales (batch dollars) in the last 30 days against the usual 30 days; percent is negative when they fell. */
  sales?: { falling: boolean; percent: number | null } | null;
}

export interface Risk {
  score: number;
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

export function riskScore(input: RiskInput): Risk {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, why: string) => {
    score += points;
    reasons.push(`${points > 0 ? '+' : ''}${points} ${why}`);
  };
  const cancelling = input.facts.insurance.filter((c) => isInsuranceCancellationStatus(c.status));
  if (cancelling.length) {
    const days = cancelling.map(getDaysUntilCancellation).filter((d): d is number => d != null);
    if (days.length === 0 || Math.min(...days) <= 7) add(35, days.length && Math.min(...days) < 0 ? 'insurance cancelled' : 'insurance cancels within a week');
    else add(20, 'insurance cancellation coming');
  }
  if (input.fatalAccident) add(25, 'fatal accident in the last 6 months');
  if (input.facts.loansPastDue > 0) add(20, `${input.facts.loansPastDue} loan${input.facts.loansPastDue === 1 ? '' : 's'} past due`);
  if (input.facts.fuelOwed > 0) add(10, 'fuel / AAA payment open');
  if (input.aging && input.aging.over60 > 0) add(15, `${input.aging.over60} invoice${input.aging.over60 === 1 ? '' : 's'} over 60 days`);
  else if (input.aging && input.aging.over45 > 0) add(5, `${input.aging.over45} invoice${input.aging.over45 === 1 ? '' : 's'} over 45 days`);
  if (input.batches?.kind === 'quiet') add((input.batches.daysSince ?? 0) >= 14 ? 25 : 20, `no batch for ${input.batches.daysSince} days`);
  else if (input.batches?.kind === 'slowed') add(10, 'batches slowed down');
  if (input.sales?.falling) add(input.sales.percent != null && input.sales.percent <= -60 ? 20 : 15, `sales down ${Math.abs(Math.round(input.sales.percent ?? 0))}%`);
  // Sales climbing is a good sign: it takes a little off.
  else if (input.sales?.percent != null && input.sales.percent >= RISING_PERCENT) add(input.sales.percent >= RISING_PERCENT * 2 ? -10 : -5, `sales up ${Math.round(input.sales.percent)}%`);
  if (input.client.warning_note?.trim()) add(10, 'warning note');
  if (input.needsReview) add(15, 'new client needs review');
  else if (input.newClient) add(10, 'new client in verification period');
  if (input.alwaysVerified) add(10, 'always verified');
  score = Math.max(0, Math.min(100, score));
  return { score, level: score >= 50 ? 'high' : score >= 20 ? 'medium' : 'low', reasons };
}
