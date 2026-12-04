/**
 * Reads crashes from BrokerSnapshot's Crashes data for many clients at once (up to 100 USDOT numbers per request) and
 * summarises each client. Used by the Client Insurance accident check and by the daily MOTUS check.
 */
import {
  CRASH_BATCH_SIZE,
  parseCrashes,
  summarizeCrashes,
  windowStart,
  type CrashRow,
  type CrashSummary,
} from '../../../src/lib/crashSummary.ts';

import type { Admin } from './portalAccess.ts';

const API = 'https://brokersnapshot.com/api/v2';
/** Pages read for one request: 100 rows each. Past this the counts may be low and the answer says so. */
const MAX_PAGES = 40;

export class ApiRefused extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

/**
 * Ways to ask, most useful first. BrokerSnapshot's reference is unclear about the date filter's name and whether
 * extra headers are accepted, so a refused form (400) falls through to the next one. The one that works is
 * remembered until the function restarts.
 */
const FORMS: { dates: boolean; paging: boolean; headers: boolean }[] = [
  { dates: true, paging: true, headers: true },
  { dates: true, paging: true, headers: false },
  { dates: false, paging: true, headers: true },
  { dates: false, paging: true, headers: false },
  { dates: false, paging: false, headers: false },
];
let workingForm = 0;

export interface CrashCheckResult {
  mode: 'batch' | 'single';
  apiCalls: number;
  from: string;
  results: Record<string, CrashSummary>;
}

