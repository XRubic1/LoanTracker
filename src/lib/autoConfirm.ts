/**
 * STUB. The owner of this file is the automatic-approval agent, who replaces it. The crawl calls exactly these
 * two functions, so keep their names and shapes.
 */
import type { BrokerFact } from '@/lib/brokerKnowledge';
import type { AutoApproval, InvoiceRead } from '@/lib/learningTypes';

/**
 * The domains that earned automatic approval, from the invoices read for one carrier's brokers.
 * `reads` covers every broker of the carrier, which is how a domain shared by several brokers is spotted.
 */
export function approvalsFor(_reads: InvoiceRead[], _facts: BrokerFact[], _carrierName: string): AutoApproval[] {
  return [];
}

/** Save the approvals as automatic confirmations. Resolves to the ones actually saved. */
export async function applyApprovals(_approvals: AutoApproval[]): Promise<AutoApproval[]> {
  return [];
}
