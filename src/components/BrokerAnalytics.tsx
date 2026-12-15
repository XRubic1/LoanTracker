/**
 * One broker's payment behaviour in plain words: a one-sentence summary, how fast invoices get paid, and a six-month view of
 * what was bought and what was paid. Two different things are kept apart: invoices BOUGHT in a month (by purchase date) and
 * money RECEIVED in a month (by payment date). A month can be opened to see its invoices.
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

interface Bar {
  month: string;
  parts: { value: number; tone: string }[];
  label: string;
}

/** Bars, one per month, stacked by tone. The number above each bar is the month's total; click a bar to open the month. */
function BarChart({ bars, format, onPick }: { bars: Bar[]; format: (n: number) => string; onPick: (month: string) => void }) {
  const W = 600;
  const H = 150;
  const T = 18;
  const B = 22;
  const top = Math.max(1, ...bars.map((b) => b.parts.reduce((a, p) => a + p.value, 0)));
  const slot = W / Math.max(1, bars.length);
  const bw = Math.min(56, slot * 0.6);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Monthly bars">
      <line x1={0} x2={W} y1={H - B} y2={H - B} stroke="rgba(128,128,128,0.35)" />
      {bars.map((b, i) => {
        const total = b.parts.reduce((a, p) => a + p.value, 0);
        const cx = slot * i + slot / 2;
        let y = H - B;
        return (
          <g key={b.month} className="cursor-pointer" onClick={() => onPick(b.month)}>
            <title>{b.label}</title>
            {b.parts.map((p, k) => {
              const h = (p.value / top) * (H - T - B);
              y -= h;
              return h > 0 ? <rect key={k} x={cx - bw / 2} y={y} width={bw} height={h} rx={2} fill="currentColor" className={p.tone} /> : null;
            })}
            <text x={cx} y={y - 4} textAnchor="middle" fontSize="11" fontWeight="600" fill="currentColor" className="text-ink">{total > 0 ? format(total) : '–'}</text>
            <text x={cx} y={H - 6} textAnchor="middle" fontSize="11" fill="rgba(128,128,128,0.95)">{monthLabel(b.month)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Legend({ items }: { items: { name: string; tone: string }[] }) {
  return (
    <div className="flex flex-wrap gap-3 text-[11px] text-muted">
      {items.map((l) => <span key={l.name} className="flex items-center gap-1"><i className={`inline-block h-2.5 w-2.5 rounded-sm bg-current ${l.tone}`} />{l.name}</span>)}
    </div>
  );
}

const VERDICT: Record<string, { text: string; box: string; dot: string }> = {
  low: { text: 'Good payer', box: 'border-green/40 bg-green/10', dot: 'bg-green' },
  moderate: { text: 'Okay payer', box: 'border-yellow/40 bg-yellow/10', dot: 'bg-yellow' },
  elevated: { text: 'Slow payer: keep an eye on it', box: 'border-red/40 bg-red/10', dot: 'bg-red' },
  high: { text: 'Risky payer', box: 'border-red/50 bg-red/15', dot: 'bg-red' },
};

/** A big number with a one-word rating, so it reads at a glance. */
function Big({ label, value, note, tone }: { label: string; value: string; note?: string; tone: 'green' | 'yellow' | 'red' | 'ink' }) {
  const c = { green: 'text-green', yellow: 'text-yellow', red: 'text-red', ink: 'text-ink' }[tone];
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3">
      <div className="text-[12px] text-muted">{label}</div>
      <div className={`text-2xl font-bold tabular-nums leading-tight ${c}`}>{value}</div>
      {note && <div className={`text-[12px] font-medium ${c}`}>{note}</div>}
    </div>
  );
}

/** One bar split by how long paid invoices took. */
function SpeedBar({ perf }: { perf: { within30: number | null; within45: number | null; within60: number | null; after60: number | null } }) {
  const a = perf.within30 ?? 0;
  const b = Math.max(0, (perf.within45 ?? 0) - a);
  const c = Math.max(0, (perf.within60 ?? 0) - (perf.within45 ?? 0));
  const d = perf.after60 ?? 0;
  const segs = [
    { name: 'Within 30 days', v: a, tone: 'bg-green' },
    { name: '31–45 days', v: b, tone: 'bg-accent' },
    { name: '46–60 days', v: c, tone: 'bg-yellow' },
    { name: 'Over 60 days', v: d, tone: 'bg-red' },
  ];
  return (
    <div>
      <div className="flex h-4 overflow-hidden rounded-full bg-border">
        {segs.map((x) => x.v > 0 && <div key={x.name} className={x.tone} style={{ width: `${x.v}%` }} title={`${x.name}: ${x.v}%`} />)}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-muted">
        {segs.map((x) => <span key={x.name} className="flex items-center gap-1.5"><i className={`inline-block h-2.5 w-2.5 rounded-sm ${x.tone}`} /><b className="tabular-nums text-ink">{x.v}%</b> {x.name}</span>)}
      </div>
    </div>
  );
}

export function BrokerAnalytics({ brokerKey, score, classKey, classLabel }: { brokerKey: string; score: number | null; classKey?: string; classLabel?: string }) {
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
  const clients = [...data.rows.reduce((m, r) => {
    const c = m.get(r.clientLabel) ?? { name: r.clientLabel, invoices: 0, unpaid: 0, unpaidAmount: 0, days: [] as number[] };
    c.invoices += 1;
    if (r.balance > 0) {
      c.unpaid += 1;
      c.unpaidAmount += r.balance;
    }
    const d = daysToPay(r);
    if (d !== null) c.days.push(d);
    return m.set(r.clientLabel, c);
  }, new Map<string, { name: string; invoices: number; unpaid: number; unpaidAmount: number; days: number[] }>()).values()].sort((x, y) => y.unpaidAmount - x.unpaidAmount || y.invoices - x.invoices);

  return (
    <div className="space-y-5">
      {(() => {
        const v = VERDICT[classKey ?? ''];
        const days = perf.avgDays;
        const daysTone = days === null ? 'ink' : days <= 30 ? 'green' : days <= 45 ? 'yellow' : 'red';
        const daysNote = days === null ? undefined : days <= 30 ? 'Fast' : days <= 45 ? 'Normal' : days <= 60 ? 'Slow' : 'Very slow';
        const within45 = perf.within45;
        const lateTone = within45 === null ? 'ink' : within45 >= 80 ? 'green' : within45 >= 60 ? 'yellow' : 'red';
        const owes = perf.outstandingCount > 0;
        return (
          <>
            <div className={`flex items-center gap-4 rounded-xl border px-5 py-4 ${v?.box ?? 'border-border bg-surface'}`}>
              <div className="text-4xl font-bold tabular-nums text-ink">{score ?? '–'}</div>
              <div>
                <div className="flex items-center gap-2 text-lg font-semibold text-ink"><i className={`inline-block h-3 w-3 rounded-full ${v?.dot ?? 'bg-muted'}`} />{v?.text ?? classLabel ?? 'Not enough data yet'}</div>
                <div className="text-[12px] text-muted">Score out of 100 · {perf.total} invoices</div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Big label="Pays in about" value={days === null ? '–' : `${days} days`} note={daysNote} tone={daysTone} />
              <Big label="Paid within 45 days" value={pct(within45)} note={within45 === null ? undefined : within45 >= 80 ? 'Mostly on time' : within45 >= 60 ? 'Sometimes late' : 'Often late'} tone={lateTone} />
              <Big label="Unpaid right now" value={owes ? formatMoney(perf.outstandingAmount) : '$0'} note={owes ? `${perf.outstandingCount} invoice${perf.outstandingCount === 1 ? '' : 's'}` : 'Nothing open'} tone={owes ? 'yellow' : 'green'} />
            </div>
            {perf.avgDays !== null && <SpeedBar perf={perf} />}
            {perf.thin && <p className="text-[12px] text-yellow">Only {perf.completed} paid invoices so far, so this is a rough guide.</p>}
          </>
        );
      })()}

      <div>
        <div className="mb-1.5 flex flex-wrap items-end justify-between gap-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-label">Last six months</div>
          <div className="flex gap-1 rounded-lg border border-border p-0.5 text-[12px]">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)} className={`rounded px-2.5 py-0.5 ${filter === f.id ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}>{f.label}</button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          <div className="rounded-lg border border-border p-3">
            <div className="text-[13px] font-semibold text-ink">Invoices bought each month</div>
            <BarChart
              bars={series.map((m) => ({
                month: m.month,
                parts: filter === 'unpaid' ? [{ value: m.unpaid, tone: 'text-yellow' }] : filter === 'paid' ? [{ value: m.paid, tone: 'text-green' }] : [{ value: m.paid, tone: 'text-green' }, { value: m.unpaid, tone: 'text-yellow' }],
                label: `${monthLabel(m.month)}: ${m.purchased} bought, ${m.paid} paid, ${m.unpaid} unpaid`,
              }))}
              format={(n) => String(n)}
              onPick={(month) => setSelected({ month, view: 'purchased' })}
            />
            <Legend items={[{ name: 'Paid', tone: 'text-green' }, { name: 'Still unpaid', tone: 'text-yellow' }]} />
          </div>
          <div className="rounded-lg border border-border p-3">
            <div className="text-[13px] font-semibold text-ink">Money received each month</div>
            <BarChart
              bars={series.map((m) => ({ month: m.month, parts: [{ value: m.paymentsAmount, tone: 'text-accent' }], label: `${monthLabel(m.month)}: ${m.paymentsReceived} payments, ${formatMoney(m.paymentsAmount)}` }))}
              format={(n) => formatMoney(n)}
              onPick={(month) => setSelected({ month, view: 'payments' })}
            />
          </div>
        </div>

        <div className="mt-3 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-[12px] leading-6">
            <thead className="bg-surface text-[11px] text-muted">
              <tr>
                <th className="px-3 text-left font-medium">Month</th>
                <th className="px-2 text-right font-medium" title="Invoices we bought from this broker's clients that month">Bought</th>
                <th className="px-2 text-right font-medium">Paid</th>
                <th className="px-2 text-right font-medium">Unpaid</th>
                <th className="px-2 text-right font-medium" title="Of the invoices bought that month, the average days they took to be paid">Days to pay</th>
                <th className="border-l border-border px-2 text-right font-medium" title="Payments that arrived that month">Payments in</th>
                <th className="px-3 text-right font-medium">Received</th>
              </tr>
            </thead>
            <tbody>
              {series.map((m) => (
                <tr key={m.month} className={`border-t ${FAINT} ${selected?.month === m.month ? 'bg-surface' : ''}`}>
                  <td className="px-3 text-ink">{monthLabel(m.month)}</td>
                  <td className="px-2 text-right tabular-nums"><button type="button" className="text-accent hover:underline" onClick={() => setSelected({ month: m.month, view: 'purchased' })}>{m.purchased}</button></td>
                  <td className="px-2 text-right tabular-nums text-muted">{m.paid}</td>
                  <td className={`px-2 text-right tabular-nums ${m.unpaid > 0 ? 'text-yellow' : 'text-muted'}`}>{m.unpaid}</td>
                  <td className="px-2 text-right tabular-nums text-muted">{m.avgDays ?? '–'}</td>
                  <td className="border-l border-border px-2 text-right tabular-nums"><button type="button" className="text-accent hover:underline" onClick={() => setSelected({ month: m.month, view: 'payments' })}>{m.paymentsReceived}</button></td>
                  <td className="px-3 text-right tabular-nums text-ink">{formatMoney(m.paymentsAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.withoutPurchaseDate > 0 && <p className="mt-1 text-[12px] text-muted2">{data.withoutPurchaseDate} invoices without a purchase date are left out.</p>}

        <div className="mt-5 text-[11px] font-semibold uppercase tracking-wider text-label">Clients</div>
        <div className="mt-1.5 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-[12px] leading-6">
            <thead className="bg-surface text-[11px] text-muted">
              <tr><th className="px-3 text-left font-medium">Client</th><th className="px-2 text-right font-medium">Invoices</th><th className="px-2 text-right font-medium">Avg days to pay</th><th className="px-2 text-right font-medium">Unpaid</th><th className="px-3 text-right font-medium">Unpaid amount</th></tr>
            </thead>
            <tbody>
              {clients.map((c) => (
                <tr key={c.name} className={`border-t ${FAINT}`}>
                  <td className="max-w-[16rem] truncate px-3 text-ink" title={c.name}>{c.name || 'Unknown client'}</td>
                  <td className="px-2 text-right tabular-nums text-muted">{c.invoices}</td>
                  <td className="px-2 text-right tabular-nums text-muted">{c.days.length ? Math.round(c.days.reduce((t, d) => t + d, 0) / c.days.length) : '–'}</td>
                  <td className={`px-2 text-right tabular-nums ${c.unpaid > 0 ? 'text-yellow' : 'text-muted'}`}>{c.unpaid}</td>
                  <td className="px-3 text-right tabular-nums text-ink">{c.unpaidAmount > 0 ? formatMoney(c.unpaidAmount) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {chosen && selected && (
          <div className="mt-2 rounded-lg border border-border">
            <div className="flex items-center gap-3 border-b border-border px-3 py-1.5 text-[12px]">
              <span className="font-semibold text-ink">{monthLabel(chosen.month)}</span>
              <button type="button" onClick={() => setSelected({ month: chosen.month, view: 'purchased' })} className={selected.view === 'purchased' ? 'font-medium text-accent' : 'text-muted'}>Bought ({chosen.cohortRows.length})</button>
              <button type="button" onClick={() => setSelected({ month: chosen.month, view: 'payments' })} className={selected.view === 'payments' ? 'font-medium text-accent' : 'text-muted'}>Payments received ({chosen.paymentRows.length})</button>
              <button type="button" onClick={() => setSelected(null)} className="ml-auto text-muted hover:text-ink">Close</button>
            </div>
            <InvoiceList rows={selected.view === 'purchased' ? chosen.cohortRows : chosen.paymentRows} empty="No invoices for this month with the current filter." />
          </div>
        )}
      </div>
    </div>
  );
}
