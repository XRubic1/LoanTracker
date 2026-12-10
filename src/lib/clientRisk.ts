/**
 * A 0 to 100 risk score for a client from what the app already knows (no portal reads): insurance, accidents,
 * loans, fuel / AAA dues, the warning note and verification. Points add up and stop at 100. Pure.
 */
import { getDaysUntilCancellation, isInsuranceCancellationStatus } from './clientInsuranceUtils';
import type { ProfileFacts } from './clientProfile';
import type { Client } from '@/types';
import { getRiskWeights } from './clientRiskWeights';

/** Sales in the last 30 days up this much (percent) on the usual 30 days lowers the score. */
const RISING_PERCENT = 20;

export interface RiskInput {
  client: Pick<Client, 'warning_note'>;
  facts: Pick<ProfileFacts, 'insurance' | 'loansPastDue' | 'fuelOwed'> & { loanOwed?: number };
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

/**
 * Batch and sales inputs for a client that has a portal account. A client that has sent nothing for 14+ days (or
 * never) counts as quiet, and with nothing in 30 days sales are down 100%. New clients are left alone: they have
 * not had time to send anything.
 */
export function riskActivity(
  batch: { kind: 'quiet' | 'slowed' | null; daysSince: number | null },
  sales: { falling: boolean; percent: number | null } | null,
  newClient: boolean
): { batches: NonNullable<RiskInput['batches']>; sales: RiskInput['sales'] } {
  const stalled = !newClient && (batch.daysSince == null || batch.daysSince >= 14);
  return {
    batches: stalled ? { kind: 'quiet', daysSince: batch.daysSince ?? 14 } : { kind: batch.kind, daysSince: batch.daysSince },
    sales: !newClient && (batch.daysSince == null || batch.daysSince > 30) ? { falling: true, percent: -100 } : sales,
  };
}

export function riskScore(input: RiskInput): Risk {
  const w = getRiskWeights();
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, why: string) => {
    score += points;
    reasons.push(`${points > 0 ? '+' : ''}${points} ${why}`);
  };
  const cancelling = input.facts.insurance.filter((c) => isInsuranceCancellationStatus(c.status));
  if (cancelling.length) {
    const days = cancelling.map(getDaysUntilCancellation).filter((d): d is number => d != null);
    if (days.length === 0 || Math.min(...days) <= 7) add(w.insuranceUrgent, days.length && Math.min(...days) < 0 ? 'insurance cancelled' : 'insurance cancels within a week');
    else add(w.insuranceSoon, 'insurance cancellation coming');
  }
  // Policies are on file but every one is inactive / out: nothing is covering the client.
  const lapsed = (st: string | null) => ['inactive', 'out'].includes((st ?? '').trim().toLowerCase());
  if (input.facts.insurance.length > 0 && cancelling.length === 0 && input.facts.insurance.every((c) => lapsed(c.status))) add(w.noInsurance, 'no active insurance');
  if (input.fatalAccident) add(w.fatalAccident, 'fatal accident in the last 6 months');
  if (input.facts.loansPastDue === 0 && (input.facts.loanOwed ?? 0) > 0) add(w.owesLoan, 'owes us on a loan');
  if (input.facts.loansPastDue > 0) add(w.loanPastDue, `${input.facts.loansPastDue} loan${input.facts.loansPastDue === 1 ? '' : 's'} past due`);
  if (input.facts.fuelOwed > 0) add(w.fuelOpen, 'fuel / AAA payment open');
  // Money out with nothing coming in to collect it from is the clearest warning.
  if (
    (input.facts.fuelOwed > 0 || (input.facts.loanOwed ?? 0) > 0) &&
    input.batches?.kind === 'quiet' &&
    (input.batches.daysSince ?? 0) >= 14
  )
    add(w.owesWhileQuiet, 'owes us and sends no batches');
  if (input.aging && input.aging.over60 > 0) add(w.aging60, `${input.aging.over60} invoice${input.aging.over60 === 1 ? '' : 's'} over 60 days`);
  else if (input.aging && input.aging.over45 > 0) add(w.aging45, `${input.aging.over45} invoice${input.aging.over45 === 1 ? '' : 's'} over 45 days`);
  if (input.batches?.kind === 'quiet') add((input.batches.daysSince ?? 0) >= 14 ? w.batchesQuietLong : w.batchesQuiet, `no batch for ${input.batches.daysSince} days`);
  if (input.sales?.falling) add(input.sales.percent != null && input.sales.percent <= -60 ? w.salesDownBig : w.salesDown, `sales down ${Math.abs(Math.round(input.sales.percent ?? 0))}%`);
  // Sales climbing is a good sign: it takes a little off.
  else if (input.sales?.percent != null && input.sales.percent >= RISING_PERCENT) add(input.sales.percent >= RISING_PERCENT * 2 ? w.salesUpBig : w.salesUp, `sales up ${Math.round(input.sales.percent)}%`);
  if (input.client.warning_note?.trim()) add(w.warningNote, 'warning note');
  if (input.needsReview) add(w.needsReview, 'new client needs review');
  else if (input.newClient) add(w.newClient, 'new client in verification period');
  if (input.alwaysVerified) add(w.alwaysVerified, 'always verified');
  score = Math.max(0, Math.min(100, score));
  return { score, level: score >= w.highAt ? 'high' : score >= w.mediumAt ? 'medium' : 'low', reasons };
}
