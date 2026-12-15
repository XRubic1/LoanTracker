/**
 * The readable text of anything that was thrown. The database client throws plain objects ({ message, details, hint,
 * code }), not Error instances, so String(err) shows "[object Object]"; this finds the message in those too.
 */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || 'Something went wrong.';
  if (typeof err === 'string') return err || 'Something went wrong.';
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const text = [e.message, e.details, e.hint].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ');
    const base = text || (typeof e.error === 'string' ? e.error : '');
    const code = typeof e.code === 'string' && e.code ? ` (${e.code})` : '';
    if (base) {
      // A save that matched no row: the row is not one the signed-in user may change.
      if (e.code === 'PGRST116') return 'This could not be saved: it is not yours to change, or it was removed. Reload the page and try again.';
      return `${base}${code}`;
    }
    try {
      return JSON.stringify(err);
    } catch {
      /* fall through */
    }
  }
  return 'Something went wrong.';
}
