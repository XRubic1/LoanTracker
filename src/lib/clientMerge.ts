import { nameKey } from '@/lib/watchList';

export interface MergeCandidate {
  id: number;
  name: string;
  companyId: number | null;
  companyName: string | null;
}

export interface DuplicateGroup {
  key: string;
  companyId: number | null;
  companyName: string | null;
  /** The same client under different spellings; the one with the most activity first. */
  members: (MergeCandidate & { activity: number })[];
}

/**
 * Clients of one team whose names are the same apart from case, punctuation and LLC/Inc/Corp.
 * `activity` is how many loans/reserves/etc. carry the name, so the busiest one is suggested as the one to keep.
 */
export function findDuplicateClients(clients: MergeCandidate[], activityOf: (companyId: number | null, name: string) => number): DuplicateGroup[] {
  const groups = new Map<string, DuplicateGroup>();
  for (const c of clients) {
    const base = nameKey(c.name);
    if (!base) continue;
    const key = `${c.companyId ?? 'x'}|${base}`;
    const g = groups.get(key) ?? { key, companyId: c.companyId, companyName: c.companyName, members: [] };
    g.members.push({ ...c, activity: activityOf(c.companyId, c.name) });
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.members.length > 1)
    .map((g) => ({ ...g, members: g.members.sort((a, b) => b.activity - a.activity || a.name.length - b.name.length) }))
    .sort((a, b) => a.members[0].name.localeCompare(b.members[0].name));
}
