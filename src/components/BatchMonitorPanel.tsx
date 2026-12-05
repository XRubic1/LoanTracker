/**
 * Daily check: every carrier's PROCESSED batches of the day, their rate confirmations' email domains compared
 * with the broker domains in the system (the same check as "Check a batch"), and an error for a batch that does
 * not match. It runs by itself every 30 minutes inside a window in Macedonia time while this page is open, and
 * can be run by hand for any past date to test it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { Section } from '@/components/Section';
import type { RuleBook } from '@/lib/batchReading';
import {
  businessDay,
  DEFAULT_WINDOW,
  inWindow,
  judgeInvoice,
  MONITOR_ZONE,
  nextRun,
  runDay,
  slotStart,
  type BatchResult,
  type CheckWindow,
  type DayBatch,
  type InvoiceOutcome,
  type MonitorAccount,
  withReread,
} from '@/lib/batchMonitor';
import { BATCH_MONITOR_SQL_FILE, claimSlot, loadResults, saveResult } from '@/lib/batchMonitorDb';
import { checkBroker, type BrokerFact } from '@/lib/brokerKnowledge';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { fetchDayBatches, type PortalAccount } from '@/lib/portalUpload';
import { rateConPages } from '@/lib/rateCon';
import { brokerKey } from '@/lib/rateConRules';
import { readScansSetting, setReadScansSetting, stopOcr } from '@/lib/ocr';
import { readInvoiceFiles } from '@/lib/readInvoiceDocs';
import { loadSystemDomains, portalLookup, pullSystemDomains, saveSystemDomains, type SystemDomains } from '@/lib/systemDomains';

const inputClass = 'border border-border bg-surface px-2 py-1.5 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const WINDOW_KEY = 'batchMonitorWindow';
/** Invoices of one batch read at once: each costs a portal login. */
const AT_ONCE = 2;
/** How often the page looks at the clock. */
const TICK_MS = 15_000;
/** How often results other computers saved are looked up. */
const REFRESH_MS = 120_000;

const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const clock = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: MONITOR_ZONE, hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }).format(at);

function savedWindow(): CheckWindow {
  try {
    const raw = JSON.parse(localStorage.getItem(WINDOW_KEY) ?? 'null') as Partial<CheckWindow> | null;
    if (raw && /^\d\d:\d\d$/.test(raw.start ?? '') && /^\d\d:\d\d$/.test(raw.end ?? '')) return raw as CheckWindow;
  } catch {
    // An unreadable setting is replaced by the default.
  }
  return DEFAULT_WINDOW;
}

interface Waiting {
  accountLabel: string;
  batchNo: number;
  status: string;
  amount: number;
}

interface Failure {
  carrier: string;
  batchNo?: number;
  message: string;
}

const tone = (level: BatchResult['status']) => (level === 'error' ? 'text-red' : level === 'warning' ? 'text-yellow' : 'text-green');

