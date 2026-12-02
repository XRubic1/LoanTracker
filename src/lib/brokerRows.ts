/** One line per broker for the Brokers tab: its domains by state, and which lists it belongs to. */
import type { KnownBroker } from '@/lib/brokerList';
import { isIgnoredDomain } from '@/lib/brokerDomains';
import { trustedDomains, type BrokerFact } from '@/lib/brokerKnowledge';
import { ruleDomains } from '@/lib/rateConRules';
import type { RuleBook } from '@/lib/batchReading';

export interface BrokerRow {
  key: string;
  name: string;
  /** Everything learned or decided about this broker. */
  facts: BrokerFact[];
  /** Domains that count as the broker's: approved here, or taught on a rate con. */
  trusted: string[];
  /** Domains seen on rate cons and not decided yet, the most seen first. */
  pending: BrokerFact[];
  rejected: BrokerFact[];
  /** Domains the automatic rule confirmed (and a person has not since changed). */
  auto: BrokerFact[];
}

export type BrokerFilter = 'all' | 'needs' | 'review' | 'rejected' | 'approved' | 'auto';

export const FILTERS: { id: BrokerFilter; name: string; has: (row: BrokerRow) => boolean }[] = [
  { id: 'all', name: 'All', has: () => true },
  { id: 'needs', name: 'Needs domain', has: (row) => row.trusted.length === 0 },
  { id: 'review', name: 'To approve', has: (row) => row.pending.length > 0 },
  { id: 'rejected', name: 'Domain rejected', has: (row) => row.rejected.length > 0 },
  { id: 'approved', name: 'Approved', has: (row) => row.trusted.length > 0 },
  { id: 'auto', name: 'Auto-approved', has: (row) => row.auto.length > 0 },
];

/** Every broker once, by name, so a line stays where it is while decisions are made. */
export function brokerRows(known: KnownBroker[], facts: BrokerFact[], rules: RuleBook): BrokerRow[] {
  const names = new Map<string, string>();
  for (const broker of known) if (broker.key) names.set(broker.key, broker.name);
  for (const fact of facts) if (!names.has(fact.brokerKey)) names.set(fact.brokerKey, fact.brokerName);
  return [...names]
    .map(([key, name]) => {
      const mine = facts.filter((f) => f.brokerKey === key);
      const domains = mine.filter((f) => f.kind === 'domain');
      return {
        key,
        name,
        facts: mine,
        trusted: trustedDomains(name, facts, ruleDomains(rules[key]?.domain)),
        // A domain ignored for every broker is not asked about, on any line.
        pending: domains
          .filter((f) => f.status === 'candidate' && !isIgnoredDomain(f.value))
          .sort((a, b) => b.invoices - a.invoices || a.value.localeCompare(b.value)),
        rejected: domains.filter((f) => f.status === 'rejected' && !isIgnoredDomain(f.value)),
        auto: domains.filter((f) => f.status === 'confirmed' && f.auto === true),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The lines of one list, narrowed to those whose name or a domain holds the search text. */
export function filterRows(rows: BrokerRow[], filter: BrokerFilter, search: string): BrokerRow[] {
  const wanted = search.trim().toLowerCase();
  const has = FILTERS.find((f) => f.id === filter)!.has;
  return rows.filter(
    (row) =>
      has(row) &&
      (!wanted ||
        row.name.toLowerCase().includes(wanted) ||
        [...row.trusted, ...row.facts.map((f) => f.value)].some((value) => value.toLowerCase().includes(wanted)))
  );
}
