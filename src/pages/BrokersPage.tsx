/**
 * Brokers: one place for what the app knows about a broker. Stage one reads the separate places that already hold it
 * (the broker list, the portal's contacts, what was learned from invoices, logos, Broker Risk) and shows them as one
 * record per broker. It changes nothing; the older tabs keep working until they read from here.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { loadAllTeamsBrokers, loadBrokerList as loadTeamBrokers, type ListReply, type ScoredBroker } from '@/lib/brokerRiskApi';
import { loadBrokerList } from '@/lib/brokerList';
import { loadFacts } from '@/lib/brokerKnowledgeDb';
import { loadLogos } from '@/lib/brokerLogosDb';
import { loadSystemDomains } from '@/lib/systemDomains';
import { loadFactorsoftBrokers } from '@/lib/brokerFactorsoft';
import { fillChunks, fillFromFactorsoft, lookupSource } from '@/lib/mcLookupApi';
import { STATUS_LABEL } from '@/lib/brokerStatus';
import { brokerKey } from '@/lib/brokerSplit';
import { formatMoney } from '@/lib/reserveAnalysis';
import {
  buildBrokerHub,
  filledSections,
  HUB_SOURCE_NAMES,
  searchHub,
  type BrokerHubRecord,
  type HubSource,
  type HubSources,
} from '@/lib/brokerHub';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const PAGE_SIZE = 100;
/** The all-teams list comes 100 at a time; this many pages (5,000 brokers) are read, the busiest first. */
const RISK_PAGES = 50;
const RISK_AT_ONCE = 5;
const dollars = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'never');

const allTeamsPage = (page: number) => loadAllTeamsBrokers({ page, search: '', sort: 'volume', dir: 'desc' });
const teamPage = (page: number) => loadTeamBrokers({ page, search: '', classification: '', status: '', sort: 'volume', dir: 'desc', exposureOnly: false });

/**
 * The risk figures of every broker. They come from the all-teams scores; until those have been calculated and saved
 * (by a platform admin or the collections team) the signed-in user's own team figures are shown instead, and the page says so.
 * The first page says how many there are; the rest are asked for a few at a time instead of one after another.
 */
async function loadAllRisk(): Promise<{ brokers: ScoredBroker[]; scope: 'all' | 'team' }> {
  let riskPage: (page: number) => Promise<ListReply> = allTeamsPage;
  let first = await riskPage(0);
  let scope: 'all' | 'team' = 'all';
  if (first.total === 0) {
    riskPage = teamPage;
    first = await riskPage(0);
    scope = 'team';
  }
  const pages = Math.min(RISK_PAGES, Math.ceil(first.total / Math.max(1, first.pageSize)));
  const rest: ScoredBroker[][] = new Array(Math.max(0, pages - 1)).fill([]);
  let next = 1;
  await Promise.all(
    Array.from({ length: Math.min(RISK_AT_ONCE, pages - 1) }, async () => {
      while (next < pages) {
        const page = next++;
        rest[page - 1] = (await riskPage(page)).brokers;
      }
    })
  );
  return { brokers: [...first.brokers, ...rest.flat()], scope };
}

const tone = (label: string | null) =>
  !label ? 'bg-border text-muted' : /low/i.test(label) ? 'bg-green/15 text-green' : /moderate|medium/i.test(label) ? 'bg-yellow/15 text-yellow' : 'bg-red/15 text-red';

function Section({ title, source, children }: { title: string; source: string; children: React.ReactNode }) {
  return (
    <section className={`border-t ${FAINT} py-3`}>
      <div className="mb-1.5 flex items-baseline justify-between">
        <h3 className="text-[10px] font-medium uppercase tracking-widest text-label">{title}</h3>
        <span className="text-[10px] text-muted">{source}</span>
      </div>
      {children}
    </section>
  );
}

const Chip = ({ children, cls = 'bg-border text-muted' }: { children: React.ReactNode; cls?: string }) => (
  <span className={`rounded px-1.5 py-px text-[11px] ${cls}`}>{children}</span>
);

