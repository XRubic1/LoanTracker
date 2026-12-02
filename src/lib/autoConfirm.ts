/**
 * Automatic domain approval. A person is no longer needed for the obvious case: when a domain that is not the
 * carrier's is on nearly every paid invoice of a broker, it is that broker's domain.
 *
 * This deliberately relaxes the rule in brokerKnowledge.ts that only a person confirms a domain, so it is
 * fenced in: it needs many paid invoices and a clear majority, it never touches a domain a person has decided
 * about (a removal sticks forever), it skips anything shared, ambiguous or suspicious, and what it approves is
 * marked automatic so it can be found and rejected in one click.
 */
import { isFreeMail, isIgnoredDomain } from '@/lib/brokerDomains';
import { isCarriersDomain, judgeDomain, type BrokerFact } from '@/lib/brokerKnowledge';
import { applyAutoApprovals } from '@/lib/brokerKnowledgeDb';
import type { AutoApproval, InvoiceRead } from '@/lib/learningTypes';

/** Paid, readable invoices that must show a domain... */
export const AUTO_APPROVE_MIN = 8;
/** ...and the share of the broker's paid, readable invoices they must make up. */
export const AUTO_APPROVE_SHARE = 0.8;

interface Qualified {
  brokerKey: string;
  brokerName: string;
  domain: string;
  invoices: number;
  of: number;
}

/** Per broker, the domains that meet the count and the share. */
function qualifying(reads: InvoiceRead[], carrierName: string): Qualified[] {
  const brokers = new Map<string, { name: string; invoices: Map<string, Set<string>> }>();
  for (const read of reads) {
    if (!read.paid || !read.readable || !read.brokerKey) continue;
    const broker = brokers.get(read.brokerKey) ?? { name: read.brokerName, invoices: new Map() };
    // The same invoice read twice counts once.
    broker.invoices.set(`${read.accountId}:${read.invoiceKey}`, new Set(read.domains.map((d) => d.trim().toLowerCase())));
    brokers.set(read.brokerKey, broker);
  }
  const out: Qualified[] = [];
  for (const [brokerKey, broker] of brokers) {
    const of = broker.invoices.size;
    const counts = new Map<string, number>();
    for (const domains of broker.invoices.values()) for (const domain of domains) counts.set(domain, (counts.get(domain) ?? 0) + 1);
    for (const [domain, invoices] of counts) {
      if (!domain || isFreeMail(domain) || isIgnoredDomain(domain) || isCarriersDomain(domain, broker.name, carrierName)) continue;
      if (invoices >= AUTO_APPROVE_MIN && invoices / of >= AUTO_APPROVE_SHARE - 1e-9) {
        out.push({ brokerKey, brokerName: broker.name, domain, invoices, of });
      }
    }
  }
  return out;
}

/**
 * The domains that earned automatic approval, from the invoices read for one carrier's brokers.
 * `reads` covers every broker of the carrier, which is how a domain shared by several brokers is spotted.
 */
export function approvalsFor(reads: InvoiceRead[], facts: BrokerFact[], carrierName: string): AutoApproval[] {
  const qualified = qualifying(reads, carrierName);
  const brokersOf = new Map<string, number>();
  for (const q of qualified) brokersOf.set(q.domain, (brokersOf.get(q.domain) ?? 0) + 1);
  // The carrier's own address or a shared service: two brokers can hardly own the same domain. These are set
  // aside first, so a service on every rate con does not hide the broker's real domain.
  const found = qualified.filter((q) => (brokersOf.get(q.domain) ?? 0) === 1);
  const domainsOf = new Map<string, number>();
  for (const q of found) domainsOf.set(q.brokerKey, (domainsOf.get(q.brokerKey) ?? 0) + 1);
  const domainFacts = facts.filter((f) => f.kind === 'domain');
  return found
    .filter((q) => {
      // Two candidates for one broker: nobody can say which is right.
      if ((domainsOf.get(q.brokerKey) ?? 0) > 1) return false;
      // Seen with another broker's invoices before, even without being confirmed: probably shared.
      if (domainFacts.some((f) => f.brokerKey !== q.brokerKey && f.value === q.domain && f.status !== 'rejected' && f.status !== 'ignored' && f.invoices > 0)) return false;
      // Only what nobody has decided about. A person's rejection, ignoring or approval is final.
      const own = domainFacts.find((f) => f.brokerKey === q.brokerKey && f.value === q.domain);
      if (own && own.status !== 'candidate') return false;
      if (domainFacts.some((f) => f.brokerKey !== q.brokerKey && f.value === q.domain && f.status === 'confirmed')) return false;
      // Judged as an unreviewed domain: a lookalike, unusual, doubtful or rejected one is for a person to see.
      const verdict = judgeDomain(
        { domain: q.domain, hosts: [q.domain] },
        { brokerName: q.brokerName, carrierName, facts, taught: [] }
      );
      return verdict.status === 'unverified';
    })
    .map(({ brokerKey, brokerName, domain, invoices, of }) => ({ brokerKey, brokerName, domain, invoices, of }))
    .sort((a, b) => a.brokerName.localeCompare(b.brokerName) || a.domain.localeCompare(b.domain));
}

/** Save the approvals as automatic confirmations. Resolves to the ones actually saved. */
export async function applyApprovals(approvals: AutoApproval[]): Promise<AutoApproval[]> {
  return applyAutoApprovals(approvals);
}
