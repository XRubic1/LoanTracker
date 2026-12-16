/**
 * Broker Credit: a carrier calls, type the broker's MC and see how it pays at every credit source, with a work-with verdict.
 */
import { brokerAddresses } from '@/lib/contactFormat';
import { useState } from 'react';
import { lookupMotusInsurance } from '@/lib/motusInsuranceClient';
import { summarizeBroker, type BrokerMotus } from '@/lib/brokerMotus';
import type { MotusInsurancePolicy } from '@/lib/motusInsurance';
import { lookupMc, MC_SOURCES, sourceName } from '@/lib/mcLookupApi';
import { assessMcCredit, creditMetrics } from '@/lib/mcCredit';
import type { McCreditSource, McCreditSourceResult, McCreditVerdict } from '@/lib/mcCreditTypes';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const VERDICT: Record<McCreditVerdict, { cls: string; text: string }> = {
  good: { cls: 'bg-green/15 text-green', text: 'GOOD' },
  caution: { cls: 'bg-yellow/15 text-yellow', text: 'CAUTION' },
  avoid: { cls: 'bg-red/15 text-red', text: 'AVOID' },
  unknown: { cls: 'bg-border text-muted', text: 'NO DATA' },
};

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const days = (v: string | number | undefined) => (v == null || v === '' || Number(v) === 0 ? '–' : String(v));

