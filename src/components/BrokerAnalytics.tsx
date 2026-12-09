/**
 * One broker's payment performance and six-month history. The chart shows two different things, kept apart:
 * invoices PURCHASED in each month (by purchase date, and whether they are paid yet) and PAYMENTS RECEIVED in each
 * month (by payment date). The All / Paid / Unpaid filter changes every figure; a month can be opened to see its invoices.
 */
import { useEffect, useMemo, useState } from 'react';
import { loadBrokerHistory, type HistoryReply } from '@/lib/brokerRiskApi';
import { daysToPay, paymentPerformance, sixMonthSeries, type HistoryRow, type StatusFilter } from '@/lib/brokerAnalytics';
import { formatMoney } from '@/lib/reserveAnalysis';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const monthLabel = (m: string) => new Date(`${m}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const niceDate = (iso: string | null) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : '–');
const pct = (v: number | null) => (v === null ? '–' : `${v}%`);
const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All invoices' },
  { id: 'paid', label: 'Paid' },
  { id: 'unpaid', label: 'Unpaid' },
];

function Stat({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-surface px-3 py-1.5">
      <div className="text-[10px] uppercase tracking-wider text-muted">{k}</div>
      <div className="text-[14px] font-semibold tabular-nums text-ink">{v}</div>
      {sub && <div className="text-[10px] text-muted2">{sub}</div>}
    </div>
  );
}

function InvoiceList({ rows, empty }: { rows: HistoryRow[]; empty: string }) {
  if (rows.length === 0) return <p className="px-3 py-2 text-xs text-muted">{empty}</p>;
  return (
    <div className="max-h-64 overflow-auto">
      <table className="w-full text-[11px] leading-5">
        <thead className="text-[10px] uppercase tracking-wider text-muted">
          <tr><th className="px-2 text-left font-normal">Invoice</th><th className="px-2 text-left font-normal">Client</th><th className="px-2 text-left font-normal">Purchased</th><th className="px-2 text-right font-normal">Amount</th><th className="px-2 text-right font-normal">Balance</th><th className="px-2 text-left font-normal">Paid</th><th className="px-2 text-right font-normal">Days</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.accountId}:${r.invoiceKey}`} className={`border-t ${FAINT}`}>
              <td className="px-2 tabular-nums text-accent">#{r.invoiceNo}</td>
              <td className="max-w-[10rem] truncate px-2 text-muted">{r.clientLabel}</td>
              <td className="px-2 tabular-nums text-muted">{niceDate(r.purchaseDate)}</td>
              <td className="px-2 text-right tabular-nums text-muted">{formatMoney(r.amount)}</td>
              <td className="px-2 text-right tabular-nums text-ink">{r.balance > 0 ? formatMoney(r.balance) : '–'}</td>
              <td className="px-2 tabular-nums text-muted">{r.balance > 0 ? 'unpaid' : niceDate(r.paidDate)}</td>
              <td className="px-2 text-right tabular-nums text-muted">{daysToPay(r) ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Line {
  name: string;
  tone: string;
  values: number[];
}

/** A small line chart, one point per month. Points can be clicked to open that month. Colours come from the text colour classes. */
function LineChart({ months, lines, labels, onPick }: { months: string[]; lines: Line[]; labels?: string[]; onPick: (month: string) => void }) {
  const W = 600;
  const H = 130;
  const L = 28;
  const R = 12;
  const T = 10;
  const B = 22;
  const top = Math.max(1, ...lines.flatMap((l) => l.values));
  const x = (i: number) => (months.length <= 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (months.length - 1));
  const y = (v: number) => T + (1 - v / top) * (H - T - B);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full" role="img" aria-label="Monthly line chart">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y(top * f)} y2={y(top * f)} stroke="rgba(128,128,128,0.25)" strokeDasharray="3 3" />
            <text x={L - 4} y={y(top * f) + 3} textAnchor="end" fontSize="9" fill="rgba(128,128,128,0.9)">{Math.round(top * f * 10) / 10}</text>
          </g>
        ))}
        {lines.map((l) => (
          <g key={l.name} className={l.tone}>
            <polyline fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" points={l.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            {l.values.map((v, i) => (
              <circle key={months[i]} cx={x(i)} cy={y(v)} r="3.5" fill="currentColor" className="cursor-pointer" onClick={() => onPick(months[i])}>
                <title>{`${monthLabel(months[i])}: ${v} ${l.name.toLowerCase()}${labels ? ', ' + labels[i] : ''}`}</title>
              </circle>
            ))}
          </g>
        ))}
        {months.map((m, i) => (
          <text key={m} x={x(i)} y={H - 6} textAnchor="middle" fontSize="10" fill="rgba(128,128,128,0.95)">{monthLabel(m)}</text>
        ))}
      </svg>
      {lines.length > 1 && (
        <div className="flex gap-3 text-[10px] text-muted">
          {lines.map((l) => <span key={l.name} className="flex items-center gap-1"><i className={`inline-block h-0.5 w-3 bg-current ${l.tone}`} />{l.name}</span>)}
        </div>
      )}
    </div>
  );
}

