/**
 * Accidents from BrokerSnapshot's Crashes data: reading the rows, summarising one client's record and deciding how
 * loudly to flag it. Pure (no network); the edge function and the Client Insurance page both use it.
 */

/** How far back crashes are read. Insurers look at about three years. */
export const CRASH_WINDOW_MONTHS = 36;
/** BrokerSnapshot takes at most this many USDOT numbers in one request, and returns this many rows per page. */
export const CRASH_BATCH_SIZE = 100;

export interface CrashRow {
  /** YYYY-MM-DD */
  date: string;
  dot: string;
  reportNumber: string;
  state: string;
  city: string;
  fatalities: number;
  injuries: number;
  towAway: boolean;
}

export type CrashSeverity = 'fatal' | 'accidents' | 'clean';

export interface CrashSummary {
  /** Crashes inside the window, newest first are in `crashes`. */
  total: number;
  fatalCrashes: number;
  fatalities: number;
  injuries: number;
  towAways: number;
  lastDate: string | null;
  /** Fatal crashes first, then the newest others; capped so the answer stays small. */
  crashes: CrashRow[];
  severity: CrashSeverity;
  /** The read stopped at its row limit, so the counts may be low. */
  truncated: boolean;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Keep digits only (USDOT numbers are typed with spaces, dashes or a DOT prefix). */
export const cleanDot = (raw: unknown): string => {
  const digits = String(raw ?? '').replace(/\D/g, '').replace(/^0+/, '');
  return digits.length >= 1 && digits.length <= 9 ? digits : '';
};

export function parseCrashes(raw: unknown): CrashRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: CrashRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const date = String(r.date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    rows.push({
      date,
      dot: cleanDot(r.dot_number),
      reportNumber: String(r.report_number ?? '').trim(),
      state: String(r.report_state ?? r.state ?? '').trim(),
      city: String(r.city ?? '').trim(),
      fatalities: num(r.fatalities),
      injuries: num(r.injuries),
      towAway: r.tow_away === true || r.tow_away === 1 || r.tow_away === 'true',
    });
  }
  return rows;
}

/** The first day of the window, as YYYY-MM-DD, counted back from `today`. */
export function windowStart(today: string, months = CRASH_WINDOW_MONTHS): string {
  const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - months, Number(today.slice(8, 10))));
  return d.toISOString().slice(0, 10);
}

const MAX_LISTED = 12;

/** One client's record: counts, the fatal crashes, and how serious it is. */
export function summarizeCrashes(rows: CrashRow[], today: string, truncated = false): CrashSummary {
  const from = windowStart(today);
  const seen = new Set<string>();
  const inWindow = rows
    .filter((r) => r.date >= from && r.date <= today)
    // The same crash can come back twice (a batch that overlaps a page); count it once.
    .filter((r) => {
      const key = `${r.dot}|${r.reportNumber}|${r.date}`;
      if (r.reportNumber && seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const fatal = inWindow.filter((r) => r.fatalities > 0);
  const others = inWindow.filter((r) => r.fatalities === 0);
  return {
    total: inWindow.length,
    fatalCrashes: fatal.length,
    fatalities: fatal.reduce((s, r) => s + r.fatalities, 0),
    injuries: inWindow.reduce((s, r) => s + r.injuries, 0),
    towAways: inWindow.filter((r) => r.towAway).length,
    lastDate: inWindow[0]?.date ?? null,
    crashes: [...fatal, ...others].slice(0, MAX_LISTED),
    severity: fatal.length > 0 ? 'fatal' : inWindow.length > 0 ? 'accidents' : 'clean',
    truncated,
  };
}

/** Split into groups of at most `size`, order kept. */
export function inBatches<T>(items: T[], size = CRASH_BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Short text for a badge: "1 fatal", "4 accidents", "No accidents". */
export function crashBadge(s: CrashSummary): string {
  if (s.severity === 'fatal') return `${s.fatalities} ${s.fatalities === 1 ? 'fatality' : 'fatalities'}`;
  if (s.severity === 'accidents') return `${s.total} accident${s.total === 1 ? '' : 's'}`;
  return 'No accidents';
}
