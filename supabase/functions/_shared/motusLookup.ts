/** MOTUS (FMCSA) lookup shared by the signed-in lookup and the daily sync. */
import {
  authorityIdsFromCarrier,
  buildMotusReport,
  dotFromRows,
  dotSourcesForDocket,
  type MotusInsuranceReport,
  type MotusQuery,
} from '../../../src/lib/motusInsurance.ts';

const MOTUS = 'https://motus.dot.gov/api';

type HttpResult = { ok: boolean; status: number; data: unknown };

async function getJson(url: string): Promise<HttpResult> {
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function motusFailed(result: { ok: boolean; status: number }): boolean {
  return !result.ok && result.status !== 404 && result.status !== 400;
}

/** First try, then two more after 600ms and 1200ms. 404 and 400 are not retried. */
async function getJsonRetry(url: string): Promise<HttpResult> {
  let result = await getJson(url);
  for (let attempt = 1; attempt < 3 && motusFailed(result); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    result = await getJson(url);
  }
  return result;
}

type DotResolution = { status: 'found'; dot: string } | { status: 'missing' } | { status: 'failed' };

async function dotFromDocket(sources: ReturnType<typeof dotSourcesForDocket>): Promise<DotResolution> {
  for (const { url, field } of sources) {
    const result = await getJsonRetry(url);
    if (motusFailed(result)) return { status: 'failed' };
    const dot = result.ok ? dotFromRows(result.data, field) : null;
    if (dot) return { status: 'found', dot };
  }
  return { status: 'missing' };
}

async function resolveDot(query: MotusQuery): Promise<DotResolution> {
  if (query.kind === 'docket') return dotFromDocket(dotSourcesForDocket(query.prefix, query.number));

  const direct = await getJsonRetry(`${MOTUS}/carriers/${query.dot}`);
  if (direct.ok && direct.data && typeof direct.data === 'object' && !Array.isArray(direct.data)) {
    return { status: 'found', dot: query.dot };
  }
  if (motusFailed(direct)) return { status: 'failed' };
  // A bare number MOTUS does not know as a DOT may be an MC. Only the insurance list is asked: the other lists hold
  // old dockets, which would turn a wrong DOT into some other company.
  return dotFromDocket(dotSourcesForDocket('MC', query.dot).slice(0, 1));
}

export type MotusLookupResult =
  | { ok: true; report: MotusInsuranceReport }
  | { ok: false; status: number; error: string };

/** Full MOTUS report for a DOT or docket. HTTP status mirrors what the lookup endpoint returns. */
export async function fetchMotusReport(query: MotusQuery): Promise<MotusLookupResult> {
  const resolved = await resolveDot(query);
  if (resolved.status === 'failed') {
    return { ok: false, status: 502, error: 'MOTUS lookup failed: could not get the DOT number. Try again.' };
  }
  if (resolved.status === 'missing') {
    const error = query.kind === 'docket' ? 'No DOT number found for this MC.' : 'No MOTUS account found for that number.';
    return { ok: false, status: 404, error };
  }

  const carrier = await getJsonRetry(`${MOTUS}/carriers/${resolved.dot}`);
  if (motusFailed(carrier)) {
    return { ok: false, status: 502, error: `MOTUS lookup failed for DOT ${resolved.dot}. Try again.` };
  }
  if (!carrier.ok || !carrier.data || typeof carrier.data !== 'object' || Array.isArray(carrier.data)) {
    return { ok: false, status: 404, error: `No MOTUS account found for DOT ${resolved.dot}.` };
  }

  const ids = authorityIdsFromCarrier(carrier.data);
  const authorities = await Promise.all(
    ids.map(async (id) => {
      const [detail, minimumBipd] = await Promise.all([
        getJsonRetry(`${MOTUS}/regulatedEntity/oa/${id}/getOAPublicView`),
        getJsonRetry(`${MOTUS}/filings/minimum-bipd/${id}`),
      ]);
      return {
        viewFailed: !detail.ok,
        detail: detail.ok ? detail.data : null,
        minimumBipd: minimumBipd.ok ? minimumBipd.data : null,
      };
    })
  );
  if (authorities.some((row) => row.viewFailed)) {
    return { ok: false, status: 502, error: `MOTUS lookup failed for DOT ${resolved.dot}. Try again.` };
  }

  const report = buildMotusReport({ dotNumber: resolved.dot, carrier: carrier.data, authorities });
  if (!report.authorities.length) {
    return {
      ok: false,
      status: 404,
      error: `MOTUS has DOT ${resolved.dot}, but no operating authority was on the account.`,
    };
  }
  return { ok: true, report };
}
