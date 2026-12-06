const SUFFIXES = new Set(['llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'ltd', 'the']);

/** A name as its main words: lower case, & read as "and", punctuation and LLC/Inc/Corp dropped. */
export function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !SUFFIXES.has(w));
}

/** Same words, or one name is the start of the other ("Adams" and "Adams Express LLC"). */
export function looksLikeSameClient(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w, i) => long[i] === w);
}

export interface MergeCandidate {
  /** Clients-list record id, when the name has one. */
  id: number | null;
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
 * Names within one team that look like the same client. Names with the same words, or where one is the start of
 * another, are chained into one group. `activity` is how many records carry the name; the busiest is suggested to keep.
 */
export function findDuplicateClients(candidates: MergeCandidate[], activityOf: (companyId: number | null, name: string) => number): DuplicateGroup[] {
  // One entry per distinct name per team.
  const byTeam = new Map<string, MergeCandidate[]>();
  const seen = new Set<string>();
  for (const c of candidates) {
    const k = `${c.companyId ?? 'x'}|${c.name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
    if (!c.name.trim() || seen.has(k)) continue;
    seen.add(k);
    const list = byTeam.get(String(c.companyId ?? 'x')) ?? [];
    list.push(c);
    byTeam.set(String(c.companyId ?? 'x'), list);
  }
  const out: DuplicateGroup[] = [];
  for (const list of byTeam.values()) {
    // Union the names that look alike.
    const parent = list.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) if (looksLikeSameClient(list[i].name, list[j].name)) parent[find(i)] = find(j);
    const groups = new Map<number, MergeCandidate[]>();
    list.forEach((c, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), c]));
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const withActivity = members
        .map((m) => ({ ...m, activity: activityOf(m.companyId, m.name) }))
        .sort((a, b) => b.activity - a.activity || a.name.length - b.name.length);
      out.push({ key: `${members[0].companyId ?? 'x'}|${withActivity[0].name.toLowerCase()}`, companyId: members[0].companyId, companyName: members[0].companyName, members: withActivity });
    }
  }
  return out.sort((a, b) => a.members[0].name.localeCompare(b.members[0].name));
}
