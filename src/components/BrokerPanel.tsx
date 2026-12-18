/** The side panel of the Brokers page: who the broker is, how to reach them, their credit, days to pay and why the risk score is what it is. */
import { brokerAddresses, formatPhone } from '@/lib/contactFormat';
import { useEffect, useState, useRef } from 'react';
import { loadBrokerAging, loadBrokerWhy, loadScoreHistory, type BrokerAging, type BrokerWhy } from '@/lib/brokerRiskApi';
import { formatMoney } from '@/lib/reserveAnalysis';
import { STATUS_LABEL } from '@/lib/brokerStatus';
import type { BrokerHubRecord } from '@/lib/brokerHub';
import { riskReasons } from '@/lib/riskReasons';
import { fillFromFactorsoft } from '@/lib/mcLookupApi';
import { invoiceKeyOf } from '@/lib/invoiceKey';
import { BrokerPortfolio } from '@/components/BrokerPortfolio';
import { BrokerWebLogin } from '@/components/BrokerWebLogin';
import { autoWeb } from '@/lib/brokerWebStatus';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** "3h ago" rather than a date: what matters is how old the reading is. */
function ago(iso: string | null | undefined): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return 'never read';
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return 'read just now';
  if (min < 60) return `read ${min}m ago`;
  if (min < 48 * 60) return `read ${Math.floor(min / 60)}h ago`;
  return `read ${Math.floor(min / 1440)}d ago`;
}

const scoreTone = (n: number) => (n >= 80 ? 'bg-green' : n >= 60 ? 'bg-yellow' : 'bg-red');
const unique = (values: string[]) => [...new Map(values.filter((v) => v.trim()).map((v) => [v.trim().toLowerCase(), v.trim()])).values()];

