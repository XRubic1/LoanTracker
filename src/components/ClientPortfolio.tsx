/** Client Portfolio: every client on one compact line, the ones that need a look pinned on top. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadOverview, refreshAnalysis, type OverviewData } from '@/lib/clientAnalysisApi';
import {
  FILTERS,
  changeFor,
  filterCounts,
  filterRows,
  portfolioRow,
  reviewOrder,
  sortRows,
  type ChangeWindow,
  type FilterId,
  type PortfolioRow,
  type Signal,
  type SortKey,
} from '@/lib/clientPortfolio';

/** Today in New York, where the portal's business day runs. */
export const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

export const money = (n: number | null | undefined) => (n == null ? '—' : `$${Math.round(n).toLocaleString('en-US')}`);

/** 1,234,000 → $1.23M, 412,000 → $412k: short enough for a narrow column. */
export const shortMoney = (n: number | null | undefined) => {
  if (n == null) return '—';
  const a = Math.abs(n);
  if (a >= 1_000_000) return `$${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (a >= 10_000) return `$${Math.round(n / 1000)}k`;
  return money(n);
};

export const FAINT = 'border-[rgba(128,128,128,0.16)]';
export const LABEL = 'text-[10px] font-semibold uppercase tracking-widest text-label';

/** A small line through the weekly balances, green when the client ended higher. */
export function Spark({ values, width = 56, height = 16 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <span className="text-muted">—</span>;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const points = values
    .map((v, i) => `${((i / (values.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`)
    .join(' ');
  const up = values[values.length - 1] >= values[0];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={points} fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" stroke="currentColor" className={up ? 'text-green' : 'text-red'} />
    </svg>
  );
}

/** ▲ 12% / ▼ 8%, coloured by direction. */
export function Delta({ percent, className = '' }: { percent: number | null | undefined; className?: string }) {
  if (percent == null) return <span className="text-muted">—</span>;
  const up = percent >= 0;
  return (
    <span className={`${up ? 'text-green' : 'text-red'} ${className}`}>
      {up ? '▲' : '▼'} {Math.abs(percent).toFixed(0)}%
    </span>
  );
}

/** A thin bar for how much of the credit limit is used: amber near it, red over it. */
export function LimitBar({ used, wide = false }: { used: number | null; wide?: boolean }) {
  if (used == null) return <span className="text-muted">—</span>;
  const tone = used > 100 ? 'bg-red' : used >= 95 ? 'bg-yellow' : 'bg-accent';
  const text = used > 100 ? 'text-red' : used >= 95 ? 'text-yellow' : 'text-muted2';
  return (
    <span className="inline-flex items-center gap-2" title={`${used.toFixed(0)}% of the credit limit`}>
      <span className={`h-1.5 overflow-hidden rounded-full bg-surface ${wide ? 'w-32' : 'w-14'}`}>
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, used)}%` }} />
      </span>
      <span className={`w-9 text-right text-[11px] ${text}`}>{used.toFixed(0)}%</span>
    </span>
  );
}

const tagTone = (s: Signal) => (s.severity >= 4 ? 'bg-red/10 text-red' : s.severity >= 3 ? 'bg-yellow/15 text-yellow' : 'bg-accent/10 text-accent');

export function SignalTag({ signal }: { signal: Signal }) {
  return (
    <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium ${tagTone(signal)}`} title={signal.detail}>
      {signal.label}
    </span>
  );
}

/** The signals of a row: the two most serious, then "+n" for the rest. */
function Signals({ row }: { row: PortfolioRow }) {
  if (row.signals.length === 0) return null;
  const rest = row.signals.slice(2);
  return (
    <span className="inline-flex items-center justify-end gap-1">
      {row.signals.slice(0, 2).map((s) => (
        <SignalTag key={s.id} signal={s} />
      ))}
      {rest.length > 0 && (
        <span className="text-[10px] text-muted" title={rest.map((s) => s.detail).join(' ')}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

const WINDOWS: ChangeWindow[] = [7, 30, 90];

/** `onOpenClient` opens the app's client profile window for a client name. */
export function ClientPortfolio({ onOpenClient }: { onOpenClient?: (name: string) => void }) {
  const cancelRef = useRef(false);
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [filters, setFilters] = useState<FilterId[]>([]);
  const [query, setQuery] = useState('');
  const [days, setDays] = useState<ChangeWindow>(30);
  const [sort, setSort] = useState<{ key: SortKey; down: boolean } | null>(null);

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
    () => (data?.accounts ?? []).map((a) => portfolioRow(a, data?.daily ?? [], data?.months ?? [], today)),
    [data, today]
  );
  const counts = useMemo(() => filterCounts(all), [all]);

  const shown = useMemo(() => filterRows(all, filters, query), [all, filters, query]);
  /** Needs-review clients are pinned on top unless a filter or the search already narrows the list. */
  const pinned = filters.length === 0 && query.trim() === '';
  const sorted = (rows: PortfolioRow[], fallback: PortfolioRow[]) => (sort ? sortRows(rows, sort.key, sort.down, days) : fallback);
  const top = useMemo(
    () => (pinned ? sorted(shown.filter((r) => r.needsReview), reviewOrder(shown)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, pinned, sort, days]
  );
  const rest = useMemo(
    () => {
      const rows = pinned ? shown.filter((r) => !r.needsReview) : shown;
      return sort ? sortRows(rows, sort.key, sort.down, days) : sortRows(rows, 'balance', true);
    },
    [shown, pinned, sort, days]
  );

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

  const toggle = (id: FilterId) => setFilters((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
  const pick = (key: SortKey) => setSort((s) => ({ key, down: s?.key === key ? !s.down : key !== 'label' }));

  const head = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => (
    <th className={`px-2 py-2 ${align === 'left' ? 'text-left' : 'text-right'}`}>
      <button type="button" onClick={() => pick(key)} className={`${LABEL} hover:text-ink`}>
        {label}
        {sort?.key === key ? (sort.down ? ' ↓' : ' ↑') : ''}
      </button>
    </th>
  );

  const line = (row: PortfolioRow) => (
    <tr key={row.id} onClick={() => onOpenClient?.(row.label)} className={`cursor-pointer border-b ${FAINT} hover:bg-row-hover`}>
      <td className="px-2 py-2 text-left font-medium text-ink">{row.label}</td>
      <td className="px-2 py-2 text-right text-ink">{shortMoney(row.balance)}</td>
      <td className="px-2 py-2 text-right text-xs">
        <span className="inline-flex items-center justify-end gap-2">
          <Spark values={row.trend} />
          <Delta percent={changeFor(row, days)?.percent} className="w-12 text-right" />
        </span>
      </td>
      <td className="px-2 py-2 text-right">
        <LimitBar used={row.limitUsed} />
        {row.over && (
          <div className="mt-0.5 text-[10px] leading-tight text-red">
            {money(row.over.overBy)} over · since {row.over.since.slice(5).replace('-', '/')} · {row.over.days}d
          </div>
        )}
      </td>
      <td className="px-2 py-2 text-right">
        <Signals row={row} />
      </td>
    </tr>
  );

  const group = (label: string, count: number) => (
    <tr>
      <td colSpan={5} className={`px-2 pb-1 pt-3 ${LABEL}`}>
        {label} · {count}
      </td>
    </tr>
  );

  return (
    <div className="space-y-3 px-4 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filters">
          {FILTERS.map((f) => {
            const on = filters.includes(f.id);
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(f.id)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  on ? 'border-accent bg-accent/10 text-ink' : 'border-border text-muted hover:text-ink'
                }`}
              >
                {f.label} <span className="text-muted">{counts[f.id]}</span>
              </button>
            );
          })}
          {filters.length > 0 && (
            <button type="button" onClick={() => setFilters([])} className="text-[11px] text-muted hover:text-ink">
              Clear
            </button>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search clients"
            className="w-36 rounded-lg border border-border bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent"
          />
          <span className="inline-flex overflow-hidden rounded-lg border border-border" role="group" aria-label="Change over">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={days === w}
                onClick={() => setDays(w)}
                className={`px-2 py-1 text-[11px] ${days === w ? 'bg-accent/10 text-ink' : 'text-muted hover:text-ink'}`}
              >
                {w}d
              </button>
            ))}
          </span>
          <button
            type="button"
            disabled={!data || progress != null || data.accounts.length === 0}
            onClick={() => void updateAll()}
            className="rounded-lg btn-primary px-3 py-1 text-[12px] disabled:opacity-60"
          >
            {progress ? `${progress.done + 1}/${progress.total}…` : 'Update all'}
          </button>
          {progress && (
            <button type="button" onClick={() => (cancelRef.current = true)} className="text-[11px] text-muted hover:text-ink">
              Stop
            </button>
          )}
        </div>
      </div>

      {error && <p className="text-sm text-red">{error}</p>}
      {problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-red">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {data && data.accounts.length === 0 && <p className="py-6 text-center text-sm text-muted">No client has a portal login yet.</p>}
      {data && data.accounts.length > 0 && data.daily.length === 0 && <p className="text-sm text-muted">No balances yet. Press Update all.</p>}

      {data && shown.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm tabular-nums">
            <thead>
              <tr className={`border-b ${FAINT}`}>
                {head('label', 'Client', 'left')}
                {head('balance', 'A/R')}
                {head('change', `${days} days`)}
                {head('limit', 'Limit used')}
                <th className={`px-2 py-2 text-right ${LABEL}`}>Signals</th>
              </tr>
            </thead>
            <tbody>
              {top.length > 0 && group('Needs review', top.length)}
              {top.map(line)}
              {top.length > 0 && rest.length > 0 && group('Others', rest.length)}
              {rest.map(line)}
            </tbody>
          </table>
        </div>
      )}
      {data && all.length > 0 && shown.length === 0 && <p className="py-6 text-center text-sm text-muted">No client matches.</p>}
    </div>
  );
}
