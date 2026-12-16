/** Which collector works which broker. The rules are pure; the rows live in `collection_assignments`. */
import { getSupabase } from '@/lib/supabase';

export interface Assignment {
  email: string;
  team: string;
  /** As typed: "A, B", "C-F", "0-9". */
  letters: string;
  /** Broker keys given by name. */
  added: string[];
  /** Broker keys taken off the person's letters. */
  removed: string[];
}

export interface NamedBroker {
  key: string;
  name: string;
}

/** The first characters a letters text covers: "a, c-e" is A, C, D, E. */
export function lettersOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const part of text.toUpperCase().split(/[\s,;]+/)) {
    const range = /^([A-Z0-9])-([A-Z0-9])$/.exec(part);
    if (range) for (let c = range[1].charCodeAt(0); c <= range[2].charCodeAt(0); c += 1) out.add(String.fromCharCode(c));
    else if (/^[A-Z0-9]+$/.test(part)) for (const c of part) out.add(c);
  }
  // ":" to "@" sit between 9 and A and start no broker's name.
  for (const c of out) if (!/[A-Z0-9]/.test(c)) out.delete(c);
  return out;
}

const firstOf = (name: string) => name.trim().toUpperCase().replace(/^[^A-Z0-9]+/, '').charAt(0);

/** For every broker, the emails of those who work it: nobody, one, or (a clash worth showing) several. */
export function ownersOf(brokers: NamedBroker[], people: Assignment[]): Map<string, string[]> {
  const rules = people.map((p) => ({ email: p.email, letters: lettersOf(p.letters), added: new Set(p.added), removed: new Set(p.removed) }));
  return new Map(
    brokers.map((b) => {
      const named = rules.filter((p) => p.added.has(b.key));
      const holders = named.length ? named : rules.filter((p) => p.letters.has(firstOf(b.name)) && !p.removed.has(b.key));
      return [b.key, holders.map((p) => p.email)];
    })
  );
}

/** The brokers one person works, in the order given. */
export function brokersOf<T extends NamedBroker>(email: string, brokers: T[], people: Assignment[]): T[] {
  const owners = ownersOf(brokers, people);
  return brokers.filter((b) => owners.get(b.key)?.includes(email));
}

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

export async function loadAssignments(): Promise<Assignment[]> {
  const { data, error } = await client().from('collection_assignments').select('email, team, letters, added, removed').order('team').order('email');
  if (error) throw new Error(error.message);
  return (data ?? []) as Assignment[];
}

export async function saveAssignment(a: Assignment): Promise<void> {
  const { error } = await client().from('collection_assignments').upsert(a, { onConflict: 'email' });
  if (error) throw new Error(error.message);
}

export async function removeAssignment(email: string): Promise<void> {
  const { error } = await client().from('collection_assignments').delete().eq('email', email);
  if (error) throw new Error(error.message);
}
