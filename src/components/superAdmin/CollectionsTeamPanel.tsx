import { useCallback, useEffect, useState } from 'react';
import { addCollectionsUser, fetchCollectionsUsers, removeCollectionsUser, type CollectionsUser } from '@/lib/supabase-db';
import { useAuth } from '@/contexts/AuthContext';

/** Super admin: the collections team. Anyone listed sees every team's clients and brokers in Broker Risk. Add as many as needed. */
export function CollectionsTeamPanel() {
  const { user } = useAuth();
  const [people, setPeople] = useState<CollectionsUser[]>([]);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPeople(await fetchCollectionsUsers());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addCollectionsUser(email, user?.email ?? null);
      setEmail('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (who: string) => {
    if (!window.confirm(`Remove ${who} from the collections team?`)) return;
    setError(null);
    try {
      await removeCollectionsUser(who);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-accent/25 bg-accent/5 px-4 py-3 text-[13px] text-ink">
        <b>Collections team.</b> Everyone listed here sees all clients and all brokers from every team in Broker Risk, and can sync and recalculate them. They do not get any other super-admin access. Use the email they sign in with.
      </div>
      {error && <div className="rounded-lg border border-red/30 bg-red/5 px-4 py-2 text-[13px] text-red">{error}</div>}
      <form onSubmit={(e) => void add(e)} className="panel-surface flex flex-wrap items-end gap-3 px-4 py-4">
        <div className="min-w-[220px] flex-1">
          <label className="mb-1 block text-[10px] uppercase tracking-wider text-muted">Add to collections team</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" className="w-full rounded-md border border-border bg-surface px-3 py-2 text-[13px] text-ink" />
        </div>
        <button type="submit" disabled={busy} className="btn-primary disabled:opacity-50">{busy ? 'Adding…' : 'Add'}</button>
      </form>
      <div className="panel-surface overflow-hidden">
        {people.length === 0 ? (
          <p className="py-6 text-center text-[13px] text-muted2">Nobody on the collections team yet.</p>
        ) : (
          <ul>
            {people.map((p) => (
              <li key={p.email} className="flex items-center justify-between border-b border-border px-4 py-2.5 text-[13px] last:border-b-0">
                <span className="text-ink">{p.email}</span>
                <span className="flex items-center gap-4">
                  <span className="text-[12px] text-muted2">{new Date(p.created_at).toLocaleDateString()}</span>
                  <button type="button" onClick={() => void remove(p.email)} className="text-[12px] text-red hover:underline">Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
