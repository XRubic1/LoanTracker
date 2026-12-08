/**
 * The BOL check of a batch, one line per invoice. Each opens to show what was read from the rate confirmation (by the
 * reader, and by the AI that double-checked it), what the AI read from the BOL pictures, and how the two compare.
 */
import { useState } from 'react';
import { Badge } from '@/components/Badge';
import type { BolPicture, BolReport, BolStatus, RcRow } from '@/lib/bolCheck';

const STATUS: Record<BolStatus, { label: string; variant: 'ok' | 'due' | 'overdue' | 'closed' }> = {
  matches: { label: 'BOL matches', variant: 'ok' },
  differs: { label: 'BOL differs', variant: 'due' },
  no_bol: { label: 'No BOL', variant: 'closed' },
  rc_incomplete: { label: 'RC incomplete', variant: 'due' },
  unreadable: { label: 'BOL not readable', variant: 'due' },
  failed: { label: 'Not checked', variant: 'due' },
};

const ROW_NOTE: Record<RcRow['status'], string> = {
  agree: 'both agree',
  filled: 'filled by the AI',
  differ: 'they differ: both are used',
  unverified: 'AI answer not on the RC: ignored',
  missing: 'not found',
};
const ROW_TONE: Record<RcRow['status'], string> = { agree: 'text-green', filled: 'text-accent', differ: 'text-yellow', unverified: 'text-yellow', missing: 'text-muted' };

const place = (p?: { city?: string | null; state?: string | null; name?: string | null } | null) => (p ? [p.name, [p.city, p.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || '–' : '–');
const yesNo = (v?: boolean | null) => (v == null ? '–' : v ? 'signed' : 'not signed');

function Picture({ n, p }: { n: number; p: BolPicture }) {
  if (!p.isBol) return <li className="text-muted">Picture {n}: {p.kind ?? 'not a BOL'}, skipped</li>;
  const parts: [string, string][] = [
    ['Shipper', place(p.shipper)],
    ['Consignee', place(p.consignee)],
    ['Shipped', p.shipDate ?? '–'],
    ['Delivered', p.deliveryDate ?? '–'],
    ['Numbers', p.references?.length ? p.references.join(', ') : '–'],
    ['Weight', p.weight ? `${p.weight.toLocaleString('en-US')} lb` : '–'],
    ['Pieces', p.pieces ? String(p.pieces) : '–'],
    ['Goods', p.commodity || '–'],
    ['Signatures', `shipper ${yesNo(p.shipperSigned)}, receiver ${yesNo(p.receiverSigned)}`],
  ];
  return (
    <li>
      <div className="font-medium text-ink">Picture {n}: BOL{p.legible === false ? ' (hard to read)' : ''}</div>
      <dl className="grid grid-cols-[5.5rem_1fr] gap-x-2 text-muted">
        {parts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt>{k}</dt>
            <dd className="text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

export function Report({ r }: { r: BolReport }) {
  return (
    <div className="space-y-2 border-t border-border bg-surface/50 px-6 py-2 text-[11px] leading-5">
      {r.note && <p className="text-yellow">{r.note}</p>}
      {r.rc.length > 0 && (
        <div>
          <div className="font-semibold uppercase tracking-widest text-label">Rate confirmation, double-checked by the AI{r.models?.rc ? ` (${r.models.rc})` : ''}</div>
          <table className="mt-1 w-full table-fixed text-left">
            <thead className="text-muted">
              <tr>
                <th className="w-24 font-normal">Field</th>
                <th className="font-normal">Reader</th>
                <th className="font-normal">AI</th>
                <th className="font-normal">Used</th>
                <th className="w-40 font-normal" />
              </tr>
            </thead>
            <tbody>
              {r.rc.map((row) => (
                <tr key={row.field} className="align-top">
                  <td className="text-muted">{row.field}</td>
                  <td className="break-words pr-2 text-ink">{row.reader}</td>
                  <td className="break-words pr-2 text-ink">{row.ai}</td>
                  <td className="break-words pr-2 text-ink">{row.used}</td>
                  <td className={ROW_TONE[row.status]}>{ROW_NOTE[row.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.pictures.length > 0 && (
        <div>
          <div className="font-semibold uppercase tracking-widest text-label">Read from the BOL pictures{r.models?.bol ? ` (${r.models.bol})` : ''}</div>
          <ul className="mt-1 space-y-1.5">
            {r.pictures.map((p, i) => (
              <Picture key={i} n={i + 1} p={p} />
            ))}
          </ul>
        </div>
      )}
      {(r.status === 'matches' || r.status === 'differs') && (
        <div>
          <div className="font-semibold uppercase tracking-widest text-label">Compared</div>
          {r.findings.length === 0 ? (
            <p className="text-green">Places, dates, numbers, weight and pieces agree wherever both papers show them.</p>
          ) : (
            <ul className="list-disc pl-4">
              {r.findings.map((f, i) => (
                <li key={i} className={f.level === 'warning' ? 'text-red' : 'text-muted'}>
                  {f.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function BolDetails({ reports }: { reports: BolReport[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (reports.length === 0) return null;
  const differs = reports.filter((r) => r.status === 'differs').length;
  const flip = (no: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(no)) next.add(no);
      return next;
    });
  return (
    <details className="border-t border-border">
      <summary className="cursor-pointer px-4 py-1.5 text-xs text-accent">
        BOL check · {reports.length} invoice{reports.length === 1 ? '' : 's'}
        {differs ? ` · ${differs} differ` : ''}
      </summary>
      <div>
        {reports.map((r) => (
          <div key={r.invoiceNo}>
            <button
              type="button"
              aria-expanded={open.has(r.invoiceNo)}
              onClick={() => flip(r.invoiceNo)}
              className="flex w-full items-center gap-2 border-t border-border px-4 py-0.5 text-left text-[11px] leading-5"
            >
              <span className="w-3 text-muted">{open.has(r.invoiceNo) ? '▾' : '▸'}</span>
              <span className="w-14 shrink-0 font-semibold tabular-nums text-ink">#{r.invoiceNo}</span>
              <span className="w-44 shrink-0 truncate text-ink">{r.broker}</span>
              <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge>
              <span className="min-w-0 flex-1 truncate text-muted">{r.findings.find((f) => f.level === 'warning')?.text ?? r.note ?? ''}</span>
            </button>
            {open.has(r.invoiceNo) && <Report r={r} />}
          </div>
        ))}
      </div>
    </details>
  );
}
