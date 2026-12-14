/**
 * Aging Invoices: every open invoice older than 45 days counted from its PURCHASE date, across the team's clients.
 * Categories (several per invoice, editable), the portal's notes, search, filters, sorting and pages.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  createCategory,
  listAgingInvoices,
  loadInvoiceNotes,
  removeCategory,
  renameCategory,
  setInvoiceCategories,
  summarizeInvoice,
  syncAgingAccount,
  type AgingListResult,
  type InvoiceCategory,
  type PortalNote,
} from '@/lib/agingInvoicesApi';
import { ageInDays, type ListQuery, type ListRow } from '@/lib/agingInvoices';
import { formatMoney } from '@/lib/reserveAnalysis';
import { loadSyncStatus, type SyncStatus } from '@/lib/brokerRiskApi';
import { InvoiceSummarySection } from '@/components/InvoiceSummarySection';

const BULK_LIMIT = 50;
const BULK_PARALLEL = 3;
type BulkItem = { key: string; label: string; status: 'waiting' | 'running' | 'done' | 'reused' | 'error'; message?: string };

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const niceDate = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : '');
const niceTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'never');
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const AGE_FILTERS: { label: string; min?: number; max?: number }[] = [
  { label: 'All ages' },
  { label: '46–60 days', min: 46, max: 60 },
  { label: '61–90 days', min: 61, max: 90 },
  { label: 'Over 90 days', min: 91 },
];

function CategoryManager({ categories, onChange, onClose }: { categories: InvoiceCategory[]; onChange: (c: InvoiceCategory[]) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<{ categories: InvoiceCategory[] }>) => {
    setError(null);
    try {
      onChange((await work()).categories);
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    }
  };
  return (
    <div className="popup fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-xl border border-border bg-panel p-4" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Invoice categories</h2>
          <button type="button" onClick={onClose} className="text-muted hover:text-ink">✕</button>
        </div>
        <ul className="max-h-72 overflow-auto rounded-lg border border-border">
          {categories.map((c, i) => (
            <li key={c.id} className={`flex items-center gap-2 px-3 py-1.5 text-[13px] ${i > 0 ? `border-t ${FAINT}` : ''}`}>
              {editing?.id === c.id ? (
                <>
                  <input autoFocus value={editing.name} onChange={(e) => setEditing({ id: c.id, name: e.target.value })} className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-0.5 text-ink" />
                  <button type="button" className="text-accent" onClick={async () => (await run(() => renameCategory(c.id, editing.name))) && setEditing(null)}>Save</button>
                  <button type="button" className="text-muted" onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                  <button type="button" className="text-muted hover:text-ink" onClick={() => setEditing({ id: c.id, name: c.name })}>Rename</button>
                  <button
                    type="button"
                    className="text-muted hover:text-red"
                    onClick={() => window.confirm(`Remove "${c.name}"? Invoices, notes and history are kept; the category just stops being offered.`) && run(() => removeCategory(c.id))}
                  >
                    Remove
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <form
          className="mt-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (name.trim() && (await run(() => createCategory(name)))) setName('');
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New category" maxLength={60} className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 text-sm text-ink" />
          <button type="submit" className="rounded bg-accent px-3 py-1 text-sm font-semibold text-white">Add</button>
        </form>
        {error && <p className="mt-2 text-xs text-red">{error}</p>}
      </div>
    </div>
  );
}

/** Opened under a row: the categories to tick and the invoice's notes from the portal, oldest first. */
function InvoicePanel({ row, categories, onCategories, version, generating, onGenerate }: { row: ListRow; categories: InvoiceCategory[]; onCategories: (ids: number[]) => void; version: number; generating: boolean; onGenerate: () => void }) {
  const [notes, setNotes] = useState<PortalNote[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    loadInvoiceNotes(row.accountId, row.invoiceKey).then((r) => live && setNotes(r.notes), (e) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [row.accountId, row.invoiceKey]);
  const toggle = async (id: number) => {
    const has = row.categoryIds.includes(id);
    setSaving(true);
    setError(null);
    try {
      onCategories((await setInvoiceCategories(row.accountId, row.invoiceKey, has ? [] : [id], has ? [id] : [])).categoryIds);
    } catch (e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="rounded-lg border border-border bg-panel p-3">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-label">Categories</div>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {categories.map((c) => {
          const on = row.categoryIds.includes(c.id);
          return (
            <button key={c.id} type="button" disabled={saving} onClick={() => toggle(c.id)} className={`rounded-full border px-2.5 py-0.5 text-[12px] ${on ? 'border-accent bg-accent/15 text-accent' : 'border-border text-muted hover:text-ink'}`}>
              {on ? '✓ ' : ''}{c.name}
            </button>
          );
        })}
      </div>
      <InvoiceSummarySection row={row} categories={categories} version={version} generating={generating} onGenerate={onGenerate} onCategories={onCategories} />
      <div className="mt-3 text-[10px] font-semibold uppercase tracking-wider text-label">Notes · oldest first{notes?.length ? ` (${notes.length})` : ''}</div>
      {error ? (
        <p className="mt-1 text-sm text-red">{error}</p>
      ) : !notes ? (
        <p className="mt-1 text-sm text-muted">Reading the notes…</p>
      ) : notes.length === 0 ? (
        <p className="mt-1 text-sm text-muted">Nobody has written a note on this invoice.</p>
      ) : (
        <ul className="mt-1 rounded-lg border border-border">
          {notes.map((n, i) => (
            <li key={i} className={`grid grid-cols-[3.6rem_1fr] gap-2 px-3 py-1.5 text-[12px] leading-snug ${i > 0 ? `border-t ${FAINT}` : ''}`}>
              <span className="tabular-nums text-muted">{niceDate(n.date)}</span>
              <span className="text-ink">
                {n.note}
                {n.response ? <span className="text-muted"> — {n.response}</span> : null}
                <span className="text-muted2"> · {n.by || 'author not given'}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const rowKey = (r: ListRow) => `${r.accountId}:${r.invoiceKey}`;

export function AgingInvoicesPage() {
  const [query, setQuery] = useState<ListQuery>({ sort: 'age', dir: 'desc', page: 1, pageSize: 50 });
  const [search, setSearch] = useState('');
  const [ageIdx, setAgeIdx] = useState(0);
  const [data, setData] = useState<AgingListResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [sync, setSync] = useState<{ done: number; total: number; label: string; problems: string[] } | null>(null);
  const seq = useRef(0);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [selected, setSelected] = useState<Map<string, ListRow>>(new Map());
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [bulk, setBulk] = useState<BulkItem[] | null>(null);
  const inFlight = useRef<Set<string>>(new Set());

  const load = useCallback(async (q: ListQuery) => {
    const mine = ++seq.current;
    setLoading(true);
    // The rows are about to change order, so an opened invoice must not stay open under a different one.
    setOpen(null);
    try {
      const r = await listAgingInvoices(q);
      if (mine === seq.current) {
        setData(r);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(errText(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(query);
  }, [query, load]);

  const reloadStatus = useCallback(() => void loadSyncStatus().then(setStatus, () => undefined), []);
  useEffect(reloadStatus, [reloadStatus]);

  useEffect(() => {
    const t = setTimeout(() => setQuery((q) => (q.search === search ? q : { ...q, search, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [search]);

  /** One AI summary. Only ever called from a button press; a key already running is skipped. */
  const generate = useCallback(async (row: ListRow): Promise<{ reused: boolean }> => {
    const k = rowKey(row);
    if (inFlight.current.has(k)) throw new Error('Already being generated.');
    inFlight.current.add(k);
    setGenerating(new Set(inFlight.current));
    try {
      const r = await summarizeInvoice(row.accountId, row.invoiceKey);
      setVersions((v) => ({ ...v, [k]: (v[k] ?? 0) + 1 }));
      setData((d) => d && { ...d, rows: d.rows.map((x) => (x.accountId === row.accountId && x.invoiceKey === row.invoiceKey ? { ...x, issue: r.summary.summary.whatIsWrong, summaryAt: r.summary.createdAt } : x)) });
      return { reused: r.reused };
    } finally {
      inFlight.current.delete(k);
      setGenerating(new Set(inFlight.current));
    }
  }, []);

  const runBulk = async () => {
    if (bulk?.some((b) => b.status === 'waiting' || b.status === 'running')) return;
    const rows = [...selected.values()].slice(0, BULK_LIMIT);
    const items: BulkItem[] = rows.map((r) => ({ key: rowKey(r), label: `${r.brokerName} #${r.invoiceNo}`, status: 'waiting' }));
    setBulk(items);
    const set = (i: number, patch: Partial<BulkItem>) => setBulk((cur) => cur && cur.map((b, n) => (n === i ? { ...b, ...patch } : b)));
    let next = 0;
    const worker = async () => {
      while (next < rows.length) {
        const i = next;
        next += 1;
        set(i, { status: 'running' });
        try {
          const r = await generate(rows[i]);
          set(i, { status: r.reused ? 'reused' : 'done' });
        } catch (e) {
          set(i, { status: 'error', message: errText(e) });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(BULK_PARALLEL, rows.length) }, worker));
    setSelected(new Map());
  };

  const toggleSelect = (r: ListRow) =>
    setSelected((cur) => {
      const next = new Map(cur);
      const k = rowKey(r);
      if (next.has(k)) next.delete(k);
      else next.set(k, r);
      return next;
    });

  const patch = (p: Partial<ListQuery>) => setQuery((q) => ({ ...q, page: 1, ...p }));
  const sortBy = (sort: NonNullable<ListQuery['sort']>) => setQuery((q) => ({ ...q, sort, dir: q.sort === sort && q.dir === 'desc' ? 'asc' : 'desc', page: 1 }));

  const runSync = async () => {
    if (!data || sync) return;
    const accounts = data.accounts;
    const problems: string[] = [];
    let done = 0;
    let cursor = 0;
    setSync({ done: 0, total: accounts.length, label: '', problems });
    // Three clients at a time: reading all teams' clients one by one would take far too long.
    await Promise.all(
      Array.from({ length: Math.min(3, accounts.length) }, async () => {
        while (cursor < accounts.length) {
          const a = accounts[cursor++];
          try {
            await syncAgingAccount(a.id);
          } catch (e) {
            problems.push(`${a.label}: ${errText(e)}`);
          }
          done += 1;
          setSync({ done, total: accounts.length, label: a.label, problems: [...problems] });
        }
      })
    );
    await load(query);
    reloadStatus();
    setTimeout(() => setSync((s) => (s && s.problems.length === 0 ? null : s)), 2500);
  };

  const categoryName = (id: number) => data?.categories.find((c) => c.id === id)?.name ?? '';
  const head = (k: NonNullable<ListQuery['sort']>, label: string, right = false) => (
    <th className={`px-2 py-1 font-normal ${right ? 'text-right' : 'text-left'}`}>
      <button type="button" onClick={() => sortBy(k)} className="whitespace-nowrap uppercase tracking-wider hover:text-ink">
        {label} {query.sort === k ? (query.dir === 'asc' ? '▲' : '▼') : ''}
      </button>
    </th>
  );
  const selectCls = 'rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink';

  return (
    <div className="mx-auto max-w-6xl p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-base font-semibold text-ink">Aging Invoices</h1>
          <p className="text-xs text-muted">Open invoices older than 45 days, counted from the purchase date{data?.scope === 'all' ? `, for all ${data.accounts.length} clients of every team` : ''}. Last synchronised {niceTime(data?.lastSync ?? null)}.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setManaging(true)} className="rounded border border-border px-3 py-1 text-[12px] text-ink hover:bg-surface">Categories</button>
          <button type="button" onClick={runSync} disabled={!data || !!sync} className="rounded bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-50">
            {sync && sync.done < sync.total ? `Syncing ${sync.done}/${sync.total}…` : 'Sync from portal'}
          </button>
        </div>
      </div>
      {sync && (
        <div className="mt-2 rounded-lg border border-border bg-panel px-3 py-2 text-xs text-muted">
          {sync.done < sync.total ? `Reading ${sync.label}…` : `Synchronised ${sync.total - sync.problems.length} of ${sync.total} clients.`}
          {sync.problems.map((p, i) => <div key={i} className="text-red">{p}</div>)}
        </div>
      )}

      {status && (
        <details className="mt-2 rounded-lg border border-border bg-panel px-3 py-1.5 text-xs text-muted">
          <summary className="cursor-pointer">
            Nightly sync (00:00 Skopje): <b className={status.nightlyEnabled ? 'text-green' : 'text-yellow'}>{status.nightlyEnabled ? 'on' : 'off'}</b> · last success {niceTime(status.lastSuccess)}
            {status.problems.length > 0 && <span className="text-red"> · {status.problems.length} problem{status.problems.length === 1 ? '' : 's'}</span>}
          </summary>
          <ul className="mt-1">
            {status.recent.map((r) => (
              <li key={r.id} className={`border-t py-0.5 ${FAINT}`}>
                {niceTime(r.startedAt)} · {r.client || 'client'} · {r.trigger} · <span className={r.status === 'ok' ? 'text-green' : r.status === 'failed' ? 'text-red' : ''}>{r.status}</span>
                {r.status === 'ok' ? ` · ${r.processed} read, +${r.added} ~${r.updated} -${r.removed}` : ''}{r.error ? <span className="text-red"> · {r.error}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search broker, invoice or client" className={`${selectCls} w-56`} />
        <select value={query.brokerKey ?? ''} onChange={(e) => patch({ brokerKey: e.target.value || undefined })} className={selectCls}>
          <option value="">All brokers</option>
          {data?.brokers.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
        </select>
        <select
          value={query.categoryIds?.[0] ?? ''}
          onChange={(e) => patch({ categoryIds: e.target.value === '' ? undefined : [Number(e.target.value)] })}
          className={selectCls}
        >
          <option value="">All categories</option>
          <option value={0}>No category</option>
          {data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select value={ageIdx} onChange={(e) => { const i = Number(e.target.value); setAgeIdx(i); patch({ minAge: AGE_FILTERS[i].min, maxAge: AGE_FILTERS[i].max }); }} className={selectCls}>
          {AGE_FILTERS.map((f, i) => <option key={f.label} value={i}>{f.label}</option>)}
        </select>
        <span className="ml-auto text-xs text-muted">{data ? `${data.total} invoices · ${formatMoney(data.totalBalance)} outstanding` : ''}</span>
      </div>

      {(selected.size > 0 || bulk) && (
        <div className="mt-2 rounded-lg border border-border bg-panel px-3 py-2 text-xs">
          {(() => {
            const running = !!bulk?.some((b) => b.status === 'waiting' || b.status === 'running');
            const finished = bulk ? bulk.filter((b) => b.status !== 'waiting' && b.status !== 'running').length : 0;
            return (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {running ? (
                    <span className="text-ink">Generating {finished}/{bulk!.length}…</span>
                  ) : (
                    <>
                      <span className="text-ink">{selected.size} selected{selected.size > BULK_LIMIT ? ` (the first ${BULK_LIMIT} will be processed)` : ''}</span>
                      <button type="button" disabled={selected.size === 0} onClick={runBulk} className="rounded bg-accent px-3 py-1 font-semibold text-white disabled:opacity-50">Generate AI Summaries</button>
                      {selected.size > 0 && <button type="button" onClick={() => setSelected(new Map())} className="text-muted hover:text-ink">Clear</button>}
                      {bulk && <button type="button" onClick={() => setBulk(null)} className="ml-auto text-muted hover:text-ink">Dismiss results</button>}
                    </>
                  )}
                </div>
                {bulk && (
                  <>
                    <div className="mt-2 h-1.5 overflow-hidden rounded bg-border"><div className="h-full bg-accent transition-all" style={{ width: `${(finished / bulk.length) * 100}%` }} /></div>
                    <ul className="mt-2 max-h-40 overflow-auto">
                      {bulk.map((b) => (
                        <li key={b.key} className="flex gap-2 py-0.5">
                          <span className={`w-16 shrink-0 ${b.status === 'error' ? 'text-red' : b.status === 'done' || b.status === 'reused' ? 'text-green' : 'text-muted'}`}>
                            {b.status === 'done' ? 'Done' : b.status === 'reused' ? 'Just made' : b.status === 'error' ? 'Failed' : b.status === 'running' ? 'Working…' : 'Waiting'}
                          </span>
                          <span className="min-w-0 truncate text-ink">{b.label}{b.message ? <span className="text-red"> · {b.message}</span> : null}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            );
          })()}
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red">{error}</p>}
      <div className={`mt-2 overflow-x-auto rounded-xl border border-border ${loading ? 'pointer-events-none opacity-60' : ''}`}>
        <table className="w-full text-[12px] leading-5">
          <thead className="text-[10px] text-muted">
            <tr className="border-b border-border">
              <th className="w-6 pl-2">
                <input type="checkbox" aria-label="Select all on this page" checked={!!data && data.rows.length > 0 && data.rows.every((r) => selected.has(rowKey(r)))} onChange={(e) => data && setSelected((cur) => { const n = new Map(cur); for (const r of data.rows) e.target.checked ? n.set(rowKey(r), r) : n.delete(rowKey(r)); return n; })} />
              </th>
              <th className="w-4" />
              {head('broker', 'Broker')}
              <th className="px-2 py-1 text-left font-normal uppercase tracking-wider">Client</th>
              {head('invoiceNo', 'Invoice')}
              <th className="px-2 py-1 text-left font-normal uppercase tracking-wider">Purchased</th>
              {head('age', 'Age', true)}
              {head('amount', 'Amount', true)}
              {head('balance', 'Balance', true)}
              <th className="px-2 py-1 text-left font-normal uppercase tracking-wider">Categories</th>
              <th className="px-2 py-1 text-left font-normal uppercase tracking-wider">Current issue</th>
              <th className="w-16" />
            </tr>
          </thead>
          <tbody>
            {data?.rows.map((r) => {
              const k = rowKey(r);
              const age = ageInDays(r.purchaseDate, data.today) ?? 0;
              return (
                <Fragment key={k}>
                  <tr onClick={() => setOpen((o) => (o === k ? null : k))} className={`cursor-pointer border-t ${FAINT} hover:bg-surface`}>
                    <td className="pl-2" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label="Select invoice" checked={selected.has(k)} onChange={() => toggleSelect(r)} /></td>
                    <td className="text-muted">{open === k ? '▾' : '▸'}</td>
                    <td className="max-w-[14rem] truncate px-2 font-medium text-ink" title={r.brokerName}>{r.brokerName}</td>
                    <td className="max-w-[9rem] truncate px-2 text-muted" title={r.clientLabel}>{r.clientLabel}</td>
                    <td className="px-2 tabular-nums text-accent">#{r.invoiceNo}</td>
                    <td className="px-2 tabular-nums text-muted">{niceDate(r.purchaseDate)}</td>
                    <td className={`px-2 text-right tabular-nums ${age > 90 ? 'text-red' : age > 60 ? 'text-yellow' : 'text-muted'}`}>{age}d</td>
                    <td className="px-2 text-right tabular-nums text-muted">{formatMoney(r.amount)}</td>
                    <td className="px-2 text-right tabular-nums text-ink">{formatMoney(r.balance)}</td>
                    <td className="px-2">
                      <div className="flex flex-wrap gap-1">
                        {r.categoryIds.length === 0 ? <span className="text-muted2">–</span> : r.categoryIds.map((id) => <span key={id} className="rounded-full bg-accent/15 px-2 text-[11px] text-accent">{categoryName(id)}</span>)}
                      </div>
                    </td>
                    <td className="max-w-[16rem] truncate px-2 text-muted" title={r.issue ?? ''}>{r.issue ?? <span className="text-muted2">no summary yet</span>}</td>
                    <td className="px-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        disabled={generating.has(k)}
                        onClick={() => {
                          setOpen(k);
                          setError(null);
                          generate(r).catch((e) => setError(`${r.brokerName} #${r.invoiceNo}: ${errText(e)}`));
                        }}
                        className="whitespace-nowrap rounded border border-border px-2 py-0.5 text-[11px] text-ink hover:bg-surface disabled:opacity-50"
                      >
                        {generating.has(k) ? '…' : 'AI Summary'}
                      </button>
                    </td>
                  </tr>
                  {open === k && (
                    <tr>
                      <td colSpan={11} className="px-3 pb-2 pt-1">
                        <InvoicePanel
                          key={k}
                          row={r}
                          version={versions[k] ?? 0}
                          generating={generating.has(k)}
                          onGenerate={() => {
                            setError(null);
                            generate(r).catch((e) => setError(`${r.brokerName} #${r.invoiceNo}: ${errText(e)}`));
                          }}
                          categories={data.categories}
                          onCategories={(ids) => setData((d) => d && { ...d, rows: d.rows.map((x) => (rowKey(x) === k ? { ...x, categoryIds: ids } : x)) })}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {data && data.rows.length === 0 && (
              <tr><td colSpan={11} className="px-3 py-6 text-center text-muted">{data.lastSync ? 'No aging invoices match.' : 'Nothing synchronised yet. Press “Sync from portal”.'}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="mt-2 flex items-center justify-end gap-2 text-xs text-muted">
          <button type="button" disabled={data.page <= 1} onClick={() => setQuery((q) => ({ ...q, page: data.page - 1 }))} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Prev</button>
          Page {data.page} of {data.pages}
          <button type="button" disabled={data.page >= data.pages} onClick={() => setQuery((q) => ({ ...q, page: data.page + 1 }))} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">Next</button>
        </div>
      )}

      {managing && data && <CategoryManager categories={data.categories} onChange={(categories) => setData((d) => d && { ...d, categories })} onClose={() => { setManaging(false); void load(query); }} />}
    </div>
  );
}
