import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { adminTransferClient } from '@/lib/supabase-db';

export interface MovingClient {
  /** The list's own id for the row. */
  key: string;
  name: string;
  team: string;
  ownerId: string;
}

/** Super admin: move one or several clients, with everything written under them, to another team. */
export function TransferClientModal({
  clients,
  teams,
  onClose,
  onMoved,
}: {
  clients: MovingClient[];
  /** Teams that have an admin account. */
  teams: { ownerId: string; name: string }[];
  onClose: () => void;
  /** The keys of the clients that were moved (some may have been refused). */
  onMoved: (keys: string[]) => void;
}) {
  const [to, setTo] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [finished, setFinished] = useState(false);
  const target = teams.find((t) => t.ownerId === to);
  const busy = progress !== null;
  /** Those not already in the chosen team. */
  const todo = clients.filter((c) => c.ownerId !== to);
  const many = todo.length !== 1;
  const title = clients.length === 1 ? clients[0].name : `${clients.length} clients`;

  const move = async () => {
    if (!target || !todo.length) return;
    if (!window.confirm(`Move ${many ? `${todo.length} clients` : todo[0].name} to ${target.name}?\n\nTheir current teams will no longer see their loans, reserves, batches or portal logins.`)) return;
    const moved: string[] = [];
    const refused: string[] = [];
    // One at a time: one that is refused does not stop the rest.
    for (const [i, c] of todo.entries()) {
      setProgress(i);
      try {
        await adminTransferClient(c.ownerId, target.ownerId, c.name);
        moved.push(c.key);
      } catch (err) {
        refused.push(`${c.name}: ${(err as { message?: string }).message ?? String(err)}`);
      }
    }
    setProgress(null);
    setFailed(refused);
    setFinished(true);
    onMoved(moved);
  };

  return (
    <Modal open onClose={() => !busy && onClose()} title={`Move · ${title}`}>
      <div className="space-y-2.5">
        <ul className="max-h-40 overflow-auto text-[12px] text-ink">
          {clients.map((c) => (
            <li key={c.key} className="flex justify-between gap-3">
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 text-muted">{c.team}</span>
            </li>
          ))}
        </ul>
        {!finished && (
          <>
            <p className="text-[12px] text-muted">Loans, reserves, insurance, fuel records, batches and portal logins move with each client.</p>
            <select value={to} onChange={(e) => setTo(e.target.value)} disabled={busy} aria-label="Move to team" className="w-full rounded border border-border bg-surface px-2.5 py-1.5 text-[12px] text-ink">
              <option value="">Choose a team…</option>
              {teams.map((t) => (
                <option key={t.ownerId} value={t.ownerId}>
                  {t.name}
                </option>
              ))}
            </select>
          </>
        )}
        {finished && (
          <div className="text-xs">
            <div className="text-ink">{failed.length ? `${failed.length} could not be moved:` : 'Moved.'}</div>
            {failed.map((f) => (
              <div key={f} className="text-red">
                {f}
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} disabled={busy} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink">
            {finished ? 'Close' : 'Cancel'}
          </button>
          {!finished && (
            <button type="button" onClick={() => void move()} disabled={busy || !target || !todo.length} className="rounded btn-primary px-3 py-1 text-[12px] font-medium disabled:opacity-50">
              {busy ? `Moving ${progress! + 1} of ${todo.length}…` : many ? `Move ${todo.length} clients` : 'Move client'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
