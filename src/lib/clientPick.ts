const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Unique client names, sorted, from any number of lists. */
export function uniqueClientNames(...lists: string[][]): string[] {
  const seen = new Map<string, string>();
  for (const list of lists) for (const n of list) if (n.trim() && !seen.has(key(n))) seen.set(key(n), n.trim());
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/** Names that start with the text first, then names that contain it; at most `limit`. */
export function matchClientNames(names: string[], query: string, limit = 8): string[] {
  const q = key(query);
  if (!q) return names.slice(0, limit);
  const starts: string[] = [];
  const contains: string[] = [];
  for (const n of names) {
    const k = key(n);
    if (k.startsWith(q)) starts.push(n);
    else if (k.includes(q)) contains.push(n);
  }
  return [...starts, ...contains].slice(0, limit);
}

/** The listed name written exactly like `value` (case and spacing ignored), or null: free text is not a client. */
export function exactClientName(names: string[], value: string): string | null {
  const k = key(value);
  return k ? names.find((n) => key(n) === k) ?? null : null;
}
