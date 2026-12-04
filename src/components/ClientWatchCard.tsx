import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Section } from '@/components/Section';
import { useMotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { aaaDueRemaining } from '@/lib/aaaDues';
import { type BatchRow } from '@/lib/batchPattern';
import { loadBatches, loadOverview, type OverviewData } from '@/lib/clientAnalysisApi';
import { getDaysUntilCancellation, isInsuranceCancellationStatus } from '@/lib/clientInsuranceUtils';
import { fatalClients } from '@/lib/motusAutoCheck';
import { getLoanRemaining } from '@/lib/utils';
import { buildWatchList, nameKey, owedByClient, type Flag } from '@/lib/watchList';
import type { AaaDue, ClientInsurance, Loan } from '@/types';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const SHOWN = 10;
/** Insurance cancelling further away than this is not a reason to watch a client yet. */
const INSURANCE_DAYS = 30;

interface Props {
  loans: Loan[];
  aaaDues: AaaDue[];
  clientInsurance: ClientInsurance[];
  onOpenClient?: (name: string) => void;
}

/** A small coloured tag; the full sentence is the tooltip. */
function Chip({ children, title, tone }: { children: ReactNode; title?: string; tone: 'red' | 'amber' | 'blue' }) {
  const color =
    tone === 'red' ? 'bg-red/15 text-red' : tone === 'amber' ? 'bg-yellow/15 text-yellow' : 'bg-accent/15 text-accent';
  return (
    <span title={title} className={`inline-block whitespace-nowrap rounded px-1.5 py-px text-[11px] font-medium ${color}`}>
      {children}
    </span>
  );
}

/**
 * Dashboard: clients that need a look, one short row each. Columns: A/R falling, credit limit, batches slowing,
 * insurance, fatal accident, and what the client owes on a loan or fuel. Hidden when nothing is wrong (or when this
 * user cannot read the client analysis data).
 */
export function ClientWatchCard({ loans, aaaDues, clientInsurance, onOpenClient }: Props) {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [showAll, setShowAll] = useState(false);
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
      });
    }
    const accidents = new Map<string, Flag>();
    if (motus) {
      for (const { finding, client } of fatalClients(motus.data, clientInsurance)) {
        accidents.set(nameKey(client), {
          note: `Fatal accident: ${finding.fatalities} ${finding.fatalities === 1 ? 'death' : 'deaths'} in the last 6 months${finding.isNew ? ' (new)' : ''}`,
          short: finding.isNew ? 'Fatal · new' : 'Fatal',
          urgent: finding.isNew,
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

  if (rows.length === 0) return null;
  const acc = motus?.data.accidents;
  const shown = showAll ? rows : rows.slice(0, SHOWN);

  return (
    <Section title="Clients to watch" count={rows.length} noPadding>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="text-[11px] text-muted">
              <th className="px-4 py-1.5 text-left font-medium">Client</th>
              <th className="px-2 py-1.5 text-right font-medium">A/R</th>
              <th className="px-2 py-1.5 text-left font-medium">A/R 30 days</th>
              <th className="px-2 py-1.5 text-left font-medium">Batches</th>
              <th className="px-2 py-1.5 text-left font-medium">Insurance</th>
              <th className="px-2 py-1.5 text-left font-medium">Accident</th>
              <th className="px-4 py-1.5 text-right font-medium">Owes us</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-4 py-1 font-medium text-ink">
                  {onOpenClient ? (
                    <button type="button" onClick={() => onOpenClient(r.label)} className="text-left hover:text-accent hover:underline" title={`Open ${r.label}`}>
                      {r.label}
                    </button>
                  ) : (
                    r.label
                  )}
                </td>
                <td className="px-2 py-1 text-right tabular-nums text-muted">{r.balance != null ? money(r.balance) : '—'}</td>
                <td className="px-2 py-1">
                  <span className="flex flex-wrap gap-1">
                    {r.arShort && (
                      <Chip tone="red" title={r.arNote ?? undefined}>
                        📉 {r.arShort}
                      </Chip>
                    )}
                    {r.limitShort && (
                      <Chip tone="red" title={r.limitNote ?? undefined}>
                        {r.limitShort}
                      </Chip>
                    )}
                  </span>
                </td>
                <td className="px-2 py-1">
                  {r.batchShort && (
                    <Chip tone="amber" title={r.batch.note ?? undefined}>
                      📦 {r.batchShort}
                    </Chip>
                  )}
                </td>
                <td className="px-2 py-1">
                  {r.insurance && (
                    <Chip tone="red" title={r.insurance.note}>
                      🛡 {r.insurance.short}
                    </Chip>
                  )}
                </td>
                <td className="px-2 py-1">
                  {r.accident && (
                    <Chip tone="red" title={r.accident.note}>
                      ⚠ {r.accident.short}
                    </Chip>
                  )}
                </td>
                <td className="px-4 py-1 text-right text-xs tabular-nums text-ink">
                  {r.owes.loan > 0 && <div title="Still owed on active loans">Loan {money(r.owes.loan)}</div>}
                  {r.owes.fuel > 0 && <div title="Open fuel / AAA payments">Fuel {money(r.owes.fuel)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {acc && (
        <p className={`border-t border-border px-4 py-1.5 text-[11px] ${acc.error || acc.checked === 0 ? 'text-red' : 'text-muted'}`}>
          {acc.error
            ? `Accidents could not be read: ${acc.error}`
            : acc.checked === 0
              ? 'Accidents have not been checked yet. Press "Check accidents" on Client Insurance.'
              : `Accidents checked for ${acc.checked} client${acc.checked === 1 ? '' : 's'}, last ${new Date(acc.last as string).toLocaleDateString('en-US')}.`}
        </p>
      )}
      {rows.length > SHOWN && (
        <button type="button" onClick={() => setShowAll((v) => !v)} className="w-full border-t border-border px-4 py-2 text-xs text-accent hover:underline">
          {showAll ? 'Show fewer' : `Show all ${rows.length}`}
        </button>
      )}
    </Section>
  );
}
