import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BatchDays } from '@/components/BatchDays';
import { ClientPortfolio } from '@/components/ClientPortfolio';
import { ClientOverview, LastMonthCell, REVIEW_MESSAGE, Step, Trend } from '@/components/ClientOverview';
import { Section } from '@/components/Section';
import { assess, buildRows, MANUAL_FIELD_FOR, totals, weeklyBalances, WEEKS_SHOWN, type AnalysisRow, type Figure } from '@/lib/clientAnalysis';
import { clientPattern, weeklyBatchCounts, WEEKDAYS, type BatchRow } from '@/lib/batchPattern';
import { buildTrendModel, printClientTrend, SCREEN_COLORS, trendCharts } from '@/lib/clientTrend';
import {
  backfillAnalysis,
  listAnalysisAccounts,
  loadAnalysis,
  loadBatches,
  refreshAnalysis,
  setManualFigure,
  type AnalysisAccount,
  type AnalysisData,
} from '@/lib/clientAnalysisApi';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';

const num = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const monthInput = (monthsAgo: number) => {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - monthsAgo, 1);
  return d.toISOString().slice(0, 7);
};

const SOURCE_TEXT: Record<string, string> = {
  portal: 'From the portal',
  daily: 'Average of the closing balances',
  formula: 'Calculated',
  typed: 'Typed in',
};

type Key = 'sales' | 'avgInvoice' | 'avgBalance';

/** One figure. Click to type a different value; clear it to go back to the real one. */
function Cell({ figure, onSave }: { figure: Figure; onSave: (value: number | null) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  /** What the box held when it opened. Nothing is saved unless the person changed it. */
  const opened = useRef('');
  /** Set once the box is finished with (saved or cancelled), so a later blur does nothing. */
  const finished = useRef(false);

  const start = () => {
    const initial = figure.value == null ? '' : String(Math.round(figure.value * 100) / 100);
    opened.current = initial;
    finished.current = false;
    setText(initial);
    setEditing(true);
  };

  const commit = async () => {
    if (finished.current) return;
    finished.current = true;
    const trimmed = text.trim().replace(/,/g, '');
    const value = trimmed === '' ? null : Number(trimmed);
    if ((value != null && !Number.isFinite(value)) || trimmed === opened.current) {
      setEditing(false);
      return;
    }
    setBusy(true);
    try {
      await onSave(value);
    } finally {
      setBusy(false);
      setEditing(false);
    }
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit();
          if (e.key === 'Escape') {
            finished.current = true;
            setEditing(false);
          }
        }}
        className="w-28 rounded border border-accent bg-surface px-1 py-0.5 text-right text-sm text-ink outline-none"
        aria-label="Type a figure"
      />
    );
  }

  const title = figure.source
    ? `${SOURCE_TEXT[figure.source]}${figure.partial ? ` · only ${figure.days ?? 'some'} days of data` : ''}. Click to type a figure.`
    : 'Not available yet. Click to type a figure.';
  return (
    <button type="button" onClick={start} title={title} className="rounded px-1 text-right hover:bg-surface">
      {figure.partial ? <span className="mr-0.5 text-muted">~</span> : null}
      {num(figure.value)}
      {figure.source === 'typed' ? <span className="ml-0.5 text-accent">•</span> : null}
    </button>
  );
}

