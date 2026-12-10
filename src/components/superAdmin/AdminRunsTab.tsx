/** Super Admin: what the automatic runs have done: the schedule, the last 14 days, every run, and what is pooled so far. */
import { useCallback, useEffect, useState } from 'react';
import { loadAdminRuns, type AdminRunsReply } from '@/lib/brokerRiskApi';
import { HourlyRunsTable } from './HourlyRunsTable';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '–');
const num = (n: number) => n.toLocaleString('en-US');
const FAINT = 'border-[rgba(128,128,128,0.16)]';

function Stat({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-surface px-3 py-1.5">
      <div className="text-[10px] uppercase tracking-wider text-label">{k}</div>
      <div className={`text-sm font-semibold tabular-nums ${tone ?? 'text-ink'}`}>{v}</div>
    </div>
  );
}

export function AdminRunsTab() {
  const [data, setData] = useState<AdminRunsReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [trigger, setTrigger] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    loadAdminRuns(page, trigger, status)
      .then((r) => {
        setData(r);
        setError(null);
      }, (e) => setError(e instanceof Error ? e.message : 'Could not load the runs.'))
      .finally(() => setLoading(false));
  }, [page, trigger, status]);
  useEffect(load, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-base font-semibold text-ink">Automatic runs</h1>
        <span className="text-xs text-muted">Every sync across all teams. Reads only the run log; it does not start anything.</span>
        <button type="button" onClick={load} disabled={loading} className="ml-auto rounded border border-border px-2.5 py-1 text-xs text-ink hover:bg-surface disabled:opacity-50">{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {error && <p className="text-sm text-red">{error}</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            <Stat k="Nightly sync" v={data.nightlyEnabled ? 'on' : 'off'} tone={data.nightlyEnabled ? 'text-green' : 'text-yellow'} />
            <Stat k="Clients" v={num(data.pooled.clients)} />
            <Stat k="Never synced" v={num(data.pooled.neverSynced)} tone={data.pooled.neverSynced ? 'text-yellow' : undefined} />
            <Stat k="Aging invoices" v={num(data.pooled.agingInvoices)} />
            <Stat k="History invoices" v={num(data.pooled.historyInvoices)} />
            <Stat k="No purchase date" v={num(data.pooled.missingPurchaseDate)} tone={data.pooled.missingPurchaseDate ? 'text-yellow' : undefined} />
            <Stat k="Brokers scored" v={num(data.pooled.brokersScored)} />
          </div>

          <section>
            <h2 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-label">Schedule (Supabase cron)</h2>
            {data.cron === null ? (
              <p className="text-xs text-muted">The schedule list is not available yet ({data.cronError ?? 'unknown'}). Apply the latest migration to see it.</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-[12px] leading-5">
                  <thead className="text-[10px] uppercase tracking-wider text-muted"><tr className="border-b border-border"><th className="px-2 py-1 text-left font-normal">Job</th><th className="px-2 py-1 text-left font-normal">Schedule (UTC)</th><th className="px-2 py-1 text-left font-normal">On</th><th className="px-2 py-1 text-left font-normal">Last run</th><th className="px-2 py-1 text-left font-normal">Result</th><th className="px-2 py-1 text-right font-normal">Runs 24h</th><th className="px-2 py-1 text-right font-normal">Failed 24h</th></tr></thead>
                  <tbody>
                    {data.cron.map((c) => (
                      <tr key={c.id} className={`border-t ${FAINT}`}>
                        <td className="px-2 text-ink">{c.name || `job ${c.id}`}</td>
                        <td className="px-2 font-mono text-[11px] text-muted">{c.schedule}</td>
                        <td className={`px-2 ${c.active ? 'text-green' : 'text-yellow'}`}>{c.active ? 'yes' : 'paused'}</td>
                        <td className="whitespace-nowrap px-2 text-muted">{when(c.lastStart)}</td>
                        <td className={`max-w-[18rem] truncate px-2 ${c.lastStatus === 'failed' ? 'text-red' : 'text-muted'}`} title={c.lastMessage ?? ''}>{c.lastStatus ?? 'never'}</td>
                        <td className="px-2 text-right tabular-nums text-muted">{c.runs24h}</td>
                        <td className={`px-2 text-right tabular-nums ${c.failed24h ? 'text-red' : 'text-muted'}`}>{c.failed24h}</td>
                      </tr>
                    ))}
                    {data.cron.length === 0 && <tr><td colSpan={7} className="px-3 py-4 text-center text-muted">No scheduled jobs.</td></tr>}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-1 text-[11px] text-muted2">For jobs that call a function, “succeeded” only means the request was sent. The client runs below show what the function actually did.</p>
          </section>

          <section>
            <h2 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-label">Last 14 days</h2>
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-[12px] leading-5">
                <thead className="text-[10px] uppercase tracking-wider text-muted"><tr className="border-b border-border"><th className="px-2 py-1 text-left font-normal">Day (UTC)</th><th className="px-2 py-1 text-right font-normal">Automatic</th><th className="px-2 py-1 text-right font-normal">Manual</th><th className="px-2 py-1 text-right font-normal">OK</th><th className="px-2 py-1 text-right font-normal">Failed</th><th className="px-2 py-1 text-right font-normal">Invoices read</th><th className="px-2 py-1 text-right font-normal">Added</th><th className="px-2 py-1 text-right font-normal">Updated</th><th className="px-2 py-1 text-right font-normal">Removed</th></tr></thead>
                <tbody>
                  {data.days.map((d) => (
                    <tr key={d.day} className={`border-t ${FAINT}`}>
                      <td className="px-2 text-ink">{d.day}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{d.auto}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{d.manual}</td>
                      <td className="px-2 text-right tabular-nums text-green">{d.ok}</td>
                      <td className={`px-2 text-right tabular-nums ${d.failed ? 'text-red' : 'text-muted'}`}>{d.failed}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{num(d.read)}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{num(d.added)}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{num(d.updated)}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{num(d.removed)}</td>
                    </tr>
                  ))}
                  {data.days.length === 0 && <tr><td colSpan={9} className="px-3 py-4 text-center text-muted">No runs in the last 14 days.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <HourlyRunsTable />

          <section>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <h2 className="text-[10px] font-semibold uppercase tracking-wider text-label">Every client run</h2>
              <select value={trigger} onChange={(e) => { setPage(0); setTrigger(e.target.value); }} className="rounded border border-border bg-surface px-2 py-0.5 text-[12px] text-ink">
                <option value="">Automatic + manual</option><option value="cron">Automatic (nightly)</option><option value="manual">Manual</option><option value="refresh">Broker refresh</option>
              </select>
              <select value={status} onChange={(e) => { setPage(0); setStatus(e.target.value); }} className="rounded border border-border bg-surface px-2 py-0.5 text-[12px] text-ink">
                <option value="">Any result</option><option value="ok">OK</option><option value="failed">Failed</option><option value="running">Running</option>
              </select>
              <span>{num(data.total)} runs</span>
              <span className="ml-auto flex items-center gap-1">
                <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Prev</button>
                {page + 1} / {pages}
                <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Next</button>
              </span>
            </div>
            <div className={`overflow-x-auto rounded-xl border border-border ${loading ? 'opacity-60' : ''}`}>
              <table className="w-full text-[12px] leading-5">
                <thead className="text-[10px] uppercase tracking-wider text-muted"><tr className="border-b border-border"><th className="px-2 py-1 text-left font-normal">Started</th><th className="px-2 py-1 text-left font-normal">Client</th><th className="px-2 py-1 text-left font-normal">Team</th><th className="px-2 py-1 text-left font-normal">Type</th><th className="px-2 py-1 text-left font-normal">Result</th><th className="px-2 py-1 text-right font-normal">Read</th><th className="px-2 py-1 text-right font-normal">+ / ~ / −</th><th className="px-2 py-1 text-left font-normal">Problem</th></tr></thead>
                <tbody>
                  {data.runs.map((r) => (
                    <tr key={r.id} className={`border-t ${FAINT}`}>
                      <td className="whitespace-nowrap px-2 text-muted">{when(r.startedAt)}</td>
                      <td className="max-w-[14rem] truncate px-2 text-ink" title={r.client}>{r.client || '–'}</td>
                      <td className="max-w-[10rem] truncate px-2 text-muted" title={r.team}>{r.team || '–'}</td>
                      <td className="px-2 text-muted">{r.trigger === 'cron' ? 'nightly' : r.trigger}</td>
                      <td className={`px-2 ${r.status === 'ok' ? 'text-green' : r.status === 'failed' ? 'text-red' : 'text-yellow'}`}>{r.status}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{num(r.read)}</td>
                      <td className="whitespace-nowrap px-2 text-right tabular-nums text-muted">{r.added} / {r.updated} / {r.removed}</td>
                      <td className="max-w-[22rem] truncate px-2 text-red" title={r.error ?? ''}>{r.error ?? ''}</td>
                    </tr>
                  ))}
                  {data.runs.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted">No runs recorded yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
