import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { adminTransferClient } from '@/lib/supabase-db';

/** Super admin: move a client, with everything written under it, to another team. */
export function TransferClientModal({
  clientName,
  fromTeam,
  fromOwnerId,
  teams,
  onClose,
  onMoved,
}: {
  clientName: string;
  fromTeam: string;
  fromOwnerId: string;
  /** The other teams that have an admin account. */
  teams: { ownerId: string; name: string }[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = teams.find((t) => t.ownerId === to);

  const move = async () => {
    if (!target || !window.confirm(`Move ${clientName} from ${fromTeam} to ${target.name}?\n\n${fromTeam} will no longer see its loans, reserves, batches or portal login.`)) return;
    setBusy(true);
    setError(null);
    try {
      await adminTransferClient(fromOwnerId, target.ownerId, clientName);
      onMoved();
    } catch (err) {
      setError((err as { message?: string }).message ?? String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={() => !busy && onClose()} title={`Move · ${clientName}`}>
      <div className="space-y-2.5">
        <p className="text-[12px] text-muted">
          Now in {fromTeam}. Its loans, reserves, insurance, fuel records, batches and portal login move together.
        </p>
        <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move to team" className="w-full rounded border border-border bg-surface px-2.5 py-1.5 text-[12px] text-ink">
          <option value="">Choose a team…</option>
          {teams.map((t) => (
            <option key={t.ownerId} value={t.ownerId}>
              {t.name}
            </option>
          ))}
        </select>
        {error && <div className="text-xs text-red">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} disabled={busy} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink">
            Cancel
          </button>
          <button type="button" onClick={() => void move()} disabled={busy || !target} className="rounded btn-primary px-3 py-1 text-[12px] font-medium disabled:opacity-50">
            {busy ? 'Moving…' : 'Move client'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
