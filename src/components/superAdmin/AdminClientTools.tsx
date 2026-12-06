import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { AdminIcon } from '@/components/superAdmin/AdminIcon';
import { adminMergeClients, type AdminClientRow } from '@/lib/supabase-db';
import { findDuplicateClients, type DuplicateGroup } from '@/lib/clientMerge';
import { savePortalAccount } from '@/lib/portalUpload';

const field = 'w-full rounded border border-border bg-surface px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-accent';

/** Save a web (portal) login for a client on behalf of its team. The login is checked against the portal before it is stored. */
export function WebSetupModal({
  clientName,
  clientId,
  teamName,
  ownerId,
  onClose,
  onSaved,
}: {
  clientName: string;
  /** The Clients-list record the login is linked to, when there is one. */
  clientId: number | null;
  teamName: string | null;
  ownerId: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [url, setUrl] = useState('https://clients.trufunding.net');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!ownerId) return setError('This client has no team, so a login cannot be saved for it.');
    if (!username.trim() || !password) return setError('Enter the username and password.');
    setBusy(true);
    setError(null);
    try {
      await savePortalAccount({
        label: clientName,
        username: username.trim(),
        password,
        portal_url: url.trim(),
        asOwner: ownerId,
        ...(clientId != null ? { client_id: clientId } : {}),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Web login · ${clientName}`}>
      <div className="space-y-2.5">
        <div className="text-[11px] text-muted">{teamName ?? 'No team'}</div>
        <input className={field} placeholder="Portal username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
        <input className={field} type="password" placeholder="Portal password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        <input className={field} placeholder="Portal address" value={url} onChange={(e) => setUrl(e.target.value)} />
        {error && <div className="text-xs text-red">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink hover:bg-[var(--color-row-hover)]">
            Cancel
          </button>
          <button type="button" onClick={() => void save()} disabled={busy} className="rounded btn-primary px-3 py-1 text-[12px] font-medium disabled:opacity-50">
            {busy ? 'Checking…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Clients written twice (same name apart from case, punctuation, LLC/Inc): pick the one to keep and merge the rest into it. */
export function MergeClientsModal({
  registry,
  activityOf,
  onClose,
  onMerged,
}: {
  registry: AdminClientRow[];
  /** How many loans, reserves... carry this name (to suggest the busiest to keep). */
  activityOf: (companyId: number | null, name: string) => number;
  onClose: () => void;
  onMerged: () => void;
}) {
  const groups = useMemo(
    () => findDuplicateClients(registry.map((r) => ({ id: r.client.id, name: r.client.name, companyId: r.companyId, companyName: r.companyName })), activityOf),
    [registry, activityOf]
  );
  const [keep, setKeep] = useState<Record<string, number>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keeperOf = (g: DuplicateGroup) => keep[g.key] ?? g.members[0].id;

  const merge = async (g: DuplicateGroup) => {
    const keepId = keeperOf(g);
    setBusy(true);
    setError(null);
    try {
      let moved = 0;
      for (const m of g.members) {
        if (m.id === keepId) continue;
        const r = await adminMergeClients(keepId, m.id);
        moved += r.loans + r.reserves + r.insurance + r.fuel_dues + r.fuel_payments;
      }
      setMessage(`Merged ${g.members.length} into ${g.members.find((m) => m.id === keepId)!.name} (${moved} records moved).`);
      setConfirm(null);
      onMerged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Merge duplicate clients" panelClassName="panel-surface rounded-xl p-5 w-[640px] max-w-[95vw] max-h-[86vh] overflow-auto">
      {message && <div className="mb-3 text-xs text-ink flex items-center gap-1.5"><AdminIcon name="check" className="w-3.5 h-3.5" />{message}</div>}
      {error && <div className="mb-3 text-xs text-red">{error}</div>}
      {groups.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
          <AdminIcon name="check" /> No duplicate names
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <div key={g.key} className="border border-border">
              <div className="px-3 py-1.5 text-[10px] uppercase tracking-[0.05em] text-label border-b border-border">{g.companyName ?? 'No team'}</div>
              {g.members.map((m) => (
                <label key={m.id} className="flex items-center gap-3 px-3 py-1.5 text-sm cursor-pointer hover:bg-[var(--color-row-hover)]">
                  <input type="radio" name={g.key} checked={keeperOf(g) === m.id} onChange={() => setKeep((k) => ({ ...k, [g.key]: m.id }))} />
                  <span className="flex-1 truncate text-ink">{m.name}</span>
                  <span className="text-xs text-muted tabular-nums">{m.activity} records</span>
                  {keeperOf(g) === m.id && <span className="text-[10px] uppercase text-label">Keep</span>}
                </label>
              ))}
              <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-border">
                {confirm === g.key ? (
                  <>
                    <span className="text-xs text-muted mr-auto">Loans, reserves, insurance and fuel move to the kept name and the others are deleted. This cannot be undone.</span>
                    <button type="button" onClick={() => setConfirm(null)} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink">Cancel</button>
                    <button type="button" disabled={busy} onClick={() => void merge(g)} className="rounded btn-primary px-3 py-1 text-[12px] font-medium disabled:opacity-50">
                      {busy ? 'Merging…' : 'Merge now'}
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirm(g.key)} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink hover:bg-[var(--color-row-hover)]">
                    Merge {g.members.length} into one
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="flex justify-end mt-4">
        <button type="button" onClick={onClose} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink hover:bg-[var(--color-row-hover)]">
          Close
        </button>
      </div>
    </Modal>
  );
}
