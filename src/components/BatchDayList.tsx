/** Review batches' list of the day: totals that filter it, one compact row per batch, and the held invoices laid open. */
import { useEffect, useMemo, useState } from 'react';
import { withLoadNumbers } from '@/lib/batchEmail';
import type { DayBatch } from '@/lib/batchMonitor';
import { claimIsActive, issueRows, reviewProgress, reviewersOf, type InvoiceReview, type IssueRow } from '@/lib/invoiceReviews';
import type { BatchClaim } from '@/lib/invoiceReviewsDb';
import type { PortalAccount } from '@/lib/portalUpload';

export type DayRow = { account: PortalAccount; batch: DayBatch };
export const rowKey = (r: DayRow) => `${r.account.id}:${r.batch.trans_key}`;

type View = 'all' | 'Not started' | 'In progress' | 'Reviewed' | 'held';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
/** How many names a row shows before the rest become "+2", so a row never grows. */
const NAMES_SHOWN = 2;
const reviewButton = 'rounded-lg border border-border bg-panel px-3 py-1 text-xs font-semibold text-ink hover:border-accent hover:text-accent disabled:opacity-40';

export function BatchDayList({ rows, reviews, claims, emailed, onReview, onSend }: {
  rows: DayRow[];
  reviews: Map<number, Map<number, InvoiceReview>>;
  claims: Map<string, BatchClaim>;
  /** The row whose issues were just copied. */
  emailed: string | null;
  onReview: (r: DayRow) => void;
  onSend: (r: DayRow, issues: IssueRow[]) => void;
}) {
  const [view, setView] = useState<View>('all');
  const [find, setFind] = useState('');
  const items = useMemo(
    () =>
      rows.map((r) => {
        const known = reviews.get(r.account.id);
        const key = rowKey(r);
        const claim = claims.get(key);
        return {
          r,
          key,
          progress: known && r.batch.invoices.length > 0 ? reviewProgress(r.batch.invoices, known) : null,
          held: known ? issueRows(r.batch.invoices, known) : [],
          people: reviewersOf(r.batch.invoices, known, claim, !!claim && claimIsActive(claim.at)),
        };
      }),
    [rows, reviews, claims]
  );

  // Load numbers the batches do not carry are looked up once the held invoices are on screen.
  const [loads, setLoads] = useState<Map<string, string>>(new Map());
  const heldSignature = JSON.stringify(items.map((i) => i.held.map((h) => h.invoiceNo)));
  useEffect(() => {
    if (view !== 'held') return;
    let alive = true;
    for (const item of items) {
      if (!item.held.some((h) => !h.load)) continue;
      void withLoadNumbers(item.r.account.id, item.held).then((found) => {
        if (alive) setLoads((m) => found.reduce((next, h) => next.set(`${item.key}:${h.invoiceNo}`, h.load), new Map(m)));
      });
    }
    return () => {
      alive = false;
    };
    // Followed by which invoices are held, not by the list made on each draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, heldSignature]);

  const heldCount = items.reduce((n, i) => n + i.held.length, 0);
  const tiles: [View, string, number, string][] = [
    ['all', 'All batches', items.length, 'text-ink'],
    ['Not started', 'Not started', items.filter((i) => i.progress?.state === 'Not started').length, 'text-ink'],
    ['In progress', 'In progress', items.filter((i) => i.progress?.state === 'In progress').length, 'text-accent'],
    ['Reviewed', 'Reviewed', items.filter((i) => i.progress?.state === 'Reviewed').length, 'text-green'],
    ['held', 'Invoices on hold', heldCount, heldCount ? 'text-red' : 'text-ink'],
  ];
  const needle = find.trim().toLowerCase();
  const listed = items.filter(
    (i) =>
      (view === 'all' || (view === 'held' ? i.held.length > 0 : i.progress?.state === view)) &&
      (!needle || i.r.account.label.toLowerCase().includes(needle) || String(i.r.batch.batch_no).includes(needle))
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label="Filter the day">
        {tiles.map(([id, name, count, tone]) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)} className={`panel-surface px-4 py-2.5 text-left transition-shadow ${view === id ? 'ring-2 ring-accent' : 'hover:ring-1 hover:ring-accent/40'}`}>
            <span className={`block text-2xl font-semibold tabular-nums leading-tight ${tone}`}>{count}</span>
            <span className="block text-[11px] text-muted">{name}</span>
          </button>
        ))}
      </div>
      <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a client or batch #" aria-label="Find a client or batch" className="w-64 rounded-lg border border-border bg-panel px-3 py-1.5 text-sm text-ink outline-none focus:border-accent" />

      {listed.length === 0 ? (
        <p className="panel-surface px-4 py-8 text-center text-sm text-muted">{view === 'held' ? 'Nothing is on hold.' : 'No batches here.'}</p>
      ) : view === 'held' ? (
        listed.map(({ r, key, held, people }) => {
          const issues = held.map((h) => ({ ...h, load: h.load || loads.get(`${key}:${h.invoiceNo}`) || '' }));
          return (
            <section key={key} className="panel-surface overflow-hidden border-l-4 !border-l-red">
              <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2.5">
                <h3 className="text-sm font-semibold text-ink">{r.account.label}</h3>
                <span className="text-xs tabular-nums text-muted">Batch #{r.batch.batch_no}</span>
                <span className="rounded-full bg-red/10 px-2 py-px text-[11px] font-semibold text-red">{held.length} on hold</span>
                <People people={people} />
                <span className="ml-auto flex gap-2">
                  <button type="button" className={reviewButton} onClick={() => onReview(r)}>Review</button>
                  <button type="button" className="rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-white hover:opacity-90" onClick={() => onSend(r, issues)} title="Copy the issues as a table and open an email to the client to paste it into">
                    {emailed === key ? 'Copied: paste it in the email' : 'Send issues to client'}
                  </button>
                </span>
              </header>
              <table data-no-sort="true" className="w-full text-[13px]">
                <thead>
                  <tr className="text-left text-[10px] uppercase tracking-widest text-label">
                    <th className="px-4 py-1.5 font-medium">Invoice #</th>
                    <th className="px-4 py-1.5 font-medium">Load #</th>
                    <th className="px-4 py-1.5 font-medium">Broker</th>
                    <th className="px-4 py-1.5 text-right font-medium">Amount</th>
                    <th className="w-1/2 px-4 py-1.5 font-medium">Reason for the hold</th>
                  </tr>
                </thead>
                <tbody>
                  {issues.map((h) => (
                    <tr key={h.invoiceNo} className="border-t border-border align-top text-ink">
                      <td className="whitespace-nowrap px-4 py-2 font-semibold tabular-nums">{h.invoiceNo}</td>
                      <td className="whitespace-nowrap px-4 py-2 tabular-nums">{h.load || '-'}</td>
                      <td className="px-4 py-2 text-muted">{h.broker}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{money(h.amount)}</td>
                      <td className="whitespace-pre-wrap px-4 py-2">{h.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          );
        })
      ) : (
        <div className="panel-surface overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-border text-left text-[10px] uppercase tracking-widest text-label">
                <th className="px-4 py-2 font-medium">Client</th>
                <th className="px-4 py-2 font-medium">Batch</th>
                <th className="px-4 py-2 text-right font-medium">Amount</th>
                <th className="w-64 px-4 py-2 font-medium">Review</th>
                <th className="px-4 py-2 font-medium">Worked on by</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {listed.map(({ r, key, progress, people }) => {
                const b = r.batch;
                const share = (n: number) => `${(n / Math.max(1, b.invoices.length)) * 100}%`;
                return (
                  <tr key={key} className="border-b border-border last:border-b-0 hover:bg-accent/5">
                    <td className="max-w-[280px] truncate px-4 py-2 font-medium text-ink" title={r.account.label}>{r.account.label}</td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <span className="font-semibold tabular-nums text-ink">#{b.batch_no}</span>
                      <span className="ml-2 text-[11px] text-muted">{b.status}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-ink">{money(b.check_amount)}</td>
                    <td className="px-4 py-2">
                      {progress ? (
                        <>
                          <div className="flex items-center justify-between gap-2 whitespace-nowrap text-[11px]">
                            <span className={progress.state === 'Reviewed' ? 'font-semibold text-green' : progress.state === 'In progress' ? 'font-semibold text-accent' : 'text-muted'}>{progress.state}</span>
                            <span className="tabular-nums text-muted">
                              {progress.approved} of {b.invoices.length} approved
                              {progress.held > 0 && (
                                <button type="button" className="ml-2 rounded-full bg-red/10 px-2 font-semibold text-red hover:bg-red/20" onClick={() => { setView('held'); setFind(String(b.batch_no)); }} title="Show the held invoices">
                                  {progress.held} on hold
                                </button>
                              )}
                            </span>
                          </div>
                          <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-border" aria-hidden>
                            <span className="bg-green" style={{ width: share(progress.approved) }} />
                            <span className="bg-red" style={{ width: share(progress.held) }} />
                          </div>
                        </>
                      ) : (
                        <span className="text-[11px] text-muted">{b.invoices.length ? 'Status not read' : `${b.invoice_count} invoices, not listed yet`}</span>
                      )}
                    </td>
                    <td className="px-4 py-2"><People people={people} /></td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" className={reviewButton} disabled={b.invoices.length === 0} onClick={() => onReview(r)}>Review</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Everyone who has worked on a batch, as short names on one line. */
function People({ people }: { people: ReturnType<typeof reviewersOf> }) {
  if (people.length === 0) return <span className="text-[11px] text-muted">-</span>;
  const rest = people.slice(NAMES_SHOWN);
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      {people.slice(0, NAMES_SHOWN).map((p) => (
        <span key={p.email} title={p.active ? `${p.email} is on it now` : p.email} className={`flex items-center gap-1 rounded-full border px-2 py-px text-[11px] ${p.active ? 'border-green text-ink' : 'border-border text-muted'}`}>
          {p.active && <span className="h-1.5 w-1.5 rounded-full bg-green" />}
          {p.name}
        </span>
      ))}
      {rest.length > 0 && <span className="rounded-full bg-surface px-1.5 py-px text-[11px] text-muted" title={rest.map((p) => p.email).join('\n')}>+{rest.length}</span>}
    </span>
  );
}
