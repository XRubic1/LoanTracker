/** The learned broker knowledge for the Batches page, and saving a person's decisions about it. */
import { useCallback, useEffect, useState } from 'react';
import { domainWarning, sameFact, type BrokerFact, type FactStatus } from '@/lib/brokerKnowledge';
import { loadFacts, reviewFact } from '@/lib/brokerKnowledgeDb';
import { isFreeMail, setIgnoredDomains } from '@/lib/brokerDomains';
import { ignoreEverywhere, loadIgnoredDomains, stopIgnoring, type IgnoredDomain } from '@/lib/ignoredDomainsDb';

export type FactRef = Pick<BrokerFact, 'brokerKey' | 'brokerName' | 'kind' | 'value'>;

/** Decide about one domain or format. `ask` makes trusting it need a second yes. */
export type Review = (fact: FactRef, status: FactStatus, ask?: boolean) => Promise<boolean>;

export function useBrokerKnowledge() {
  const [facts, setFacts] = useState<BrokerFact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [ignored, setIgnored] = useState<IgnoredDomain[]>([]);

  const refresh = useCallback(async () => {
    try {
      // The ignore list goes in first, so what is worked out from the facts already leaves those domains out.
      const list = await loadIgnoredDomains().catch((err: unknown) => err);
      const loaded = await loadFacts();
      if (Array.isArray(list)) {
        setIgnoredDomains(list.map((d) => d.domain));
        setIgnored(list);
      }
      setFacts(loaded);
      setError(list instanceof Error ? list.message : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load what was learned about brokers');
    }
  }, []);

  /** Leave a domain out for every broker, or put it back. */
  const changeIgnored = async (domain: string, ignore: boolean): Promise<boolean> => {
    setSaving(true);
    try {
      if (ignore) await ignoreEverywhere(domain);
      else await stopIgnoring(domain);
      const list = await loadIgnoredDomains();
      setIgnoredDomains(list.map((d) => d.domain));
      setIgnored(list);
      // Worked out again from the facts, now that the list has changed.
      setFacts((current) => [...current]);
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      return false;
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const review: Review = async (ref, status, ask = false) => {
    const known = facts.find((f) => sameFact(f, ref));
    const fact: BrokerFact = known ?? { ...ref, status: 'candidate', invoices: 0, batches: 0, example: null, reviewedBy: null };
    if (status === 'confirmed' && fact.kind === 'domain') {
      if (isFreeMail(fact.value)) {
        setError(`${fact.value} is free email that anyone can open, so it cannot be trusted as a broker’s domain.`);
        return false;
      }
      const warning = domainWarning(fact, facts);
      if (
        (warning || ask) &&
        !window.confirm(
          `Trust ${fact.value} as a domain of ${fact.brokerName}?\n\n${warning ? `Warning: ${warning}.\n\n` : ''}Check it against the broker’s real website or a known contact first.`
        )
      ) {
        return false;
      }
    }
    setSaving(true);
    try {
      const reviewedBy = await reviewFact(fact, status);
      // A change of status by a person clears the automatic marker; the database does the same.
      const auto = known?.status === status && known.auto === true;
      setFacts((current) => [...current.filter((f) => !sameFact(f, fact)), { ...fact, status, reviewedBy, auto }]);
      setError(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      return false;
    } finally {
      setSaving(false);
    }
  };

  return { facts, error, saving, review, refresh, ignored, changeIgnored };
}
