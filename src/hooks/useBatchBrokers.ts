import { useEffect, useState } from 'react';
import { byBroker, creditDue } from '@/lib/batchBrokers';
import { loadFactorsoftByNames, type FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { brokerKey } from '@/lib/brokerSplit';
import { fillChunks, fillFromFactorsoft } from '@/lib/mcLookupApi';
import { loadBrokerEmails, type SystemDomains } from '@/lib/systemDomains';

/** A broker FactorSoft could not answer for is not asked about again for this long by the same tab. */
const ASK_AGAIN_MS = 60 * 60_000;
const askedAt = new Map<string, number>();

export function useBatchBrokers(customers: string[]) {
  const names = [...new Set(customers.map((n) => n.trim()).filter(Boolean))].sort();
  const namesKey = JSON.stringify(names);
  const [system, setSystem] = useState<Record<string, SystemDomains>>({});
  const [records, setRecords] = useState<Record<string, FactorsoftBroker>>({});
  /** Brokers whose credit record is not there after trying, so "no No buy shown" means nothing for them. */
  const [creditUnread, setUnread] = useState<Set<string>>(new Set());

  useEffect(() => {
    const wanted = JSON.parse(namesKey) as string[];
    let gone = false;
    const show = async () => {
      const [emails, list] = await Promise.all([loadBrokerEmails(wanted), loadFactorsoftByNames(wanted)]);
      const found = byBroker(list);
      if (!gone) {
        setSystem(emails);
        setRecords(found);
      }
      return found;
    };
    const unread = (found: Record<string, FactorsoftBroker>) => new Set(wanted.map((n) => brokerKey(n)).filter((key) => !found[key]?.credit));
    setUnread(new Set());
    void (async () => {
      let found = await show();
      const due = creditDue(wanted, found).filter((n) => Date.now() - (askedAt.get(n) ?? 0) > ASK_AGAIN_MS);
      // One request at a time, so opening a batch never floods FactorSoft or the database.
      for (const chunk of fillChunks(due)) {
        if (gone) return;
        chunk.forEach((n) => askedAt.set(n, Date.now()));
        await fillFromFactorsoft(chunk).catch(() => {});
      }
      if (due.length && !gone) found = await show();
      if (!gone) setUnread(unread(found));
    })().catch(() => {
      if (!gone) setUnread(new Set(wanted.map((n) => brokerKey(n))));
    });
    return () => {
      gone = true;
    };
  }, [namesKey]);

  return { system, records, creditUnread };
}