const Yes = ({ ok, text }: { ok: boolean; text: string }) => (
  <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${ok ? 'bg-green/15 text-green' : 'bg-red/15 text-red'}`}>{text}</span>
);

function PolicyLine({ label, p }: { label: string; p: MotusInsurancePolicy | null }) {
  return (
    <div className="grid grid-cols-[6rem_5rem_1fr] items-baseline gap-x-3 py-1 text-[12px]">
      <span className="text-muted">{label}</span>
      {p ? <Yes ok={p.active} text={p.active ? 'ACTIVE' : p.hasCancellationDate ? 'CANCELLED' : p.status.toUpperCase()} /> : <Yes ok={false} text="NONE" />}
      <span className="text-ink">
        {p ? (
          <>
            <b>{p.companyName}</b> · policy {p.policyNumber} · {p.form}
            {p.insuranceFiled !== '—' && <> · {p.insuranceFiled}</>}
            {p.effectiveDate && <span className="text-muted"> · since {p.effectiveDate}</span>}
            {p.cancellationDate && <span className="text-red"> · cancelled {p.cancellationDate}</span>}
          </>
        ) : (
          <span className="text-muted">nothing on file</span>
        )}
      </span>
    </div>
  );
}

/** FMCSA MOTUS: is the authority active, the bond active, and who the insurance company is. */
function MotusCard({ state }: { state: { data: BrokerMotus | null; error: string | null } }) {
  const m = state.data;
  return (
    <div className="rounded-xl border border-border px-4 py-2">
      <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-label">FMCSA MOTUS · authority, bond and insurance</div>
      {state.error ? (
        <p className="text-sm text-red">{state.error}</p>
      ) : !m ? (
        <p className="text-sm text-muted">Getting the DOT number and reading MOTUS…</p>
      ) : (
        <div className="divide-y divide-[rgba(128,128,128,0.16)]">
          <div className="grid grid-cols-[6rem_5rem_1fr] items-baseline gap-x-3 py-1 text-[12px]">
            <span className="text-muted">DOT</span>
            <a href={m.accountUrl} target="_blank" rel="noreferrer" title="Open on MOTUS" className="font-semibold tabular-nums text-accent hover:underline">
              {m.dotNumber}
            </a>
          </div>
          <div className="grid grid-cols-[6rem_5rem_1fr] items-baseline gap-x-3 py-1 text-[12px]">
            <span className="text-muted">Authority</span>
            {m.authority ? <Yes ok={m.authority.active} text={m.authority.active ? 'ACTIVE' : m.authority.status.toUpperCase()} /> : <Yes ok={false} text="NONE" />}
            <span className="text-ink">{m.authority ? `${m.authority.type} · ${m.legalName}` : 'No authority found for this MC'}</span>
          </div>
          <PolicyLine label="Bond" p={m.bond} />
          <PolicyLine label="Insurance" p={m.insurance} />
          {m.flags.length > 0 && <div className="pt-1 text-[12px] text-red">{m.flags.join(' ')}</div>}
        </div>
      )}
    </div>
  );
}

function McCheck() {
  const [mc, setMc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The MC searched and what each source has answered so far (a source missing here is still being read). */
  /** FMCSA MOTUS for the same MC: authority, bond and insurance. `null` while it is being read. */
  const [motus, setMotus] = useState<{ mc: string; data: BrokerMotus | null; error: string | null } | null>(null);
  const [found, setFound] = useState<{ mc: string; got: Partial<Record<McCreditSource, McCreditSourceResult>> } | null>(null);

  const search = async () => {
    if (!mc.trim() || busy) return;
    setBusy(true);
    setError(null);
    const asked = mc.replace(/^MC\s*/i, '').replace(/\D/g, '');
    setFound({ mc: asked, got: {} });
    setMotus({ mc: asked, data: null, error: null });
    lookupMotusInsurance(`MC${asked}`).then(
      (r) => setMotus((cur) => (cur?.mc === asked ? { mc: asked, data: summarizeBroker(r), error: null } : cur)),
      (e) => setMotus((cur) => (cur?.mc === asked ? { mc: asked, data: null, error: e instanceof Error ? e.message : 'MOTUS lookup failed' } : cur))
    );
    try {
      await lookupMc(mc, (r) => setFound((cur) => (cur && cur.mc === asked ? { ...cur, got: { ...cur.got, [r.source]: r } } : cur)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The lookup failed.');
    } finally {
      setBusy(false);
    }
  };

  const answered = found ? MC_SOURCES.map((k) => found.got[k]).filter((r): r is McCreditSourceResult => r != null) : [];
  const waiting = found ? MC_SOURCES.filter((k) => !found.got[k]) : [];
  const verdict = found && answered.length ? assessMcCredit({ mc: found.mc, queriedAt: '', results: answered.flatMap((r) => (r.ok ? r.results : [])) }) : null;

  return (
    <div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
        className="mb-3 flex items-center gap-2"
      >
        <input value={mc} onChange={(e) => setMc(e.target.value)} placeholder="MC number" inputMode="numeric" className="w-48 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm text-ink outline-none focus:border-accent" />
        <button type="submit" disabled={busy || !mc.trim()} className="rounded-lg btn-primary px-3 py-1.5 text-sm disabled:opacity-60">
          {busy ? 'Checking…' : 'Check broker'}
        </button>
      </form>
      {error && <p className="text-sm text-red">{error}</p>}

      {found && (
        <div className="max-w-4xl space-y-3">
          {verdict ? (
          <div className="rounded-xl border border-border px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${VERDICT[verdict.verdict].cls}`}>{VERDICT[verdict.verdict].text}</span>
              <span className="text-base font-semibold text-ink">{verdict.company}</span>
              <span className="text-xs text-muted">MC {found.mc}</span>
            </div>
            <p className="mt-1 text-sm text-ink">{verdict.summary}</p>
            {verdict.reasons.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-sm text-red">
                {verdict.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            {verdict.positives.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-sm text-green">
                {verdict.positives.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
            {waiting.length > 0 && <p className="mt-1 text-xs text-muted">Based on what is read so far. Still reading {waiting.map(sourceName).join(' and ')}…</p>}
          </div>
          ) : (
            <p className="text-sm text-muted">Reading {waiting.map(sourceName).join(', ')}…</p>
          )}

          {motus && <MotusCard state={motus} />}

          <div className="overflow-hidden rounded-xl border border-border">
            <table className="w-full text-[12px] leading-5">
              <thead className="bg-surface/50 text-[10px] uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-3 py-1 text-left font-normal">Source</th>
                  <th className="px-2 py-1 text-left font-normal">Broker</th>
                  <th className="px-2 py-1 text-right font-normal">Rating</th>
                  <th className="px-2 py-1 text-right font-normal">Score</th>
                  <th className="px-2 py-1 text-right font-normal">Avg days</th>
                  <th className="px-2 py-1 text-right font-normal" title="Average days to pay over the last 90 days">90 days</th>
                  <th className="px-3 py-1 text-right font-normal">Invoices</th>
                </tr>
              </thead>
              <tbody>
                {MC_SOURCES.map((k) => found.got[k] ?? { source: k, ok: true, results: null as never, waiting: true }).map((s) =>
                  'waiting' in s ? (
                    <tr key={s.source} className={`border-t ${FAINT}`}>
                      <td className="px-3 text-ink">{sourceName(s.source)}</td>
                      <td colSpan={6} className="px-2 text-muted">Reading…</td>
                    </tr>
                  ) : !s.ok ? (
                    <tr key={s.source} className={`border-t ${FAINT}`}>
                      <td className="px-3 text-ink">{sourceName(s.source)}</td>
                      <td colSpan={6} className="px-2 text-red">{s.error ?? 'Not available'}</td>
                    </tr>
                  ) : s.results.length === 0 ? (
                    <tr key={s.source} className={`border-t ${FAINT}`}>
                      <td className="px-3 text-ink">{sourceName(s.source)}</td>
                      <td colSpan={6} className="px-2 text-muted">No record for this MC</td>
                    </tr>
                  ) : (
                    s.results.map((r, i) => {
                      const m = creditMetrics(r);
                      return (
                        <tr key={`${s.source}${i}`} className={`border-t ${FAINT} align-top`}>
                          <td className="px-3 text-ink">{sourceName(s.source)}</td>
                          <td className="px-2 text-ink">
                            {r.company}
                            {[r.city, r.state].filter(Boolean).length > 0 && <span className="text-muted"> · {[r.city, r.state].filter(Boolean).join(', ')}</span>}
                            {(r.noBuy || r.warning || r.creditNote) && <div className="text-[11px] text-yellow">{[r.noBuy, r.warning, r.creditNote].filter(Boolean).join(' · ')}</div>}
                            {(r.creditLimit || r.email) && (
                              <div className="text-[11px] text-muted">
                                {[r.creditLimit ? `Limit ${money(r.creditLimit)}` : '', ...brokerAddresses([r.email ?? []].flat().flatMap((e) => e.split(/[;,]/)).map((e) => e.trim()).filter(Boolean)).slice(0, 3)].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </td>
                          <td className="px-2 text-right tabular-nums text-ink">{r.creditRating || '–'}</td>
                          <td className="px-2 text-right tabular-nums text-ink">{m.score ?? '–'}</td>
                          <td className="px-2 text-right tabular-nums text-ink">{m.days ?? '–'}</td>
                          <td className="px-2 text-right tabular-nums text-muted">{days(r.calcDaysToPay?.days90)}</td>
                          <td className="px-3 text-right tabular-nums text-muted">{days(r.calcInvCount?.all)}</td>
                        </tr>
                      );
                    })
                  )
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/** The broker list and its old score moved to Broker Risk; what stays here is the MC number check. */
export function BrokerCreditPage() {
  return (
    <div className="p-4">
      <div className="mb-3 flex items-center gap-3">
        <h1 className="text-lg font-semibold text-ink">MC Check</h1>
        <span className="text-xs text-muted">Broker scores and history are in Broker Risk.</span>
      </div>
      <McCheck />
    </div>
  );
}