function Section({ title, note, children }: { title: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={`border-t ${FAINT} py-3`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-widest text-label">{title}</h3>
        {note && <span className="text-[11px] text-muted">{note}</span>}
      </div>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </>
  );
}

function Tile({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg bg-surface px-2 py-1.5 text-center">
      <div className="text-[10px] text-muted">{label}</div>
      <div className="text-base font-semibold tabular-nums text-ink">{value}</div>
    </div>
  );
}

export function BrokerPanel({ r, balance = null, nonce, recalc, onClose, onScored, onFetched }: { r: BrokerHubRecord; /** The open balance the list already holds, so nothing is read to show it. */ balance?: number | null; /** Bumped after a recalculation: the balance and score are read again. */ nonce: number; recalc: React.ReactNode; onClose: () => void; onScored: (score: number, level: string | null) => void; /** A FactorSoft record was just saved: the records are read again. */ onFetched: () => void }) {
  const f = r.factorsoft;
  const emails = brokerAddresses(unique([...(f?.emails ?? []), ...(r.contacts?.emails ?? [])]));
  const phones = unique((f?.phones ?? []).map(formatPhone));
  const riskKey = r.risk?.brokerKey;
  const [why, setWhy] = useState<BrokerWhy | null>(null);
  const [whyError, setWhyError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  /** The window where limits and contacts are changed. */
  const [editOpen, setEditOpen] = useState(false);

  /** `save` keeps the score and puts it in the table. */
  const calculate = (save: boolean) => {
    setWorking(true);
    setWhyError(null);
    loadBrokerWhy(riskKey, r.name, save)
      .then(
        (w) => {
          setWhy(w);
          if (save && w.score !== null) onScored(w.score, w.classification);
        },
        (e) => setWhyError(e instanceof Error ? e.message : 'Something went wrong.')
      )
      .finally(() => setWorking(false));
  };
  /** The reasons saved with the last calculation. Nothing is worked out: it is one read of what was kept. */
  const showSaved = () => {
    if (!riskKey) return;
    setWorking(true);
    setWhyError(null);
    loadScoreHistory(riskKey)
      .then(
        ({ entries }) => {
          const last = entries.find((e) => e.parameters && e.parameters.length > 0) ?? entries[0];
          if (!last) setWhyError('No saved calculation yet. Press Recalculate to make one.');
          else setWhy({ score: last.score, classification: last.classification, parameters: last.parameters ?? [] });
        },
        (e) => setWhyError(e instanceof Error ? e.message : 'Something went wrong.')
      )
      .finally(() => setWorking(false));
  };
  /** Calculate score also fetches the broker's FactorSoft record when there is none yet. */
  const calculateAndFetch = () => {
    calculate(true);
    if (!f) fillFromFactorsoft([r.name]).then((a) => a.saved > 0 && onFetched(), () => undefined);
  };
  const [aging, setAging] = useState<BrokerAging | null>(null);
  const [agingError, setAgingError] = useState<string | null>(null);
  /** The open balance by client is read from every client of every team: only when asked for. */
  const [wantAging, setWantAging] = useState(false);
  useEffect(() => {
    if (!wantAging) return;
    let live = true;
    setAging(null);
    setAgingError(null);
    loadBrokerAging(r.name, riskKey).then(
      (d) => live && setAging(d),
      (e) => live && setAgingError(e instanceof Error ? e.message : 'Something went wrong.')
    );
    return () => {
      live = false;
    };
    // The panel is made anew for each broker.
  }, [nonce, wantAging]);
  // Opening a broker only reads what is saved. Show why reads the reasons saved with the last calculation. The score is only worked out
  // again by the Recalculate button, and right after one made while this panel is open, so the reasons shown agree with the row.
  const opened = useRef(nonce);
  useEffect(() => {
    if (nonce !== opened.current) calculate(true);
  }, [nonce]);

  const score = why?.score ?? r.risk?.score ?? null;
  const level = why?.classification ?? r.risk?.classification ?? null;

  const days = f?.credit?.daysToPay ?? [];
  // What drags the score down most comes first.
  const reasons = riskReasons(why?.parameters ?? []);
  const address = [f?.address, [f?.city, f?.state].filter(Boolean).join(', ')].filter(Boolean);

  return (
    <aside className="rounded-xl border border-border bg-panel p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-base font-semibold text-ink">{r.name}</div>
          <div className="text-[11px] text-muted">{ago(f?.fetchedAt ?? f?.creditFetchedAt)}</div>
        </div>
        <div className="flex flex-shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={() => setEditOpen(true)}
            className="rounded-lg border border-border px-3 py-1 text-[12px] font-semibold text-ink hover:bg-border/40"
          >
            Edit
          </button>
          <button type="button" onClick={onClose} className="text-[12px] text-muted hover:text-ink" aria-label="Close broker">
            Close
          </button>
        </div>
      </div>

      <div className="mb-3 rounded-lg bg-surface px-3 py-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] text-muted">Open balance, all clients</div>
            <div className="text-2xl font-bold tabular-nums text-ink">{aging ? formatMoney(aging.total) : balance != null ? formatMoney(balance) : agingError ? '–' : wantAging ? '…' : '–'}</div>
            <div className="text-[11px] text-muted">
              {agingError ? <span className="text-yellow">Could not read it: {agingError}</span> : !aging ? (wantAging ? 'Reading…' : <button type="button" onClick={() => setWantAging(true)} className="text-accent hover:underline">Show by client</button>) : aging.invoices === 0 ? 'No open invoices held for this broker' : `${aging.invoices} open invoice${aging.invoices === 1 ? '' : 's'} · ${aging.clients.length} client${aging.clients.length === 1 ? '' : 's'}`}
            </div>
          </div>
          <div className="text-right">{recalc}</div>
        </div>
      </div>

      {f ? (
        <dl className="mb-3 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1 text-[12px]">
          <Field label="MC">{f.mc.replace(/^[^0-9A-Za-z]+/, '') || '–'}</Field>
          <Field label="DOT">{f.dot.replace(/^[^0-9A-Za-z]+/, '') || '–'}</Field>
          <Field label="Address">{address.length ? address.map((line) => <div key={line}>{line}</div>) : '–'}</Field>
          <Field label="Cadence limit">{f.creditLimit ? dollars(f.creditLimit) : '–'}</Field>
        </dl>
      ) : null}
      {f?.warning && <p className="mb-3 rounded-lg bg-yellow/10 px-2 py-1 text-[12px] text-yellow">{f.warning}</p>}
      {f?.notes && (
        <details className="mb-3 rounded-lg border border-border px-2 py-1 text-[12px]">
          <summary className="cursor-pointer text-muted">Broker notes</summary>
          <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] text-ink">{f.notes}</pre>
        </details>
      )}

      <BrokerPortfolio
        overview={
          <div>
            <div className="mb-3 rounded-lg bg-surface px-3 py-2">
              <div className="text-[11px] text-muted">Open balance, all clients</div>
              <div className="text-2xl font-bold tabular-nums text-ink">{aging ? formatMoney(aging.total) : balance != null ? formatMoney(balance) : '–'}</div>
              <div className="text-[11px] text-muted">{aging ? `${aging.invoices} open invoice${aging.invoices === 1 ? '' : 's'} · ${aging.clients.length} client${aging.clients.length === 1 ? '' : 's'}` : agingError ? 'Could not read it' : wantAging ? 'Reading…' : 'As of the last read'}</div>
            </div>
            {f && (
              <dl className="mb-3 grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1 text-[12px]">
                <Field label="MC">{f.mc.replace(/^[^0-9A-Za-z]+/, '') || '–'}</Field>
                <Field label="DOT">{f.dot.replace(/^[^0-9A-Za-z]+/, '') || '–'}</Field>
                <Field label="Address">{address.length ? address.map((line) => <div key={line}>{line}</div>) : '–'}</Field>
                <Field label="Cadence limit">{f.creditLimit ? dollars(f.creditLimit) : '–'}</Field>
                <Field label="Read">{ago(f.fetchedAt ?? f.creditFetchedAt)}</Field>
              </dl>
            )}
            {f?.warning && <p className="mb-3 rounded-lg bg-yellow/10 px-2 py-1 text-[12px] text-yellow">{f.warning}</p>}
            {f?.notes && (
              <details className="mb-3 rounded-lg border border-border px-2 py-1 text-[12px]">
                <summary className="cursor-pointer text-muted">Broker notes</summary>
                <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] text-ink">{f.notes}</pre>
              </details>
            )}
            <Section title="Credit">
              {f?.credit ? (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    <Tile label="Rating" value={f.credit.rating || '–'} />
                    <Tile label="Score" value={f.credit.score ?? '–'} />
                    <Tile label="Paydex" value={f.credit.paydex ?? '–'} />
                  </div>
                  {f.credit.noBuy && <p className="mt-2 rounded-lg bg-red/15 px-2 py-1 text-[12px] font-semibold text-red">{f.credit.noBuy}</p>}
                  {f.credit.note && <p className="mt-2 text-[12px] text-yellow">{f.credit.note}</p>}
                </>
              ) : (
                <span className="text-[12px] text-muted">No credit record yet.</span>
              )}
            </Section>
            <Section title="Days to pay">
              <div className="grid grid-cols-3 gap-2">
                <Tile label="Overall" value={days[0] ?? '–'} />
                <Tile label="Last 90 days" value={days[1] ?? '–'} />
                <Tile label="Last 60 days" value={days[2] ?? '–'} />
              </div>
            </Section>
            <Section title="Risk">
              <div className="space-y-2 text-[12px]">
                {score !== null ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-2xl font-bold tabular-nums text-ink">{score}</span>
                    <span className="font-semibold text-ink">{level ?? 'Not enough data'}</span>
                    {r.risk && <span className="rounded bg-border px-1.5 py-px text-[11px] text-muted">{STATUS_LABEL[r.risk.status as keyof typeof STATUS_LABEL] ?? r.risk.status}</span>}
                  </div>
                ) : (
                  <p className="text-muted">No score yet.</p>
                )}
                {reasons.map((p) => (
                  <div key={p.key}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-ink">{p.label}</span>
                      <span className="font-semibold tabular-nums text-ink">{p.score}</span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-border">
                      <div className={`h-full ${scoreTone(p.score as number)}`} style={{ width: `${p.score}%` }} />
                    </div>
                    <div className="text-[11px] text-muted">{p.detail}</div>
                  </div>
                ))}
              </div>
            </Section>
            <Section title="Open balance by client">
              {!aging ? (
                agingError ? <span className="text-[12px] text-muted">Could not read it.</span> : wantAging ? <span className="text-[12px] text-muted">Reading…</span> : <button type="button" onClick={() => setWantAging(true)} className="text-[12px] text-accent hover:underline">Show open balance by client</button>
              ) : aging.clients.length === 0 ? (
                <span className="text-[12px] text-muted">No open invoices.</span>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full min-w-[420px] text-[12px] tabular-nums">
                    <thead>
                      <tr className="bg-surface text-[10px] uppercase tracking-widest text-label">
                        <th className="px-3 py-1.5 text-left font-medium">Client</th>
                        {aging.brackets.map((b) => <th key={b} className="px-2 py-1.5 text-right font-medium">{b}</th>)}
                        <th className="px-3 py-1.5 text-right font-medium">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {aging.clients.map((c) => (
                        <tr key={c.client} className="border-t border-border/60">
                          <td className="max-w-[160px] truncate px-3 py-1 text-ink" title={c.client}>{c.client}</td>
                          {c.brackets.map((n, i) => <td key={i} className={`px-2 py-1 text-right ${n > 0 ? 'text-ink' : 'text-muted2'}`}>{n > 0 ? formatMoney(n) : '$0'}</td>)}
                          <td className="px-3 py-1 text-right font-medium text-ink">{formatMoney(c.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>
            <Section title="Contacts on file">
              {emails.length + phones.length === 0 ? (
                <span className="text-[12px] text-muted">No email or phone on file.</span>
              ) : (
                <div className="space-y-0.5 text-[12px]">
                  {phones.map((ph) => <div key={ph} className="text-ink">{ph}</div>)}
                  {emails.map((em) => <div key={em} className="break-all text-ink">{em}</div>)}
                </div>
              )}
            </Section>
          </div>
        }
        onFile={{ emails, phones }}
        editOpen={editOpen} onEditClose={() => setEditOpen(false)} brokerKey={riskKey ?? invoiceKeyOf(r.name)} brokerName={r.name} cadenceLimit={f?.creditLimit || null} ownBalance={aging ? aging.total : balance} />

      <BrokerWebLogin brokerKey={invoiceKeyOf(r.name)} brokerName={r.name} auto={autoWeb(r.factorsoft ?? undefined)} />

      <Section title="Contacts on file">
        {emails.length + phones.length === 0 ? (
          <span className="text-[12px] text-muted">No email or phone on file.</span>
        ) : (
          <div className="space-y-0.5 text-[12px]">
            {phones.map((p) => (
              <div key={p}>
                <a href={`tel:${p.replace(/[^0-9+]/g, '')}`} className="text-ink hover:text-accent">{p}</a>
              </div>
            ))}
            {emails.map((e) => (
              <div key={e} className="break-all">
                <a href={`mailto:${e}`} className="text-accent hover:underline">{e}</a>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Credit">
        {f?.credit ? (
          <>
            <div className="grid grid-cols-3 gap-2">
              <Tile label="Rating" value={f.credit.rating || '–'} />
              <Tile label="Score" value={f.credit.score ?? '–'} />
              <Tile label="Paydex" value={f.credit.paydex ?? '–'} />
            </div>
            {f.credit.noBuy && <p className="mt-2 rounded-lg bg-red/15 px-2 py-1 text-[12px] font-semibold text-red">{f.credit.noBuy}</p>}
            {f.credit.note && <p className="mt-2 text-[12px] text-yellow">{f.credit.note}</p>}
          </>
        ) : (
          <span className="text-[12px] text-muted">No credit record yet.</span>
        )}
      </Section>

      <Section title="Days to pay">
        <div className="grid grid-cols-3 gap-2">
          <Tile label="Overall" value={days[0] ?? '–'} />
          <Tile label="Last 90 days" value={days[1] ?? '–'} />
          <Tile label="Last 60 days" value={days[2] ?? '–'} />
        </div>
      </Section>

      <Section
        title="Risk"
        note={
          !r.risk && score === null && !why ? (
            <button type="button" onClick={calculateAndFetch} disabled={working} className="rounded-lg bg-accent px-3 py-1 text-[12px] font-semibold normal-case text-white disabled:opacity-60">
              {working ? 'Calculating…' : 'Calculate score'}
            </button>
          ) : r.risk?.calculatedAt ? (
            ago(r.risk.calculatedAt).replace('read', 'scored')
          ) : undefined
        }
      >
        <div className="space-y-2 text-[12px]">
          {(r.risk || score !== null) && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-bold tabular-nums text-ink">{score ?? '–'}</span>
              <span className="font-semibold text-ink">{level ?? 'Not enough data'}</span>
              {r.risk && <span className="rounded bg-border px-1.5 py-px text-[11px] text-muted">{STATUS_LABEL[r.risk.status as keyof typeof STATUS_LABEL] ?? r.risk.status}</span>}
            </div>
          )}
          {!r.risk && score === null && <p className="text-muted">{why ? 'No invoices on record for this broker, so there is nothing to score.' : 'No score yet.'}</p>}
          {working && r.risk && <p className="text-muted">Reading the saved reasons…</p>}
          {r.risk && !why && !working && (
            <button type="button" onClick={showSaved} className="text-[12px] text-accent hover:underline">Show why</button>
          )}
          {whyError && <p className="text-yellow">Could not calculate: {whyError}</p>}
          {why && score !== null && reasons.length === 0 && <p className="text-muted">Nothing open or overdue against this broker.</p>}
          {reasons.map((p) => (
            <div key={p.key}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-ink">{p.label}</span>
                <span className="font-semibold tabular-nums text-ink">{p.score}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-border">
                <div className={`h-full ${scoreTone(p.score as number)}`} style={{ width: `${p.score}%` }} />
              </div>
              <div className="text-[11px] text-muted">{p.detail}</div>
            </div>
          ))}
        </div>
      </Section>
    </aside>
  );
}
