/** Super admin: collections teams. Give each person letters, take brokers off their list or add single ones by name. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadAssignments, ownersOf, removeAssignment, saveAssignment, type Assignment, type NamedBroker } from '@/lib/collections';
import { addCollectionsUser, removeCollectionsUser } from '@/lib/supabase-db';
import { buildBrokerHub } from '@/lib/brokerHub';
import { loadBrokerList } from '@/lib/brokerList';
import { loadFactorsoftBrokers } from '@/lib/brokerFactorsoft';
import { loadBrokerOpenBalances } from '@/lib/brokerRiskApi';
import { brokerKey } from '@/lib/brokerSplit';
import { useAuth } from '@/contexts/AuthContext';

const field = 'rounded-md border border-border bg-surface px-2.5 py-1.5 text-[13px] text-ink';
const SHOWN = 200;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Every broker the Brokers page can list, by name. A source that cannot be read is left out. */
async function loadNames(): Promise<NamedBroker[]> {
  const [directory, factorsoft, open] = await Promise.all([
    loadBrokerList().catch(() => []),
    loadFactorsoftBrokers().catch(() => []),
    loadBrokerOpenBalances().then((r) => r.brokers).catch(() => []),
  ]);
  const all = new Map(buildBrokerHub({ directory, factorsoft }).map((r) => [r.key, r.name]));
  for (const b of open) {
    const key = brokerKey(b.name);
    if (key && !all.has(key)) all.set(key, b.name);
  }
  return [...all].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export function CollectionsAssignPanel() {
  const { user } = useAuth();
  const [people, setPeople] = useState<Assignment[]>([]);
  const [brokers, setBrokers] = useState<NamedBroker[] | null>(null);
  const [form, setForm] = useState({ email: '', team: 'Team 1', letters: '' });
  const [open, setOpen] = useState<string | null>(null);
  const [check, setCheck] = useState<'none' | 'clash' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPeople(await loadAssignments());
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => {
    void load();
    loadNames().then(setBrokers, (e) => setError(errText(e)));
  }, [load]);

  const owners = useMemo(() => ownersOf(brokers ?? [], people), [brokers, people]);
  const unassigned = useMemo(() => (brokers ?? []).filter((b) => !owners.get(b.key)?.length), [brokers, owners]);
  const clashes = useMemo(() => (brokers ?? []).filter((b) => (owners.get(b.key)?.length ?? 0) > 1), [brokers, owners]);
  const teams = [...new Set(people.map((p) => p.team))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const email = form.email.trim().toLowerCase();
    const team = form.team.trim();
    if (!email.includes('@') || !team) return setError('Enter an email and a team.');
    if (people.some((p) => p.email === email)) return setError(`${email} is already in a team.`);
    void run(async () => {
      // Being on the collections list is what lets them sign up and see every team's clients.
      await addCollectionsUser(email, user?.email ?? null).catch((err) => {
        if (!/already on the collections team/.test(errText(err))) throw err;
      });
      await saveAssignment({ email, team, letters: form.letters.trim(), added: [], removed: [] });
      setForm((f) => ({ ...f, email: '', letters: '' }));
    });
  };

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-accent/25 bg-accent/5 px-4 py-3 text-[13px] text-ink">
        <b>Collections teams.</b> Each person gets every broker starting with their letters (for example “A, B” or “C-F”). Open a person to take brokers off their list or add single ones by name. Adding someone here also puts them on the collections team above.
      </div>
      {error && <div className="rounded-lg border border-red/30 bg-red/5 px-4 py-2 text-[13px] text-red">{error}</div>}

      <form onSubmit={add} className="panel-surface flex flex-wrap items-end gap-2 px-4 py-4">
        <input type="email" placeholder="name@example.com" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={`${field} min-w-[220px] flex-1`} />
        <input list="collection-teams" placeholder="Team" value={form.team} onChange={(e) => setForm({ ...form, team: e.target.value })} className={`${field} w-32`} />
        <datalist id="collection-teams">{teams.map((t) => <option key={t} value={t} />)}</datalist>
        <input placeholder="Letters, e.g. A, B" value={form.letters} onChange={(e) => setForm({ ...form, letters: e.target.value })} className={`${field} w-40`} />
        <button type="submit" disabled={busy} className="btn-primary disabled:opacity-50">Add person</button>
      </form>

      {brokers === null ? (
        <p className="text-[12px] text-muted2">Reading the broker list…</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-muted2">{brokers.length.toLocaleString('en-US')} brokers</span>
          <button type="button" onClick={() => setCheck(check === 'none' ? null : 'none')} className="rounded-full border border-border px-3 py-0.5 text-ink hover:border-accent">{unassigned.length.toLocaleString('en-US')} with nobody</button>
          <button type="button" onClick={() => setCheck(check === 'clash' ? null : 'clash')} className={`rounded-full border px-3 py-0.5 hover:border-accent ${clashes.length ? 'border-yellow/40 text-yellow' : 'border-border text-ink'}`}>{clashes.length.toLocaleString('en-US')} with two or more people</button>
        </div>
      )}
      {check && (
        <ul className="panel-surface max-h-60 overflow-auto px-4 py-2 text-[12px] text-ink">
          {(check === 'none' ? unassigned : clashes).slice(0, SHOWN).map((b) => (
            <li key={b.key} className="flex justify-between gap-3 py-0.5"><span>{b.name}</span>{check === 'clash' && <span className="text-muted2">{owners.get(b.key)!.join(', ')}</span>}</li>
          ))}
          {(check === 'none' ? unassigned : clashes).length > SHOWN && <li className="py-0.5 text-muted2">First {SHOWN} shown.</li>}
        </ul>
      )}

      {teams.map((team) => (
        <div key={team} className="panel-surface overflow-hidden">
          <div className="border-b border-border bg-surface/40 px-4 py-2 text-[11px] uppercase tracking-wider text-label">{team}</div>
          {people.filter((p) => p.team === team).map((p) => (
            <Person
              key={p.email}
              person={p}
              brokers={brokers ?? []}
              mine={(brokers ?? []).filter((b) => owners.get(b.key)?.includes(p.email))}
              open={open === p.email}
              busy={busy}
              onToggle={() => setOpen(open === p.email ? null : p.email)}
              onSave={(next) => void run(() => saveAssignment(next))}
              onRemove={() => {
                if (!window.confirm(`Remove ${p.email} from collections? They also lose sight of other teams’ clients.`)) return;
                void run(async () => {
                  await removeAssignment(p.email);
                  await removeCollectionsUser(p.email);
                });
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function Person({ person, brokers, mine, open, busy, onToggle, onSave, onRemove }: { person: Assignment; brokers: NamedBroker[]; mine: NamedBroker[]; open: boolean; busy: boolean; onToggle: () => void; onSave: (a: Assignment) => void; onRemove: () => void }) {
  const [letters, setLetters] = useState(person.letters);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState('');
  const shown = mine.filter((b) => b.name.toLowerCase().includes(search.trim().toLowerCase()));
  const nameOf = (key: string) => brokers.find((b) => b.key === key)?.name ?? key;
  const chosen = brokers.find((b) => b.name.toLowerCase() === adding.trim().toLowerCase());
  const take = (key: string) =>
    onSave({ ...person, added: person.added.filter((k) => k !== key), removed: person.removed.includes(key) ? person.removed : [...person.removed, key] });

  return (
    <div className="border-b border-border last:border-b-0">
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-[13px]">
        <span className="min-w-0 flex-1 truncate text-ink">{person.email}</span>
        <label className="flex items-center gap-1 text-[12px] text-muted2">
          Letters
          <input value={letters} onChange={(e) => setLetters(e.target.value)} className={`${field} w-32 py-1`} />
        </label>
        {letters.trim() !== person.letters && <button type="button" disabled={busy} onClick={() => onSave({ ...person, letters: letters.trim() })} className="text-[12px] text-accent hover:underline">Save</button>}
        <button type="button" onClick={onToggle} className="text-[12px] text-accent hover:underline">{mine.length.toLocaleString('en-US')} brokers {open ? '▾' : '▸'}</button>
        <button type="button" disabled={busy} onClick={onRemove} className="text-[12px] text-red hover:underline">Remove</button>
      </div>
      {open && (
        <div className="space-y-2 px-4 pb-3">
          <div className="flex flex-wrap gap-2">
            <input placeholder="Search their brokers" value={search} onChange={(e) => setSearch(e.target.value)} className={`${field} flex-1`} />
            <input list={`add-${person.email}`} placeholder="Add a broker by name" value={adding} onChange={(e) => setAdding(e.target.value)} className={`${field} flex-1`} />
            <datalist id={`add-${person.email}`}>
              {adding.length >= 2 && brokers.filter((b) => b.name.toLowerCase().includes(adding.toLowerCase())).slice(0, 30).map((b) => <option key={b.key} value={b.name} />)}
            </datalist>
            <button
              type="button"
              disabled={busy || !chosen}
              onClick={() => {
                if (!chosen) return;
                onSave({ ...person, added: [...new Set([...person.added, chosen.key])], removed: person.removed.filter((k) => k !== chosen.key) });
                setAdding('');
              }}
              className="rounded-md border border-border px-3 py-1 text-[12px] text-ink hover:border-accent disabled:opacity-50"
            >
              Add
            </button>
          </div>
          <ul className="max-h-60 overflow-auto rounded-lg border border-border text-[12px]">
            {shown.slice(0, SHOWN).map((b) => (
              <li key={b.key} className="flex items-center justify-between gap-3 border-b border-border px-3 py-1 last:border-b-0">
                <span className="truncate text-ink">{b.name}</span>
                <button type="button" disabled={busy} onClick={() => take(b.key)} className="text-muted2 hover:text-red">Take off</button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-3 py-2 text-muted2">No brokers.</li>}
            {shown.length > SHOWN && <li className="px-3 py-1 text-muted2">First {SHOWN} shown; search for the rest.</li>}
          </ul>
          {person.removed.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="text-muted2">Taken off:</span>
              {person.removed.map((k) => (
                <button key={k} type="button" disabled={busy} title="Put it back" onClick={() => onSave({ ...person, removed: person.removed.filter((x) => x !== k) })} className="rounded-full border border-border px-2 py-0.5 text-ink hover:border-accent">
                  {nameOf(k)} ↺
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
