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
const SHOWN = 5;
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

  if (rows.length === 0) return null;
  const acc = motus?.data.accidents;
  const shown = showAll ? rows : rows.slice(0, SHOWN);

  return (
    <Section title="Clients to watch" count={rows.length} noPadding>
      <ul className={showAll ? 'max-h-96 overflow-y-auto' : ''}>
        {shown.map((r) => {
          const bar = r.level === 'urgent' ? 'bg-red' : r.level === 'high' ? 'bg-yellow' : 'bg-border';
          return (
            <li key={r.id} className="flex items-center gap-2 border-t border-border py-1 pr-3 first:border-t-0">
              <span className={`h-5 w-1 shrink-0 rounded-r ${bar}`} title={r.level === 'urgent' ? 'Urgent' : r.level === 'high' ? 'High' : 'Watch'} />
              <div className="w-44 shrink-0 truncate text-sm font-medium text-ink">
                {onOpenClient ? (
                  <button type="button" onClick={() => onOpenClient(r.label)} className="max-w-full truncate text-left hover:text-accent hover:underline" title={`Open ${r.label}`}>
                    {r.label}
                  </button>
                ) : (
                  r.label
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                {r.accident && <Chip tone="red" title={r.accident.note}>⚠ {r.accident.short}</Chip>}
                {r.insurance && <Chip tone="red" title={r.insurance.note}>🛡 {r.insurance.short}</Chip>}
                {r.salesShort && <Chip tone="red" title={r.salesNote ?? undefined}>📉 {r.salesShort}</Chip>}
                {r.limitShort && <Chip tone="red" title={r.limitNote ?? undefined}>{r.limitShort}</Chip>}
                {r.batchShort && <Chip tone="amber" title={r.batch.note ?? undefined}>📦 {r.batchShort}</Chip>}
                {r.owes.loan + r.owes.fuel > 0 && (
                  <Chip tone="blue" title={`Owes us: loan ${money(r.owes.loan)}, fuel ${money(r.owes.fuel)}`}>
                    Owes {money(r.owes.loan + r.owes.fuel)}
                  </Chip>
                )}
              </div>
              <span className="shrink-0 text-xs tabular-nums text-muted" title="A/R balance">{r.balance != null ? money(r.balance) : '—'}</span>
            </li>
          );
        })}
      </ul>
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
