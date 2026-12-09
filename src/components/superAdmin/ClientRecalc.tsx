/** Super Admin: re-read one client from the portal (aging invoices + payment history) and recalculate the broker scores. */
import { useRef, useState } from 'react';
import { syncAgingAccount } from '@/lib/agingInvoicesApi';
import { recalculateScores } from '@/lib/brokerRiskApi';

export function ClientRecalc({ accounts }: { accounts: { id: number; label: string }[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const running = useRef(false);

  if (accounts.length === 0) return null;

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setNote(null);
    try {
      let found = 0;
      let noDate = 0;
      for (let i = 0; i < accounts.length; i += 1) {
        setBusy(`Reading ${accounts[i].label} (${i + 1}/${accounts.length})…`);
        const r = (await syncAgingAccount(accounts[i].id)).result;
        found += r.added + r.updated;
        noDate += r.noPurchaseDate;
      }
      setBusy('Recalculating broker scores…');
      const s = await recalculateScores();
      setNote({ ok: true, text: `Done: ${found} aging invoices updated${noDate ? `, ${noDate} skipped (no purchase date)` : ''}; ${s.brokers} brokers scored.` });
    } catch (e) {
      setNote({ ok: false, text: `Did not finish: ${e instanceof Error ? e.message : 'something went wrong'}. The last saved data is unchanged.` });
    } finally {
      running.current = false;
      setBusy(null);
    }
  };

  return (
    <div className="flex items-center gap-2 text-xs">
      <button type="button" onClick={run} disabled={!!busy} title="Re-reads this client's aging invoices and payment history from the portal and recalculates the broker risk scores. No AI is used." className="rounded-lg border border-border px-3 py-1.5 text-sm text-ink hover:bg-surface disabled:opacity-60">{busy ? 'Recalculating…' : 'Recalculate risk'}</button>
      {busy && <span className="max-w-[14rem] truncate text-muted2">{busy}</span>}
      {note && <span className={`max-w-[18rem] truncate ${note.ok ? 'text-green' : 'text-red'}`} title={note.text}>{note.text}</span>}
    </div>
  );
}
