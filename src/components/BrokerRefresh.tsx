/**
 * "Refresh Data" for one broker. While it runs the profile under it is blurred and disabled with a progress overlay;
 * if it fails the last saved information stays as it was, the overlay goes away and the error can be retried.
 * It reads only this broker's clients and never calls the AI.
 */
import { useRef, useState } from 'react';
import { finishBrokerRefresh, refreshBrokerAccount, startBrokerRefresh } from '@/lib/brokerRiskApi';

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export function BrokerRefresh({ brokerKey, brokerName, onDone, children }: { brokerKey: string; brokerName: string; onDone: () => void; children: React.ReactNode }) {
  const [progress, setProgress] = useState<{ step: number; total: number; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const running = useRef(false);

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setError(null);
    setNotice(null);
    let token: string | null = null;
    try {
      setProgress({ step: 0, total: 1, text: 'Starting…' });
      const start = await startBrokerRefresh(brokerKey);
      token = start.token;
      const total = start.accounts.length + 1;
      let warnings = 0;
      for (let i = 0; i < start.accounts.length; i += 1) {
        const a = start.accounts[i];
        setProgress({ step: i, total, text: `Reading ${a.label || 'client'} (${i + 1} of ${start.accounts.length})…` });
        const r = await refreshBrokerAccount(brokerKey, token, a.id);
        if (r.result.historyWarning) warnings += 1;
      }
      setProgress({ step: total - 1, total, text: 'Recalculating the score…' });
      await finishBrokerRefresh(brokerKey, token, false);
      token = null;
      setNotice(warnings ? `Refreshed, but the payment history of ${warnings} client${warnings === 1 ? '' : 's'} could not be read, so it was left as it was.` : 'Refreshed.');
      onDone();
    } catch (e) {
      const message = errText(e);
      setError(message);
      // The token is only held once the broker was locked; release it, keeping what was saved before.
      if (token) await finishBrokerRefresh(brokerKey, token, true, message).catch(() => undefined);
    } finally {
      running.current = false;
      setProgress(null);
    }
  };

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <button type="button" onClick={run} disabled={!!progress} className="rounded border border-border px-3 py-1 text-[12px] font-medium text-ink hover:bg-surface disabled:opacity-50">
          {progress ? 'Refreshing…' : 'Refresh Data'}
        </button>
        <span className="text-[11px] text-muted">Reads only {brokerName}’s invoices from its clients and recalculates its score. No AI is used.</span>
        {notice && <span className="text-[11px] text-green">{notice}</span>}
      </div>
      {error && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-xs text-red">
          <span>The refresh did not finish: {error} The last saved information is still shown.</span>
          <button type="button" onClick={run} className="rounded border border-red/40 px-2 py-0.5 font-semibold">Retry</button>
        </div>
      )}
      <div className="relative">
        <div className={progress ? 'pointer-events-none select-none opacity-60 blur-[2px]' : ''} aria-busy={!!progress}>{children}</div>
        {progress && (
          <div className="absolute inset-0 z-10 flex items-center justify-center" role="status" aria-live="polite">
            <div className="w-72 rounded-xl border border-border bg-panel p-4 shadow-lg">
              <div className="flex items-center gap-2 text-sm font-medium text-ink">
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                Refreshing {brokerName}
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-border"><div className="h-full bg-accent transition-all" style={{ width: `${Math.max(5, (progress.step / progress.total) * 100)}%` }} /></div>
              <p className="mt-2 text-xs text-muted">{progress.text}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
