import { useEffect, useState } from 'react';
import { byBroker, creditDue } from '@/lib/batchBrokers';
import { loadFactorsoftByNames, type FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { brokerKey } from '@/lib/brokerSplit';
import { fillChunks, fillFromFactorsoft } from '@/lib/mcLookupApi';
import { loadSystemDomainsFor, withFactorsoft, type SystemDomains } from '@/lib/systemDomains';

/** A broker FactorSoft could not answer for is not asked about again for this long by the same tab. */
const ASK_AGAIN_MS = 60 * 60_000;
const askedAt = new Map<string, number>();

export function useBatchBrokers(customers: string[]) {
  const names = [...new Set(customers.map((n) => n.trim()).filter(Boolean))].sort();
  const namesKey = JSON.stringify(names);
  const [system, setSystem] = useState<Record<string, SystemDomains>>({});
  const [records, setRecords] = useState<Record<string, FactorsoftBroker>>({});
  /** Brokers without a credit record from the last day, so "no No buy shown" means nothing for them (yet). */
  const [creditUnread, setUnread] = useState<Set<string>>(new Set());

  useEffect(() => {
    const wanted = JSON.parse(namesKey) as string[];
    let gone = false;
    const show = async () => {
      const [saved, list] = await Promise.all([
        loadSystemDomainsFor(wanted).catch(() => ({}) as Record<string, SystemDomains>),
        loadFactorsoftByNames(wanted),
      ]);
      const found = byBroker(list);
      if (!gone) {
        setSystem(withFactorsoft(saved, list));
        setRecords(found);
        setUnread(new Set(creditDue(wanted, found).map((n) => brokerKey(n))));
      }
      return found;
    };
    // Nothing is known until it has been read.
    setUnread(new Set(wanted.map((n) => brokerKey(n))));
    void (async () => {
      const found = await show();
      const due = creditDue(wanted, found).filter((n) => Date.now() - (askedAt.get(n) ?? 0) > ASK_AGAIN_MS);
      // One request at a time, so opening a batch never floods FactorSoft or the database.
      for (const chunk of fillChunks(due)) {
        if (gone) return;
        chunk.forEach((n) => askedAt.set(n, Date.now()));
        await fillFromFactorsoft(chunk).catch(() => {});
        await show();
      }
    })().catch(() => {
      if (!gone) setUnread(new Set(wanted.map((n) => brokerKey(n))));
    });
    return () => {
      gone = true;
    };
  }, [namesKey]);

  return { system, records, creditUnread };
}