/** One client, month by month: sales, average invoice and average balance. */
function ClientMonths({ accounts, accountId, onPick }: { accounts: AnalysisAccount[]; accountId: number | null; onPick: (id: number) => void }) {
  const [data, setData] = useState<AnalysisData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [view, setView] = useState<'trend' | 'weekly' | 'monthly'>('trend');
  const [batchRows, setBatchRows] = useState<BatchRow[]>([]);
  const [from, setFrom] = useState(() => monthInput(5));
  const [to, setTo] = useState(() => monthInput(0));

  const load = useCallback(async (id: number) => {
    setLoading(true);
    try {
      setData(await loadAnalysis(id));
      setError(null);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Could not load');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (accountId != null) void load(accountId);
  }, [accountId, load]);

  // The client's batches for the submission pattern; a failure here only leaves that part out.
  useEffect(() => {
    setBatchRows([]);
    if (accountId == null) return;
    let live = true;
    loadBatches(accountId)
      .then((r) => live && setBatchRows(r.batches))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [accountId]);

  const asOf = todayEt();
  const rows = useMemo(() => (data ? buildRows(data.months, data.daily, data.settings, asOf) : []), [data, asOf]);
  const shown = showAll ? rows : rows.slice(-12);
  const total = useMemo(() => totals(shown), [shown]);
  const latest = data?.daily[data.daily.length - 1];
  const health = useMemo(() => (data ? assess(data.daily, data.months, asOf) : null), [data, asOf]);
  const pattern = useMemo(() => clientPattern(batchRows, asOf), [batchRows, asOf]);
  const trend = useMemo(() => {
    if (!data || accountId == null) return null;
    const model = buildTrendModel(accounts.find((a) => a.id === accountId)?.label ?? 'Client', data, asOf);
    if (batchRows.length === 0) return model;
    return {
      ...model,
      findings: [...model.findings, pattern.sentence],
      weekdayBatches: WEEKDAYS.map((w, i) => ({ label: w, value: pattern.counts[i] })),
      weeklyBatches: weeklyBatchCounts(batchRows, asOf),
    };
  }, [data, accounts, accountId, asOf, batchRows, pattern]);
  const charts = useMemo(() => (trend ? trendCharts(trend, SCREEN_COLORS) : []), [trend]);
  /** Closing A/R at the end of each of the last 6 weeks (Week 1 oldest, Week 6 now) and the day each ends on. */
  const weekly = useMemo(() => {
    const sorted = [...(data?.daily ?? [])].sort((a, b) => a.day.localeCompare(b.day));
    const last = sorted[sorted.length - 1];
    if (!last) return null;
    const balances = weeklyBalances(sorted, last);
    const ends = balances.map((_, i) =>
      new Date(Date.parse(last.day + 'T00:00:00Z') - (WEEKS_SHOWN - 1 - i) * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    );
    return { balances, ends };
  }, [data]);

  const run = async (name: string, work: () => Promise<unknown>, done: string | ((result: unknown) => string)) => {
    if (accountId == null) return;
    setBusy(name);
    setNote(null);
    setError(null);
    try {
      const result = await work();
      await load(accountId);
      setNote(typeof done === 'function' ? done(result) : done);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work');
    } finally {
      setBusy(null);
    }
  };

  const save = async (row: AnalysisRow, key: Key, value: number | null) => {
    if (accountId == null) return;
    try {
      await setManualFigure(accountId, row.month, MANUAL_FIELD_FOR[key], value);
      await load(accountId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };

  const columns: { key: Key; label: string; pick: (r: AnalysisRow) => Figure; total: number | null }[] = [
    { key: 'sales', label: 'Sales', pick: (r) => r.sales, total: total.sales },
    { key: 'avgInvoice', label: 'Average Invoice', pick: (r) => r.avgInvoice, total: total.avgInvoice },
    { key: 'avgBalance', label: 'Average Balance', pick: (r) => r.avgBalance, total: total.avgBalance },
  ];

  return (
    <div className="space-y-4 px-4 py-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px]">
          <label className={labelClass}>Client</label>
          <select value={accountId ?? ''} onChange={(e) => onPick(Number(e.target.value))} className={inputClass}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={busy != null || accountId == null}
          onClick={() =>
            void run('refresh', () => refreshAnalysis(accountId as number), (r) => {
              const done = r as { months?: number; days?: number };
              return done.months == null
                ? 'Updated, but the function on Supabase is an old version that only reads two months. Deploy client-analysis again to go back 5 months.'
                : `Updated: read ${done.months} month${done.months === 1 ? '' : 's'} and ${done.days ?? 0} day${done.days === 1 ? '' : 's'} of balances.`;
            })
          }
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
        >
          {busy === 'refresh' ? 'Updating…' : 'Update now'}
        </button>
        {latest && (
          <span className="pb-2 text-xs text-muted">
            A/R balance {num(latest.ar_balance)} on {latest.day}
          </span>
        )}
      </div>

      {error && <p className="text-sm text-red">{error}</p>}
      {note && <p className="text-sm text-green">{note}</p>}
      {loading && <p className="text-sm text-muted">Loading…</p>}

      {data && health && health.review.length > 0 && (
        <div className="rounded-lg border border-red/40 bg-red/5 px-3 py-2" role="alert">
          <p className="text-sm font-medium text-red">⚠ {REVIEW_MESSAGE}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-ink">
            {health.review.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      {data && health?.compare && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-border px-3 py-2 text-sm">
          <span className="font-medium text-ink">
            {new Date(health.compare.month + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })} compared with the {health.compare.basedOn} month{health.compare.basedOn === 1 ? '' : 's'} before
          </span>
          <LastMonthCell compare={health.compare} />
          {health.compare.balance && (
            <span className="text-xs text-muted">
              Average A/R {num(health.compare.balance.last)} against {num(health.compare.balance.baseline)}
            </span>
          )}
          {health.compare.sales && (
            <span className="text-xs text-muted">
              Sales {num(health.compare.sales.last)} against {num(health.compare.sales.baseline)}
            </span>
          )}
        </div>
      )}

      {data && (
        <div className="flex gap-1" role="tablist" aria-label="What to show">
          {(
            [
              ['trend', 'Trend'],
              ['weekly', 'Weekly'],
              ['monthly', 'Monthly'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`rounded-lg border px-3 py-1 text-xs font-medium ${
                view === id ? 'border-accent bg-accent/10 text-ink' : 'border-border text-muted hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            disabled={!trend}
            onClick={() => trend && printClientTrend(trend)}
            className="ml-auto rounded-lg border border-border px-3 py-1 text-xs font-medium text-ink hover:border-accent disabled:opacity-60"
            title="Opens the print window: choose Save as PDF"
          >
            Export PDF
          </button>
        </div>
      )}

      {data && view === 'trend' && trend && (
        <div className="space-y-3">
          {trend.warnings.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-red">
              {trend.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
            {trend.findings.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {trend.stats.map((s) => (
              <div key={s.label} className="rounded-lg border border-border px-3 py-2">
                <div className="text-[10px] uppercase tracking-widest text-label">{s.label}</div>
                <div className="text-sm font-semibold tabular-nums text-ink">{s.value}</div>
              </div>
            ))}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {charts.map((c) => (
              <div key={c.title} className="rounded-lg border border-border px-3 py-2">
                <div className="mb-1 text-xs font-medium text-ink">{c.title}</div>
                {/* The chart is built from numbers and escaped labels in clientTrend.ts. */}
                <div className="text-ink" dangerouslySetInnerHTML={{ __html: c.svg }} />
              </div>
            ))}
          </div>
          {charts.length === 0 && <p className="py-4 text-center text-sm text-muted">No balances yet. Press “Update now”.</p>}
          {pattern.total > 0 && (
            <div className="overflow-x-auto rounded-lg border border-border">
              <div className="bg-surface px-3 py-1.5 text-xs font-medium text-ink">Batches sent, by day of the week (last 6 months)</div>
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-xs text-muted">
                    <th className="px-3 py-1 text-left font-medium">Day</th>
                    <th className="px-3 py-1 text-right font-medium">Batches</th>
                    <th className="px-3 py-1 text-right font-medium">Total sent</th>
                  </tr>
                </thead>
                <tbody>
                  {WEEKDAYS.map((w, i) => (
                    <tr key={w} className={`border-t border-border ${pattern.sendDays.includes(i) ? 'bg-accent/10 font-semibold' : ''}`}>
                      <td className="px-3 py-1 text-ink">{w}</td>
                      <td className="px-3 py-1 text-right text-ink">{pattern.counts[i]}</td>
                      <td className="px-3 py-1 text-right text-ink">${Math.round(pattern.amounts[i]).toLocaleString('en-US')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {data && view === 'weekly' && (
        <div className="space-y-2">
          {!weekly ? (
            <p className="py-6 text-center text-sm text-muted">No balances yet. Press “Update now”.</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted">A/R balance at the end of each of the last 6 weeks; Week 6 is now, newest first.</p>
                <Trend values={weekly.balances.filter((b): b is number => b != null)} />
              </div>
              <table className="w-full min-w-[320px] text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-border text-right text-[11px]">
                    <th className="py-2 pr-3 text-left font-semibold text-ink">Week</th>
                    <th className="px-2 py-2 font-semibold text-ink">Ends</th>
                    <th className="px-2 py-2 font-semibold text-ink">A/R balance</th>
                  </tr>
                </thead>
                <tbody>
                  {[...weekly.balances.keys()].reverse().map((i) => [weekly.balances[i], i] as const).map(([b, i]) => (
                    <tr key={weekly.ends[i]} className="border-b border-border/60 text-right">
                      <td className="py-1.5 pr-3 text-left font-medium text-ink">
                        Week {i + 1}
                        {i === WEEKS_SHOWN - 1 ? <span className="ml-1 text-[10px] text-muted">now</span> : null}
                      </td>
                      <td className="px-2 py-1.5 text-muted">{weekly.ends[i].slice(5, 10).replace('-', '/')}</td>
                      <td className={`px-2 py-1.5 ${i === WEEKS_SHOWN - 1 ? 'font-semibold' : ''} text-ink`}>
                        {num(b)}
                        <Step from={i === 0 ? null : weekly.balances[i - 1]} to={b} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}

      {data && view === 'monthly' && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-sm tabular-nums">
              <thead>
                <tr className="border-b border-border text-right text-[11px]">
                  <th className="py-2 pr-3 text-left font-semibold text-ink">Month-Year</th>
                  {columns.map((c) => (
                    <th key={c.key} className="px-2 py-2 font-semibold text-ink">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={columns.length + 1} className="py-6 text-center text-muted">
                      No months yet. Press “Update now”, or load past months below.
                    </td>
                  </tr>
                )}
                {shown.map((row) => (
                  <tr key={row.month} className="border-b border-border/60 text-right">
                    <td className="py-1.5 pr-3 text-left font-medium text-ink">{row.label}</td>
                    {columns.map((c) => (
                      <td key={c.key} className="px-2 py-1.5 text-ink">
                        <Cell figure={c.pick(row)} onSave={(value) => save(row, c.key, value)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {shown.length > 0 && (
                <tfoot>
                  <tr className="border-t border-ink/40 text-right font-medium text-ink">
                    <td className="py-2 pr-3 text-left">Average</td>
                    {columns.map((c) => (
                      <td key={c.key} className="px-2 py-2">
                        {num(c.total)}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
            <span>
              <span className="text-accent">•</span> typed in
            </span>
            <span>~ the month is not over, or has fewer days of balances than the month</span>
            {rows.length > 12 && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="underline hover:text-ink">
                {showAll ? 'Show last 12 months' : `Show all ${rows.length} months`}
              </button>
            )}
          </div>

          <details className="border-t border-border pt-4 text-sm">
            <summary className="cursor-pointer text-muted2 hover:text-ink">Load past months from the portal</summary>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <div>
                <label className={labelClass}>From</label>
                <input type="month" value={from} onChange={(e) => setFrom(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className={labelClass}>To</label>
                <input type="month" value={to} onChange={(e) => setTo(e.target.value)} className={inputClass} />
              </div>
              <button
                type="button"
                disabled={busy != null || !from || !to}
                onClick={() => void run('backfill', () => backfillAnalysis(accountId as number, from, to), 'Past months loaded.')}
                className="rounded-lg border border-border px-4 py-2 text-sm hover:border-accent disabled:opacity-60"
              >
                {busy === 'backfill' ? 'Loading…' : 'Load months'}
              </button>
            </div>
            <p className="mt-2 text-xs text-muted">“Update now” already goes back 5 months. Use this to go further back, up to 6 months at a time.</p>
          </details>
        </>
      )}
    </div>
  );
}

export function ClientAnalysisPage({ onOpenClient }: { onOpenClient?: (name: string) => void } = {}) {
  const [view, setView] = useState<'portfolio' | 'all' | 'one' | 'days'>('portfolio');
  const [accounts, setAccounts] = useState<AnalysisAccount[]>([]);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAnalysisAccounts()
      .then(({ accounts: list }) => {
        setAccounts(list);
        setAccountId((current) => current ?? list[0]?.id ?? null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the clients'));
  }, []);

  return (
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="page-title">Client Analysis</h1>
      </div>
      {error && (
        <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>
      )}

      <div className="flex gap-1 border-b border-border" role="tablist">
        {(
          [
            ['portfolio', 'Portfolio'],
            ['all', 'All clients'],
            ['one', 'One client'],
            ['days', 'Batch days & total A/R'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            onClick={() => setView(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              view === id ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'portfolio' ? (
        <Section title="Portfolio" noPadding>
          <ClientPortfolio onOpenClient={onOpenClient} />
        </Section>
      ) : view === 'all' ? (
        <Section title="All clients" noPadding>
          <ClientOverview
            onOpen={(id) => {
              setAccountId(id);
              setView('one');
            }}
          />
        </Section>
      ) : view === 'days' ? (
        <Section title="Batch days & total A/R" noPadding>
          <BatchDays />
        </Section>
      ) : accounts.length === 0 ? (
        <p className="px-1 py-6 text-center text-sm text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
      ) : (
        <Section title="One client" noPadding>
          <ClientMonths accounts={accounts} accountId={accountId} onPick={setAccountId} />
        </Section>
      )}
    </div>
  );
}
