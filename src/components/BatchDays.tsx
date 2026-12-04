import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { batchDaysOverview, dailyTotalAr, dayDollars, WEEKDAYS, type BatchRow } from '@/lib/batchPattern';
import { loadBatches, loadOverview, readBatches, type OverviewData } from '@/lib/clientAnalysisApi';
import { compact, lineChartSvg, SCREEN_COLORS } from '@/lib/clientTrend';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const signed = (n: number | null) => (n == null ? '—' : n === 0 ? '$0' : `${n > 0 ? '+' : '−'}${money(Math.abs(n))}`);
const tone = (n: number | null) => (n == null || n === 0 ? 'text-muted' : n > 0 ? 'text-green' : 'text-red');
const dayName = (iso: string) =>
  `${new Date(iso + 'T00:00:00Z').toLocaleString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / (24 * 60 * 60 * 1000));

/** The weekdays shown as columns (Saturday and Sunday are almost never used). */
const COLUMNS = WEEKDAYS.slice(0, 5);

/** When the last batch came, in words, with a warning when it has been a while. */
function LastBatch({ iso, today }: { iso: string | null; today: string }) {
  if (!iso) return <span className="text-muted">—</span>;
  const ago = daysBetween(iso, today);
  if (ago <= 0) return <span className="text-ink">Today</span>;
  if (ago === 1) return <span className="text-ink">Yesterday</span>;
  if (ago >= 7) {
    return (
      <span className="text-red" title="No batch for a week or more">
        ⚠ {ago} days ago
      </span>
    );
  }
  return <span className="text-muted">{dayName(iso)}</span>;
}

/** "10K", "1.2M"; a dash for nothing. */
const shortMoney = (n: number) => (n === 0 ? '—' : `${compact(n)}`);

/** One client's last 12 weeks: what its batches came to on each weekday. */
export function ClientDollars({ label, rows, today }: { label: string; rows: BatchRow[]; today: string }) {
  const d = useMemo(() => dayDollars(rows, today, 12), [rows, today]);
  const weekend = d.totals[5] + d.totals[6] > 0;
  const columns = weekend ? WEEKDAYS : COLUMNS;
  const peak = Math.max(1, ...d.weeks.flatMap((w) => w.amounts));
  if (d.count === 0) return <p className="px-3 py-3 text-sm text-muted">No batches in the last 12 weeks.</p>;
  return (
    <div className="space-y-2 px-3 py-3">
      <p className="text-sm text-ink">
        <span className="font-semibold">{label}</span>: {money(d.total)} in {d.count} batch{d.count === 1 ? '' : 'es'} over 12 weeks · about{' '}
        <span className="font-semibold">{money(d.avgPerWeek)}</span> a week
        {d.bestDay ? <> · most on <span className="font-semibold">{d.bestDay}</span></> : null}
      </p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[420px] text-sm tabular-nums">
          <thead>
            <tr className="bg-surface text-xs text-muted">
              <th className="px-3 py-1.5 text-left font-medium">Week of</th>
              {columns.map((w) => (
                <th key={w} className="px-2 py-1.5 text-right font-medium">
                  {w}
                </th>
              ))}
              <th className="px-3 py-1.5 text-right font-medium">Week total</th>
            </tr>
          </thead>
          <tbody>
            {d.weeks.map((w, wi) => (
              <tr key={w.start} className="border-t border-border">
                <td className="whitespace-nowrap px-3 py-1 text-ink">
                  {w.start.slice(5, 7)}/{w.start.slice(8, 10)}
                  {wi === 0 ? <span className="ml-1 text-xs text-muted">(this week)</span> : null}
                </td>
                {columns.map((_, i) => (
                  <td
                    key={i}
                    className={`px-2 py-1 text-right ${w.amounts[i] ? 'font-medium text-ink' : 'text-muted/40'}`}
                    style={w.amounts[i] ? { backgroundColor: `rgba(59,110,240,${(0.08 + 0.4 * (w.amounts[i] / peak)).toFixed(2)})` } : undefined}
                    title={w.amounts[i] ? money(w.amounts[i]) : undefined}
                  >
                    {shortMoney(w.amounts[i])}
                  </td>
                ))}
                <td className="px-3 py-1 text-right font-semibold text-ink">{shortMoney(w.total)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-ink/30 font-semibold">
              <td className="px-3 py-1 text-ink">12 weeks</td>
              {columns.map((_, i) => (
                <td key={i} className="px-2 py-1 text-right text-ink">
                  {shortMoney(d.totals[i])}
                </td>
              ))}
              <td className="px-3 py-1 text-right text-ink">{shortMoney(d.total)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">Dollar amounts are the batch totals the portal shows for each batch.</p>
    </div>
  );
}

/** All clients together: which weekday each client sends batches, and the total A/R each day. */
export function BatchDays() {
  const cancelRef = useRef(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [batches, setBatches] = useState<{ accounts: { id: number; label: string }[]; rows: BatchRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  /** Weekdays picked (0 = Monday); empty means every client. */
  const [picked, setPicked] = useState<number[]>([]);
  /** The client whose 12-week dollars are open. */
  const [openId, setOpenId] = useState<number | null>(null);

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
  const days = useMemo(() => (batches ? batchDaysOverview(batches.accounts, batches.rows, today) : null), [batches, today]);
  const filtered = picked.length > 0;
  /** Each client's A/R on its newest day. */
  const arNow = useMemo(() => {
    const newest = new Map<number, { day: string; ar: number }>();
    for (const r of overview?.daily ?? []) {
      const seen = newest.get(r.account_id);
      if (!seen || r.day > seen.day) newest.set(r.account_id, { day: r.day, ar: r.ar_balance });
    }
    return new Map([...newest].map(([id, v]) => [id, v.ar]));
  }, [overview]);

  const shownClients = useMemo(() => {
    if (!days) return [];
    const list = filtered ? days.clients.filter((c) => c.total > 0 && c.sendDays.some((d) => picked.includes(d))) : days.clients;
    return [...list].sort((a, b) => (arNow.get(b.id) ?? 0) - (arNow.get(a.id) ?? 0) || a.label.localeCompare(b.label));
  }, [days, picked, filtered, arNow]);

  /** One card per weekday: how many clients send then and what they owe. */
  const dayCards = useMemo(
    () =>
      COLUMNS.map((name, i) => {
        const clients = (days?.clients ?? []).filter((c) => c.total > 0 && c.sendDays.includes(i));
        return { name, index: i, count: clients.length, ar: clients.reduce((sum, c) => sum + (arNow.get(c.id) ?? 0), 0) };
      }),
    [days, arNow]
  );

  const dailyRows = useMemo(() => {
    const all = overview?.daily ?? [];
    if (!filtered) return all;
    const ids = new Set(shownClients.map((c) => c.id));
    return all.filter((r) => ids.has(r.account_id));
  }, [overview, filtered, shownClients]);
  const totalAr = useMemo(() => dailyTotalAr(dailyRows), [dailyRows]);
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
  const pickedNames = picked.map((i) => WEEKDAYS[i]).join(' + ');
  const latest = totalAr[totalAr.length - 1];
  const weekAgo = latest?.weekChange ?? null;
  const lastDays = totalAr.slice(-7).reverse();
  const anyBatches = (batches?.rows.length ?? 0) > 0;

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

  const toggle = (i: number) => setPicked((cur) => (cur.includes(i) ? cur.filter((d) => d !== i) : [...cur, i].sort()));

  return (
    <div className="space-y-5 p-4">
      {error && <p className="text-sm text-red">{error}</p>}

      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-semibold text-ink">Who sends batches on which day</h2>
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
          <p className="text-sm text-muted">No batches saved yet. Press “Read batches from portal”.</p>
        ) : (
          days && (
            <>
              <p className="text-xs text-muted">Click a day to see only the clients that send on it. Based on the last 6 months.</p>
              <div className="grid grid-cols-5 gap-2">
                {dayCards.map((d) => {
                  const on = picked.includes(d.index);
                  return (
                    <button
                      key={d.name}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(d.index)}
                      className={`rounded-lg border px-2 py-2 text-left transition-colors ${
                        on ? 'border-accent bg-accent/10' : 'border-border hover:border-accent/60'
                      }`}
                    >
                      <div className="text-sm font-semibold text-ink">{d.name}</div>
                      <div className="text-xs text-muted">👥 {d.count} clients</div>
                      <div className="text-xs font-medium tabular-nums text-ink">${compact(d.ar)} A/R</div>
                    </button>
                  );
                })}
              </div>
              {filtered && (
                <p className="text-sm text-ink">
                  Showing <span className="font-semibold">{pickedNames}</span>: {shownClients.length} client
                  {shownClients.length === 1 ? '' : 's'}.{' '}
                  <button type="button" onClick={() => setPicked([])} className="text-accent underline">
                    Show all
                  </button>
                </p>
              )}

              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full min-w-[520px] text-sm">
                  <thead>
                    <tr className="bg-surface text-xs text-muted">
                      <th className="px-3 py-1.5 text-left font-medium">Client</th>
                      {COLUMNS.map((w) => (
                        <th key={w} className="w-12 px-1 py-1.5 text-center font-medium">
                          {w}
                        </th>
                      ))}
                      <th className="px-3 py-1.5 text-right font-medium">A/R now</th>
                      <th className="px-3 py-1.5 text-right font-medium">Last batch</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownClients.map((c) => (
                      <Fragment key={c.id}>
                      <tr className={`border-t border-border ${openId === c.id ? 'bg-accent/5' : ''}`}>
                        <td className="px-3 py-1">
                          <button
                            type="button"
                            onClick={() => setOpenId((cur) => (cur === c.id ? null : c.id))}
                            aria-expanded={openId === c.id}
                            className="text-left text-ink hover:text-accent hover:underline"
                            title="Show what this client sent each day over 12 weeks"
                          >
                            {openId === c.id ? '▾' : '▸'} {c.label}
                          </button>
                        </td>
                        {COLUMNS.map((w, i) => (
                          <td key={w} className="px-1 py-1 text-center">
                            {c.sendDays.includes(i) && c.total > 0 ? (
                              <span
                                className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent/20 text-[11px] font-bold text-accent"
                                title={`${c.label} sends on ${w}`}
                              >
                                ✓
                              </span>
                            ) : (
                              <span className="text-muted/30">·</span>
                            )}
                          </td>
                        ))}
                        <td className="px-3 py-1 text-right tabular-nums text-ink">
                          {arNow.has(c.id) ? money(arNow.get(c.id) ?? 0) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1 text-right text-xs">
                          {c.total === 0 ? <span className="text-muted">No batches</span> : <LastBatch iso={c.last} today={today} />}
                        </td>
                      </tr>
                      {openId === c.id && (
                        <tr className="border-t border-border bg-accent/5">
                          <td colSpan={COLUMNS.length + 3}>
                            <ClientDollars label={c.label} rows={(batches?.rows ?? []).filter((r) => r.account_id === c.id)} today={today} />
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-semibold text-ink">
          {filtered ? `Total A/R of the ${pickedNames} clients` : 'Total A/R, all clients together'}
        </h2>
        {totalAr.length === 0 ? (
          <p className="text-sm text-muted">No balances yet. Open the All clients tab and press Update.</p>
        ) : (
          <>
            <div>
              <p className="text-3xl font-bold tabular-nums text-ink">{money(latest.total)}</p>
              <p className="text-sm text-muted">
                on {dayName(latest.day)}
                {weekAgo != null && weekAgo !== 0 ? (
                  <>
                    {' · '}
                    <span className={tone(weekAgo)}>
                      {weekAgo > 0 ? 'up' : 'down'} {money(Math.abs(weekAgo))} from a week ago
                    </span>
                  </>
                ) : null}
              </p>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <div className="rounded-lg border border-border px-3 py-2">
                <div className="mb-1 text-xs font-medium text-ink">Last 60 days</div>
                {/* The chart is built from numbers and escaped labels in clientTrend.ts. */}
                <div className="text-ink" dangerouslySetInnerHTML={{ __html: arChart }} />
              </div>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm tabular-nums">
                  <thead>
                    <tr className="bg-surface text-xs text-muted">
                      <th className="px-3 py-1.5 text-left font-medium">Day</th>
                      <th className="px-3 py-1.5 text-right font-medium">Total A/R</th>
                      <th className="px-3 py-1.5 text-right font-medium">Change from the day before</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lastDays.map((d) => (
                      <tr key={d.day} className="border-t border-border">
                        <td className="px-3 py-1.5 text-ink">{dayName(d.day)}</td>
                        <td className="px-3 py-1.5 text-right font-medium text-ink">{money(d.total)}</td>
                        <td className={`px-3 py-1.5 text-right ${tone(d.dayChange)}`}>{signed(d.dayChange)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
