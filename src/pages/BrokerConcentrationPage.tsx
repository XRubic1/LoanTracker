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

/** A bar from 0 to 25% of A/R, with a mark at the limit. */
const BAR_SCALE = CONCENTRATION_WARNING_PERCENT * 1.25;

function ClientCard({ row, today }: { row: ConcentrationRow; today: string }) {
  const flagged = row.warnings.length > 0;
  const old = row.asOf ? daysOld(row.asOf, today) : 0;
  return (
    <div className={`rounded-lg border px-4 py-3 ${flagged ? 'border-red/40 bg-red/5' : 'border-border'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-ink">
          {row.label}
          {flagged && (
            <span className="ml-2 rounded bg-red/10 px-1.5 py-0.5 text-[10px] font-medium text-red">
              ⚠ Over {CONCENTRATION_WARNING_PERCENT}%
            </span>
          )}
        </h3>
        <span className="text-xs text-muted tabular-nums">
          {row.arBalance != null ? `A/R ${whole(row.arBalance)}` : 'No data yet'}
          {row.asOf ? ` · ${row.asOf}` : ''}
          {old > 3 ? <span className="ml-1 text-red">· {old} days old</span> : null}
        </span>
      </div>

      {row.brokers.length === 0 ? (
        <p className="mt-2 text-xs text-muted">No balances saved yet. Press “Refresh balances”.</p>
      ) : (
        <table className="mt-2 w-full text-sm tabular-nums">
          <thead>
            <tr className="border-b border-border text-right text-[11px] text-muted">
              <th className="py-1 text-left font-semibold text-ink">Broker</th>
              <th className="py-1 font-semibold text-ink">Balance</th>
              <th className="w-36 py-1 pl-3 font-semibold text-ink">% of A/R</th>
            </tr>
          </thead>
          <tbody>
            {row.brokers.slice(0, BROKERS_SHOWN).map((b) => (
              <tr key={b.name} className={`text-right ${b.over ? 'font-medium text-red' : 'text-ink'}`}>
                <td className="max-w-[220px] truncate py-1 text-left" title={b.name}>
                  {b.over ? '⚠ ' : ''}
                  {b.name}
                </td>
                <td className="py-1">{whole(b.balance)}</td>
                <td className="py-1 pl-3">
                  <div className="flex items-center justify-end gap-2">
                    <span className="relative inline-block h-1.5 w-16 overflow-hidden rounded-full bg-border">
                      <span
                        className={`absolute inset-y-0 left-0 rounded-full ${b.over ? 'bg-red' : 'bg-accent'}`}
                        style={{ width: `${Math.min(100, (b.percent / BAR_SCALE) * 100)}%` }}
                      />
                    </span>
                    <span className="w-12">{b.percent.toFixed(1)}%</span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {flagged && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-red">
          {row.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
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
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="page-title">Broker Concentration</h1>
      </div>
      <p className="text-sm text-muted2">
        Each client's {BROKERS_SHOWN} biggest brokers by current balance, and how much of the client's A/R each one owes. A
        client is flagged when one broker is more than {CONCENTRATION_WARNING_PERCENT}% of its A/R. Balances are saved every
        night.
      </p>

      {error && (
        <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!rows || rows.length === 0 || progress != null}
          onClick={() => void refresh()}
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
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
        <div className="space-y-1 rounded-lg border border-red/40 bg-red/5 px-3 py-2" role="alert">
          <p className="text-sm font-medium text-red">
            ⚠ {flagged.length} client{flagged.length === 1 ? ' has' : 's have'} a broker over {CONCENTRATION_WARNING_PERCENT}% of A/R
          </p>
          <label className="flex items-center gap-2 text-xs text-ink">
            <input type="checkbox" checked={onlyOver} onChange={(e) => setOnlyOver(e.target.checked)} />
            Show only these clients
          </label>
        </div>
      )}

      {rows && rows.length === 0 && (
        <p className="py-6 text-center text-sm text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        {shown.map((row) => (
          <ClientCard key={row.id} row={row} today={today} />
        ))}
      </div>
    </div>
  );
}
