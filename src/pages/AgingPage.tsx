/**
 * Client Aging: every client's A/R and reserves with its open invoices sorted by age. Open a client to see the age
 * buckets, open a bucket to see its invoices, click an invoice for who is on it, the expected pay date and what is wrong.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadInvoiceDetail, loadOpenInvoices, loadReserves, openInvoicesReadAt, type InvoiceDetail, type OpenInvoice, type ReserveClient } from '@/lib/clientAnalysisApi';
import { invoiceAge } from '@/lib/arAging';
import { arGap, BUCKETS, bucketize, bucketOf, GAP_MIN, overdueSum, type Bucket, type Buckets } from '@/lib/agingBuckets';
import { formatMoney } from '@/lib/reserveAnalysis';

const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const FAINT = 'border-[rgba(128,128,128,0.16)]';
const PARALLEL = 3;

type Loaded = OpenInvoice[] | 'error';
const cache = new Map<number, Loaded>();

type SortKey = 'label' | 'ar' | 'asof' | 'gap' | 'reserves' | Bucket | 'over45';

/** How long ago a saved figure was collected: hours for today, the date for older ones. */
function ago(iso: string | undefined): string {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return 'just now';
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
const money = (n: number) => (n === 0 ? '–' : formatMoney(n));

/** Notes as written in the portal read better without the email addresses pasted into them. */
const tidyNote = (t: string) =>
  t
    .replace(/\s*<[^>\s]+@[^>\s]+>/g, '')
    .replace(/(^|[\s;,])'?[\w.+-]+@[\w.-]+\.\w+'?(?=[\s;,]|$)/g, '$1')
    .replace(/\s*;\s*;+/g, ';')
    .replace(/[;\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

const niceDate = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : '');

/** The invoice opened under its row: the quick facts, the AI summary and the notes. */
function InvoicePanel({ accountId, inv }: { accountId: number; inv: OpenInvoice }) {
  const [d, setD] = useState<InvoiceDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const today = todayEt();
  const days = invoiceAge(inv.date, today);
  useEffect(() => {
    let live = true;
    loadInvoiceDetail(accountId, inv).then((x) => live && setD(x), (e) => live && setErr(e instanceof Error ? e.message : 'Could not read the invoice.'));
    return () => {
      live = false;
    };
  }, [accountId, inv]);
  const Fact = ({ k, children }: { k: string; children: React.ReactNode }) => (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-muted">{k}</div>
      <div className="truncate text-[13px] font-medium text-ink">{children}</div>
    </div>
  );
  const notes = d ? [...d.notes].reverse() : [];
  return (
    <div className="rounded-lg border border-border bg-panel p-3">
      <div className="max-w-xl">
        {d && (
          <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
            <span className={`rounded px-2 py-0.5 ${d.payDate ? (d.overdue ? 'bg-red/15 text-red' : 'bg-green/15 text-green') : 'bg-border text-muted'}`}>
              {d.payDate ? (d.overdue ? `Pay date passed ${niceDate(d.payDate)}` : `Will pay ${niceDate(d.payDate)}`) : 'No pay date'}
            </span>
            <span className={`rounded px-2 py-0.5 ${d.problem ? 'bg-red/15 text-red' : 'bg-border text-muted'}`}>
              {d.label}{d.amount ? ` ${formatMoney(d.amount)}` : ''}
            </span>
            {d.missing && <span className="rounded bg-red/15 px-2 py-0.5 text-red">Missing {d.missing}</span>}
            {days > 45 && <span className="rounded bg-yellow/15 px-2 py-0.5 text-yellow">Over 45 days</span>}
          </div>
        )}

        <div className="mt-3 grid grid-cols-4 gap-3 rounded-lg bg-surface px-3 py-2">
          <Fact k="Balance">{formatMoney(inv.balance)}</Fact>
          <Fact k="Age">{days} days</Fact>
          <Fact k="Expected pay">
            {!d ? '…' : d.payDate ? <span className={d.overdue ? 'text-red' : ''}>{niceDate(d.payDate)}{d.overdue ? ' · past due' : ''}</span> : <span className="text-muted">none promised</span>}
          </Fact>
          <Fact k="Working on it">{!d ? '…' : d.workingOn || <span className="text-muted">not named</span>}</Fact>
        </div>

        <div className="mt-3 rounded-lg border border-border px-3 py-2">
          <div className="mb-1 flex items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-label">AI summary</span>
          </div>
          {err ? (
            <p className="text-sm text-red">{err}</p>
          ) : !d ? (
            <p className="text-sm text-muted">Reading the notes…</p>
          ) : (
            <>
              <p className="text-sm leading-snug text-ink">{d.summary}</p>
              {d.next && <p className="mt-1 text-sm text-muted">Next: {d.next}</p>}
              {d.aiUnavailable && <p className="mt-1 text-xs text-muted">The AI was not available, this is the latest note as written.</p>}
            </>
          )}
        </div>

        {d && (
          <details className="mt-3">
            <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-label">Notes · newest first{d.notes.length ? ` (${d.notes.length})` : ''}</summary>
            <div className="mt-1" />
            {notes.length === 0 ? (
              <p className="text-sm text-muted">Nobody has written a note on this invoice.</p>
            ) : (
              <ul className="rounded-lg border border-border">
                {notes.map((n, i) => (
                  <li key={i} className={`grid grid-cols-[3.6rem_1fr] gap-2 px-3 py-1.5 text-[12px] leading-snug ${i > 0 ? `border-t ${FAINT}` : ''}`}>
                    <span className="tabular-nums text-muted">{niceDate(n.date)}</span>
                    <span className="text-ink">
                      {tidyNote(n.note) || n.note}
                      {n.response ? <span className="text-muted"> — {tidyNote(n.response)}</span> : null}
                      {n.by ? <span className="text-muted2"> · {n.by}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </div>
    </div>
  );
}

function Invoices({ list, bucket, today, accountId }: { list: OpenInvoice[]; bucket: Bucket; today: string; accountId: number }) {
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [by, setBy] = useState<'days' | 'balance' | 'broker' | 'invoiceNo'>('days');
  const [dir, setDir] = useState<1 | -1>(-1);
  const rows = list
    .filter((i) => i.balance > 0 && bucketOf(invoiceAge(i.date, today)) === bucket)
    .map((i) => ({ i, days: invoiceAge(i.date, today) }))
    .sort((a, b) => {
      const x = by === 'days' ? a.days - b.days : by === 'balance' ? a.i.balance - b.i.balance : String(a.i[by]).localeCompare(String(b.i[by]));
      return x * dir;
    });
  const head = (k: typeof by, label: string, right = false) => (
    <th className={`px-2 py-0.5 font-normal ${right ? 'text-right' : 'text-left'}`}>
      <button type="button" onClick={() => (by === k ? setDir((d) => (d === 1 ? -1 : 1)) : (setBy(k), setDir(-1)))} className="whitespace-nowrap uppercase tracking-wider hover:text-ink">
        {label} {by === k ? (dir === 1 ? '▲' : '▼') : ''}
      </button>
    </th>
  );
  return (
    <table className="w-full text-[11px] leading-5">
      <thead className="text-[10px] text-muted">
        <tr><th className="w-4" />{head('invoiceNo', 'Invoice')}{head('broker', 'Broker')}{head('days', 'Days', true)}{head('balance', 'Balance', true)}</tr>
      </thead>
      <tbody>
        {rows.map(({ i, days }) => (
          <Fragment key={i.invoiceKey}>
            <tr onClick={() => setOpenKey((k) => (k === i.invoiceKey ? null : i.invoiceKey))} className={`cursor-pointer border-t ${FAINT} hover:bg-surface`}>
              <td className="w-4 pl-1 text-muted">{openKey === i.invoiceKey ? '▾' : '▸'}</td>
              <td className="w-20 px-2 font-semibold tabular-nums text-accent">#{i.invoiceNo}</td>
              <td className="max-w-0 truncate px-2 text-ink" title={i.broker}>{i.broker}</td>
              <td className={`w-14 px-2 text-right tabular-nums ${days > 60 ? 'text-red' : 'text-muted'}`}>{days}d</td>
              <td className="w-24 px-2 text-right tabular-nums text-ink">{formatMoney(i.balance)}</td>
            </tr>
            {openKey === i.invoiceKey && (
              <tr>
                <td colSpan={5} className="pb-2 pt-1">
                  <InvoicePanel accountId={accountId} inv={i} />
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

export function AgingPage() {
  const [clients, setClients] = useState<ReserveClient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, bump] = useState(0);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'over45', dir: -1 });
  const [openId, setOpenId] = useState<number | null>(null);
  const [openBucket, setOpenBucket] = useState<Bucket | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Show only the clients whose A/R figure and open invoices disagree. */
  const [onlyGaps, setOnlyGaps] = useState(false);
  const today = todayEt();
  const started = useRef(false);

  const fetchOne = useCallback(async (id: number, fresh = false) => {
    try {
      cache.set(id, await loadOpenInvoices(id, fresh));
    } catch {
      cache.set(id, 'error');
    }
    bump((n) => n + 1);
  }, []);

  const loadAll = useCallback(
    async (list: ReserveClient[], force: boolean) => {
      const todo = list.filter((c) => force || !cache.has(c.id));
      if (!todo.length) return;
      setProgress({ done: 0, total: todo.length });
      let cursor = 0;
      let done = 0;
      await Promise.all(
        Array.from({ length: Math.min(PARALLEL, todo.length) }, async () => {
          while (cursor < todo.length) {
            const c = todo[cursor++];
            await fetchOne(c.id, force);
            setProgress({ done: ++done, total: todo.length });
          }
        })
      );
      setProgress(null);
    },
    [fetchOne]
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    loadReserves().then(
      (list) => {
        setClients(list);
        void loadAll(list, false);
      },
      (e) => setError(e instanceof Error ? e.message : 'Could not load the clients.')
    );
  }, [loadAll]);

  const rows = useMemo(() => {
    const all = (clients ?? []).map((c) => {
      const inv = cache.get(c.id);
      const b: Buckets | null = Array.isArray(inv) ? bucketize(inv, today) : null;
      // The saved A/R figure minus the open invoices just read: positive means the portal's balance is the higher one.
      const gap = c.snapshot && b ? arGap(c.snapshot.ar_balance, b) : null;
      return { c, inv, b, over: b ? overdueSum(b).amount : null, gap };
    });
    const list = onlyGaps ? all.filter((r) => r.gap != null && Math.abs(r.gap) >= GAP_MIN) : all;
    const val = (r: (typeof list)[number]): number | string | null =>
      sort.key === 'label'
        ? r.c.label.toLowerCase()
        : sort.key === 'ar'
          ? r.c.snapshot?.ar_balance ?? null
          : sort.key === 'asof'
            ? r.c.snapshot ? Date.parse(r.c.snapshot.collected_at) : null
            : sort.key === 'gap'
              ? r.gap == null ? null : Math.abs(r.gap)
              : sort.key === 'reserves'
                ? r.c.snapshot?.cash_reserves ?? null
                : sort.key === 'over45'
                  ? r.over
                  : r.b ? r.b[sort.key].amount : null;
    return list.sort((x, y) => {
      const a = val(x);
      const b = val(y);
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      return (typeof a === 'string' ? a.localeCompare(String(b)) : a - (b as number)) * sort.dir;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, sort, today, progress, openId]);

  /** How many clients disagree, and by how much in all, among those whose invoices have been read. */
  const gapStats = useMemo(() => {
    let count = 0;
    let total = 0;
    for (const c of clients ?? []) {
      const inv = cache.get(c.id);
      if (!c.snapshot || !Array.isArray(inv)) continue;
      const gap = arGap(c.snapshot.ar_balance, bucketize(inv, today));
      if (Math.abs(gap) >= GAP_MIN) {
        count += 1;
        total += Math.abs(gap);
      }
    }
    return { count, total };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, today, progress, openId]);

  const th = (key: SortKey, label: string, right = true) => (
    <th className={`px-2 py-1 font-normal ${right ? 'text-right' : 'text-left'}`}>
      <button type="button" onClick={() => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'label' ? 1 : -1 }))} className="whitespace-nowrap uppercase tracking-wider hover:text-ink">
        {label} {sort.key === key ? (sort.dir === 1 ? '▲' : '▼') : ''}
      </button>
    </th>
  );

  /** The oldest read among the clients on screen. */
  const oldestRead = clients?.map((c) => openInvoicesReadAt.get(c.id)).filter((d): d is string => !!d).sort()[0];

  const toggle = (id: number) => {
    setOpenBucket(null);
    setOpenId((cur) => (cur === id ? null : id));
    if (!cache.has(id) || cache.get(id) === 'error') void fetchOne(id);
  };

  if (error) return <div className="p-4 text-sm text-red">{error}</div>;
  if (!clients) return <div className="p-4 text-sm text-muted">Loading clients…</div>;

  return (
    <div className="p-4">
      <div className="mb-2 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-ink">Client Aging</h1>
        <div className="flex items-center gap-2">
          {oldestRead && <span className="text-[11px] text-muted">Invoices as of {new Date(oldestRead).toLocaleString()}</span>}
          <button
            type="button"
            onClick={() => setOnlyGaps((v) => !v)}
            aria-pressed={onlyGaps}
            title={`Clients whose saved A/R figure and open invoices differ by $${GAP_MIN} or more`}
            className={`rounded border px-2 py-1 text-xs ${onlyGaps ? 'border-accent text-accent' : 'border-border text-ink hover:bg-surface'}`}
          >
            ≠ {gapStats.count} differ{gapStats.count ? ` · ${formatMoney(gapStats.total)}` : ''}
          </button>
          <button type="button" disabled={progress != null} onClick={() => void loadAll(clients, true)} className="rounded border border-border px-2 py-1 text-xs text-ink hover:bg-surface disabled:opacity-50">
            {progress ? `Reading A/R… ${progress.done}/${progress.total}` : 'Refresh aging'}
          </button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-[11px] leading-5">
          <thead className="bg-surface/50 text-[10px] text-muted">
            <tr>
              <th className="w-5" />
              {th('label', 'Client', false)}
              {th('ar', 'A/R')}
              {th('asof', 'As of')}
              {th('gap', 'Gap')}
              {th('reserves', 'Reserves')}
              {BUCKETS.map((b) => <Fragment key={b}>{th(b, b)}</Fragment>)}
              {th('over45', 'Over 45')}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ c, inv, b, over, gap }) => {
              const isOpen = openId === c.id;
              return (
                <Fragment key={c.id}>
                  <tr onClick={() => toggle(c.id)} className={`cursor-pointer border-t ${FAINT} hover:bg-surface`}>
                    <td className="pl-2 text-muted">{isOpen ? '▾' : '▸'}</td>
                    <td className="px-2 font-medium text-ink">{c.label}</td>
                    <td className="px-2 text-right tabular-nums text-ink">{c.snapshot ? formatMoney(c.snapshot.ar_balance) : '–'}</td>
                    <td className="px-2 text-right tabular-nums text-muted" title={c.snapshot ? `Saved ${new Date(c.snapshot.collected_at).toLocaleString()}` : undefined}>
                      {c.snapshot ? ago(c.snapshot.collected_at) : ''}
                    </td>
                    <td
                      className={`px-2 text-right tabular-nums ${gap != null && Math.abs(gap) >= GAP_MIN ? 'font-semibold text-yellow' : 'text-muted'}`}
                      title="Saved A/R figure minus the open invoices just read. A plus means the portal's balance is higher."
                    >
                      {gap == null ? '' : Math.abs(gap) < GAP_MIN ? '✓' : `${gap > 0 ? '+' : '−'}${formatMoney(Math.abs(gap))}`}
                    </td>
                    <td className={`px-2 text-right tabular-nums ${c.snapshot && c.snapshot.cash_reserves < 0 ? 'text-red' : 'text-ink'}`}>{c.snapshot ? formatMoney(c.snapshot.cash_reserves) : '–'}</td>
                    {BUCKETS.map((k) => (
                      <td key={k} className={`px-2 text-right tabular-nums ${b && b[k].amount > 0 && (k === '61-90' || k === '90+') ? 'text-red' : 'text-ink'}`}>
                        {b ? money(b[k].amount) : inv === 'error' ? '!' : '…'}
                      </td>
                    ))}
                    <td className={`px-2 text-right tabular-nums ${over ? 'font-semibold text-red' : 'text-ink'}`}>{over == null ? '' : money(over)}</td>
                  </tr>
                  {isOpen && (
                    <tr className={`border-t ${FAINT} bg-surface/30`}>
                      <td />
                      <td colSpan={10} className="px-2 py-1.5">
                        {inv === 'error' ? (
                          <span className="text-red">Could not read this client's invoices.</span>
                        ) : !b || !Array.isArray(inv) ? (
                          <span className="text-muted">Loading aging…</span>
                        ) : (
                          <div className="max-w-2xl overflow-hidden rounded-lg border border-border bg-panel">
                            {BUCKETS.map((k, n) => {
                              const total = Object.values(b).reduce((t, x) => t + x.amount, 0);
                              const pct = total > 0 ? (b[k].amount / total) * 100 : 0;
                              const tone = k === '61-90' || k === '90+' ? 'bg-red' : k === '46-60' ? 'bg-yellow' : 'bg-green';
                              const has = b[k].count > 0;
                              return (
                                <div key={k} className={n > 0 ? `border-t ${FAINT}` : ''}>
                                  <button
                                    type="button"
                                    disabled={!has}
                                    onClick={() => setOpenBucket((cur) => (cur === k ? null : k))}
                                    className={`grid w-full grid-cols-[1rem_1fr_3.5rem_3rem_6.5rem] items-center gap-x-2 px-3 py-1 text-left ${has ? 'hover:bg-surface' : 'opacity-50'}`}
                                  >
                                    <span className="text-muted">{has ? (openBucket === k ? '▾' : '▸') : ''}</span>
                                    <span className={`font-medium ${tone === 'bg-red' && has ? 'text-red' : 'text-ink'}`}>{k} days</span>
                                                                        <span className="text-right tabular-nums text-muted">{has ? `${b[k].count} inv.` : ""}</span>
                                    <span className="text-right tabular-nums text-muted2">{has ? `${Math.round(pct)}%` : ""}</span>
                                    <span className={`text-right tabular-nums ${has && tone === 'bg-red' ? 'font-semibold text-red' : 'text-ink'}`}>{money(b[k].amount)}</span>
                                  </button>
                                  {openBucket === k && (
                                    <div className={`border-t ${FAINT} bg-surface/40 px-3 py-1.5`}>
                                      <Invoices list={inv} bucket={k} today={today} accountId={c.id} />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
