import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BROKERS_SHOWN,
  CONCENTRATION_WARNING_PERCENT,
  concentrationRow,
  sortConcentration,
  type ConcentrationRow,
} from '@/lib/brokerConcentration';
import { loadConcentration, snapshotAnalysis } from '@/lib/clientAnalysisApi';

const whole = (n: number | null) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const daysOld = (isoDay: string, today: string) =>
  Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(isoDay + 'T00:00:00Z')) / (24 * 60 * 60 * 1000));


/** One client, one table row: the same five broker columns every time, biggest first. */
function ClientRow({ row, today }: { row: ConcentrationRow; today: string }) {
  const flagged = row.warnings.length > 0;
  const old = row.asOf ? daysOld(row.asOf, today) : 0;
  return (
    <tr className={`border-t border-border align-top ${flagged ? 'bg-red/5' : ''}`}>
      <td className="px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-semibold text-ink">{row.label}</span>
          {flagged && (
            <span className="rounded bg-red/10 px-1.5 py-0.5 text-[11px] font-medium text-red" title={row.warnings.join(' ')}>
              ⚠ Over {CONCENTRATION_WARNING_PERCENT}%
            </span>
          )}
        </div>
        <div className="text-xs text-muted tabular-nums">
          {row.arBalance != null ? `A/R ${whole(row.arBalance)}` : 'No data yet'}
          {row.asOf ? ` · ${row.asOf.slice(5, 7)}/${row.asOf.slice(8, 10)}` : ''}
          {old > 3 ? <span className="text-red"> · {old} days old</span> : null}
        </div>
      </td>
      {Array.from({ length: BROKERS_SHOWN }, (_, i) => {
        const b = row.brokers[i];
        return (
          <td key={i} className="max-w-[170px] px-3 py-2">
            {b ? (
              <div title={`${b.name}: ${whole(b.balance)} (${b.percent.toFixed(1)}% of A/R)`}>
                <div className={`text-sm tabular-nums ${b.over ? 'font-bold text-red' : 'text-ink'}`}>
                  <span className="font-semibold">{b.percent.toFixed(1)}%</span>
                  <span className="ml-2 text-xs font-normal text-muted">{whole(b.balance)}</span>
                </div>
                <div className={`truncate text-xs ${b.over ? 'text-red' : 'text-muted2'}`}>{b.name}</div>
              </div>
            ) : (
              <span className="text-muted">—</span>
            )}
          </td>
        );
      })}
    </tr>
  );
}

/** For each client, its five biggest brokers with what they owe now, warning when one is over 20% of A/R. */
export function BrokerConcentrationPage() {
  const cancelRef = useRef(false);
  const [rows, setRows] = useState<ConcentrationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [onlyOver, setOnlyOver] = useState(false);

  const load = useCallback(async () => {
    try {
      const clients = await loadConcentration();
      setRows(sortConcentration(clients.map(concentrationRow)));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const today = todayEt();
  const flagged = useMemo(() => (rows ?? []).filter((r) => r.warnings.length > 0), [rows]);
  const shown = onlyOver ? flagged : (rows ?? []);

  const refresh = async () => {
    if (!rows) return;
    cancelRef.current = false;
    setProblems([]);
    const failed: string[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (cancelRef.current) break;
      setProgress({ done: i, total: rows.length });
      try {
        await snapshotAnalysis(rows[i].id);
      } catch (err) {
        failed.push(`${rows[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    setProgress(null);
    setProblems(failed);
    await load();
  };

  return (
    <div className="space-y-3">
      <div className="page-header">
        <h1 className="page-title">Broker Concentration</h1>
      </div>
      <p className="text-xs text-muted2">
        Top {BROKERS_SHOWN} brokers per client by share of A/R. Flagged in red when one is more than {CONCENTRATION_WARNING_PERCENT}% of
        its A/R. Saved every night.
      </p>

      {error && (
        <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!rows || rows.length === 0 || progress != null}
          onClick={() => void refresh()}
          className="rounded-lg btn-primary px-3 py-1.5 text-sm disabled:opacity-60"
        >
          {progress ? `Refreshing ${progress.done + 1} of ${progress.total}…` : 'Refresh balances'}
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

      {flagged.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-red/40 bg-red/5 px-3 py-1.5" role="alert">
          <p className="text-sm font-medium text-red">
            ⚠ {flagged.length} client{flagged.length === 1 ? ' has' : 's have'} a broker over {CONCENTRATION_WARNING_PERCENT}% of A/R
          </p>
          <label className="flex items-center gap-1.5 text-xs text-ink">
            <input type="checkbox" checked={onlyOver} onChange={(e) => setOnlyOver(e.target.checked)} />
            Only these
          </label>
        </div>
      )}

      {rows && rows.length === 0 && (
        <p className="py-6 text-center text-sm text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
      )}

      {shown.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[880px] text-left">
            <thead>
              <tr className="bg-surface text-xs text-muted">
                <th className="px-3 py-1.5 font-medium">Client</th>
                {Array.from({ length: BROKERS_SHOWN }, (_, i) => (
                  <th key={i} className="px-3 py-1.5 font-medium">
                    {i === 0 ? 'Biggest broker' : `#${i + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <ClientRow key={row.id} row={row} today={today} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