export function BatchMonitorPanel({
  accounts,
  rules,
  facts,
  invoiceLengths,
  visible,
}: {
  /** The Daily check tab is the one showing. */
  visible: boolean;
  accounts: PortalAccount[];
  rules: RuleBook;
  facts: BrokerFact[];
  /** Pages in each carrier's own invoice, by carrier key. */
  invoiceLengths: Record<string, number>;
}) {
  const [window_, setWindow] = useState<CheckWindow>(savedWindow);
  const [now, setNow] = useState(() => new Date());
  const [viewDay, setViewDay] = useState(() => businessDay(new Date(), savedWindow()));
  const [testDay, setTestDay] = useState(viewDay);
  const [auto, setAuto] = useState(true);
  const [results, setResults] = useState<BatchResult[]>([]);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [running, setRunning] = useState<{ mode: 'auto' | 'manual'; day: string; carrier: string; index: number; total: number } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  /** Carriers picked for a test run by hand; none picked means all of them. */
  /** Read scanned rate cons by text recognition: slower, so it is a choice, remembered in this browser like on Check a batch. */
  const [ocr, setOcr] = useState(readScansSetting);
  const [picked, setPicked] = useState<number[]>([]);
  const [pickFilter, setPickFilter] = useState('');
  const stop = useRef(false);
  const busy = useRef(false);
  const lastSlot = useRef('');
  /** The latest of what a run reads, so a rule taught during a long run is used. */
  const latest = useRef({ rules, facts, invoiceLengths, auto, window: window_, viewDay, ocr, results });
  latest.current = { rules, facts, invoiceLengths, auto, window: window_, viewDay, ocr, results };

  const refresh = useCallback(async (day: string) => {
    try {
      const loaded = await loadResults(day);
      if (latest.current.viewDay === day) setResults(loaded);
      setError(null);
      return loaded;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the results');
      return [];
    }
  }, []);

  /** Check one processed batch: every invoice's rate con domains against the system's. */
  const checkBatch = useCallback(
    async (
      account: MonitorAccount,
      batch: Pick<DayBatch, 'invoices'>,
      known: Record<string, SystemDomains>,
      /** Read scans whatever the checkbox says. */
      forceOcr?: boolean
    ): Promise<InvoiceOutcome[]> => {
      await pullSystemDomains(batch.invoices, known, {
        lookup: portalLookup(account.id),
        save: saveSystemDomains,
        found: (row) => {
          known[row.brokerKey] = row;
        },
        stopped: () => stop.current,
      });
      const outcomes: InvoiceOutcome[] = new Array(batch.invoices.length);
      let next = 0;
      const worker = async () => {
        while (next < batch.invoices.length && !stop.current) {
          const index = next++;
          const row = batch.invoices[index];
          const reading = forceOcr ?? latest.current.ocr;
          const { result, viaSupabase } = await readInvoiceFiles(
            account.id,
            { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no },
            { keepScans: true, ocr: reading }
          );
          if (viaSupabase) {
            // Every invoice would cost Supabase egress: end the run rather than carry on.
            stop.current = true;
            throw new Error('Stopped: the documents are coming through Supabase instead of the file relay.');
          }
          const base = { invoiceNo: row.invoice_no, brokerName: row.customer };
          if (result.kind === 'failed') outcomes[index] = judgeInvoice({ ...base, documents: 'failed', check: null, reason: result.reason });
          else if (result.kind === 'skipped') {
            outcomes[index] = judgeInvoice({ ...base, documents: 'scan', check: null, reason: reading ? 'text recognition could not read it' : 'Read scans is off' });
          }
          else {
            const pages = markInvoicePages(result.pages, latest.current.invoiceLengths[carrierKey(account.label)] ?? 1);
            if (rateConPages(pages).length === 0) {
              // Pages with no text are pictures: a scanned rate con, not a missing one.
              const pictures = pages.some((p) => p.lines.every((line) => line.trim() === ''));
              outcomes[index] = pictures
                ? judgeInvoice({ ...base, documents: 'scan', check: null, reason: reading ? 'text recognition could not read it' : 'Read scans is off' })
                : judgeInvoice({ ...base, documents: 'no_rate_con', check: null });
            } else {
              const check = checkBroker({
                pages,
                brokerName: row.customer,
                carrierName: account.label,
                portalLoad: '',
                rateConLoad: null,
                facts: latest.current.facts,
                rules: latest.current.rules,
                system: known[brokerKey(row.customer)]?.domains,
              });
              outcomes[index] = judgeInvoice({ ...base, documents: 'read', check });
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, batch.invoices.length) }, worker));
      // A batch is only saved when every invoice was read: one stopped part way would otherwise count as checked.
      if (outcomes.filter(Boolean).length < batch.invoices.length) throw new Error('Stopped before every invoice was read');
      return outcomes;
    },
    []
  );

  const execute = useCallback(
    async (day: string, mode: 'auto' | 'manual', recheck: boolean, only: number[] = []) => {
      if (busy.current) return;
      busy.current = true;
      stop.current = false;
      // A run by hand can be limited to a few carriers; an automatic run always covers all of them.
      const carriers = accounts.filter((a) => only.length === 0 || only.includes(a.id));
      setError(null);
      setFailures([]);
      setWaiting([]);
      setRunning({ mode, day, carrier: '', index: 0, total: carriers.length });
      try {
        const done = await refresh(day);
        const checked = new Set(done.map((r) => `${r.accountId}:${r.batchNo}`));
        let known: Record<string, SystemDomains> = {};
        try {
          known = await loadSystemDomains();
        } catch {
          // Without the saved portal domains only the confirmed ones are used.
        }
        const summary = await runDay(
          carriers.map((a) => ({ id: a.id, label: a.label })),
          day,
          {
            batches: (account, date, skip) => fetchDayBatches(account.id, date, skip),
            checkBatch: (account, batch) => checkBatch(account, batch, known),
            save: saveResult,
          },
          {
            checked,
            recheck,
            stopped: () => stop.current,
            onAccount: (account, index, total) => setRunning({ mode, day, carrier: account.label, index, total }),
            onWaiting: (account, batch) =>
              setWaiting((list) => [...list, { accountLabel: account.label, batchNo: batch.batch_no, status: batch.status, amount: batch.check_amount }]),
            onChecked: (result) =>
              setResults((list) =>
                latest.current.viewDay === day
                  ? [...list.filter((r) => !(r.accountId === result.accountId && r.batchNo === result.batchNo)), result]
                  : list
              ),
            onFailure: (account, message, batchNo) => setFailures((list) => [...list, { carrier: account.label, batchNo, message }]),
          }
        );
        setLast(
          `${clock(new Date())} · ${day}: ${summary.checked} batch${summary.checked === 1 ? '' : 'es'} checked, ${summary.waiting} not processed yet, ${summary.alreadyChecked} already checked${summary.failed ? `, ${summary.failed} failed` : ''}`
        );
        await refresh(day);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'The check failed');
      } finally {
        if (latest.current.ocr) void stopOcr();
        busy.current = false;
        setRunning(null);
      }
    },
    [accounts, checkBatch, refresh]
  );

  /**
   * Read again only the invoices of these batches that were flagged "to look at" (a scan, no rate con found, a broker
   * not set up yet), with scans read. Everything else in the batch keeps its result.
   */
  const reread = useCallback(
    async (targets: BatchResult[]) => {
      if (busy.current || targets.length === 0) return;
      busy.current = true;
      stop.current = false;
      const day = latest.current.viewDay;
      setError(null);
      setFailures([]);
      setRunning({ mode: 'manual', day, carrier: '', index: 0, total: targets.length });
      try {
        let known: Record<string, SystemDomains> = {};
        try {
          known = await loadSystemDomains();
        } catch {
          // Without the saved portal domains only the confirmed ones are used.
        }
        for (const [index, target] of targets.entries()) {
          if (stop.current) break;
          setRunning({ mode: 'manual', day, carrier: target.accountLabel, index, total: targets.length });
          const flagged = new Set(target.problems.filter((p) => p.level === 'warning').map((p) => p.invoiceNo));
          if (flagged.size === 0) continue;
          try {
            // Only this batch's invoices are listed: the carrier's other batches are named so they are skipped.
            const others = latest.current.results.filter((r) => r.accountId === target.accountId && r.batchNo !== target.batchNo).map((r) => r.batchNo);
            const batch = (await fetchDayBatches(target.accountId, day, others)).find((b) => b.batch_no === target.batchNo);
            if (!batch) throw new Error('The batch is no longer in the portal list');
            const rows = batch.invoices.filter((i) => flagged.has(i.invoice_no));
            const fresh = await checkBatch({ id: target.accountId, label: target.accountLabel }, { invoices: rows }, known, true);
            const updated = withReread(target, flagged, fresh);
            await saveResult(updated);
            setResults((list) => list.map((r) => (r.accountId === updated.accountId && r.batchNo === updated.batchNo ? updated : r)));
          } catch (err) {
            setFailures((list) => [...list, { carrier: target.accountLabel, batchNo: target.batchNo, message: err instanceof Error ? err.message : 'Something went wrong' }]);
          }
        }
        await refresh(day);
      } finally {
        void stopOcr();
        busy.current = false;
        setRunning(null);
      }
    },
    [checkBatch, refresh]
  );

  // The clock: every few seconds, and inside the window a run is started once per 30-minute slot.
  useEffect(() => {
    const tick = async () => {
      const at = new Date();
      setNow(at);
      const { auto: on, window: win } = latest.current;
      if (!on || busy.current || accounts.length === 0 || !inWindow(at, win)) return;
      const slot = slotStart(at);
      if (slot === lastSlot.current) return;
      lastSlot.current = slot;
      const day = businessDay(at, win);
      try {
        // Only one computer runs each slot, however many have this page open.
        if (!(await claimSlot(slot, day))) {
          void refresh(latest.current.viewDay);
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not start the check');
        return;
      }
      setViewDay(day);
      latest.current.viewDay = day;
      await execute(day, 'auto', false);
    };
    void tick();
    const timer = window.setInterval(() => void tick(), TICK_MS);
    return () => window.clearInterval(timer);
  }, [accounts.length, execute, refresh]);

  // Leaving the page ends a run that is still going. Only that: a change of the carrier list must not.
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );

  // What other computers checked, looked up only while this tab is being looked at: nobody needs it otherwise.
  useEffect(() => {
    if (!visible) return;
    void refresh(viewDay);
    const timer = window.setInterval(() => void refresh(viewDay), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [visible, viewDay, refresh]);

  const changeWindow = (next: CheckWindow) => {
    setWindow(next);
    try {
      localStorage.setItem(WINDOW_KEY, JSON.stringify(next));
    } catch {
      // The setting just is not remembered.
    }
  };

  const counts = useMemo(
    () => ({
      error: results.filter((r) => r.status === 'error').length,
      warning: results.filter((r) => r.status === 'warning').length,
      ok: results.filter((r) => r.status === 'ok').length,
    }),
    [results]
  );
  const byCarrier = useMemo(() => {
    const order = { error: 0, warning: 1, ok: 2 };
    const groups = new Map<string, BatchResult[]>();
    for (const r of [...results].sort((a, b) => order[a.status] - order[b.status] || a.batchNo - b.batchNo)) {
      groups.set(r.accountLabel, [...(groups.get(r.accountLabel) ?? []), r]);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b));
  }, [results]);
  /** Batches with an invoice marked to look at. */
  const toLookAt = useMemo(() => results.filter((r) => r.problems.some((p) => p.level === 'warning')), [results]);
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const upcoming = nextRun(now, window_);
  const inside = inWindow(now, window_);

  return (
    <div className="space-y-4">
      <Section title="Daily check of purchased batches">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Finds each carrier&rsquo;s batches purchased that day with the status PROCESSED, reads their rate cons and compares the email domain
            with the broker&rsquo;s domain in the system, as Check a batch does. A batch whose broker does not match shows an error. Nothing else on
            the rate con is checked.
          </p>
          <div className="flex flex-wrap items-end gap-4">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Check automatically every 30 minutes
            </label>
            <label
              className="flex items-center gap-2 text-sm text-ink"
              title="Reads scanned rate cons by text recognition, but only on invoices whose rate con could not be read from the PDF text. Slower: a few seconds per scanned page."
            >
              <input
                type="checkbox"
                checked={ocr}
                onChange={(e) => {
                  setOcr(e.target.checked);
                  setReadScansSetting(e.target.checked);
                }}
              />
              Read scans (slower)
            </label>
            <div>
              <label className={labelClass} htmlFor="monitor-start">From (Macedonia time)</label>
              <input id="monitor-start" type="time" value={window_.start} onChange={(e) => e.target.value && changeWindow({ ...window_, start: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="monitor-end">Until (the next day if earlier)</label>
              <input id="monitor-end" type="time" value={window_.end} onChange={(e) => e.target.value && changeWindow({ ...window_, end: e.target.value })} className={inputClass} />
            </div>
          </div>
          <p className="text-xs text-muted">
            Now {clock(now)} in Macedonia.{' '}
            {running
              ? running.mode === 'auto'
                ? 'Checking now.'
                : 'Running by hand.'
              : !auto
                ? 'Automatic checking is off.'
                : inside
                  ? `Inside the check hours. Next run ${upcoming ? clock(upcoming) : '–'}.`
                  : `Outside the check hours. Next run ${upcoming ? clock(upcoming) : '–'}.`}
          </p>
          <p className="text-xs text-yellow">
            It runs only while this page is open in a browser. Leave it open on a computer at work; if several people have it open, only one
            of them runs each 30 minutes and everyone sees the results.
          </p>

          <div className="flex flex-wrap items-end gap-3 border-t border-border pt-3">
            <div>
              <label className={labelClass} htmlFor="monitor-day">Test: run for a date</label>
              <input id="monitor-day" type="date" value={testDay} max={businessDay(now, window_)} onChange={(e) => setTestDay(e.target.value)} className={inputClass} />
            </div>
            <button
              type="button"
              disabled={Boolean(running) || !testDay || accounts.length === 0}
              onClick={() => {
                setViewDay(testDay);
                latest.current.viewDay = testDay;
                setResults([]);
                void execute(testDay, 'manual', true, picked);
              }}
              className="btn-primary px-4 py-2 text-sm"
            >
              {picked.length ? `Run for this date · ${picked.length} carrier${picked.length === 1 ? '' : 's'}` : 'Run for this date · all carriers'}
            </button>
            {running && (
              <button type="button" onClick={() => (stop.current = true)} className="border border-border px-3 py-2 text-xs text-muted2 hover:border-red hover:text-red">
                Stop
              </button>
            )}
            {viewDay !== businessDay(now, window_) && (
              <button type="button" className="text-xs text-accent underline" onClick={() => setViewDay(businessDay(now, window_))}>
                Show today&rsquo;s batches
              </button>
            )}
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-3">
              <label className={labelClass} htmlFor="monitor-pick" style={{ marginBottom: 0 }}>
                Carriers for the test
              </label>
              <input
                id="monitor-pick"
                value={pickFilter}
                onChange={(e) => setPickFilter(e.target.value)}
                placeholder="Search a carrier"
                className={`${inputClass} w-[220px]`}
              />
              <span className="text-xs text-muted">{picked.length ? `${picked.length} picked` : 'none picked: all carriers'}</span>
              {picked.length > 0 && (
                <button type="button" className="text-xs text-accent underline" onClick={() => setPicked([])}>
                  Clear
                </button>
              )}
            </div>
            <ul className="max-h-[150px] overflow-y-auto border border-border text-xs">
              {accounts
                .filter((a) => picked.includes(a.id) || a.label.toLowerCase().includes(pickFilter.trim().toLowerCase()))
                .map((a) => (
                  <li key={a.id}>
                    <label className="flex cursor-pointer items-center gap-2 px-2 py-1 hover:bg-surface">
                      <input
                        type="checkbox"
                        checked={picked.includes(a.id)}
                        onChange={(e) => setPicked((list) => (e.target.checked ? [...list, a.id] : list.filter((id) => id !== a.id)))}
                      />
                      <span className="text-ink">{a.label}</span>
                    </label>
                  </li>
                ))}
            </ul>
          </div>
          <p className="text-xs text-muted">
            Running for a date checks every processed batch of that day again, even ones already checked. Pick one or two carriers to try it
            quickly; the automatic check always covers all of them.
          </p>
          {running && (
            <p className="text-xs tabular-nums text-ink">
              {running.day}: carrier {Math.min(running.index + 1, running.total)} of {running.total}
              {running.carrier ? ` · ${running.carrier}` : ''}
            </p>
          )}
          {last && <p className="text-xs text-muted">Last run: {last}</p>}
          {error && (
            <p role="alert" className="text-sm text-red">
              {error}
              {error.includes(BATCH_MONITOR_SQL_FILE) && ' Then reload the page.'}
            </p>
          )}
        </div>
      </Section>

      <Section title={`Batches purchased ${viewDay}`} count={`${results.length} checked`} noPadding>
        <p className="border-b border-border px-4 py-2 text-xs">
          <span className={counts.error ? 'font-semibold text-red' : 'text-muted'}>{counts.error} with an error</span>
          <span className="text-muted"> · </span>
          <span className={counts.warning ? 'text-yellow' : 'text-muted'}>{counts.warning} to look at</span>
          <span className="text-muted"> · {counts.ok} all right</span>
          {waiting.length > 0 && <span className="text-muted"> · {waiting.length} not processed yet</span>}
          {toLookAt.length > 0 && (
            <button
              type="button"
              disabled={Boolean(running)}
              className="ml-3 text-accent underline disabled:opacity-50"
              title="Reads only the invoices marked to look at, with scans read, and leaves every other invoice as it is"
              onClick={() => void reread(toLookAt)}
            >
              Read the {toLookAt.reduce((n, b) => n + b.problems.filter((p) => p.level === 'warning').length, 0)} flagged invoices again, with scans
            </button>
          )}
        </p>
        {byCarrier.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted">
            {running ? 'Checking…' : 'Nothing has been checked for this day yet.'}
          </p>
        ) : (
          byCarrier.map(([carrier, batches]) => (
            <div key={carrier} className="border-b border-border last:border-b-0">
              <div className="bg-surface px-4 py-1.5 text-[11px] font-semibold uppercase tracking-widest text-label">{carrier}</div>
              <ul>
                {batches.map((b) => {
                  const key = `${b.accountId}:${b.batchNo}`;
                  const shown = open.has(key) ? b.problems : b.problems.slice(0, 3);
                  return (
                    <li key={key} className="border-t border-border px-4 py-2 text-xs first:border-t-0">
                      <div className="flex flex-wrap items-baseline gap-x-3">
                        <span className={`font-semibold ${tone(b.status)}`}>{b.status === 'ok' ? '✓' : b.status === 'warning' ? '!' : '✗'}</span>
                        <span className="font-semibold text-ink">Batch #{b.batchNo}</span>
                        <span className="tabular-nums text-muted">
                          {money(b.checkAmount)} · {b.invoices} invoice{b.invoices === 1 ? '' : 's'} · {b.compared} compared
                        </span>
                        {b.status === 'error' && <Badge variant="overdue">Broker mismatch</Badge>}
                        {b.status === 'warning' && <Badge variant="due">Look at it</Badge>}
                        {b.status === 'ok' && <Badge variant="ok">Matches</Badge>}
                        {b.checkedAt && <span className="text-muted">checked {clock(new Date(b.checkedAt))}</span>}
                        {b.problems.some((p) => p.level === 'warning') && (
                          <button type="button" disabled={Boolean(running)} className="text-accent underline disabled:opacity-50" onClick={() => void reread([b])}>
                            Read flagged again, with scans
                          </button>
                        )}
                      </div>
                      {shown.length > 0 && (
                        <ul className="mt-1 space-y-0.5 pl-5">
                          {shown.map((p, i) => (
                            <li key={`${p.invoiceNo}:${i}`} className={`break-words ${p.level === 'error' ? 'text-red' : 'text-yellow'}`}>
                              #{p.invoiceNo} · {p.broker}: {p.message}
                            </li>
                          ))}
                          {b.problems.length > 3 && (
                            <li>
                              <button type="button" className="text-muted underline" onClick={() => toggle(key)}>
                                {open.has(key) ? 'show fewer' : `show all ${b.problems.length}`}
                              </button>
                            </li>
                          )}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </Section>

      {waiting.length > 0 && (
        <Section title="Not processed yet" count={String(waiting.length)} noPadding>
          <ul>
            {waiting.map((w) => (
              <li key={`${w.accountLabel}:${w.batchNo}`} className="flex flex-wrap gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className="font-semibold text-ink">{w.accountLabel}</span>
                <span className="text-ink">Batch #{w.batchNo}</span>
                <span className="text-muted">{w.status || 'no status'} · {money(w.amount)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {failures.length > 0 && (
        <Section title="Could not be checked" count={String(failures.length)} noPadding>
          <ul className="max-h-[240px] overflow-y-auto">
            {failures.map((f, i) => (
              <li key={i} className="border-b border-border px-4 py-1.5 text-xs text-red last:border-b-0">
                {f.carrier}
                {f.batchNo ? ` · batch #${f.batchNo}` : ''}: {f.message}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
