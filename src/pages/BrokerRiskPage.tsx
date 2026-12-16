/**
 * Broker Risk: every broker's 0-100 payment-behaviour score (higher = safer) with the working shown, and the scoring settings.
 * Scores come from database figures only; the AI never sets them.
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { loadBrokerList, loadBrokerScores, loadRiskConfig, recalculateScores, type ConfigReply, type ListQuery, type ListReply, type ScoredBroker } from '@/lib/brokerRiskApi';
import { BrokerProfileTop, MOVE_TEXT, MOVE_TONE, STATUS_TONE } from '@/components/BrokerProfileTop';
import { movement, STATUS_LABEL } from '@/lib/brokerStatus';
import { listAgingAccounts, syncAgingAccount } from '@/lib/agingInvoicesApi';
import { formatMoney } from '@/lib/reserveAnalysis';
import type { BrokerScore } from '@/lib/riskScoring';
import { RiskSettings } from '@/components/RiskSettings';
import { BrokerAnalytics } from '@/components/BrokerAnalytics';
import { AuditLog } from '@/components/AuditLog';
import { BrokerRefresh } from '@/components/BrokerRefresh';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

const tone = (key: string | undefined) => (key === 'low' ? 'bg-green/15 text-green' : key === 'moderate' ? 'bg-yellow/15 text-yellow' : key ? 'bg-red/15 text-red' : 'bg-border text-muted');

function Breakdown({ b }: { b: BrokerScore }) {
  return (
    <details className="rounded-lg border border-border bg-panel px-3 py-2">
      <summary className="cursor-pointer select-none text-[12px] text-muted">Score details</summary>
      <table className="mt-2 w-full text-[12px] leading-6">
        <tbody>
          {b.parameters.map((p) => (
            <tr key={p.key} className={`border-t ${FAINT}`}>
              <td className="text-ink">{p.label}</td>
              <td className={`pl-3 ${p.missing ? 'text-yellow' : 'text-muted'}`}>{p.missing ? 'No data' : p.detail}</td>
              <td className="pl-3 text-right tabular-nums text-ink">{p.score ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** What the tab last showed, kept while the app is open so coming back to it does not start from nothing. */
let kept: { user: string; lists: Map<string, ListReply>; query: ListQuery; config: ConfigReply | null } | null = null;

