import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { AdminIcon } from '@/components/superAdmin/AdminIcon';
import { adminMergeClientNames } from '@/lib/supabase-db';
import { findDuplicateClients, type DuplicateGroup, type MergeCandidate } from '@/lib/clientMerge';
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

/**
 * Clients written under look-alike names ("Adams" and "Adams Express LLC"): pick the name to keep, untick any that are
 * really different clients, and merge the rest into it.
 */
export function MergeClientsModal({
  candidates,
  owners,
  activityOf,
  onClose,
  onMerged,
}: {
  candidates: MergeCandidate[];
  /** Team id -> its owner id (the merge runs per team). */
  owners: Map<number, string | null>;
  /** How many records carry this name (to suggest the busiest to keep). */
  activityOf: (companyId: number | null, name: string) => number;
  onClose: () => void;
  onMerged: () => void;
}) {
  const [done, setDone] = useState<Set<string>>(new Set());
  const groups = useMemo(() => findDuplicateClients(candidates, activityOf).filter((g) => !done.has(g.key)), [candidates, activityOf, done]);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keeperOf = (g: DuplicateGroup) => keep[g.key] ?? g.members[0].name;
  const itemKey = (g: DuplicateGroup, name: string) => `${g.key}#${name}`;
  const toMerge = (g: DuplicateGroup) => g.members.filter((m) => m.name !== keeperOf(g) && !skip.has(itemKey(g, m.name)));

  const merge = async (g: DuplicateGroup) => {
    const owner = g.companyId != null ? owners.get(g.companyId) ?? null : null;
    if (!owner) return setError('This client has no team, so it cannot be merged.');
    setBusy(true);
    setError(null);
    try {
      let moved = 0;
      for (const m of toMerge(g)) {
        const r = await adminMergeClientNames(owner, keeperOf(g), m.name);
        moved += r.loans + r.reserves + r.insurance + r.fuel_dues + r.fuel_payments;
      }
      setMessage(`Merged into ${keeperOf(g)} (${moved} records moved).`);
      setDone((d) => new Set(d).add(g.key));
      setConfirm(null);
      onMerged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Merge duplicate clients" panelClassName="panel-surface rounded-xl p-5 w-[680px] max-w-[95vw] max-h-[86vh] overflow-auto">
      {message && (
        <div className="mb-3 text-xs text-ink flex items-center gap-1.5">
          <AdminIcon name="check" className="w-3.5 h-3.5" />
          {message}
        </div>
      )}
      {error && <div className="mb-3 text-xs text-red">{error}</div>}
      {groups.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
          <AdminIcon name="check" /> No look-alike names
        </div>
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <div key={g.key} className="border border-border">
              <div className="px-3 py-1.5 text-[10px] uppercase tracking-[0.05em] text-label border-b border-border">{g.companyName ?? 'No team'}</div>
              {g.members.map((m) => {
                const isKeeper = keeperOf(g) === m.name;
                return (
                  <div key={m.name} className="flex items-center gap-3 px-3 py-1.5 text-sm hover:bg-[var(--color-row-hover)]">
                    <input type="radio" name={g.key} checked={isKeeper} onChange={() => setKeep((k) => ({ ...k, [g.key]: m.name }))} title="Keep this name" />
                    <span className="flex-1 truncate text-ink">{m.name}</span>
                    <span className="text-xs text-muted tabular-nums">{m.activity} records</span>
                    {isKeeper ? (
                      <span className="w-14 text-[10px] uppercase text-label text-right">Keep</span>
                    ) : (
                      <label className="w-14 flex items-center justify-end gap-1 text-[11px] text-muted cursor-pointer" title="Untick if this is a different client">
                        <input
                          type="checkbox"
                          checked={!skip.has(itemKey(g, m.name))}
                          onChange={(e) =>
                            setSkip((s) => {
                              const n = new Set(s);
                              if (e.target.checked) n.delete(itemKey(g, m.name));
                              else n.add(itemKey(g, m.name));
                              return n;
                            })
                          }
                        />
                        Merge
                      </label>
                    )}
                  </div>
                );
              })}
              <div className="flex items-center justify-end gap-2 px-3 py-2 border-t border-border">
                {confirm === g.key ? (
                  <>
                    <span className="text-xs text-muted mr-auto">Loans, reserves, insurance and fuel move to {keeperOf(g)}. This cannot be undone.</span>
                    <button type="button" onClick={() => setConfirm(null)} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink">
                      Cancel
                    </button>
                    <button type="button" disabled={busy} onClick={() => void merge(g)} className="rounded btn-primary px-3 py-1 text-[12px] font-medium disabled:opacity-50">
                      {busy ? 'Merging…' : 'Merge now'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={toMerge(g).length === 0}
                    onClick={() => setConfirm(g.key)}
                    className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink hover:bg-[var(--color-row-hover)] disabled:opacity-40"
                  >
                    Merge {toMerge(g).length} into {keeperOf(g)}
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