export function BrokerAnalytics({ brokerKey }: { brokerKey: string }) {
  const [data, setData] = useState<HistoryReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [selected, setSelected] = useState<{ month: string; view: 'purchased' | 'payments' } | null>(null);

  useEffect(() => {
    let live = true;
    loadBrokerHistory(brokerKey).then((r) => live && setData(r), (e) => live && setError(e instanceof Error ? e.message : 'Could not load the history.'));
    return () => {
      live = false;
    };
  }, [brokerKey]);

  const series = useMemo(() => (data ? sixMonthSeries(data.rows, filter, data.today) : []), [data, filter]);
  const perf = useMemo(() => (data ? paymentPerformance(data.rows) : null), [data]);
  if (error) return <p className="text-sm text-red">{error}</p>;
  if (!data || !perf) return <p className="text-sm text-muted">Reading the payment history…</p>;
  if (data.rows.length === 0) {
    return <p className="text-sm text-muted">No invoices with a purchase date on record for this broker{data.withoutPurchaseDate ? ` (${data.withoutPurchaseDate} invoices are waiting for a history refresh)` : ''}.</p>;
  }

  const chosen = selected ? series.find((m) => m.month === selected.month) : null;

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 flex items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-label">Payment performance · {perf.total} invoices on record</span>
          {perf.thin && <span className="rounded bg-yellow/15 px-1.5 text-[10px] text-yellow">only {perf.completed} completed payments: treat as a rough guide</span>}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          <Stat k="Avg days to pay" v={perf.avgDays === null ? '–' : String(perf.avgDays)} sub={`over ${perf.completed} paid`} />
          <Stat k="Median days" v={perf.medianDays === null ? '–' : String(perf.medianDays)} />
          <Stat k="Paid ≤ 30 days" v={pct(perf.within30)} />
          <Stat k="Paid ≤ 45 days" v={pct(perf.within45)} />
          <Stat k="Paid ≤ 60 days" v={pct(perf.within60)} />
          <Stat k="Paid after 60" v={pct(perf.after60)} />
          <Stat k="Still outstanding" v={pct(perf.outstandingPct)} sub={`${perf.outstandingCount} · ${formatMoney(perf.outstandingAmount)}`} />
          {perf.paidWithoutDate > 0 && <Stat k="Paid, no date" v={String(perf.paidWithoutDate)} sub="left out of timing" />}
        </div>
        <p className="mt-1 text-[10px] text-muted2">Timing percentages use completed payments only (paid, with a payment date). Days run from the purchase date.</p>
      </div>

      <div>
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-label">Last six months</span>
          <div className="ml-auto flex gap-1 rounded-lg border border-border p-0.5 text-[11px]">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)} className={`rounded px-2.5 py-0.5 ${filter === f.id ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}>{f.label}</button>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-border p-2">
          <div className="text-[10px] font-semibold text-ink">Invoices purchased in the month <span className="font-normal text-muted">(by purchase date)</span></div>
          <LineChart
            months={series.map((m) => m.month)}
            lines={[
              { name: 'Purchased', tone: 'text-accent', values: series.map((m) => m.purchased) },
              ...(filter === 'all'
                ? [
                    { name: 'Paid', tone: 'text-green', values: series.map((m) => m.paid) },
                    { name: 'Unpaid', tone: 'text-yellow', values: series.map((m) => m.unpaid) },
                  ]
                : []),
            ]}
            onPick={(month) => setSelected({ month, view: 'purchased' })}
          />
          <div className="mt-3 text-[10px] font-semibold text-ink">Payments received in the month <span className="font-normal text-muted">(by payment date, any purchase month)</span></div>
          <LineChart
            months={series.map((m) => m.month)}
            lines={[{ name: 'Payments', tone: 'text-accent', values: series.map((m) => m.paymentsReceived) }]}
            labels={series.map((m) => formatMoney(m.paymentsAmount))}
            onPick={(month) => setSelected({ month, view: 'payments' })}
          />
        </div>

        <table className="mt-2 w-full text-[11px] leading-5">
          <thead className="text-[10px] uppercase tracking-wider text-muted">
            <tr>
              <th className="px-2 text-left font-normal">Month</th>
              <th className="border-l border-border px-2 text-right font-normal">Purchased</th><th className="px-2 text-right font-normal">Paid</th><th className="px-2 text-right font-normal">Unpaid</th><th className="px-2 text-right font-normal">% paid</th><th className="px-2 text-right font-normal">Avg days</th>
              <th className="border-l border-border px-2 text-right font-normal">Payments in month</th><th className="px-2 text-right font-normal">Amount</th><th className="px-2 text-right font-normal">Avg days</th>
            </tr>
          </thead>
          <tbody>
            {series.map((m) => (
              <tr key={m.month} className={`border-t ${FAINT} ${selected?.month === m.month ? 'bg-surface' : ''}`}>
                <td className="px-2 text-ink">{monthLabel(m.month)}</td>
                <td className="border-l border-border px-2 text-right tabular-nums"><button type="button" className="text-accent hover:underline" onClick={() => setSelected({ month: m.month, view: 'purchased' })}>{m.purchased}</button></td>
                <td className="px-2 text-right tabular-nums text-muted">{m.paid}</td>
                <td className="px-2 text-right tabular-nums text-muted">{m.unpaid}</td>
                <td className="px-2 text-right tabular-nums text-ink">{pct(m.paidPct)}</td>
                <td className="px-2 text-right tabular-nums text-muted">{m.avgDays ?? '–'}</td>
                <td className="border-l border-border px-2 text-right tabular-nums"><button type="button" className="text-accent hover:underline" onClick={() => setSelected({ month: m.month, view: 'payments' })}>{m.paymentsReceived}</button></td>
                <td className="px-2 text-right tabular-nums text-muted">{formatMoney(m.paymentsAmount)}</td>
                <td className="px-2 text-right tabular-nums text-muted">{m.paymentsAvgDays ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-1 text-[10px] text-muted2">“Avg days” on the left is for the invoices bought that month that have been paid so far; on the right it is for the payments that arrived that month. {data.withoutPurchaseDate > 0 ? `${data.withoutPurchaseDate} invoices without a purchase date are left out.` : ''}</p>

        {chosen && selected && (
          <div className="mt-2 rounded-lg border border-border">
            <div className="flex items-center gap-2 border-b border-border px-3 py-1 text-[11px]">
              <span className="font-semibold text-ink">{monthLabel(chosen.month)}</span>
              <button type="button" onClick={() => setSelected({ month: chosen.month, view: 'purchased' })} className={selected.view === 'purchased' ? 'text-accent' : 'text-muted'}>Purchased ({chosen.cohortRows.length})</button>
              <button type="button" onClick={() => setSelected({ month: chosen.month, view: 'payments' })} className={selected.view === 'payments' ? 'text-accent' : 'text-muted'}>Payments received ({chosen.paymentRows.length})</button>
              <button type="button" onClick={() => setSelected(null)} className="ml-auto text-muted hover:text-ink">Close</button>
            </div>
            <InvoiceList rows={selected.view === 'purchased' ? chosen.cohortRows : chosen.paymentRows} empty="No invoices for this month with the current filter." />
          </div>
        )}
      </div>
    </div>
  );
}
