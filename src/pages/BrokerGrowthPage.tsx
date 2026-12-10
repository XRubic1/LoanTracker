import { useEffect, useMemo, useState } from 'react';
import { loadBrokerGrowth, loadBrokerGrowthSeries } from '@/lib/clientAnalysisApi';
import {
  DEFAULT_GROWTH_WINDOW,
  GROWTH_WINDOWS,
  SIGNIFICANT_EXTRA,
  SIGNIFICANT_PERCENT,
  growthStory,
  significantGrowth,
  type GrowthRow,
  type GrowthWindow,
  type WeekPoint,
} from '@/lib/brokerGrowth';
import { SCREEN_COLORS, barChartSvg, lineChartSvg } from '@/lib/clientTrend';

const STORAGE_KEY = 'loan-tracker-broker-growth-days';
const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const shortDay = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;

function savedWindow(): GrowthWindow {
  try {
    const n = Number(localStorage.getItem(STORAGE_KEY));
    return (GROWTH_WINDOWS as readonly number[]).includes(n) ? (n as GrowthWindow) : DEFAULT_GROWTH_WINDOW;
  } catch {
    return DEFAULT_GROWTH_WINDOW;
  }
}

const rowKey = (r: GrowthRow) => `${r.accountId}|${r.broker}`;

export function BrokerGrowthPage() {
  const [days, setDays] = useState<GrowthWindow>(savedWindow);
  const [rows, setRows] = useState<GrowthRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setRows(null);
    setError(null);
    loadBrokerGrowth(days)
      .then((data) => {
        if (!live) return;
        const list = significantGrowth(data);
        setRows(list);
        setSelected((cur) => (cur && list.some((r) => rowKey(r) === cur) ? cur : list[0] ? rowKey(list[0]) : null));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load broker growth'));
    return () => {
      live = false;
    };
  }, [days]);

  const pick = (d: GrowthWindow) => {
    setDays(d);
    try {
      localStorage.setItem(STORAGE_KEY, String(d));
    } catch {
      /* the choice just is not remembered */
    }
  };

  const current = rows?.find((r) => rowKey(r) === selected) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Broker growth</h1>
          <p className="text-xs text-muted">
            Clients whose purchases from one broker grew {SIGNIFICANT_PERCENT}%+ (and {money(SIGNIFICANT_EXTRA)}+) in the last {days} days against the {days} days before.
          </p>
        </div>
        <div className="ml-auto inline-flex rounded-full bg-surface p-0.5" role="group" aria-label="Period">
          {GROWTH_WINDOWS.map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={d === days}
              onClick={() => pick(d)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${d === days ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}
            >
              {d} days
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <p className="rounded-lg border border-border p-6 text-center text-sm text-red">{error}</p>
      ) : !rows ? (
        <p className="p-6 text-center text-sm text-muted">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-border p-6 text-center text-sm text-muted">No client grew significantly with a broker in the last {days} days.</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="overflow-hidden rounded-xl border border-border bg-panel">
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-panel text-left text-[11px] uppercase tracking-wide text-muted">
                  <tr>
                    <th className="px-3 py-2">Client / broker</th>
                    <th className="px-3 py-2 text-right">Last {days}d</th>
                    <th className="px-3 py-2 text-right">Growth</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={rowKey(r)}
                      onClick={() => setSelected(rowKey(r))}
                      className={`cursor-pointer border-t border-border hover:bg-surface ${rowKey(r) === selected ? 'bg-surface' : ''}`}
                    >
                      <td className="px-3 py-2">
                        <div className="font-semibold text-ink">{r.client}</div>
                        <div className="text-xs text-muted">{r.broker}</div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {money(r.current)}
                        <div className="text-xs text-muted">was {money(r.previous)}</div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className="rounded-full bg-green/15 px-2 py-0.5 text-xs font-semibold text-green">{r.isNew ? 'New' : `+${Math.round(r.percent ?? 0)}%`}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {current && <Detail key={rowKey(current)} row={current} />}
        </div>
      )}
    </div>
  );
}

/** The weekly story of one client with one broker: when it started, when it took off, and the share of the client's business. */
function Detail({ row }: { row: GrowthRow }) {
  const [weeks, setWeeks] = useState<WeekPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadBrokerGrowthSeries(row.accountId)
      .then((s) => {
        if (!live) return;
        const b = s.brokers.find((x) => x.broker === row.broker);
        setWeeks(s.weeks.map((week, i) => ({ week, broker: b?.amounts[i] ?? 0, total: s.totals[i] ?? 0 })));
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'Could not load the weekly figures'));
    return () => {
      live = false;
    };
  }, [row.accountId, row.broker]);

  const story = useMemo(() => (weeks ? growthStory(weeks) : null), [weeks]);
  const bars = useMemo(
    () => (weeks ? barChartSvg(weeks.map((w) => ({ label: shortDay(w.week), value: w.broker })), SCREEN_COLORS, `Weekly purchases from ${row.broker}`) : ''),
    [weeks, row.broker]
  );
  const share = useMemo(
    () =>
      weeks
        ? lineChartSvg(
            weeks.map((w) => ({ label: shortDay(w.week), value: w.total > 0 ? Math.round((w.broker / w.total) * 100) : 0 })),
            SCREEN_COLORS,
            `${row.broker} share of ${row.client}'s purchases (%)`,
            false
          )
        : '',
    [weeks, row.broker, row.client]
  );

  return (
    <div className="space-y-4 rounded-xl border border-border bg-panel p-4">
      <div>
        <div className="text-base font-semibold text-ink">{row.client}</div>
        <div className="text-sm text-muted">with {row.broker}</div>
      </div>
      {error ? (
        <p className="text-sm text-red">{error}</p>
      ) : !weeks || !story ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Fact label="First bought" value={story.firstWeek ? `week of ${shortDay(story.firstWeek)}` : '—'} />
            <Fact label="Took off" value={story.tookOffWeek ? `week of ${shortDay(story.tookOffWeek)}` : 'steady'} />
            <Fact label="Share at start" value={story.shareThen != null ? `${Math.round(story.shareThen)}%` : '—'} />
            <Fact label="Share now" value={story.shareNow != null ? `${Math.round(story.shareNow)}%` : '—'} />
          </div>
          <Chart title="Purchases from this broker per week" svg={bars} />
          <Chart title="Share of the client's purchases (%)" svg={share} />
          <p className="text-xs text-muted">Weeks start on Monday; the last 26 weeks. "Took off" is the first week the broker's amount was double its usual and at least {money(SIGNIFICANT_EXTRA)}.</p>
        </>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-surface px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="text-sm font-semibold text-ink">{value}</div>
    </div>
  );
}

function Chart({ title, svg }: { title: string; svg: string }) {
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-muted">{title}</div>
      {svg ? <div className="text-ink" dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="text-xs text-muted">Not enough data.</p>}
    </div>
  );
}
