/** "Recalculate all" on the Brokers page. The work runs on the server; this shows everyone how far it is and when it last ran. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadRecalcStatus, startRecalcAll, type RecalcStatus } from '@/lib/brokerRiskApi';

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const who = (email: string | null) => (email ? ` by ${email.split('@')[0]}` : '');

export function RecalcAll() {
  const [status, setStatus] = useState<RecalcStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  /** A run seen going on this visit has ended: the figures on screen are from before it. */
  const [finished, setFinished] = useState(false);
  const wasRunning = useRef(false);

  const take = useCallback((s: RecalcStatus) => {
    if (wasRunning.current && !s.running) setFinished(true);
    wasRunning.current = s.running;
    setStatus(s);
  }, []);
  const running = !!status?.running;
  useEffect(() => {
    let live = true;
    const ask = () => loadRecalcStatus().then((s) => live && take(s), () => undefined);
    void ask();
    // Often while it runs, now and then otherwise, so a run someone else starts shows up.
    const timer = window.setInterval(ask, running ? 5000 : 30000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [running, take]);

  const start = async () => {
    if (!window.confirm('Read every client from the portal again, recalculate all brokers and fetch their FactorSoft details? It runs on the server for a while; you can leave this page.')) return;
    setStarting(true);
    setError(null);
    setFinished(false);
    try {
      take(await startRecalcAll());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start.');
    } finally {
      setStarting(false);
    }
  };

  if (!status) return null;
  const share = status.phase === 'clients' && status.total ? Math.round((status.done / status.total) * 100) : null;
  return (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2 text-[12px]">
      {error && <span className="text-yellow">{error}</span>}
      {status.running ? (
        <span className="flex items-center gap-2 rounded-full border border-accent/40 bg-accent/10 px-3 py-1 font-medium text-accent" role="status">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          {status.phase === 'clients'
            ? `Recalculating · clients ${status.done} of ${status.total}${share !== null ? ` (${share}%)` : ''}`
            : status.phase === 'factorsoft'
              ? `Recalculating · FactorSoft details ${status.done.toLocaleString('en-US')} of ${status.total.toLocaleString('en-US')}`
              : `Recalculating · scoring brokers${status.brokersLeft ? `, ${status.brokersLeft.toLocaleString('en-US')} left` : ''}`}
          {who(status.startedBy)}
        </span>
      ) : (
        <span className="text-muted">
          {status.finishedAt ? `Last recalculation ${when(status.finishedAt)}${who(status.startedBy)}${status.failed ? ` · ${status.failed} clients failed` : ''}` : status.scoresAt ? `Scores last updated ${when(status.scoresAt)}` : 'Not calculated yet'}
        </span>
      )}
      {finished && !status.running && (
        <button type="button" onClick={() => window.location.reload()} className="rounded-lg border border-green/40 px-3 py-1.5 font-medium text-green">
          Show new figures
        </button>
      )}
      {status.canStart && (
        <button type="button" onClick={() => void start()} disabled={starting || status.running} className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-white disabled:opacity-60">
          Recalculate all
        </button>
      )}
    </div>
  );
}
