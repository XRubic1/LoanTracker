/** Read-only trail of who changed what (categories, AI summaries, scoring settings, broker status, syncs, refreshes). */
import { useCallback, useEffect, useState } from 'react';
import { loadAudit, type AuditEntry } from '@/lib/brokerRiskApi';

const KINDS: [string, string][] = [
  ['', 'Everything'],
  ['invoice_category', 'Categories'],
  ['invoice', 'Invoices & AI summaries'],
  ['risk_scoring_config', 'Scoring settings'],
  ['broker', 'Broker status & scores'],
  ['portal_account', 'Syncs'],
];
const short = (v: unknown) => (v == null ? '' : JSON.stringify(v).slice(0, 160));
const when = (iso: string) => new Date(iso).toLocaleString();

export function AuditLog() {
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ total: number; pageSize: number; entries: AuditEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    loadAudit(page, kind).then(setData, (e) => setError(e instanceof Error ? e.message : 'Could not load the audit log.'));
  }, [page, kind]);
  useEffect(load, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <select value={kind} onChange={(e) => { setPage(0); setKind(e.target.value); }} className="rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink">
          {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <span>{data ? `${data.total} entries · entries cannot be edited or deleted` : ''}</span>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">‹</button>
          {page + 1} / {pages}
          <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">›</button>
        </span>
      </div>
      {error && <p className="mt-2 text-sm text-red">{error}</p>}
      <div className="mt-2 overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-[12px] leading-5">
          <thead className="text-[10px] uppercase tracking-wider text-muted"><tr className="border-b border-border"><th className="px-2 py-1 text-left font-normal">When</th><th className="px-2 py-1 text-left font-normal">Who</th><th className="px-2 py-1 text-left font-normal">Action</th><th className="px-2 py-1 text-left font-normal">Item</th><th className="px-2 py-1 text-left font-normal">Before → after</th></tr></thead>
          <tbody>
            {(data?.entries ?? []).map((e) => (
              <tr key={e.id} className="border-t border-border/50 align-top">
                <td className="whitespace-nowrap px-2 text-muted">{when(e.at)}</td>
                <td className="px-2 text-ink">{e.who}</td>
                <td className="px-2 text-ink">{e.action.replace(/_/g, ' ')}</td>
                <td className="max-w-[12rem] truncate px-2 text-muted" title={e.entityId ?? ''}>{e.entityType}{e.entityId ? ` ${e.entityId}` : ''}</td>
                <td className="max-w-[22rem] break-words px-2 text-[11px] text-muted">{short(e.previous)}{e.previous != null && e.next != null ? ' → ' : ''}{short(e.next)}</td>
              </tr>
            ))}
            {data && data.entries.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted">Nothing recorded yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
