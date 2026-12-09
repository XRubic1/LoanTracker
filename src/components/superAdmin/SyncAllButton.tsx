/** Super Admin: read every client's portal and refresh Aging Invoices and Broker Risk in one go. */
import { useRef, useState } from 'react';
import { syncAllAgingAndRisk, type SyncAllProgress, type SyncAllResult } from '@/lib/syncAll';

export function SyncAllButton() {
  const [progress, setProgress] = useState<SyncAllProgress | null>(null);
  const [result, setResult] = useState<SyncAllResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const run = async () => {
    if (running.current) return;
    if (!window.confirm('Read every client from the portal and recalculate all broker scores? This can take several minutes.')) return;
    running.current = true;
    setResult(null);
    setError(null);
    try {
      setResult(await syncAllAgingAndRisk(setProgress));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The sync did not finish.');
    } finally {
      running.current = false;
      setProgress(null);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <button type="button" onClick={run} disabled={!!progress} className="rounded border border-border px-2.5 py-1 font-medium text-ink hover:bg-surface disabled:opacity-50">
        {progress ? (progress.phase === 'scores' ? 'Scoring brokers…' : `Syncing ${progress.done}/${progress.total}…`) : 'Sync aging & broker risk'}
      </button>
      {progress && progress.failed > 0 && <span className="text-red">{progress.failed} failed</span>}
      {progress?.label && <span className="text-muted2">{progress.label}</span>}
      {error && <span className="text-red">{error}</span>}
      {result && (
        <span className={result.failed ? 'text-yellow' : 'text-green'}>
          Read {result.clients - result.failed} of {result.clients} clients · {result.agingFound} aging invoices found · {result.brokersScored} brokers scored
          {result.noPurchaseDate ? ` · ${result.noPurchaseDate} skipped (no purchase date)` : ''}
          {result.historyWarnings ? ` · payment history failed for ${result.historyWarnings}` : ''}
          {result.failed ? ` · ${result.failed} failed (${result.firstError})` : ''}
        </span>
      )}
    </div>
  );
}