export function BrokerRiskPage() {
  const user = useAuth().user?.id ?? '';
  if (kept?.user !== user) kept = null;
  const startQuery = kept?.query ?? { page: 0, search: '', classification: '', status: '', sort: 'score' as const, dir: 'asc' as const, exposureOnly: false };
  const [tab, setTab] = useState<'brokers' | 'settings' | 'audit'>('brokers');
  const [scores, setScores] = useState<ListReply | null>(() => kept?.lists.get(JSON.stringify(startQuery)) ?? null);
  const [config, setConfig] = useState<ConfigReply | null>(() => kept?.config ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  // The list is slim; the full parameter breakdown of the opened broker is fetched on its own.
  const [detail, setDetail] = useState<ScoredBroker | null>(null);
  const [search, setSearch] = useState(startQuery.search);
  const [query, setQuery] = useState<ListQuery>(startQuery);
  const [nonce, setNonce] = useState(0);
  const [recalc, setRecalc] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  const [collecting, setCollecting] = useState<{ done: number; total: number; failed: number } | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    // Show what this view held last time while the new answer is on its way.
    const before = kept?.lists.get(JSON.stringify(query));
    if (before) setScores(before);
    try {
      const s = await loadBrokerList(query);
      kept = { user, lists: kept?.lists ?? new Map(), query, config: kept?.config ?? null };
      kept.lists.set(JSON.stringify(query), s);
      setScores(s);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [query, user]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    loadRiskConfig().then((c) => {
      if (kept) kept.config = c;
      setConfig(c);
    }, () => undefined);
  }, []);
  // Typing in the search box waits a moment, then goes back to the first page.
  useEffect(() => {
    const t = setTimeout(() => setQuery((q) => (q.search === search.trim() ? q : { ...q, search: search.trim(), page: 0 })), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!open) {
      setDetail(null);
      return;
    }
    let live = true;
    loadBrokerScores(open).then((r) => live && setDetail(r.brokers.find((b) => b.brokerKey === open) ?? null), () => undefined);
    return () => {
      live = false;
    };
  }, [open, scores, nonce]);

  const recalculate = async () => {
    setRecalc({ busy: true, message: null });
    try {
      const r = await recalculateScores();
      setRecalc({ busy: false, message: r.remaining ? `Recalculated ${r.brokers} brokers; ${r.remaining} are left. Press the button again to carry on.` : `Recalculated ${r.brokers} brokers; ${r.changed} changed and saved to history.` });
      await load();
    } catch (e) {
      setRecalc({ busy: false, message: errText(e) });
    }
  };

  /** Reads every client from the portal: the aging list (balance, invoices) AND the 12-month payment history with purchase dates. No AI tokens. */
  const refreshHistory = async () => {
    // The same client list the Aging Invoices page uses: every team's clients for a platform admin.
    const { accounts } = await listAgingAccounts();
    setCollecting({ done: 0, total: accounts.length, failed: 0 });
    setSyncNote(null);
    let cursor = 0;
    let done = 0;
    let failed = 0;
    let aging = 0;
    let noDate = 0;
    let warnings = 0;
    let firstError = '';
    await Promise.all(
      Array.from({ length: Math.min(3, accounts.length) }, async () => {
        while (cursor < accounts.length) {
          const a = accounts[cursor++];
          try {
            const r = (await syncAgingAccount(a.id)).result;
            aging += r.added + r.updated;
            noDate += r.noPurchaseDate;
            if (r.historyWarning) warnings += 1;
          } catch (e) {
            failed += 1;
            firstError ||= errText(e);
          }
          setCollecting({ done: ++done, total: accounts.length, failed });
        }
      })
    );
    setCollecting(null);
    setSyncNote(`Read ${accounts.length - failed} of ${accounts.length} clients: ${aging} aging invoices found${noDate ? `, ${noDate} open invoices skipped because the portal gave no purchase date` : ''}${warnings ? `, payment history failed for ${warnings} clients` : ''}${failed ? `. ${failed} clients failed: ${firstError}` : '.'}`);
    await recalculate();
  };

  const rows = scores?.brokers ?? [];
  const pages = scores ? Math.max(1, Math.ceil(scores.total / scores.pageSize)) : 1;
  /** A column header that sorts ALL brokers (the database sorts them, then the page is cut), not only the ones on screen. */
  const head = (k: ListQuery['sort'], label: string, right = false) => (
    <th className={`px-2 py-1 font-normal ${right ? 'text-right' : 'text-left'}`} aria-sort={query.sort === k ? (query.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" title="Sorts every broker, not only this page" onClick={() => setQuery((q) => ({ ...q, sort: k, dir: q.sort === k ? (q.dir === 'asc' ? 'desc' : 'asc') : k === 'score' || k === 'name' ? 'asc' : 'desc', page: 0 }))} className="whitespace-nowrap uppercase tracking-wider hover:text-ink">
        {label} {query.sort === k ? (query.dir === 'asc' ? '▲' : '▼') : ''}
      </button>
    </th>
  );
  const filter = (patch: Partial<ListQuery>) => setQuery((q) => ({ ...q, ...patch, page: 0 }));

  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-base font-semibold text-ink">Broker Risk</h1>
          <p className="text-xs text-muted">Score 0 to 100, higher is safer. Calculated from payment history and open invoices only; the AI never sets a score.</p>
        </div>
        <div className="flex gap-1 rounded-lg border border-border p-0.5 text-[12px]">
          {(scores?.canManage ? (['brokers', 'settings', 'audit'] as const) : (['brokers', 'settings'] as const)).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={`rounded px-3 py-1 ${tab === t ? 'bg-accent text-white' : 'text-muted hover:text-ink'}`}>{t === 'brokers' ? 'Brokers' : t === 'settings' ? 'Scoring settings' : 'Audit log'}</button>
          ))}
        </div>
      </div>

      {error && <p className="mt-3 text-sm text-red">{error}</p>}
      {tab === 'settings' && config && <div className="mt-3"><RiskSettings key={config.version} reply={config} onSaved={(r) => { setConfig(r); void load(); }} /></div>}

      {tab === 'audit' && <AuditLog />}

      {tab === 'brokers' && (
        <>
          {scores && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-panel px-3 py-2 text-xs text-muted">
              <span>{scores.purchaseDateMissing > 0 ? `${scores.purchaseDateMissing} invoices in the history have no purchase date yet, so payment history is incomplete for some brokers. ` : ''}Aging balances and payment history come from the portal: read them with the button.{scores.scope === 'all' ? ' Showing every team’s clients.' : ''}</span>
              <button type="button" disabled={!!collecting} onClick={refreshHistory} className="rounded bg-accent px-3 py-1 font-semibold text-white disabled:opacity-50">
                {collecting ? `Reading ${collecting.done}/${collecting.total}…` : 'Sync aging & history'}
              </button>
              {collecting && collecting.failed > 0 && <span className="text-red">{collecting.failed} failed</span>}
              {syncNote && <span className="w-full text-ink">{syncNote}</span>}
            </div>
          )}
          {scores && scores.clientReads.length > 0 && (
            <details className="mt-2 rounded-lg border border-border bg-panel px-3 py-2 text-xs text-muted">
              <summary className="cursor-pointer select-none">
                Clients behind these scores: {scores.clientReads.filter((c) => c.lastReadAt).length} of {scores.clientReads.length} read from the portal
              </summary>
              <ul className="mt-2 grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
                {[...scores.clientReads].sort((a, b) => (a.lastReadAt ?? '').localeCompare(b.lastReadAt ?? '') || a.label.localeCompare(b.label)).map((c) => (
                  <li key={c.id} className="flex justify-between gap-2">
                    <span className="truncate text-ink">{c.label || `Client ${c.id}`}</span>
                    <span className={`shrink-0 tabular-nums ${c.lastReadAt ? '' : 'text-red'}`}>{c.lastReadAt ? new Date(c.lastReadAt).toLocaleString() : 'never read'}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search broker" className="w-52 rounded border border-border bg-surface px-2 py-1 text-ink" />
            <select value={query.classification} onChange={(e) => filter({ classification: e.target.value })} className="rounded border border-border bg-surface px-2 py-1 text-ink">
              <option value="">All risk levels</option>
              <option value="low">Low risk</option>
              <option value="moderate">Moderate risk</option>
              <option value="elevated">Elevated risk</option>
              <option value="high">High risk</option>
              <option value="unscored">Not enough data</option>
            </select>
            <select value={query.status} onChange={(e) => filter({ status: e.target.value })} className="rounded border border-border bg-surface px-2 py-1 text-ink">
              <option value="">All statuses</option>
              {(Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).map((k) => <option key={k} value={k}>{STATUS_LABEL[k]}</option>)}
            </select>
            <select value={query.sort + ':' + query.dir} onChange={(e) => { const [sort, dir] = e.target.value.split(':'); filter({ sort: sort as ListQuery['sort'], dir: dir as ListQuery['dir'] }); }} className="rounded border border-border bg-surface px-2 py-1 text-ink">
              <option value="score:asc">Riskiest first</option>
              <option value="score:desc">Safest first</option>
              <option value="balance:desc">Largest aging balance</option>
              <option value="invoices:desc">Most aging invoices</option>
              <option value="volume:desc">Largest purchases</option>
              <option value="name:asc">Name A–Z</option>
            </select>
            <label className="flex items-center gap-1 text-muted"><input type="checkbox" checked={query.exposureOnly} onChange={(e) => filter({ exposureOnly: e.target.checked })} />With aging invoices</label>
            <button type="button" disabled={recalc.busy} onClick={recalculate} className="rounded border border-border px-3 py-1 text-ink hover:bg-surface disabled:opacity-50">{recalc.busy ? 'Recalculating…' : 'Recalculate & save scores'}</button>
            {recalc.message && <span className="text-xs text-muted">{recalc.message}</span>}
          </div>
          {scores && <p className="mt-1 text-[11px] text-muted2">{scores.total} of {scores.all} brokers · built from {scores.clients} client{scores.clients === 1 ? '' : 's'} ({scores.scope === 'all' ? 'every team’s clients' : 'your team’s clients only'}){scores.lastReadAt ? ` · portal last read ${new Date(scores.lastReadAt).toLocaleString()}` : ' · portal not read yet'}{scores.calculatedAt ? ` · scores saved ${new Date(scores.calculatedAt).toLocaleString()} (settings v${scores.version})` : ''}. Scores update when you press Recalculate, after a sync, and nightly.</p>}
          <div className={`mt-2 overflow-x-auto rounded-xl border border-border ${loading ? 'opacity-60' : ''}`}>
            <table data-no-sort className="w-full text-[12px] leading-5">
              <thead className="text-[10px] uppercase tracking-wider text-muted">
                <tr className="border-b border-border">
                  <th className="w-5" />{head('name', 'Broker')}{head('score', 'Score', true)}<th className="px-2 py-1 text-left font-normal">Risk</th><th className="px-2 py-1 text-left font-normal">Trend</th><th className="px-2 py-1 text-left font-normal">Status</th>
                  {head('balance', 'Aging balance', true)}{head('invoices', 'Aging invoices', true)}{head('volume', 'Purchased', true)}<th className="px-2 py-1 text-right font-normal">Data</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <Fragment key={b.brokerKey}>
                    <tr onClick={() => setOpen((o) => (o === b.brokerKey ? null : b.brokerKey))} className={`cursor-pointer border-t ${FAINT} hover:bg-surface`}>
                      <td className="pl-2 text-muted">{open === b.brokerKey ? '▾' : '▸'}</td>
                      <td className="max-w-[16rem] truncate px-2 font-medium text-ink" title={b.brokerName}>{b.brokerName}</td>
                      <td className="px-2 text-right text-[13px] font-semibold tabular-nums text-ink">{b.score ?? '–'}</td>
                      <td className="px-2"><span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${tone(b.classification?.key)}`}>{b.classification?.label ?? 'Not enough data'}</span></td>
                      <td className={`px-2 text-[11px] ${MOVE_TONE[movement(b.profile.lastSavedScore, b.profile.previousScore).direction]}`}>{MOVE_TEXT[movement(b.profile.lastSavedScore, b.profile.previousScore).direction]}</td>
                      <td className="px-2"><span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[b.profile.status]}`}>{STATUS_LABEL[b.profile.status]}</span></td>
                      <td className="px-2 text-right tabular-nums text-ink">{formatMoney(b.exposure.agingBalance)}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{b.exposure.agingCount}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{formatMoney(b.exposure.volume)}</td>
                      <td className={`px-2 text-right tabular-nums ${b.coverage < 100 ? 'text-yellow' : 'text-muted'}`}>{Math.round(b.coverage)}%</td>
                    </tr>
                    {open === b.brokerKey && (
                      <tr><td colSpan={10} className="px-3 pb-2 pt-1"><BrokerRefresh brokerKey={b.brokerKey} brokerName={b.brokerName} onDone={() => { void load(); setNonce((n) => n + 1); }}><div key={nonce} className="space-y-3"><div className="rounded-lg border border-border bg-panel p-4"><BrokerAnalytics brokerKey={b.brokerKey} score={b.score} classKey={b.classification?.key} classLabel={b.classification?.label} /></div><BrokerProfileTop broker={detail?.brokerKey === b.brokerKey ? detail : b} canManage={scores?.canManage ?? false} onChanged={() => void load()} /><Breakdown b={detail?.brokerKey === b.brokerKey ? detail : b} /></div></BrokerRefresh></td></tr>
                    )}
                  </Fragment>
                ))}
                {scores && rows.length === 0 && <tr><td colSpan={10} className="px-3 py-6 text-center text-muted">{scores.all === 0 ? 'No saved scores yet. Press Sync aging & history, then Recalculate & save scores.' : 'No brokers match these filters.'}</td></tr>}
              </tbody>
            </table>
          </div>
          {scores && scores.total > scores.pageSize && (
            <div className="mt-2 flex items-center justify-end gap-2 text-xs text-muted">
              <button type="button" disabled={query.page <= 0} onClick={() => setQuery((q) => ({ ...q, page: q.page - 1 }))} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Prev</button>
              Page {query.page + 1} of {pages}
              <button type="button" disabled={query.page + 1 >= pages} onClick={() => setQuery((q) => ({ ...q, page: q.page + 1 }))} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Next</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