const FACT_TONE: Record<string, string> = {
  confirmed: 'bg-green/15 text-green',
  candidate: 'bg-yellow/15 text-yellow',
  rejected: 'bg-red/15 text-red',
  ignored: 'bg-border text-muted',
};

function Detail({ r, onClose, onRefreshed }: { r: BrokerHubRecord; onClose: () => void; onRefreshed: () => void }) {
  const none = <span className="text-[12px] text-muted">Nothing on file.</span>;
  const f = r.factorsoft;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // One read of the broker's MC at FactorSoft; the lookup keeps what it finds, and the page then reloads it.
  const refresh = async () => {
    if (!f?.mc) return;
    setBusy(true);
    setNote(null);
    try {
      const answer = await lookupSource(f.mc, 'trufunding');
      if (!answer.ok) throw new Error(answer.error ?? 'FactorSoft did not answer.');
      onRefreshed();
    } catch (e) {
      setNote(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className="rounded-xl border border-border bg-panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-ink">{r.name}</div>
          <div className="text-[11px] text-muted">Key: {r.key}</div>
        </div>
        <button type="button" onClick={onClose} className="text-[12px] text-muted hover:text-ink" aria-label="Close broker">
          Close
        </button>
      </div>

      <Section title="FactorSoft record" source={`${HUB_SOURCE_NAMES.factorsoft} · read ${day(f?.fetchedAt ?? f?.creditFetchedAt ?? null)}`}>
        {f ? (
          <div className="space-y-1 text-[12px]">
            <div>
              <span className="text-muted">MC </span>
              <span className="text-ink">{f.mc || '–'}</span>
              <span className="text-muted"> · DOT </span>
              <span className="text-ink">{f.dot || '–'}</span>
            </div>
            <div className="text-ink">{[f.address, [f.city, f.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || '–'}</div>
            {f.phones.length > 0 && <div className="text-ink">{f.phones.join(' · ')}</div>}
            <div>
              <span className="text-muted">Emails: </span>
              {f.emails.length ? <span className="text-ink">{f.emails.join(' · ')}</span> : <span className="text-muted">none held</span>}
            </div>
            <div>
              <span className="text-muted">Credit limit: </span>
              <span className="text-ink">{f.creditLimit ? dollars(f.creditLimit) : '–'}</span>
            </div>
            {f.warning && <div className="text-yellow">{f.warning}</div>}
            {f.notes && (
              <details className="rounded border border-border px-2 py-1">
                <summary className="cursor-pointer text-muted">Broker notes</summary>
                <pre className="mt-1 whitespace-pre-wrap font-sans text-[11px] text-ink">{f.notes}</pre>
              </details>
            )}
            {f.mc && (
              <div className="pt-1">
                <button type="button" onClick={() => void refresh()} disabled={busy} className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-60">
                  {busy ? 'Reading…' : 'Read again from FactorSoft'}
                </button>
                {note && <span className="ml-2 text-red">{note}</span>}
              </div>
            )}
          </div>
        ) : (
          <span className="text-[12px] text-muted">Not read yet. It is kept the first time the broker is looked up in MC Check or a batch check.</span>
        )}
      </Section>

      <Section title="Credit" source={`${HUB_SOURCE_NAMES.factorsoft} · rated ${f?.credit?.rateDate ? f.credit.rateDate.slice(0, 10) : day(f?.creditFetchedAt ?? null)}`}>
        {f?.credit ? (
          <div className="space-y-1 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <Chip>Rating {f.credit.rating || '–'}</Chip>
              <Chip>Score {f.credit.score ?? '–'}</Chip>
              <Chip>Paydex {f.credit.paydex ?? '–'}</Chip>
              {f.credit.noBuy && <Chip cls="bg-red/15 text-red">{f.credit.noBuy}</Chip>}
            </div>
            <div className="text-muted">
              Days to pay {f.credit.daysToPay[0] ?? '–'} overall · {f.credit.daysToPay[1] ?? '–'} last 90 days · {f.credit.daysToPay[2] ?? '–'} last 60 days
            </div>
            <div className="text-muted">Invoices behind it: {f.credit.invoices[0]?.toLocaleString('en-US') ?? '–'}</div>
            {f.credit.note && <div className="text-yellow">{f.credit.note}</div>}
          </div>
        ) : (
          none
        )}
      </Section>

      <Section title="Contacts" source={`${HUB_SOURCE_NAMES.system} · asked ${day(r.contacts?.checkedAt ?? null)}`}>
        {r.contacts ? (
          <div className="space-y-1 text-[12px]">
            <div>
              <span className="text-muted">Emails: </span>
              {r.contacts.emails.length ? <span className="text-ink">{r.contacts.emails.join(' · ')}</span> : <span className="text-muted">none held</span>}
            </div>
            <div>
              <span className="text-muted">Business domains: </span>
              {r.contacts.domains.length ? <span className="text-ink">{r.contacts.domains.join(' · ')}</span> : <span className="text-muted">none</span>}
            </div>
          </div>
        ) : (
          none
        )}
      </Section>

      <Section title="Risk" source={`${HUB_SOURCE_NAMES.risk} · calculated ${day(r.risk?.calculatedAt ?? null)}`}>
        {r.risk ? (
          <div className="space-y-1 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-lg font-semibold tabular-nums text-ink">{r.risk.score ?? '–'}</span>
              {r.risk.classification && <Chip cls={tone(r.risk.classification)}>{r.risk.classification}</Chip>}
              <Chip>{STATUS_LABEL[r.risk.status as keyof typeof STATUS_LABEL] ?? r.risk.status}</Chip>
            </div>
            <div className="text-muted">
              Open aging {formatMoney(r.risk.agingBalance)} on {r.risk.agingCount} invoices · bought {formatMoney(r.risk.volume)} recently
            </div>
          </div>
        ) : (
          none
        )}
      </Section>

      <Section title="Learned from invoices" source={HUB_SOURCE_NAMES.facts}>
        {r.learned.domains.length + r.learned.loadFormats.length + r.learned.logos === 0 ? (
          none
        ) : (
          <div className="space-y-2 text-[12px]">
            {r.learned.domains.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted">Domains</span>
                {r.learned.domains.map((d) => (
                  <Chip key={d.value} cls={FACT_TONE[d.status]}>
                    {d.value} · {d.status} · {d.invoices}
                  </Chip>
                ))}
              </div>
            )}
            {r.learned.loadFormats.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted">Load formats</span>
                {r.learned.loadFormats.map((f) => (
                  <Chip key={f.value} cls={FACT_TONE[f.status]}>
                    {f.value}
                    {f.example ? ` (${f.example})` : ''} · {f.status}
                  </Chip>
                ))}
              </div>
            )}
            {r.learned.logos > 0 && (
              <div>
                <span className="text-muted">Logos saved: </span>
                <span className="text-ink">{r.learned.logos}</span>
              </div>
            )}
          </div>
        )}
      </Section>
    </aside>
  );
}

export function BrokersPage() {
  const [sources, setSources] = useState<HubSources>({});
  const [failed, setFailed] = useState<Partial<Record<HubSource, string>>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [open, setOpen] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [riskScope, setRiskScope] = useState<'all' | 'team'>('all');
  const [fill, setFill] = useState<{ total: number; done: number; saved: number; missing: number; ambiguous: number; failed: number; running: boolean; error: string | null } | null>(null);
  const stopFill = useRef(false);
  /** Keys of the brokers FactorSoft was asked about this visit, so one it does not have is not asked again at once. */
  const asked = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    // Each source loads on its own: one that fails is named, and the rest still show.
    const steps: [HubSource, () => Promise<unknown>][] = [
      ['directory', loadBrokerList],
      ['system', loadSystemDomains],
      ['factorsoft', loadFactorsoftBrokers],
      ['facts', loadFacts],
      ['logos', loadLogos],
      [
        'risk',
        async () => {
          const found = await loadAllRisk();
          if (alive) setRiskScope(found.scope);
          return found.brokers;
        },
      ],
    ];
    void Promise.all(
      steps.map(async ([name, run]) => {
        try {
          let value: unknown;
          try {
            value = await run();
          } catch (first) {
            // The learned facts are the largest table; asked again once the others are done it usually answers.
            if (name !== 'facts') throw first;
            await new Promise((r) => setTimeout(r, 3000));
            value = await run();
          }
          if (alive) setSources((s) => ({ ...s, [name]: value }));
        } catch (e) {
          if (alive) setFailed((f) => ({ ...f, [name]: errText(e) }));
        }
      })
    ).finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, []);

  // After a broker is read again, only the FactorSoft records are loaded anew.
  useEffect(() => {
    if (reload === 0) return;
    void loadFactorsoftBrokers()
      .then((value) => setSources((s) => ({ ...s, factorsoft: value })))
      .catch((e) => setFailed((f) => ({ ...f, factorsoft: errText(e) })));
  }, [reload]);

  const records = useMemo(() => buildBrokerHub(sources), [sources]);
  const matched = useMemo(() => searchHub(onlyRisk ? records.filter((r) => r.risk) : records, search), [records, search, onlyRisk]);
  // Brokers FactorSoft has not been asked about. Those it has none of stay on the list, so they are asked again only on request.
  const unfilled = useMemo(() => records.filter((r) => !r.factorsoft && !asked.current.has(r.key)).map((r) => r), [records, fill]);

  async function runFill() {
    const todo = unfilled.map((r) => r.name);
    stopFill.current = false;
    const state = { total: todo.length, done: 0, saved: 0, missing: 0, ambiguous: 0, failed: 0, running: true, error: null as string | null };
    setFill({ ...state });
    const chunks = fillChunks(todo);
    let next = 0;
    const worker = async () => {
      while (next < chunks.length && !stopFill.current && !state.error) {
        const chunk = chunks[next++];
        try {
          const answer = await fillFromFactorsoft(chunk);
          state.saved += answer.saved;
          state.missing += answer.missing.length;
          state.ambiguous += answer.ambiguous.length;
          state.failed += answer.failed.length;
          // Asked and answered: not asked again by the next press, except the ones that failed.
          for (const name of chunk) if (!answer.failed.includes(name)) asked.current.add(brokerKey(name));
        } catch (e) {
          state.error = errText(e);
        }
        state.done += chunk.length;
        setFill({ ...state });
      }
    };
    await Promise.all(Array.from({ length: 2 }, worker));
    state.running = false;
    setFill({ ...state });
    setReload((n) => n + 1);
  }

  const current = open ? records.find((r) => r.key === open) ?? null : null;
  const failures = Object.entries(failed) as [HubSource, string][];

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-ink">Brokers</h1>
        <p className="text-[12px] text-muted">
          Everything the app holds about a broker, in one place. This page only reads; the other broker tabs still work as before.
        </p>
      </div>

      {failures.length > 0 && (
        <div className="rounded-lg border border-yellow/40 bg-yellow/10 px-3 py-2 text-[12px] text-yellow" role="alert">
          {failures.map(([name, message]) => (
            <div key={name}>
              {HUB_SOURCE_NAMES[name]} could not be read: {message}
            </div>
          ))}
        </div>
      )}

      {riskScope === 'team' && !loading && (
        <div className="rounded-lg border border-border bg-panel px-3 py-2 text-[12px] text-muted">
          The all-teams risk figures have not been calculated yet, so the aging and scores shown are your own team's. A platform admin can calculate them with Recalculate &amp; save scores in Broker Risk (all teams view).
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setShown(PAGE_SIZE);
          }}
          placeholder="Search a broker, email or domain"
          aria-label="Search brokers"
          className="w-72 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent"
        />
        <label className="flex items-center gap-1.5 text-[12px] text-muted">
          <input type="checkbox" checked={onlyRisk} onChange={(e) => setOnlyRisk(e.target.checked)} />
          Only brokers with a risk score
        </label>
        <span className="text-[12px] text-muted">{loading ? `Reading ${Object.keys(HUB_SOURCE_NAMES).filter((s) => !(s in sources) && !(s in failed)).map((s) => HUB_SOURCE_NAMES[s as HubSource]).join(', ')}…` : `${matched.length.toLocaleString('en-US')} of ${records.length.toLocaleString('en-US')} brokers`}</span>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[12px]">
        <button
          type="button"
          onClick={() => void runFill()}
          disabled={fill?.running || loading || unfilled.length === 0}
          className="rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
        >
          {fill?.running ? 'Reading from FactorSoft…' : `Fill ${unfilled.length.toLocaleString('en-US')} brokers from FactorSoft`}
        </button>
        {fill?.running && (
          <button type="button" onClick={() => (stopFill.current = true)} className="text-muted hover:text-ink">
            Stop
          </button>
        )}
        {fill && (
          <span className="text-muted">
            {fill.done.toLocaleString('en-US')} of {fill.total.toLocaleString('en-US')} asked · {fill.saved.toLocaleString('en-US')} found · {fill.missing.toLocaleString('en-US')} not in FactorSoft
            {fill.ambiguous > 0 && ` · ${fill.ambiguous} with the same name as another`}
            {fill.failed > 0 && ` · ${fill.failed} failed (try again)`}
          </span>
        )}
        {fill?.error && <span className="text-red">{fill.error}</span>}
      </div>

      <div className={`grid gap-4 ${current ? 'lg:grid-cols-[minmax(0,1fr)_26rem]' : ''}`}>
        <div className="overflow-x-auto rounded-xl border border-border bg-panel">
          <table className="w-full text-[12px] leading-5">
            <thead className="text-[10px] uppercase tracking-widest text-label">
              <tr>
                <th className="px-3 py-2 text-left font-normal">Broker</th>
                <th className="px-2 py-2 text-left font-normal">Risk</th>
                <th className="px-2 py-2 text-left font-normal">Credit</th>
                <th className="px-2 py-2 text-right font-normal">Limit</th>
                <th className="px-2 py-2 text-right font-normal">Open aging</th>
                <th className="px-2 py-2 text-right font-normal">Emails</th>
                <th className="px-2 py-2 text-right font-normal">Domains learned</th>
                <th className="px-3 py-2 text-right font-normal">Filled</th>
              </tr>
            </thead>
            <tbody>
              {matched.slice(0, shown).map((r) => (
                <tr
                  key={r.key}
                  onClick={() => setOpen(r.key === open ? null : r.key)}
                  className={`cursor-pointer border-t ${FAINT} hover:bg-border/30 ${r.key === open ? 'bg-border/40' : ''}`}
                >
                  <td className="px-3 py-1 text-ink">{r.name}</td>
                  <td className="px-2 py-1">
                    {r.risk ? (
                      <span className="flex items-center gap-1.5">
                        <span className="tabular-nums text-ink">{r.risk.score ?? '–'}</span>
                        {r.risk.classification && <Chip cls={tone(r.risk.classification)}>{r.risk.classification}</Chip>}
                      </span>
                    ) : (
                      <span className="text-muted">–</span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-muted">{r.factorsoft?.credit ? `${r.factorsoft.credit.rating || '–'} · ${r.factorsoft.credit.score ?? '–'}` : '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-muted">{r.factorsoft?.creditLimit ? dollars(r.factorsoft.creditLimit) : '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-ink">{r.risk && r.risk.agingBalance > 0 ? formatMoney(r.risk.agingBalance) : '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-muted">{r.contacts || r.factorsoft ? new Set([...(r.contacts?.emails ?? []), ...(r.factorsoft?.emails ?? [])]).size : '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-muted">{r.learned.domains.length || '–'}</td>
                  <td className="px-3 py-1 text-right tabular-nums text-muted">{filledSections(r)}/4</td>
                </tr>
              ))}
              {!loading && matched.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-muted">
                    No broker matches.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {matched.length > shown && (
            <button type="button" onClick={() => setShown((n) => n + PAGE_SIZE)} className="w-full border-t border-border py-2 text-[12px] text-muted hover:text-ink">
              Show more ({(matched.length - shown).toLocaleString('en-US')} left)
            </button>
          )}
        </div>
        {current && <Detail key={current.key} r={current} onClose={() => setOpen(null)} onRefreshed={() => setReload((n) => n + 1)} />}
      </div>
    </div>
  );
}
