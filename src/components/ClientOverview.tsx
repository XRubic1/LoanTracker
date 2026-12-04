import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { overviewRow, SALES_MONTHS_SHOWN, STEADY_90_PERCENT, WEEKS_SHOWN, type Change, type MonthCompare, type OverviewRow, type SalesCompare } from '@/lib/clientAnalysis';
import { loadOverview, refreshAnalysis, type OverviewData } from '@/lib/clientAnalysisApi';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const whole = (n: number | null) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));

export const REVIEW_MESSAGE = 'Risk warning — manual review required.';

/** A sales comparison: the verdict, the percent and the amounts behind it. */
function SalesVs({ vs, label }: { vs: SalesCompare | null; label: string }) {
  if (!vs) return <span className="text-muted" title="Needs sales for the months being compared.">—</span>;
  const v = vs.verdict ? VERDICT[vs.verdict] : null;
  const up = vs.amount >= 0;
  const title =
    `${label}: ${whole(vs.current)}${vs.partial ? ' so far this month' : ''} against ${whole(vs.baseline)}` +
    (vs.basedOn > 1 ? ` (average of the ${vs.basedOn} months before)` : '') + '.';
  return (
    <span className="inline-flex flex-col items-end gap-0.5 text-xs" title={title}>
      {v && (
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${v.style}`}>
          {v.text}
          {vs.partial ? ' ~' : ''}
        </span>
      )}
      <span className={up ? 'text-green' : 'text-red'}>
        {up ? '▲' : '▼'} {vs.percent != null ? `${Math.abs(vs.percent).toFixed(0)}% ` : ''}({up ? '+' : '−'}
        {whole(Math.abs(vs.amount))})
      </span>
      <span className="text-[10px] text-muted">vs {whole(vs.baseline)}</span>
    </span>
  );
}

const arrow = (percent: number | null) =>
  percent == null ? null : (
    <span className={percent >= 0 ? 'text-green' : 'text-red'}>
      {percent >= 0 ? '▲' : '▼'} {Math.abs(percent).toFixed(0)}%
    </span>
  );

const VERDICT = {
  growing: { text: 'Growing', style: 'bg-green/10 text-green' },
  steady: { text: 'Steady', style: 'bg-surface text-muted2' },
  falling: { text: 'Falling', style: 'bg-red/10 text-red' },
} as const;

/** A small line under a balance: how much it moved from the previous column. */
export function Step({ from, to }: { from: number | null; to: number | null }) {
  if (from == null || to == null || from <= 0) return null;
  const p = ((to - from) / from) * 100;
  if (Math.abs(p) < 0.5) return <div className="text-[10px] text-muted">flat</div>;
  return (
    <div className={`text-[10px] ${p > 0 ? 'text-green' : 'text-red'}`}>
      {p > 0 ? '▲' : '▼'} {Math.abs(p).toFixed(0)}%
    </div>
  );
}

/** The plain answer: is this client bigger or smaller than it was in Week 1? */
function Overall({ change }: { change: Change | null }) {
  if (!change || change.percent == null) return <span className="text-muted" title="Needs saved balances back to Week 1.">—</span>;
  const p = change.percent;
  const v = p >= STEADY_90_PERCENT ? VERDICT.growing : p <= -STEADY_90_PERCENT ? VERDICT.falling : VERDICT.steady;
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${v.style}`}>{v.text}</span>
      <span className={`text-xs ${p >= 0 ? 'text-green' : 'text-red'}`}>
        {p >= 0 ? '▲' : '▼'} {Math.abs(p).toFixed(0)}% ({p >= 0 ? '+' : '−'}{whole(Math.abs(change.amount))})
      </span>
    </span>
  );
}

/** How last month did against the months before it, in a few words. */
export function LastMonthCell({ compare }: { compare: MonthCompare | null }) {
  if (!compare) return <span className="text-muted" title="Needs balances for last month and at least one month before it.">—</span>;
  const verdict = compare.verdict ? VERDICT[compare.verdict] : null;
  const title =
    `Last month's average A/R ${compare.balance ? `${whole(compare.balance.last)} against ${whole(compare.balance.baseline)}` : 'is not known'}` +
    `; sales ${compare.sales ? `${whole(compare.sales.last)} against ${whole(compare.sales.baseline)}` : 'are not known'}` +
    ` (average of the ${compare.basedOn} month${compare.basedOn === 1 ? '' : 's'} before).` +
    (compare.partial ? ' Balances for last month do not cover the whole month.' : '');
  return (
    <span className="inline-flex flex-col items-end gap-0.5 text-xs" title={title}>
      {verdict && <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${verdict.style}`}>{verdict.text}{compare.partial ? ' ~' : ''}</span>}
      <span className="text-muted">
        A/R {arrow(compare.balance?.percent ?? null) ?? '—'} · Sales {arrow(compare.sales?.percent ?? null) ?? '—'}
      </span>
    </span>
  );
}

/** A small line of the closing balances, coloured by whether they ended up higher or lower. */
export function Trend({ values }: { values: number[] }) {
  if (values.length < 2) return <span className="text-muted">—</span>;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => `${((i / (values.length - 1)) * 88 + 1).toFixed(1)},${(22 - ((v - min) / span) * 20).toFixed(1)}`)
    .join(' ');
  const rising = values[values.length - 1] >= values[0];
  return (
    <svg width="90" height="24" viewBox="0 0 90 24" role="img" aria-label={rising ? 'Balance trending up' : 'Balance trending down'}>
      <polyline points={points} fill="none" strokeWidth="1.5" className={rising ? 'stroke-green' : 'stroke-red'} stroke="currentColor" />
    </svg>
  );
}

type SortKey = 'label' | 'balance' | 'changeWeeks' | 'sales0' | 'sales1' | 'sales2' | 'sales3' | 'vsAverage' | 'lastVsPrev';

const sortValue = (row: OverviewRow, key: SortKey): number | string | null => {
  if (key === 'label') return row.label.toLowerCase();
  if (key === 'changeWeeks') return row.changeWeeks?.percent ?? null;
  if (key === 'vsAverage') return row.vsAverage?.percent ?? null;
  if (key === 'lastVsPrev') return row.lastVsPrev?.percent ?? null;
  return row.sales4[Number(key.slice(5))];
};

/** Every client in one list: where the A/R balance stands and whether it is growing or falling. */
export function ClientOverview({ onOpen }: { onOpen: (accountId: number) => void }) {
  const cancelRef = useRef(false);
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [onlyReview, setOnlyReview] = useState(false);
  const [view, setView] = useState<'weekly' | 'monthly'>('weekly');
  const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: 'balance', down: true });

  const load = useCallback(async () => {
    try {
      setData(await loadOverview());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const today = todayEt();
  const all = useMemo(
    () => (data?.accounts ?? []).map((a) => overviewRow(a, data?.daily ?? [], data?.months ?? [], today)),
    [data, today]
  );
  const flagged = all.filter((r) => r.review.length > 0);

  const rows = useMemo(() => {
    const list = onlyReview ? flagged : all;
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      const order = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
      return sort.down ? -order : order;
    });
  }, [all, flagged, onlyReview, sort]);

  const updateAll = async () => {
    if (!data) return;
    cancelRef.current = false;
    setProblems([]);
    const failed: string[] = [];
    for (let i = 0; i < data.accounts.length; i += 1) {
      if (cancelRef.current) break;
      setProgress({ done: i, total: data.accounts.length });
      try {
        await refreshAnalysis(data.accounts[i].id);
      } catch (err) {
        failed.push(`${data.accounts[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    setProgress(null);
    setProblems(failed);
    await load();
  };

  const head = (key: SortKey, label: string, align: 'left' | 'right' = 'right', sub?: string) => (
    <th className={`px-2 py-2 font-semibold text-ink ${align === 'left' ? 'text-left' : 'text-right'}`}>
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, down: s.key === key ? !s.down : key !== 'label' }))}
        className="hover:text-accent"
      >
        {label}
        {sort.key === key ? (sort.down ? ' ↓' : ' ↑') : ''}
        {sub ? <div className="text-[10px] font-normal text-muted">{sub}</div> : null}
      </button>
    </th>
  );

  const monthName = (offset: number) => {
    const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - offset, 1));
    return d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  };
  /** Week columns run from the current week back to Week 1. */
  const NEWEST_FIRST = Array.from({ length: WEEKS_SHOWN }, (_, i) => WEEKS_SHOWN - 1 - i);
  const MONTH_LABELS = ['This month', 'Last month', '2 months ago', '3 months ago'].slice(0, SALES_MONTHS_SHOWN);
  const noBalances = data != null && data.daily.length === 0;
  /** The day each week column ends on, as MM/DD (the weeks end on today, 7 days apart). */
  const weekEnds = Array.from({ length: WEEKS_SHOWN }, (_, i) => {
    const d = new Date(Date.parse(today + 'T00:00:00Z') - (WEEKS_SHOWN - 1 - i) * 7 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(5, 10).replace('-', '/');
  });

  return (
    <div className="space-y-3 px-4 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!data || progress != null || data.accounts.length === 0}
          onClick={() => void updateAll()}
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
        >
          {progress ? `Updating ${progress.done + 1} of ${progress.total}…` : 'Update all clients'}
        </button>
        {progress && (
          <button type="button" onClick={() => (cancelRef.current = true)} className="text-xs text-muted2 underline hover:text-ink">
            Stop
          </button>
        )}
        <span className="text-xs text-muted">
          {view === 'weekly'
            ? 'A/R balance at the end of each of the last 6 weeks, newest first: Week 6 is now. Balances are saved every night. Click a client for details.'
            : 'Sales for this month and the 3 before, the trend, this month against the average of the previous 4, and last month against the month before. Click a client for details.'}
        </span>
      </div>

      {error && <p className="text-sm text-red">{error}</p>}
      {problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-red">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {noBalances && (
        <p className="text-sm text-muted">No balances saved yet. Press “Update all clients” to read them from the portal.</p>
      )}

      {flagged.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-red/40 bg-red/5 px-3 py-2" role="alert">
          <p className="text-sm font-medium text-red">
            ⚠ {flagged.length} client{flagged.length === 1 ? '' : 's'} need{flagged.length === 1 ? 's' : ''} a manual review
          </p>
          <ul className="space-y-0.5 text-xs text-ink">
            {flagged.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => onOpen(r.id)} className="font-medium text-accent hover:underline">
                  {r.label}
                </button>
                <span className="text-muted"> — {r.review.join(' ')}</span>
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 pt-1 text-xs text-ink">
            <input type="checkbox" checked={onlyReview} onChange={(e) => setOnlyReview(e.target.checked)} />
            Show only these clients
          </label>
        </div>
      )}

      <div className="flex gap-1" role="tablist" aria-label="What to show">
        {(
          [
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
      </div>

      {data && data.accounts.length === 0 && (
        <p className="py-6 text-center text-sm text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm tabular-nums">
            <thead>
              <tr className="border-b border-border text-[11px]">
                {head('label', 'Client', 'left')}
                {view === 'weekly' ? (
                  <>
                    {NEWEST_FIRST.map((i) => [weekEnds[i], i] as const).map(([end, i]) =>
                      i === WEEKS_SHOWN - 1 ? (
                        head('balance', 'Week 6 (now)')
                      ) : (
                        <th key={end} className="px-2 py-2 text-right font-semibold text-ink" title={`Balance at the end of ${end}`}>
                          Week {i + 1}
                          <div className="text-[10px] font-normal text-muted">{end}</div>
                        </th>
                      )
                    )}
                    {head('changeWeeks', 'Since Week 1')}
                    <th className="px-2 py-2 text-right font-semibold text-ink">Trend</th>
                  </>
                ) : (
                  <>
                    {head('balance', 'A/R balance')}
                    {MONTH_LABELS.map((sub, i) => head(`sales${i}` as SortKey, `${monthName(i)}`, 'right', sub))}
                    <th className="px-2 py-2 text-right font-semibold text-ink" title="Sales for the 4 months shown, oldest to newest">
                      Trend
                      <div className="text-[10px] font-normal text-muted">4 months</div>
                    </th>
                    {head('vsAverage', `${monthName(0)} vs average`, 'right', 'previous 4 months')}
                    {head('lastVsPrev', `${monthName(1)} vs ${monthName(2)}`, 'right', 'last month')}
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className={`border-b border-border/60 text-right hover:bg-surface ${row.review.length ? 'bg-red/5' : ''}`}>
                  <td className="px-2 py-1.5 text-left">
                    <button type="button" onClick={() => onOpen(row.id)} className="font-medium text-accent hover:underline">
                      {row.label}
                    </button>
                    {row.review.length > 0 && (
                      <span
                        className="ml-2 rounded bg-red/10 px-1.5 py-0.5 text-[10px] font-medium text-red"
                        title={`${REVIEW_MESSAGE} ${row.review.join(' ')}`}
                      >
                        Review
                      </span>
                    )}
                    {row.review.length > 0 && <div className="mt-0.5 text-[11px] font-normal text-red">{row.review.join(' ')}</div>}
                  </td>
                  {view === 'weekly' ? (
                    <>
                      {NEWEST_FIRST.map((i) => [row.weeks[i], i] as const).map(([v, i]) => (
                        <td
                          key={i}
                          className={`px-2 py-1.5 ${i === WEEKS_SHOWN - 1 ? 'font-semibold text-ink' : 'text-muted2'}`}
                          title={i === WEEKS_SHOWN - 1 && row.asOf ? `Closing balance on ${row.asOf}` : undefined}
                        >
                          {whole(v)}
                          <Step from={i === 0 ? null : row.weeks[i - 1]} to={v} />
                        </td>
                      ))}
                      <td className="px-2 py-1.5">
                        <Overall change={row.changeWeeks} />
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="flex justify-end">
                          <Trend values={row.trend} />
                        </div>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-2 py-1.5 font-medium text-ink" title={row.asOf ? `Closing balance on ${row.asOf}` : undefined}>
                        {whole(row.balance)}
                      </td>
                      {row.sales4.map((v, i) => (
                        <td key={i} className="px-2 py-1.5 text-ink" title={i === 0 ? 'This month so far' : undefined}>
                          {whole(v)}
                        </td>
                      ))}
                      <td className="px-2 py-1.5">
                        <div className="flex justify-end">
                          <Trend values={[...row.sales4].reverse().filter((v): v is number => v != null)} />
                        </div>
                      </td>
                      <td className="px-2 py-1.5">
                        <SalesVs vs={row.vsAverage} label={`${monthName(0)} against the average`} />
                      </td>
                      <td className="px-2 py-1.5">
                        <SalesVs vs={row.lastVsPrev} label={`${monthName(1)} against ${monthName(2)}`} />
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
