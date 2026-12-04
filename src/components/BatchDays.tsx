import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { batchDaysOverview, dailyTotalAr, WEEKDAYS, type BatchRow } from '@/lib/batchPattern';
import { loadBatches, loadOverview, readBatches, type OverviewData } from '@/lib/clientAnalysisApi';
import { barChartSvg, lineChartSvg, SCREEN_COLORS } from '@/lib/clientTrend';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const money = (n: number) => Math.round(n).toLocaleString('en-US');
const signed = (n: number | null) => (n == null ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${money(Math.abs(n))}`);
const tone = (n: number | null) => (n == null || n === 0 ? 'text-muted' : n > 0 ? 'text-green' : 'text-red');
const dayName = (iso: string) =>
  `${new Date(iso + 'T00:00:00Z').toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${iso.slice(5, 7)}/${iso.slice(8, 10)}`;

function Chart({ title, svg }: { title: string; svg: string }) {
  if (!svg) return null;
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="mb-1 text-xs font-medium text-ink">{title}</div>
      {/* The chart is built from numbers and escaped labels in clientTrend.ts. */}
      <div className="text-ink" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

/** All clients together: the total A/R each day, and which weekday each client submits its batches. */
export function BatchDays() {
  const cancelRef = useRef(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [batches, setBatches] = useState<{ accounts: { id: number; label: string }[]; rows: BatchRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const [o, b] = await Promise.all([loadOverview(), loadBatches()]);
      setOverview(o);
      setBatches({ accounts: b.accounts, rows: b.batches });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const today = todayEt();
  const totalAr = useMemo(() => dailyTotalAr(overview?.daily ?? []), [overview]);
  const days = useMemo(() => (batches ? batchDaysOverview(batches.accounts, batches.rows, today) : null), [batches, today]);
  const arChart = useMemo(
    () =>
      lineChartSvg(
        totalAr.slice(-60).map((d) => ({ label: d.day.slice(5).replace('-', '/'), value: d.total })),
        SCREEN_COLORS,
        'Total A/R by day',
        false
      ),
    [totalAr]
  );
  const weekdayChart = useMemo(
    () => (days ? barChartSvg(WEEKDAYS.map((w, i) => ({ label: w, value: days.totals[i] })), SCREEN_COLORS, 'Batches by weekday') : ''),
    [days]
  );
  const weeklyChart = useMemo(() => (days ? barChartSvg(days.weekly, SCREEN_COLORS, 'Batches per week') : ''), [days]);

  const readAll = async () => {
    if (!batches) return;
    cancelRef.current = false;
    setProblems([]);
    const failed: string[] = [];
    for (let i = 0; i < batches.accounts.length; i += 1) {
      if (cancelRef.current) break;
      setProgress({ done: i, total: batches.accounts.length });
      try {
        await readBatches(batches.accounts[i].id);
      } catch (err) {
        failed.push(`${batches.accounts[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    setProgress(null);
    setProblems(failed);
    await load();
  };

  const last14 = totalAr.slice(-14).reverse();
  const latest = totalAr[totalAr.length - 1];
  const anyBatches = (batches?.rows.length ?? 0) > 0;

  return (
    <div className="space-y-4 p-4">
      {error && <p className="text-sm text-red">{error}</p>}

      {/* Total A/R of all clients, day by day */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-sm font-semibold text-ink">Daily total A/R (all clients)</h2>
          {latest && (
            <span className="text-sm tabular-nums text-ink">
              {money(latest.total)} <span className="text-xs text-muted">on {dayName(latest.day)}</span>
            </span>
          )}
        </div>
        {totalAr.length === 0 ? (
          <p className="text-sm text-muted">No balances yet. Open the All clients tab and press Update.</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            <Chart title="Total A/R, last 60 days" svg={arChart} />
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="bg-surface text-xs text-muted">
                    <th className="px-3 py-1.5 text-left font-medium">Day</th>
                    <th className="px-3 py-1.5 text-right font-medium">Total A/R</th>
                    <th className="px-3 py-1.5 text-right font-medium">vs yesterday</th>
                    <th className="px-3 py-1.5 text-right font-medium">vs last week</th>
                  </tr>
                </thead>
                <tbody>
                  {last14.map((d) => (
                    <tr key={d.day} className="border-t border-border">
                      <td className="px-3 py-1 text-ink">{dayName(d.day)}</td>
                      <td className="px-3 py-1 text-right font-medium text-ink">{money(d.total)}</td>
                      <td className={`px-3 py-1 text-right ${tone(d.dayChange)}`}>{signed(d.dayChange)}</td>
                      <td className={`px-3 py-1 text-right ${tone(d.weekChange)}`}>{signed(d.weekChange)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Which weekday each client submits */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-sm font-semibold text-ink">Batch submissions by weekday (last 6 months)</h2>
          <button
            type="button"
            disabled={!batches || batches.accounts.length === 0 || progress != null}
            onClick={() => void readAll()}
            className="rounded-lg btn-primary px-3 py-1.5 text-sm disabled:opacity-60"
          >
            {progress ? `Reading ${progress.done + 1} of ${progress.total}…` : 'Read batches from portal'}
          </button>
          {progress && (
            <button type="button" onClick={() => (cancelRef.current = true)} className="text-xs text-muted2 underline hover:text-ink">
              Stop
            </button>
          )}
        </div>
        {problems.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-red">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {!anyBatches ? (
          <p className="text-sm text-muted">No batches saved yet. Press “Read batches from portal” (it is also saved every night after that).</p>
        ) : (
          days && (
            <>
              <div className="grid gap-3 lg:grid-cols-2">
                <Chart title="All clients: batches by weekday" svg={weekdayChart} />
                <Chart title="All clients: batches per week" svg={weeklyChart} />
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface text-xs text-muted">
                      <th className="px-3 py-1.5 text-left font-medium">Usual day</th>
                      <th className="px-3 py-1.5 text-left font-medium">Clients</th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.byDay
                      .filter((d) => d.clients.length > 0)
                      .map((d) => (
                        <tr key={d.day} className="border-t border-border align-top">
                          <td className="whitespace-nowrap px-3 py-1.5 font-medium text-ink">
                            {d.day} <span className="text-xs font-normal text-muted">({d.clients.length})</span>
                          </td>
                          <td className="px-3 py-1.5 text-ink">{d.clients.join(', ')}</td>
                        </tr>
                      ))}
                    {days.noFixedDay.length > 0 && (
                      <tr className="border-t border-border align-top">
                        <td className="whitespace-nowrap px-3 py-1.5 font-medium text-muted">
                          No fixed day <span className="text-xs font-normal">({days.noFixedDay.length})</span>
                        </td>
                        <td className="px-3 py-1.5 text-muted">{days.noFixedDay.join(', ')}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[640px] text-sm tabular-nums">
                  <thead>
                    <tr className="bg-surface text-xs text-muted">
                      <th className="px-3 py-1.5 text-left font-medium">Client</th>
                      {WEEKDAYS.map((w) => (
                        <th key={w} className="px-2 py-1.5 text-center font-medium">
                          {w}
                        </th>
                      ))}
                      <th className="px-3 py-1.5 text-left font-medium">Usual day</th>
                      <th className="px-3 py-1.5 text-right font-medium">Per week</th>
                      <th className="px-3 py-1.5 text-right font-medium">Last</th>
                    </tr>
                  </thead>
                  <tbody>
                    {days.clients.map((c) => {
                      const max = Math.max(1, ...c.counts);
                      return (
                        <tr key={c.id} className="border-t border-border">
                          <td className="px-3 py-1 text-ink">{c.label}</td>
                          {c.counts.map((n, i) => (
                            <td
                              key={i}
                              className={`px-2 py-1 text-center ${n ? 'font-medium text-ink' : 'text-muted/50'}`}
                              style={n ? { backgroundColor: `rgba(59,110,240,${(0.12 + 0.5 * (n / max)).toFixed(2)})` } : undefined}
                            >
                              {n || '·'}
                            </td>
                          ))}
                          <td className="whitespace-nowrap px-3 py-1 text-ink">
                            {c.usual ? (
                              <>
                                {c.usual.name.slice(0, 3)}{' '}
                                <span className={`text-xs ${c.steady ? 'text-muted' : 'text-red'}`}>
                                  {c.steady ? `${c.usual.share}%` : 'no fixed day'}
                                </span>
                              </>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="px-3 py-1 text-right text-ink">{c.total ? c.perWeek : '—'}</td>
                          <td className="px-3 py-1 text-right text-muted">{c.last ? c.last.slice(5).replace('-', '/') : '—'}</td>
                        </tr>
                      );
                    })}
                    <tr className="border-t-2 border-ink/30 font-semibold">
                      <td className="px-3 py-1 text-ink">All clients</td>
                      {days.totals.map((n, i) => (
                        <td key={i} className="px-2 py-1 text-center text-ink">
                          {n}
                        </td>
                      ))}
                      <td colSpan={3} />
                    </tr>
                  </tbody>
                </table>
              </div>
            </>
          )
        )}
      </section>
    </div>
  );
}
