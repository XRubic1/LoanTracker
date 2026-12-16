/**
 * Brokers: one place for what the app knows about a broker. Stage one reads the separate places that already hold it
 * (the broker list, the portal's contacts, what was learned from invoices, logos, Broker Risk) and shows them as one
 * record per broker. It changes nothing; the older tabs keep working until they read from here.
 */
import { brokerAddresses } from '@/lib/contactFormat';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { readCache, writeCache } from '@/lib/hubCache';
import { useAuth } from '@/contexts/AuthContext';
import { checkBrokerAccount, finishBrokerRefresh, loadAllTeamsBrokers, loadBrokerAging, loadBrokerOpenBalances, refreshBrokerAccount, startBrokerRefresh, loadBrokerList as loadTeamBrokers, type BrokerAging, type ListReply, type ScoredBroker } from '@/lib/brokerRiskApi';
import { loadBrokerList } from '@/lib/brokerList';
import { loadFacts } from '@/lib/brokerKnowledgeDb';
import { loadLogos } from '@/lib/brokerLogosDb';
import { loadSystemDomains } from '@/lib/systemDomains';
import { loadFactorsoftBrokers } from '@/lib/brokerFactorsoft';
import { fillChunks, fillFromFactorsoft, lookupSource } from '@/lib/mcLookupApi';
import { brokerKey } from '@/lib/brokerSplit';
import { invoiceKeyOf } from '@/lib/invoiceKey';
import { formatMoney } from '@/lib/reserveAnalysis';
import { BrokerPanel } from '@/components/BrokerPanel';
import { RiskRulesButton } from '@/components/RiskRulesButton';
import { RecalcAll } from '@/components/RecalcAll';
import { brokersOf, loadAssignments, type Assignment } from '@/lib/collections';
import {
  buildBrokerHub,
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

const allTeamsPage = (page: number) => loadAllTeamsBrokers({ page, search: '', sort: 'volume', dir: 'desc' });
const teamPage = (page: number) => loadTeamBrokers({ page, search: '', classification: '', status: '', sort: 'volume', dir: 'desc', exposureOnly: false });

/**
 * The risk figures of every broker. They come from the all-teams scores; until those have been calculated and saved
 * (by a platform admin or the collections team) the signed-in user's own team figures are shown instead, and the page says so.
 * The first page says how many there are; the rest are asked for a few at a time instead of one after another.
 */
async function loadAllRisk(onPartial: (brokers: ScoredBroker[], scope: 'all' | 'team') => void): Promise<{ brokers: ScoredBroker[]; scope: 'all' | 'team' }> {
  let riskPage: (page: number) => Promise<ListReply> = allTeamsPage;
  let first = await riskPage(0);
  let scope: 'all' | 'team' = 'all';
  if (first.total === 0) {
    riskPage = teamPage;
    first = await riskPage(0);
    scope = 'team';
  }
  onPartial(first.brokers, scope);
  const pages = Math.min(RISK_PAGES, Math.ceil(first.total / Math.max(1, first.pageSize)));
  const rest: ScoredBroker[][] = new Array(Math.max(0, pages - 1)).fill([]);
  let next = 1;
  await Promise.all(
    Array.from({ length: Math.min(RISK_AT_ONCE, pages - 1) }, async () => {
      while (next < pages) {
        const page = next++;
        rest[page - 1] = (await riskPage(page)).brokers;
        onPartial([...first.brokers, ...rest.flat()], scope);
      }
    })
  );
  return { brokers: [...first.brokers, ...rest.flat()], scope };
}

const tone = (label: string | null) =>
  !label ? 'bg-border text-muted' : /low/i.test(label) ? 'bg-green/15 text-green' : /moderate|medium/i.test(label) ? 'bg-yellow/15 text-yellow' : 'bg-red/15 text-red';

const Chip = ({ children, cls = 'bg-border text-muted' }: { children: React.ReactNode; cls?: string }) => (
  <span className={`rounded px-1.5 py-px text-[11px] ${cls}`}>{children}</span>
);

/** Open balance per client in aging brackets, like the FactorSoft debtor page: every client of every team that has this broker open. */
function AgingTable({ name, riskKey, nonce = 0 }: { name: string; riskKey?: string; nonce?: number }) {
  const [data, setData] = useState<BrokerAging | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    setAll(false);
    loadBrokerAging(name, riskKey)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(errText(e)));
    return () => {
      alive = false;
    };
  }, [name, riskKey, nonce]);
  if (error) return <span className="text-[12px] text-red">Could not read the aging: {error}</span>;
  if (!data) return <span className="text-[12px] text-muted">Reading the aging…</span>;
  if (!data.clients.length) return <span className="text-[12px] text-muted">No open invoices.</span>;
  const shown = all ? data.clients : data.clients.slice(0, 8);
  const cell = (n: number) => (n > 0 ? <span className="text-ink">{formatMoney(n)}</span> : <span className="text-muted2">$0</span>);
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[520px] text-[12px] tabular-nums">
        <thead>
          <tr className="bg-surface text-[10px] uppercase tracking-widest text-label">
            <th className="px-3 py-1.5 text-left font-medium">Client</th>
            {data.brackets.map((b) => (
              <th key={b} className="px-2 py-1.5 text-right font-medium">{b}</th>
            ))}
            <th className="px-3 py-1.5 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <tr key={c.client} className="border-t border-border/60">
              <td className="max-w-[180px] truncate px-3 py-1.5 text-ink" title={c.client}>{c.client}</td>
              {c.brackets.map((n, i) => (
                <td key={i} className="px-2 py-1.5 text-right">{cell(n)}</td>
              ))}
              <td className="px-3 py-1.5 text-right font-medium text-ink">{formatMoney(c.total)}</td>
            </tr>
          ))}
          {data.clients.length > shown.length && (
            <tr className="border-t border-border/60">
              <td colSpan={data.brackets.length + 2} className="px-3 py-1.5 text-right">
                <button type="button" onClick={() => setAll(true)} className="text-[12px] text-accent hover:underline">Show all {data.clients.length} clients</button>
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          <tr className="border-t border-border bg-surface font-semibold">
            <td className="px-3 py-1.5 text-ink">Total · {data.invoices} invoices</td>
            {data.totals.map((n, i) => (
              <td key={i} className="px-2 py-1.5 text-right text-ink">{formatMoney(n)}</td>
            ))}
            <td className="px-3 py-1.5 text-right text-ink">{formatMoney(data.total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * Recalc for one broker: reads its invoices again from the clients that bill it (the clients of the signed-in user's team, or
 * every client for a platform admin), saves them, recalculates its score, and asks FactorSoft for its record again.
 * It touches this broker only. A client that cannot be read keeps its last saved figures.
 */
function RecalcButton({ record, onDone, label = 'Recalc' }: { record: BrokerHubRecord; onDone: () => void; label?: string }) {
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const running = useRef(false);
  const key = record.risk?.brokerKey ?? invoiceKeyOf(record.name);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setNote(null);
    let token: string | null = null;
    const problems: string[] = [];
    try {
      let changedCount: number | null = null;
      if (key) {
        setText('Starting…');
        // A broker no client has invoices for is not an error here: FactorSoft is still asked.
        const start = await startBrokerRefresh(key, record.name).catch((e) => {
          if (!/No client has invoices/.test(errText(e))) throw e;
          return null;
        });
        if (!start) problems.push('any client with invoices for this broker');
        token = start?.token ?? null;
        const accounts = start?.accounts ?? [];
        let next = 0;
        let done = 0;
        let changed = 0;
        const worker = async () => {
          while (next < accounts.length) {
            const account = accounts[next++];
            const who = account.label || 'a client';
            try {
              // The small question first; only a client whose total differs is read in full.
              if (!start!.quick || (await checkBrokerAccount(key, record.name, token!, account.id)).changed) {
                changed += 1;
                const r = await refreshBrokerAccount(key, token!, account.id);
                if (r.result.historyWarning) problems.push(`the payment history of ${who}`);
              }
            } catch (e) {
              problems.push(`${who} (${errText(e)})`);
            }
            done += 1;
            setText(`Checking clients ${done} of ${accounts.length}${changed ? ` · ${changed} updating` : ''}…`);
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, worker));
        if (start?.quick) changedCount = changed;
        if (token) {
          setText('Recalculating…');
          await finishBrokerRefresh(key, token, false);
          token = null;
        }
      }
      const mc = record.factorsoft?.mc;
      setText('Asking FactorSoft…');
      try {
        if (mc) {
          const answer = await lookupSource(mc, 'trufunding');
          if (!answer.ok) problems.push(`FactorSoft (${answer.error ?? 'no answer'})`);
        } else {
          // No record yet, so there is no MC number to ask by: it is looked up by its name.
          const answer = await fillFromFactorsoft([record.name]);
          if (answer.ambiguous.length) problems.push('its FactorSoft record (several brokers have this name)');
          else if (answer.missing.length) problems.push('its FactorSoft record (no broker of exactly this name)');
          else if (answer.failed.length) problems.push('FactorSoft');
        }
      } catch (e) {
          problems.push(`FactorSoft (${errText(e)})`);
      }
      setNote(problems.length ? { ok: false, text: `Updated, but could not read ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` and ${problems.length - 3} more` : ''}. Those keep their last saved figures.` } : { ok: true, text: changedCount !== null ? (changedCount ? `Up to date. ${changedCount} client${changedCount === 1 ? '' : 's'} had changed.` : 'Up to date. Nothing had changed.') : 'Up to date.' });
      onDone();
    } catch (e) {
      setNote({ ok: false, text: `Did not finish: ${errText(e)} The last saved figures are still shown.` });
      if (token && key) await finishBrokerRefresh(key, token, true, errText(e)).catch(() => undefined);
    } finally {
      running.current = false;
      setText(null);
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={run} disabled={!!text} className="rounded border border-border px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-surface disabled:opacity-50">
        {text ?? label}
      </button>
      {note && <span className={`text-[11px] ${note.ok ? 'text-green' : 'text-yellow'}`}>{note.text}</span>}
    </span>
  );
}

/**
 * What the last visit loaded, kept while the app stays open, so reopening the tab is instant. Data younger than
 * KEEP_FOR_MS is used as it is; older data still shows at once while it is read again. Never shared between accounts.
 */
const KEEP_FOR_MS = 5 * 60_000;
let lastVisit: { user: string; at: number; sources: HubSources; balances: Map<string, { balance: number; invoices: number }>; scope: 'all' | 'team' } | null = null;

type SortCol = 'name' | 'risk' | 'credit' | 'paydex' | 'limit' | 'balance' | 'emails';

export function BrokersPage() {
  const auth = useAuth();
  const user = auth.user?.id ?? '';
  const email = auth.user?.email?.trim().toLowerCase() ?? '';
  /** Collections: everyone's assignments, and whether only the signed-in person's brokers are listed. */
  const [people, setPeople] = useState<Assignment[]>([]);
  const [onlyMine, setOnlyMine] = useState(true);
  useEffect(() => {
    // Not a collector, or the table is not there yet: the page is simply the whole list.
    loadAssignments().then(setPeople, () => setPeople([]));
  }, [email]);
  const [kept] = useState(() => (lastVisit?.user === user ? lastVisit : null));
  const [recent] = useState(() => !!kept && Date.now() - kept.at < KEEP_FOR_MS);
  /** When the data on screen was read, and whether the balances could not be. */
  const readAt = useRef(kept?.at ?? 0);
  const balancesFailed = useRef(false);
  const [sources, setSources] = useState<HubSources>(kept?.sources ?? {});
  const [failed, setFailed] = useState<Partial<Record<HubSource, string>>>({});
  const [loading, setLoading] = useState(!recent);
  /** When the copy kept in this browser was saved, shown until the fresh read replaces it. */
  const [savedAt, setSavedAt] = useState<number | null>(null);
  /** Sources whose fresh read has finished. */
  const [fresh, setFresh] = useState<HubSource[]>(recent ? (Object.keys(HUB_SOURCE_NAMES) as HubSource[]) : []);
  const [search, setSearch] = useState('');
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  /** The column the whole list is sorted by (null = the usual order). */
  const [sort, setSort] = useState<{ col: SortCol; dir: 1 | -1 } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** Bumped after a broker is recalculated, so open aging tables read again. */
  const [agingNonce, setAgingNonce] = useState(0);
  /** Brokers whose aging table is dropped down under their row. */
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const toggleDrop = (key: string) =>
    setDropped((d) => {
      const next = new Set(d);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const [reload, setReload] = useState(0);
  /** Open balance per broker over all clients of all teams, by the broker's key. */
  const [balancesReady, setBalancesReady] = useState(!!kept);
  const [balances, setBalances] = useState<Map<string, { balance: number; invoices: number }>>(kept?.balances ?? new Map());
  useEffect(() => {
    if (recent && reload === 0) return;
    let alive = true;
    loadBrokerOpenBalances()
      .then((r) => {
        if (!alive) return;
        const map = new Map<string, { balance: number; invoices: number }>();
        for (const b of r.brokers) {
          const k = invoiceKeyOf(b.name);
          const was = map.get(k);
          map.set(k, { balance: (was?.balance ?? 0) + b.balance, invoices: (was?.invoices ?? 0) + b.invoices });
        }
        setBalances(map);
        setBalancesReady(true);
      })
      .catch(() => {
        balancesFailed.current = true;
        if (alive) setBalancesReady(true);
      });
    return () => {
      alive = false;
    };
  }, [reload]);
  const [riskScope, setRiskScope] = useState<'all' | 'team'>(kept?.scope ?? 'all');
  const [fill, setFill] = useState<{ total: number; done: number; saved: number; missing: number; ambiguous: number; failed: number; running: boolean; error: string | null } | null>(null);
  const stopFill = useRef(false);
  /** Keys of the brokers FactorSoft was asked about this visit, so one it does not have is not asked again at once. */
  const asked = useRef(new Set<string>());

  useEffect(() => {
    if (recent) return;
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
          // The list shows as its pages arrive instead of after the last one.
          const found = await loadAllRisk((brokers, scope) => {
            if (!alive) return;
            setRiskScope(scope);
            setSources((s) => ({ ...s, risk: brokers }));
          });
          return found.brokers;
        },
      ],
    ];
    void Promise.all(
      steps.map(async ([name, run]) => {
        // What this browser kept from the last visit shows at once; the fresh read below replaces it.
        const kept = await readCache<unknown>(`hub:${name}`);
        if (kept && alive) {
          setSources((s) => (s[name] === undefined ? { ...s, [name]: kept.value } : s));
          setSavedAt((t) => Math.min(t ?? kept.savedAt, kept.savedAt));
        }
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
          void writeCache(`hub:${name}`, value);
          if (alive) setFresh((f) => [...f, name]);
        } catch (e) {
          if (alive) setFailed((f) => ({ ...f, [name]: errText(e) }));
        }
      })
    ).finally(() => {
      if (!alive) return;
      readAt.current = Date.now();
      setLoading(false);
      setSavedAt(null);
    });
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

  useEffect(() => {
    if (loading || !balancesReady || balancesFailed.current || Object.keys(failed).length > 0) return;
    lastVisit = { user, at: readAt.current, sources, balances, scope: riskScope };
  }, [user, loading, balancesReady, failed, sources, balances, riskScope]);

  const records = useMemo(() => buildBrokerHub(sources), [sources]);
  const collector = people.some((p) => p.email === email);
  const mine = useMemo(() => (collector ? brokersOf(email, records, people) : records), [collector, email, records, people]);
  const listed = collector && onlyMine ? mine : records;
  const matched = useMemo(() => searchHub(onlyRisk ? listed.filter((r) => r.risk) : listed, search), [listed, search, onlyRisk]);
  // Sorts every matching broker and only then cuts the page, so the top of the list is the top of all of them.
  const sorted = useMemo(() => {
    if (!sort) return matched;
    const value = (r: (typeof matched)[number]): string | number | null => {
      if (sort.col === 'name') return r.name;
      if (sort.col === 'risk') return r.risk?.score ?? null;
      if (sort.col === 'credit') return r.factorsoft?.credit?.score ?? null;
      if (sort.col === 'paydex') return r.factorsoft?.credit?.paydex ?? null;
      if (sort.col === 'limit') return r.factorsoft?.creditLimit || null;
      if (sort.col === 'balance') return balances.get(r.risk?.brokerKey ?? invoiceKeyOf(r.name))?.balance ?? null;
      return r.contacts || r.factorsoft ? new Set(brokerAddresses([...(r.contacts?.emails ?? []), ...(r.factorsoft?.emails ?? [])])).size : null;
    };
    return [...matched].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      // Brokers with nothing in the column stay at the bottom either way.
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)) * sort.dir;
    });
  }, [matched, sort, balances]);
  const head = (col: SortCol, label: string, className: string) => (
    <th className={`${className} py-2 font-normal`} aria-sort={sort?.col === col ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        title="Sorts all brokers, not only the ones shown"
        onClick={() => {
          setSort((s) => (s?.col === col ? { col, dir: s.dir === 1 ? -1 : 1 } : { col, dir: col === 'name' ? 1 : -1 }));
          setShown(PAGE_SIZE);
        }}
        className="whitespace-nowrap uppercase tracking-widest hover:text-ink"
      >
        {label} {sort?.col === col ? (sort.dir === 1 ? '▲' : '▼') : ''}
      </button>
    </th>
  );
  /** A score just calculated in the side panel, put into the loaded list so its row shows it at once. */
  const addScore = (key: string, name: string, score: number, level: string | null) => {
    const entry = {
      brokerKey: key,
      brokerName: name,
      score,
      classification: level ? { key: '', label: level } : null,
      coverage: 0,
      parameters: [],
      note: null,
      exposure: { agingBalance: 0, agingCount: 0, volume: 0, volumeCount: 0 },
      profile: { status: 'normal', statusNote: '', statusChangedAt: null, statusChangedBy: '', lastSavedScore: score, previousScore: null, lastCalculatedAt: new Date().toISOString() },
    } as ScoredBroker;
    setSources((s) => {
      // What a person decided about the broker stays as it was; only the score is new.
      const was = (s.risk ?? []).find((b) => brokerKey(b.brokerName) === key);
      const next = was ? { ...entry, brokerKey: was.brokerKey, exposure: was.exposure, profile: { ...was.profile, lastSavedScore: score, lastCalculatedAt: entry.profile.lastCalculatedAt } } : entry;
      return { ...s, risk: [...(s.risk ?? []).filter((b) => b !== was), next] };
    });
  };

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
  /** The sources (plus the open balances) still being read, for the loading marker. */
  const sourceCount = Object.keys(HUB_SOURCE_NAMES).length + 1;
  const pending = Object.keys(HUB_SOURCE_NAMES).filter((k) => !(k in failed) && !fresh.includes(k as HubSource)).length + (balancesReady ? 0 : 1);
  const busy = loading || !balancesReady;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold text-ink">Brokers</h1>
        {collector && (
          <div className="flex gap-1 rounded-lg border border-border p-0.5 text-[12px]">
            {[true, false].map((v) => (
              <button
                key={String(v)}
                type="button"
                onClick={() => {
                  setOnlyMine(v);
                  setShown(PAGE_SIZE);
                }}
                className={`rounded px-3 py-1 ${onlyMine === v ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}
              >
                {v ? `My brokers (${mine.length.toLocaleString('en-US')})` : 'All brokers'}
              </button>
            ))}
          </div>
        )}
        <RecalcAll />
        <RiskRulesButton />
        {busy && (
          <span className="flex items-center gap-2 rounded-full border border-accent/40 bg-accent/10 px-3 py-0.5 text-[12px] font-medium text-accent" role="status" title={savedAt ? `Showing the copy saved at ${new Date(savedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} until the fresh read is done` : undefined}>
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent" />
            Still loading · {sourceCount - pending} of {sourceCount} done
          </span>
        )}
      </div>
      {busy && (
        <div className="h-1 overflow-hidden rounded-full bg-border">
          <div className="h-full rounded-full bg-accent transition-all duration-500" style={{ width: `${Math.max(6, Math.round(((sourceCount - pending) / sourceCount) * 100))}%` }} />
        </div>
      )}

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
          All-teams risk is not calculated yet, so scores are your team's own.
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
        <span className="text-[12px] text-muted">{matched.length.toLocaleString('en-US')} brokers{loading ? ' so far' : ''}</span>
      </div>

      {(unfilled.length > 0 || fill) && (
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
      )}

      <div className={`grid gap-4 ${current ? 'lg:grid-cols-[minmax(0,1fr)_26rem]' : ''}`}>
        <div className="overflow-x-auto rounded-xl border border-border bg-panel">
          <table data-no-sort className="w-full text-[12px] leading-5">
            <thead className="text-[10px] uppercase tracking-widest text-label">
              <tr>
                {head('name', 'Broker', 'px-3 text-left')}
                {head('risk', 'Risk', 'px-2 text-left')}
                {head('credit', 'Credit', 'px-2 text-left')}
                {head('paydex', 'Paydex', 'px-2 text-right')}
                {head('limit', 'Limit', 'px-2 text-right')}
                {head('balance', 'Open balance', 'px-2 text-right')}
                {head('emails', 'Emails', 'px-3 text-right')}
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, shown).map((r) => (
                <Fragment key={r.key}>
                <tr
                  onClick={() => setOpen(r.key === open ? null : r.key)}
                  className={`cursor-pointer border-t ${FAINT} hover:bg-border/30 ${r.key === open ? 'bg-border/40' : ''}`}
                >
                  <td className="px-3 py-1 text-ink">
                    <span className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={dropped.has(r.key) ? `Hide aging of ${r.name}` : `Show aging of ${r.name}`}
                        aria-expanded={dropped.has(r.key)}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleDrop(r.key);
                        }}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted hover:bg-border hover:text-ink"
                      >
                        <svg width="10" height="10" viewBox="0 0 10 10" className={`transition-transform ${dropped.has(r.key) ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.6">
                          <path d="M3 1.5 6.5 5 3 8.5" />
                        </svg>
                      </button>
                      {r.name}
                    </span>
                  </td>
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
                  <td className="px-2 py-1 text-right tabular-nums text-muted">{r.factorsoft?.credit?.paydex ?? '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-muted">{r.factorsoft?.creditLimit ? dollars(r.factorsoft.creditLimit) : '–'}</td>
                  <td className="px-2 py-1 text-right tabular-nums text-ink" title={balances.get(r.risk?.brokerKey ?? invoiceKeyOf(r.name)) ? `${balances.get(r.risk?.brokerKey ?? invoiceKeyOf(r.name))!.invoices} open invoices, all clients` : undefined}>{balances.get(r.risk?.brokerKey ?? invoiceKeyOf(r.name)) ? formatMoney(balances.get(r.risk?.brokerKey ?? invoiceKeyOf(r.name))!.balance) : balancesReady ? '–' : <span className="animate-pulse text-muted">…</span>}</td>
                  <td className="px-3 py-1 text-right tabular-nums text-muted">{r.contacts || r.factorsoft ? new Set(brokerAddresses([...(r.contacts?.emails ?? []), ...(r.factorsoft?.emails ?? [])])).size : '–'}</td>
                </tr>
                {dropped.has(r.key) && (
                  <tr className="bg-surface/60">
                    <td colSpan={7} className="px-3 pb-3 pt-1">
                      <div className="mb-2 flex items-center justify-between gap-3">
                        <RecalcButton
                          record={r}
                          onDone={() => {
                            setAgingNonce((n) => n + 1);
                            setReload((n) => n + 1);
                          }}
                        />
                        <span className="text-[11px] text-muted">Reads only this broker from its clients and FactorSoft. No AI is used.</span>
                      </div>
                      <AgingTable name={r.name} nonce={agingNonce} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
              {!loading && matched.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted">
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
        {current && <BrokerPanel
            key={current.key}
            r={current}
            nonce={agingNonce}
            onFetched={() => setReload((n) => n + 1)}
            recalc={
              <RecalcButton
                record={current}
                label="Recalculate"
                onDone={() => {
                  setAgingNonce((n) => n + 1);
                  setReload((n) => n + 1);
                }}
              />
            }
            onClose={() => setOpen(null)} onScored={(score, level) => addScore(current.key, current.name, score, level)} />}
      </div>
    </div>
  );
}
