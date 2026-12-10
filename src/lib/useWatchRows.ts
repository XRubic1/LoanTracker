/**
 * Data for the "Clients to watch" list in the new look: the same watch list as the classic dashboard card
 * (copied logic, so the classic card stays untouched).
 */
import { useEffect, useMemo, useState } from 'react';
import { useMotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { aaaDueRemaining } from '@/lib/aaaDues';
import { type BatchRow } from '@/lib/batchPattern';
import { loadBatches, loadOverview, type OverviewData } from '@/lib/clientAnalysisApi';
import { getDaysUntilCancellation, isInsuranceCancellationStatus } from '@/lib/clientInsuranceUtils';
import { fatalClients } from '@/lib/motusAutoCheck';
import { getLoanRemaining } from '@/lib/utils';
import { buildWatchList, nameKey, owedByClient, type Flag, type WatchRow } from '@/lib/watchList';
import type { AaaDue, ClientInsurance, Loan } from '@/types';

const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
/** Insurance cancelling further away than this is not a reason to watch a client yet. */
const INSURANCE_DAYS = 30;

export function useWatchRows(loans: Loan[], aaaDues: AaaDue[], clientInsurance: ClientInsurance[]): WatchRow[] {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const motus = useMotusAutoCheckContext();

  useEffect(() => {
    let live = true;
    Promise.all([loadOverview(), loadBatches().catch(() => ({ batches: [] as BatchRow[] }))])
      .then(([o, b]) => {
        if (!live) return;
        setOverview(o);
        setBatches(b.batches);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const rows = useMemo(() => {
    if (!overview) return [];
    const owed = owedByClient(
      loans.map((l) => ({
        client: l.client,
        hidden: l.hidden,
        paidCount: l.paidCount,
        totalInstallments: l.totalInstallments,
        remaining: getLoanRemaining(l),
      })),
      aaaDues.filter((d) => d.closedAt == null).map((d) => ({ client: d.client, remaining: aaaDueRemaining(d) }))
    );
    const insurance = new Map<string, Flag>();
    for (const c of clientInsurance) {
      if (!isInsuranceCancellationStatus(c.status)) continue;
      const days = getDaysUntilCancellation(c);
      if (days != null && days > INSURANCE_DAYS) continue;
      const gone = days != null && days < 0;
      insurance.set(nameKey(c.client), {
        note:
          days == null
            ? 'Insurance cancellation pending'
            : gone
              ? `Insurance cancelled ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'} ago`
              : `Insurance cancels in ${days} day${days === 1 ? '' : 's'}`,
        short: days == null ? 'Pending' : gone ? `Cancelled ${Math.abs(days)}d ago` : `Cancels ${days}d`,
        urgent: days != null && days <= 3,
        weight: days == null ? 40 : days < 0 ? 85 : days <= 7 ? 65 : 40,
      });
    }
    const accidents = new Map<string, Flag>();
    if (motus) {
      for (const { finding, client } of fatalClients(motus.data, clientInsurance)) {
        accidents.set(nameKey(client), {
          note: `Fatal accident: ${finding.fatalities} ${finding.fatalities === 1 ? 'death' : 'deaths'} in the last 6 months${finding.isNew ? ' (new)' : ''}`,
          short: finding.isNew ? 'Fatal · new' : 'Fatal',
          urgent: finding.isNew,
          weight: finding.isNew ? 100 : 55,
        });
      }
    }
    return buildWatchList({
      accounts: overview.accounts,
      daily: overview.daily,
      months: overview.months,
      batches,
      owed,
      insurance,
      accidents,
      today: todayEt(),
    });
  }, [overview, batches, loans, aaaDues, clientInsurance, motus]);
  return rows;
}
