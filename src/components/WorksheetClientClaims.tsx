import { useOpenClaims } from '@/hooks/useOpenClaims';
import { anyOnHold, claimLine, claimTotal, openClaimsFor } from '@/lib/brokerClaims';

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Broker claims against a client, for the worksheet: in the entry form (banner) and in the table (compact). Nothing is drawn when there are none. */
export function WorksheetClientClaims({ clientId, variant = 'banner' }: { clientId: number | null | undefined; variant?: 'banner' | 'compact' }) {
  const all = useOpenClaims();
  const mine = clientId ? openClaimsFor(all, clientId) : [];
  if (mine.length === 0) return null;
  const total = claimTotal(mine);
  const hold = anyOnHold(mine);

  if (variant === 'compact') {
    return (
      <p className="mx-auto max-w-[260px] rounded border border-red/25 bg-tag-overdue/80 px-2 py-1 text-center text-[11px] font-medium leading-snug text-tag-overdue-fg" title={mine.map(claimLine).join('\n')}>
        Broker claim{mine.length > 1 ? `s (${mine.length})` : ''}{total > 0 ? ` ${usd(total)}` : ''}{hold ? ' · account on hold' : ''}
      </p>
    );
  }
  return (
    <div role="alert" className="w-full rounded-lg border-2 border-red/35 bg-tag-overdue px-3 py-3 shadow-sm">
      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-tag-overdue-fg">
        Broker claim{mine.length > 1 ? 's' : ''}{total > 0 ? ` · ${usd(total)}` : ''}{hold ? ' · account on hold' : ''}
      </p>
      <ul className="space-y-1">
        {mine.map((c) => (
          <li key={c.id} className="text-[13px] leading-snug text-ink">
            <span className="font-medium">{claimLine(c)}</span>
            <span className="text-muted2"> · since {c.claimDate}</span>
            {c.note && <span className="block text-[12px] text-muted2">{c.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
