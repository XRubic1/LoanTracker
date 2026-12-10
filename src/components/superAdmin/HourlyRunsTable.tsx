/** Super Admin > Automatic runs: the hourly checks (Mon-Fri, Skopje business hours), one row per client per check; click a row for the invoices it touched. */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { loadHourlyRuns, type HourlyInvoice, type HourlyRunsReply } from '@/lib/brokerRiskApi';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '–');
const num = (n: number) => n.toLocaleString('en-US');
const money = (n: number | null) => (n == null ? '–' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
const FAINT = 'border-[rgba(128,128,128,0.16)]';
const TH = 'px-2 py-1 font-normal';

const KIND: Record<HourlyInvoice['kind'], { text: string; tone: string }> = {
  paid: { text: 'Paid, left open list', tone: 'text-green' },
  balance: { text: 'Balance changed', tone: 'text-yellow' },
  unchanged: { text: 'No change in portal', tone: 'text-muted' },
  not_open: { text: 'Not an open invoice here', tone: 'text-muted' },
  not_found: { text: 'Portal did not return it', tone: 'text-red' },
  skipped: { text: 'Over the hourly limit', tone: 'text-yellow' },
};

function Stat({ k, v, tone }: { k: string; v: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-surface px-3 py-1.5">
      <div className="text-[10px] uppercase tracking-wider text-label">{k}</div>
      <div className={`text-sm font-semibold tabular-nums ${tone ?? 'text-ink'}`}>{v}</div>
    </div>
  );
}

export function HourlyRunsTable() {
  const [data, setData] = useState<HourlyRunsReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState('');
  const [onlyChanges, setOnlyChanges] = useState(true);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    loadHourlyRuns(page, status, onlyChanges)
      .then((r) => { setData(r); setError(null); }, (e) => setError(e instanceof Error ? e.message : 'Could not load the hourly runs.'))
      .finally(() => setLoading(false));
  }, [page, status, onlyChanges]);
  useEffect(load, [load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
        <h2 className="text-[10px] font-semibold uppercase tracking-wider text-label">Hourly runs</h2>
        <span>Mon-Fri 08:00-17:59 Skopje. Payments and charge backs from the last 3 days, and new batches.</span>
        <label className="flex items-center gap-1"><input type="checkbox" checked={onlyChanges} onChange={(e) => { setPage(0); setOnlyChanges(e.target.checked); }} />Only checks where something happened</label>
        <select value={status} onChange={(e) => { setPage(0); setStatus(e.target.value); }} className="rounded border border-border bg-surface px-2 py-0.5 text-[12px] text-ink">
          <option value="">Any result</option><option value="ok">OK</option><option value="failed">Failed</option>
        </select>
        <span>{data ? `${num(data.total)} checks` : ''}</span>
        <button type="button" onClick={load} disabled={loading} className="rounded border border-border px-2 py-0.5 text-ink hover:bg-surface disabled:opacity-50">{loading ? 'Loading…' : 'Refresh'}</button>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Prev</button>
          {page + 1} / {pages}
          <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Next</button>
        </span>
      </div>
      {error && <p className="text-sm text-red">{error}</p>}
      {data && (
        <>
          <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Stat k="Hourly check" v={data.hourlyEnabled ? 'on' : 'off'} tone={data.hourlyEnabled ? 'text-green' : 'text-yellow'} />
            <Stat k="Checks, 24h" v={num(data.last24.checks)} />
            <Stat k="Failed, 24h" v={num(data.last24.failed)} tone={data.last24.failed ? 'text-red' : undefined} />
            <Stat k="Paid, 24h" v={num(data.last24.paid)} />
            <Stat k="Balance changed, 24h" v={num(data.last24.balanceChanged)} />
            <Stat k="Client syncs, 24h" v={num(data.last24.synced)} />
          </div>
          <div className={`overflow-x-auto rounded-xl border border-border ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full text-[12px] leading-5">
              <thead className="text-[10px] uppercase tracking-wider text-muted">
                <tr className="border-b border-border">
                  <th className={`${TH} text-left`}>Started</th><th className={`${TH} text-left`}>Client</th><th className={`${TH} text-left`}>Team</th><th className={`${TH} text-left`}>Result</th>
                  <th className={`${TH} text-right`} title="Reserve report lines read">Report lines</th><th className={`${TH} text-right`} title="Invoices with a payment or charge back">Moved</th>
                  <th className={`${TH} text-right`} title="Looked up again in the portal">Re-read</th><th className={`${TH} text-right`}>Paid</th><th className={`${TH} text-right`}>Balance changed</th>
                  <th className={`${TH} text-right`} title="Batches in the last 7 days / new since the last check">Batches</th><th className={`${TH} text-left`} title="A new batch triggered a full client sync: read, added / updated / removed">Client sync</th><th className={`${TH} text-left`}>Problem</th>
                </tr>
              </thead>
              <tbody>
                {data.runs.map((r) => {
                  const detail = r.invoices.length > 0 || r.newBatchNos.length > 0;
                  return (
                    <Fragment key={r.id}>
                      <tr className={`border-t ${FAINT} ${detail ? 'cursor-pointer hover:bg-surface' : ''}`} onClick={() => detail && setOpen(open === r.id ? null : r.id)}>
                        <td className="whitespace-nowrap px-2 text-muted">{detail ? (open === r.id ? '▾ ' : '▸ ') : ''}{when(r.startedAt)}</td>
                        <td className="max-w-[14rem] truncate px-2 text-ink" title={r.client}>{r.client || '–'}</td>
                        <td className="max-w-[10rem] truncate px-2 text-muted" title={r.team}>{r.team || '–'}</td>
                        <td className={`px-2 ${r.status === 'ok' ? 'text-green' : 'text-red'}`}>{r.status}</td>
                        <td className="px-2 text-right tabular-nums text-muted">{num(r.reportRows)}</td>
                        <td className="px-2 text-right tabular-nums text-muted">{num(r.invoicesMoved)}</td>
                        <td className="px-2 text-right tabular-nums text-muted">{num(r.reread)}</td>
                        <td className={`px-2 text-right tabular-nums ${r.paid ? 'text-green' : 'text-muted'}`}>{num(r.paid)}</td>
                        <td className={`px-2 text-right tabular-nums ${r.balanceChanged ? 'text-yellow' : 'text-muted'}`}>{num(r.balanceChanged)}</td>
                        <td className="whitespace-nowrap px-2 text-right tabular-nums text-muted">{r.batchesListed} / <span className={r.newBatches && !r.firstCheck ? 'text-yellow' : ''}>{r.firstCheck ? `${r.batchesListed} first` : r.newBatches}</span></td>
                        <td className="whitespace-nowrap px-2 text-muted">{r.synced ? `${num(r.syncRead)}: ${r.syncAdded} / ${r.syncUpdated} / ${r.syncRemoved}` : '–'}</td>
                        <td className="max-w-[18rem] truncate px-2 text-red" title={r.error ?? ''}>{r.error ?? ''}</td>
                      </tr>
                      {open === r.id && (
                        <tr className={`border-t ${FAINT} bg-surface`}>
                          <td colSpan={12} className="px-3 py-2">
                            {r.newBatchNos.length > 0 && <p className="mb-1 text-muted">{r.firstCheck ? 'Batches recorded on this first check' : 'New batches'}: {r.newBatchNos.join(', ')}</p>}
                            {r.invoices.length > 0 && (
                              <table className="w-full text-[12px] leading-5">
                                <thead className="text-[10px] uppercase tracking-wider text-muted"><tr><th className={`${TH} text-left`}>Invoice</th><th className={`${TH} text-left`}>Broker</th><th className={`${TH} text-left`}>What happened</th><th className={`${TH} text-right`}>Balance before</th><th className={`${TH} text-right`}>Balance now</th><th className={`${TH} text-left`}>Last payment</th><th className={`${TH} text-left`}>Charge back</th></tr></thead>
                                <tbody>
                                  {r.invoices.map((i) => (
                                    <tr key={i.invoiceKey} className={`border-t ${FAINT}`}>
                                      <td className="px-2 text-ink">{i.invoiceNo || i.invoiceKey}</td>
                                      <td className="max-w-[16rem] truncate px-2 text-muted" title={i.broker}>{i.broker || '–'}</td>
                                      <td className={`px-2 ${KIND[i.kind].tone}`}>{KIND[i.kind].text}</td>
                                      <td className="px-2 text-right tabular-nums text-muted">{money(i.before)}</td>
                                      <td className="px-2 text-right tabular-nums text-ink">{money(i.after)}</td>
                                      <td className="px-2 text-muted">{i.paidDate ?? '–'}</td>
                                      <td className={`px-2 ${i.chargeback ? 'text-red' : 'text-muted'}`}>{i.chargeback ? 'yes' : '–'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {data.runs.length === 0 && <tr><td colSpan={12} className="px-3 py-6 text-center text-muted">{data.hourlyEnabled ? 'No hourly checks recorded yet.' : 'The hourly check is off, so nothing has been recorded.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
