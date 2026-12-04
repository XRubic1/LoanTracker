import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  generateReserveReport,
  loadReserves,
  snapshotAnalysis,
  type ReserveBreakdown,
  type ReserveCause,
  type ReserveClient,
  type ReserveReport,
} from '@/lib/clientAnalysisApi';
import { formatMoney, NOTE_CATEGORY_LABEL } from '@/lib/reserveAnalysis';
import { copyClientEmail } from '@/lib/reserveClientEmail';
import { printReserveBreakdown } from '@/lib/reserveBreakdownReport';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const daysOld = (isoDay: string, today: string) =>
  Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(isoDay + 'T00:00:00Z')) / (24 * 60 * 60 * 1000));

/** 2026-11-06 -> 11/06 */
const short = (iso: string | null | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : '—');

const tone = (n: number) => (n < 0 ? 'text-red' : 'text-ink');

type ReportState = { loading: boolean; error: string | null; report: ReserveReport | null };

function CauseCard({ cause }: { cause: ReserveCause }) {
  const [showNotes, setShowNotes] = useState(false);
  return (
    <div className="rounded-lg border border-border px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <div className="min-w-0 text-sm font-semibold text-ink">
          {cause.invNo ? `INV ${cause.invNo}` : 'No invoice'}
          {cause.loadNo ? <span className="font-normal text-muted"> · Load {cause.loadNo}</span> : null}
        </div>
        <div className="text-sm font-semibold tabular-nums text-red">{formatMoney(cause.total)}</div>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        {cause.broker && <span>{cause.broker}</span>}
        <span>
          {cause.entries.map((e) => `${short(e.date)} ${e.activity || 'entry'} ${formatMoney(e.amount)}`).join(' · ')}
        </span>
      </div>
      <div className="mt-2 rounded-lg bg-red/5 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-red/10 px-1.5 py-0.5 text-[10px] font-medium text-red">{NOTE_CATEGORY_LABEL[cause.category]}</span>
          <span className="text-[10px] font-medium uppercase tracking-widest text-label">Why</span>
          {cause.amountNoted != null && <span className="text-xs font-semibold tabular-nums text-red">{formatMoney(cause.amountNoted)} per the notes</span>}
        </div>
        <p className="mt-1 text-sm text-ink">{cause.reason || (cause.aiRead ? 'The notes do not say why.' : cause.summary)}</p>
        {cause.evidence && <p className="mt-1 text-xs italic text-muted">“{cause.evidence}”</p>}
      </div>
      {cause.reason && cause.summary && <p className="mt-1.5 text-xs text-muted2">Now: {cause.summary}</p>}
      {cause.next && <p className="mt-0.5 text-xs text-muted2">Next: {cause.next}</p>}
      {cause.notes.length > 0 && (
        <>
          <button type="button" onClick={() => setShowNotes((v) => !v)} className="mt-1 text-xs text-accent underline">
            {showNotes ? 'Hide notes' : `Notes (${cause.notes.length})`}
          </button>
          {showNotes && (
            <ul className="mt-1 space-y-1 border-l-2 border-border pl-2 text-xs text-ink">
              {cause.notes.map((n, i) => (
                <li key={i}>
                  <span className="text-muted">{short(n.date)}</span> {n.note}
                  {n.response ? <span className="text-muted2"> — {n.response}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** What the current balance is made of: the balance left after the last release, then each kind of movement since. */
function BreakdownSection({ client, report, b }: { client: string; report: ReserveReport; b: ReserveBreakdown }) {
  const batchNet = b.batches.reduce((sum, d) => sum + d.net, 0);
  return (
    <div className="space-y-2 rounded-lg border border-border px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium uppercase tracking-widest text-label">Balance breakdown</p>
        <button
          type="button"
          onClick={() => printReserveBreakdown(client, report.to, b)}
          className="rounded-lg btn-primary px-2.5 py-1 text-xs"
          title="Opens the print window: choose Save as PDF"
        >
          Export PDF
        </button>
      </div>

      <table className="w-full text-sm tabular-nums">
        <tbody>
          <tr>
            <td className="py-1 text-ink">
              {b.release ? `Left after the ${short(b.release.date)} release` : 'Carried in'}
            </td>
            <td className="py-1 text-right text-ink">{formatMoney(b.carried)}</td>
          </tr>
          {b.groups.map((g) => (
            <tr key={g.key} className="border-t border-border/60">
              <td className="py-1 text-ink">
                {g.label} <span className="text-xs text-muted">({g.count})</span>
              </td>
              <td className={`py-1 text-right ${g.total < 0 ? 'text-red' : 'text-ink'}`}>{formatMoney(g.total)}</td>
            </tr>
          ))}
          {b.batches.length > 0 && (
            <tr className="border-t border-border/60">
              <td className="py-1 text-ink">
                Funding batches, held less applied <span className="text-xs text-muted">({b.batches.length} days)</span>
              </td>
              <td className={`py-1 text-right ${batchNet < 0 ? 'text-red' : 'text-ink'}`}>{formatMoney(batchNet)}</td>
            </tr>
          )}
          <tr className="border-t-2 border-ink/40 font-semibold">
            <td className="py-1 text-ink">Reserve balance now</td>
            <td className={`py-1 text-right ${b.closing < 0 ? 'text-red' : 'text-ink'}`}>{formatMoney(b.closing)}</td>
          </tr>
        </tbody>
      </table>

      {b.groups.map((g) => (
        <details key={g.key} className="text-xs">
          <summary className="cursor-pointer text-accent">
            {g.label}: {g.items.length ? `the ${g.items.length} biggest` : 'all small entries'}
          </summary>
          <table className="mt-1 w-full tabular-nums">
            <tbody>
              {g.items.map((e, i) => (
                <tr key={i} className="border-t border-border/60">
                  <td className="py-1 pr-2 text-muted">{short(e.date)}</td>
                  <td className="py-1 pr-2 text-ink">
                    INV {e.invNo || '—'}
                    {e.loadNo ? <span className="text-muted"> · Load {e.loadNo}</span> : null}
                  </td>
                  <td className="hidden py-1 pr-2 text-muted sm:table-cell">{e.broker}</td>
                  <td className={`py-1 text-right ${e.amount < 0 ? 'text-red' : 'text-ink'}`}>{formatMoney(e.amount)}</td>
                </tr>
              ))}
              {g.restCount > 0 && (
                <tr className="border-t border-border/60 text-muted">
                  <td colSpan={3} className="py-1 pr-2">
                    + {g.restCount} smaller {g.restCount === 1 ? 'entry' : 'entries'}
                  </td>
                  <td className="py-1 text-right">{formatMoney(g.restTotal)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </details>
      ))}

      {b.batches.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-accent">Funding batches by day</summary>
          <table className="mt-1 w-full tabular-nums">
            <thead>
              <tr className="text-right text-muted">
                <th className="py-1 text-left font-medium">Day</th>
                <th className="py-1 font-medium">Held</th>
                <th className="py-1 font-medium">Applied</th>
                <th className="py-1 font-medium">Net</th>
              </tr>
            </thead>
            <tbody>
              {b.batches.map((d) => (
                <tr key={d.date} className="border-t border-border/60 text-right">
                  <td className="py-1 text-left text-muted">{short(d.date)}</td>
                  <td className="py-1 text-ink">{formatMoney(d.held)}</td>
                  <td className="py-1 text-ink">{formatMoney(d.applied)}</td>
                  <td className={`py-1 ${d.net < 0 ? 'text-red' : 'text-ink'}`}>{formatMoney(d.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {(b.carriedInvoices.length > 0 || b.carriedUnattributed !== 0) && (
        <details className="text-xs">
          <summary className="cursor-pointer text-accent">What the {formatMoney(b.carried)} carried is made of</summary>
          <table className="mt-1 w-full tabular-nums">
            <tbody>
              {b.carriedInvoices.map((h) => (
                <tr key={h.invoiceKey} className="border-t border-border/60">
                  <td className="py-1 pr-2 text-ink">
                    INV {h.invNo}
                    {h.loadNo ? <span className="text-muted"> · Load {h.loadNo}</span> : null}
                  </td>
                  <td className="hidden py-1 pr-2 text-muted sm:table-cell">{h.broker}</td>
                  <td className="py-1 text-right text-ink">{formatMoney(h.net)}</td>
                </tr>
              ))}
              {b.carriedUnattributed !== 0 && (
                <tr className="border-t border-border/60">
                  <td colSpan={2} className="py-1 pr-2 text-muted">
                    Older invoices (before the history read)
                  </td>
                  <td className="py-1 text-right text-ink">{formatMoney(b.carriedUnattributed)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

const VERB: Record<string, string> = { 'C/B': 'charged back', 'S/P': 'short paid', 'O/P': 'overpaid', 'N/F': 'did not pay' };
const SIMPLE_CAUSES = 3;

/** One cause in a single plain line: how much, who, which invoice, and what is going on. */
function SimpleCause({ cause }: { cause: ReserveCause }) {
  const verb = VERB[cause.entries[0]?.activity ?? ''] ?? 'changed';
  return (
    <li className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">
          {cause.broker || 'Unknown'} {verb} invoice {cause.invNo || '—'}
          {cause.loadNo ? <span className="font-normal text-muted"> (load {cause.loadNo})</span> : null}
        </p>
        <p className="text-xs text-muted2">{cause.summary}</p>
      </div>
      <p className="shrink-0 text-base font-semibold tabular-nums text-red">{formatMoney(cause.total)}</p>
    </li>
  );
}

function ReportView({ client, report }: { client: string; report: ReserveReport }) {
  const [details, setDetails] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const ep = report.episode;
  const negative = report.closing < 0;
  const top = report.causes.slice(0, SIMPLE_CAUSES);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className={`text-2xl font-bold tabular-nums ${tone(report.closing)}`}>{formatMoney(report.closing)}</p>
          <p className="text-sm text-ink">
            {negative ? 'The reserve is negative.' : 'The reserve is fine.'}
            {negative && ep && !ep.alreadyNegative ? ` It went below zero on ${short(ep.startedOn)}.` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {negative && (
            <button
              type="button"
              onClick={() =>
                copyClientEmail(report.closing, report.causes).then(
                  () => setCopied('Copied: paste it into your email'),
                  () => setCopied('Could not copy')
                )
              }
              className="rounded-lg btn-primary px-3 py-1.5 text-sm"
              title="Copies the letter and table for the client"
            >
              Copy client email
            </button>
          )}
          <button
            type="button"
            onClick={() => printReserveBreakdown(client, report.to, report.breakdown)}
            className="rounded-lg border border-border px-3 py-1.5 text-sm text-ink hover:bg-surface"
            title="Opens the print window: choose Save as PDF"
          >
            Export PDF
          </button>
        </div>
      </div>
      {copied && <p className="text-xs text-muted">{copied}</p>}

      {report.ledgerMatchesPortal === false && report.portalReserve != null && (
        <p className="rounded border border-red/30 bg-red/5 px-2 py-1 text-xs text-red">
          Does not match the portal ({formatMoney(report.portalReserve)}). Check the portal before acting.
        </p>
      )}

      {negative && top.length > 0 && (
        <div>
          <p className="text-xs font-medium text-label">Biggest reasons</p>
          <ul className="divide-y divide-border">
            {top.map((c) => (
              <SimpleCause key={`${c.invoiceKey}-${c.invNo}-${c.entries[0]?.description}`} cause={c} />
            ))}
          </ul>
        </div>
      )}

      <button type="button" onClick={() => setDetails((v) => !v)} className="text-xs text-accent underline">
        {details ? 'Hide details' : 'Show all details'}
      </button>
      {details && (
        <div className="space-y-2">
          <p className="text-xs text-muted tabular-nums">
            {short(report.from)} – {short(report.to)} · opened {formatMoney(report.opening)} · {report.movements} movements
          </p>
          <BreakdownSection client={client} report={report} b={report.breakdown} />
          {report.causes.map((c) => (
            <CauseCard key={`d-${c.invoiceKey}-${c.invNo}-${c.entries[0]?.description}`} cause={c} />
          ))}
          {report.moreInvoices > 0 && <p className="text-xs text-muted">+ {report.moreInvoices} smaller items not shown.</p>}
        </div>
      )}
    </div>
  );
}

/** Each client's reserve from the portal; one click reads the last 90 days and says what took a negative one down. */
export function ClientReservesPage() {
  const cancelRef = useRef(false);
  const [clients, setClients] = useState<ReserveClient[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [onlyNegative, setOnlyNegative] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [reports, setReports] = useState<Record<number, ReportState>>({});

  const load = useCallback(async () => {
    try {
      setClients(await loadReserves());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const today = todayEt();
  // Negative first (most negative at the top), then by name; clients with no figures last.
  const sorted = useMemo(
    () =>
      [...(clients ?? [])].sort((a, b) => {
        const x = a.snapshot ? a.snapshot.cash_reserves : Infinity;
        const y = b.snapshot ? b.snapshot.cash_reserves : Infinity;
        const neg = (n: number) => (n < 0 ? 0 : 1);
        return neg(x) - neg(y) || (x < 0 && y < 0 ? x - y : 0) || a.label.localeCompare(b.label);
      }),
    [clients]
  );
  const negativeCount = sorted.filter((c) => c.snapshot && c.snapshot.cash_reserves < 0).length;
  const shown = onlyNegative ? sorted.filter((c) => c.snapshot && c.snapshot.cash_reserves < 0) : sorted;

  const refresh = async () => {
    if (!clients) return;
    cancelRef.current = false;
    setProblems([]);
    const failed: string[] = [];
    for (let i = 0; i < clients.length; i += 1) {
      if (cancelRef.current) break;
      setProgress({ done: i, total: clients.length });
      try {
        await snapshotAnalysis(clients[i].id);
      } catch (err) {
        failed.push(`${clients[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    setProgress(null);
    setProblems(failed);
    await load();
  };

  const generate = async (id: number) => {
    setOpen(id);
    setReports((r) => ({ ...r, [id]: { loading: true, error: null, report: null } }));
    try {
      const report = await generateReserveReport(id);
      setReports((r) => ({ ...r, [id]: { loading: false, error: null, report } }));
    } catch (err) {
      setReports((r) => ({
        ...r,
        [id]: { loading: false, error: err instanceof Error ? err.message : 'The report failed', report: null },
      }));
    }
  };

  return (
    <div className="space-y-3">
      <div className="page-header">
        <h1 className="page-title">Client Reserves</h1>
      </div>

      {error && (
        <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={!clients || clients.length === 0 || progress != null}
          onClick={() => void refresh()}
          className="rounded-lg btn-primary px-3 py-1.5 text-sm disabled:opacity-60"
        >
          {progress ? `Reading ${progress.done + 1} of ${progress.total}…` : 'Read reserves from portal'}
        </button>
        {progress && (
          <button type="button" onClick={() => (cancelRef.current = true)} className="text-xs text-muted2 underline hover:text-ink">
            Stop
          </button>
        )}
        {negativeCount > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-ink">
            <input type="checkbox" checked={onlyNegative} onChange={(e) => setOnlyNegative(e.target.checked)} />
            Only negative ({negativeCount})
          </label>
        )}
      </div>

      {problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-red">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      {clients && clients.length === 0 && (
        <p className="py-6 text-center text-sm text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
      )}

      <div className="divide-y divide-border rounded-lg border border-border">
        {shown.map((c) => {
          const s = c.snapshot;
          const state = reports[c.id];
          const isOpen = open === c.id;
          const old = s ? daysOld(s.day, today) : 0;
          return (
            <div key={c.id} className={s && s.cash_reserves < 0 ? 'bg-red/5' : undefined}>
              <div className="flex items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-ink">{c.label}</div>
                  <div className="text-[11px] text-muted tabular-nums">
                    {s ? (
                      <>
                        {short(s.day)}
                        {old > 3 ? <span className="text-red"> · {old}d old</span> : null}
                        {s.escrow_reserves ? ` · escrow ${formatMoney(s.escrow_reserves)}` : ''}
                      </>
                    ) : (
                      'No data yet'
                    )}
                  </div>
                </div>
                <div className={`text-sm font-semibold tabular-nums ${s ? tone(s.cash_reserves) : 'text-muted'}`}>
                  {s ? formatMoney(s.cash_reserves) : '—'}
                </div>
                <button
                  type="button"
                  disabled={state?.loading}
                  onClick={() => (isOpen && state?.report ? setOpen(null) : void generate(c.id))}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs text-ink hover:bg-surface disabled:opacity-60"
                >
                  {state?.loading ? 'Reading…' : isOpen && state?.report ? 'Hide' : 'Report'}
                </button>
              </div>
              {isOpen && state && (
                <div className="border-t border-border px-3 py-2">
                  {state.loading && <p className="text-xs text-muted">Reading the last 90 days and the invoice notes from the portal…</p>}
                  {state.error && <p className="text-xs text-red">{state.error}</p>}
                  {state.report && <ReportView client={c.label} report={state.report} />}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