async function getPage(
  token: string,
  dots: string[],
  from: string,
  page: number,
  form: (typeof FORMS)[number],
  count: () => void
): Promise<Response> {
  const query = new URLSearchParams({ dot: dots.join(',') });
  if (form.dates) query.set('datefrom', from);
  if (form.paging) {
    query.set('limit', String(CRASH_BATCH_SIZE));
    query.set('skip', String(page * CRASH_BATCH_SIZE));
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  if (form.headers) Object.assign(headers, { 'X-Enum-Format': 'both', 'X-Null-Value': 'include' });
  count();
  return await fetch(`${API}/Crashes?${query}`, { headers });
}

/** Every crash for these USDOT numbers since `from`, page by page. */
async function readCrashes(
  token: string,
  dots: string[],
  from: string,
  count: () => void
): Promise<{ rows: CrashRow[]; truncated: boolean }> {
  const rows: CrashRow[] = [];
  const tried: string[] = [];
  let formIndex = workingForm;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let res: Response | null = null;
    // The first page finds a form that works; later pages keep to it.
    for (; formIndex < FORMS.length; formIndex += 1) {
      const attempt = await getPage(token, dots, from, page, FORMS[formIndex], count);
      if (attempt.status === 429) throw new Error('BrokerSnapshot is rate limiting this account. Try again in a minute.');
      if (attempt.status === 401 || attempt.status === 403) throw new Error('BrokerSnapshot refused the API token.');
      if (attempt.status === 400 && page === 0) {
        const said = (await attempt.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
        tried.push(`form ${formIndex + 1}: 400${said ? ` "${said}"` : ' (no message)'}`);
        continue;
      }
      res = attempt;
      break;
    }
    if (!res) throw new ApiRefused(`BrokerSnapshot answered 400 to every form of the request (${tried.join('; ')}).`, 400);
    if (!res.ok) {
      const said = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      throw new ApiRefused(`BrokerSnapshot answered ${res.status}${said ? `: ${said}` : '.'}`, res.status);
    }
    workingForm = formIndex;
    const body = (await res.json().catch(() => null)) as { Success?: boolean; Data?: unknown } | null;
    if (!body || body.Success === false || !Array.isArray(body.Data)) throw new ApiRefused('BrokerSnapshot sent an unexpected answer.');
    rows.push(...parseCrashes(body.Data));
    if (!FORMS[formIndex].paging || body.Data.length < CRASH_BATCH_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

/**
 * Check up to 100 USDOT numbers with ONE request (plus extra pages when there are many crashes). If BrokerSnapshot
 * will not take a list, falls back to one request per client and says so in `mode`.
 */
export async function checkCrashes(token: string, dots: string[], today: string): Promise<CrashCheckResult> {
  if (dots.length === 0 || dots.length > CRASH_BATCH_SIZE) throw new Error(`Send between 1 and ${CRASH_BATCH_SIZE} USDOT numbers.`);
  const from = windowStart(today);
  let apiCalls = 0;
  const count = () => {
    apiCalls += 1;
  };
  let mode: 'batch' | 'single' = 'batch';
  let rows: CrashRow[] = [];
  let truncated = false;
  try {
    const read = await readCrashes(token, dots, from, count);
    rows = read.rows;
    truncated = read.truncated;
    // A list answer must only hold the numbers asked for; anything else means the list was not understood.
    if (dots.length > 1 && rows.some((r) => r.dot && !dots.includes(r.dot))) throw new ApiRefused('The list was not understood.');
  } catch (err) {
    if (!(err instanceof ApiRefused) || dots.length === 1) throw err;
    mode = 'single';
    rows = [];
    truncated = false;
    // One client first: if even that is refused the problem is not the list, so stop instead of repeating it for everyone.
    const first = await readCrashes(token, [dots[0]], from, count);
    rows.push(...first.rows);
    truncated = first.truncated;
    let cursor = 1;
    const worker = async () => {
      while (cursor < dots.length) {
        const dot = dots[cursor];
        cursor += 1;
        const read = await readCrashes(token, [dot], from, count);
        rows.push(...read.rows);
        truncated = truncated || read.truncated;
      }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
  }
  const results: Record<string, CrashSummary> = {};
  for (const dot of dots) results[dot] = summarizeCrashes(rows.filter((r) => r.dot === dot), today, truncated);
  return { mode, apiCalls, from, results };
}

/** A check repeated within this time keeps the "previous" count, so a second run the same day does not hide a new fatality. */
const SAME_DAY_MS = 20 * 60 * 60 * 1000;

/**
 * Keep each client's latest accident check (one row per owner and USDOT number) for the MOTUS tab and the dashboard.
 * "previous_fatal_crashes" is the count at the check before, so a fresh fatality can be shown as new.
 */
export async function saveCrashChecks(
  admin: Admin,
  ownerId: string,
  dots: string[],
  results: Record<string, CrashSummary>
): Promise<{ saved: number; fatal: number }> {
  const { data: before } = await admin
    .from('client_crash_checks')
    .select('dot, fatal_crashes, previous_fatal_crashes, checked_at')
    .eq('owner_id', ownerId)
    .in('dot', dots);
  const known = new Map(
    ((before ?? []) as { dot: string; fatal_crashes: number; previous_fatal_crashes: number; checked_at: string }[]).map((r) => [r.dot, r])
  );
  const rows = dots
    .filter((dot) => results[dot])
    .map((dot) => {
      const s = results[dot];
      const old = known.get(dot);
      const recent = old != null && Date.now() - Date.parse(old.checked_at) < SAME_DAY_MS;
      return {
        owner_id: ownerId,
        dot,
        checked_at: new Date().toISOString(),
        total: s.total,
        fatal_crashes: s.fatalCrashes,
        fatalities: s.fatalities,
        injuries: s.injuries,
        last_crash_date: s.lastDate,
        previous_fatal_crashes: old ? (recent ? old.previous_fatal_crashes : old.fatal_crashes) : 0,
        summary: s,
      };
    });
  if (rows.length === 0) return { saved: 0, fatal: 0 };
  const { error } = await admin.from('client_crash_checks').upsert(rows, { onConflict: 'owner_id,dot' });
  if (error) throw new Error(error.message);
  return { saved: rows.length, fatal: rows.filter((r) => r.fatal_crashes > 0).length };
}
