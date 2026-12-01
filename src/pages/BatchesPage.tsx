import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { BrokerNote, DomainList } from '@/components/BrokerDomains';
import { BrokerLearnPanel } from '@/components/BrokerLearnPanel';
import { BrokerReviewPanel } from '@/components/BrokerReviewPanel';
import { Section } from '@/components/Section';
import { StatCard } from '@/components/StatCard';
import { TeachModal } from '@/components/TeachModal';
import {
  checkBilling,
  describePages,
  readBatchInvoice,
  teachPages,
  type BillingCheck,
  type ReadPage,
  type Reading,
  type RuleBook,
} from '@/lib/batchReading';
import { useBrokerKnowledge } from '@/hooks/useBrokerKnowledge';
import { checkBroker, SUSPECT, withBrokerCheck, withoutDomainCheck, type BrokerCheck } from '@/lib/brokerKnowledge';
import { loadRules } from '@/lib/rateConRulesDb';
import { MERGED_NOTE, MERGED_SHORT } from '@/lib/portalDocuments';
import {
  fetchInvoiceDocuments,
  fetchPortalUploads,
  findPortalBatch,
  type PortalAccount,
  type PortalBatchInvoiceRow,
} from '@/lib/portalUpload';
import { bytesOf, readPortalInvoice, type InvoiceRead } from '@/lib/readInvoiceDocs';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const AT_ONCE = 3;

const TABS = [
  ['check', 'Check a batch'],
  ['learn', 'Learn from batches'],
  ['brokers', 'Brokers'],
] as const;
type Tab = (typeof TABS)[number][0];

/** Marks a value that came from a taught rule. */
function Taught() {
  return <span className="ml-1.5 border border-border px-1 text-[9px] normal-case tracking-normal text-accent">taught</span>;
}

/** A value read from the rate confirmation, with how it compares to what the portal says. */
function Field({
  label,
  value,
  ok,
  expected,
  taught,
  note,
  large,
}: {
  label: string;
  value: string | null;
  /** Null when there is nothing to compare with. */
  ok: boolean | null;
  expected: string;
  taught: boolean;
  /** What else to say about a value that does not match. */
  note?: string;
  large?: boolean;
}) {
  // A name can be confirmed from the text even when its labelled field was not read.
  const named = ok === true && !value;
  const mark =
    ok == null
      ? null
      : ok
        ? { sign: '✓', tone: 'text-green', says: 'Matches billing' }
        : value
          ? { sign: '✗', tone: 'text-red', says: 'Does not match billing' }
          : { sign: '?', tone: 'text-yellow', says: 'Not confirmed' };
  return (
    <div className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-1">
      <span className={`pt-[13px] text-sm font-semibold ${mark?.tone ?? ''}`} title={mark?.says} aria-label={mark?.says}>
        {mark?.sign}
      </span>
      <div className="min-w-0">
        <div className="text-[9px] uppercase tracking-widest text-label">
          {label}
          {taught && <Taught />}
        </div>
        <div
          className={`break-words tabular-nums ${large ? 'text-base font-semibold' : ''} ${
            ok === false && value ? 'text-red' : value || named ? 'text-ink' : 'text-muted'
          }`}
        >
          {value ?? (named ? expected : 'Not found')}
        </div>
        {named && <div className="text-xs text-muted">Named on the rate con</div>}
        {ok === false && (
          <div className="break-words text-xs text-muted">
            Billed {expected}
            {note ? ` · ${note}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}

/** The verdict on one invoice's billing. The figures behind it are shown beside each field. */
function Verdict({ check }: { check: BillingCheck }) {
  if (check.status === 'match') return <Badge variant="ok">✓ Billed correctly</Badge>;
  // Each problem starts with its field's name.
  const differ = [...new Set(check.problems.map((p) => p.slice(0, p.indexOf(':'))))];
  return (
    <div className="space-y-1" title={check.problems.join('\n') || undefined}>
      <Badge variant={check.status === 'mismatch' ? 'overdue' : 'due'}>
        {check.status === 'mismatch' ? "✗ Doesn't match RC" : '? Verify by hand'}
      </Badge>
      {differ.length > 0 && <div className="text-xs text-red">Check: {differ.join(', ')}</div>}
      {check.unverified.length > 0 && <div className="text-xs text-muted">Not read: {check.unverified.join(', ')}</div>}
    </div>
  );
}

/** Which pages are what, on one line: "Invoice 1 · Rate con 2, 3". */
function pageSummary(pages: ReadPage[]): { text: string; full: string } {
  const notes = describePages(pages);
  const names = { invoice: 'Invoice', 'rate con': 'Rate con', picture: 'Picture' } as const;
  const text = (['invoice', 'rate con', 'picture'] as const)
    .map((kind) => {
      const numbers = notes.filter((n) => n.kind === kind).map((n) => n.number);
      return numbers.length ? `${names[kind]} ${numbers.join(', ')}${kind === 'picture' ? ' (not read)' : ''}` : '';
    })
    .filter(Boolean)
    .join(' · ');
  return { text: `Pages: ${text}`, full: notes.map((n) => `Page ${n.number}: ${names[n.kind]} — ${n.file}`).join('\n') };
}

/** The coloured edge that shows a row's verdict while scanning down the list. */
const STRIPE: Record<BillingCheck['status'], string> = {
  match: 'shadow-[inset_3px_0_0_var(--color-green)]',
  mismatch: 'shadow-[inset_3px_0_0_var(--color-red)]',
  unverified: 'shadow-[inset_3px_0_0_var(--color-yellow)]',
};

/** Test page: read the rate confirmations of a client's batch and compare them with the portal. */
export function BatchesPage() {
  const [accounts, setAccounts] = useState<PortalAccount[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<number | ''>('');
  const [batchNo, setBatchNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<PortalBatchInvoiceRow[] | null>(null);
  const [results, setResults] = useState<Record<number, InvoiceRead>>({});
  /** Each invoice's load number as the portal has it. */
  const [loads, setLoads] = useState<Record<number, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Goes up whenever a run is stopped or replaced, so late answers are dropped. */
  const run = useRef(0);
  const running = finding || progress != null;
  const [batch, setBatch] = useState<{ accountId: number } | null>(null);
  const [rules, setRules] = useState<RuleBook>({});
  const [rulesError, setRulesError] = useState<string | null>(null);
  /** The invoice open in the teach popup. */
  const [teaching, setTeaching] = useState<PortalBatchInvoiceRow | null>(null);
  const [tab, setTab] = useState<Tab>('check');
  /** The learn tab stays in place once opened, so a long run carries on behind the other tabs. */
  const [learnOpened, setLearnOpened] = useState(false);
  const { facts, error: factsError, saving, review, refresh: refreshFacts } = useBrokerKnowledge();

  const refreshRules = useCallback(async () => {
    try {
      setRules(await loadRules());
      setRulesError(null);
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : 'Could not load the taught rules');
    }
  }, []);

  useEffect(() => {
    void refreshRules();
  }, [refreshRules]);

  const load = useCallback(async () => {
    try {
      const overview = await fetchPortalUploads();
      setAccounts(overview.accounts);
      setAccountId((current) => (current === '' ? (overview.accounts[0]?.id ?? '') : current));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the clients');
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      run.current += 1;
    };
  }, [load]);

  const reset = () => {
    run.current += 1;
    setInvoices(null);
    setResults({});
    setLoads({});
    setProgress(null);
    setError(null);
    setBatch(null);
    setTeaching(null);
  };

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    const account = accounts?.find((a) => a.id === accountId);
    if (!account) return;
    reset();
    const mine = run.current;
    setFinding(true);
    try {
      const found = await findPortalBatch({ accountId: account.id, batchNo });
      if (mine !== run.current) return;
      setInvoices(found.invoices);
      setBatch({ accountId: account.id });
      setFinding(false);
      // Pick up rules a teammate taught, and brokers they reviewed, since the page was opened.
      void refreshRules();
      void refreshFacts();
      let done = 0;
      let cursor = 0;
      setProgress({ done, total: found.invoices.length });
      const worker = async () => {
        while (mine === run.current && cursor < found.invoices.length) {
          const row = found.invoices[cursor++];
          const { result, portalLoad: load } = await readPortalInvoice(account.id, row);
          if (mine !== run.current) return;
          setLoads((current) => ({ ...current, [row.invoice_key]: load }));
          setResults((current) => ({ ...current, [row.invoice_key]: result }));
          setProgress({ done: ++done, total: found.invoices.length });
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (mine === run.current) setProgress(null);
    } catch (err) {
      if (mine === run.current) setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setFinding(false);
    }
  };

  const carrierName = accounts?.find((a) => a.id === accountId)?.label ?? '';

  /** What each invoice reads as, with the rules as they stand. */
  const readings = useMemo(() => {
    const out: Record<number, Reading> = {};
    for (const row of invoices ?? []) {
      const result = results[row.invoice_key];
      if (result?.kind !== 'doc') continue;
      const reading = readBatchInvoice(result.pages, row.customer, carrierName, rules, loads[row.invoice_key]);
      if (reading) out[row.invoice_key] = reading;
    }
    return out;
  }, [invoices, results, rules, carrierName, loads]);
  /** Each read invoice's broker, checked against what has been learned. */
  const brokers = useMemo(() => {
    const out: Record<number, BrokerCheck> = {};
    for (const row of invoices ?? []) {
      const result = results[row.invoice_key];
      const reading = readings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading) continue;
      out[row.invoice_key] = checkBroker({
        pages: result.pages,
        brokerName: row.customer,
        carrierName,
        portalLoad: loads[row.invoice_key] ?? '',
        rateConLoad: reading.rateCon.load,
        facts,
        rules,
      });
    }
    return out;
  }, [invoices, results, readings, carrierName, loads, facts, rules]);
  /** Each read invoice's billing against its rate confirmation. */
  const checks: Record<number, BillingCheck> = {};
  for (const row of invoices ?? []) {
    const reading = readings[row.invoice_key];
    const broker = brokers[row.invoice_key];
    if (reading && broker) {
      const billing = checkBilling(withoutDomainCheck(reading), {
        load: loads[row.invoice_key] ?? '',
        amount: row.amount,
        broker: row.customer,
        carrier: carrierName,
      });
      checks[row.invoice_key] = withBrokerCheck(billing, broker);
    }
  }
  const suspects = (invoices ?? []).filter((row) => brokers[row.invoice_key]?.status === 'suspect');
  const doubtful = (invoices ?? []).filter((row) => brokers[row.invoice_key]?.status === 'doubtful');
  const checked = (status: BillingCheck['status']) => Object.values(checks).filter((c) => c.status === status).length;
  const all = Object.values(results);
  const readCount = Object.keys(readings).length;
  const failedCount = all.filter((r) => r.kind === 'failed').length;
  const skippedCount = all.length - readCount - failedCount;
  const taughtDoc = teaching ? results[teaching.invoice_key] : null;
  const th = 'px-4 py-2 text-left text-[10px] font-medium uppercase tracking-widest text-label';
  const td = 'px-4 py-3';

  return (
    <div className="space-y-4">
      <div>
        <h1 className="page-title">Batches</h1>
        <p className="mt-1 text-sm text-muted">
          Checks each invoice&rsquo;s rate con against what was billed. Nothing in the portal is changed or sent.
        </p>
      </div>
      <div className="flex border-b border-border" role="tablist">
        {TABS.map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => {
              setTab(id);
              if (id === 'learn') setLearnOpened(true);
            }}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${
              tab === id ? 'border-accent font-semibold text-ink' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {name}
          </button>
        ))}
      </div>
      {loadError && <p className="bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{loadError}</p>}
      {rulesError && <p className="border border-border px-3 py-2 text-sm text-yellow">{rulesError}</p>}
      {factsError && <p className="border border-border px-3 py-2 text-sm text-yellow">{factsError}</p>}

      {learnOpened && (
        <div hidden={tab !== 'learn'}>
          {accounts?.length ? (
            <BrokerLearnPanel accounts={accounts} rules={rules} onLearned={refreshFacts} />
          ) : (
            <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
              {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
            </p>
          )}
        </div>
      )}
      {tab === 'brokers' && <BrokerReviewPanel facts={facts} rules={rules} review={review} busy={saving} />}

      <div hidden={tab !== 'check'} className="space-y-4">

      <div className="panel-surface">
        <div className="px-4 py-3">
          {accounts && accounts.length === 0 ? (
            <p className="text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
          ) : (
            <form onSubmit={(e) => void start(e)} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1 sm:max-w-[360px]">
                <label className={labelClass} htmlFor="batch-client">Client</label>
                <select
                  id="batch-client"
                  value={accountId}
                  disabled={running}
                  onChange={(e) => {
                    setAccountId(Number(e.target.value));
                    reset();
                  }}
                  className={inputClass}
                >
                  {(accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-[160px]">
                <label className={labelClass} htmlFor="batch-number">Batch #</label>
                <input
                  id="batch-number"
                  value={batchNo}
                  onChange={(e) => setBatchNo(e.target.value)}
                  disabled={running}
                  placeholder="123456"
                  className={inputClass}
                />
              </div>
              <button type="submit" disabled={running || accountId === '' || !batchNo.trim()} className="btn-primary px-5 py-2 text-sm">
                {finding ? 'Searching…' : 'Read rate cons'}
              </button>
            </form>
          )}
          {error && <p className="mt-2 text-sm text-red">{error}</p>}
        </div>
        {progress && (
          <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-xs text-muted">
            <span className="tabular-nums">
              Reading {progress.done} of {progress.total}…
            </span>
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              aria-label="Invoices read"
            >
              <div
                className="progress-fill progress-fill--default"
                style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                run.current += 1;
                setProgress(null);
              }}
              className="border border-border px-3 py-1 text-xs text-muted2 hover:border-red hover:text-red"
            >
              Stop
            </button>
          </div>
        )}
      </div>

      {invoices && (
        <>
          {suspects.length > 0 && (
            <div role="alert" className="bg-tag-overdue px-4 py-3 text-sm text-tag-overdue-fg">
              <div className="font-semibold">
                ⚠ Suspect broker domain on {suspects.length} invoice{suspects.length === 1 ? '' : 's'}
              </div>
              {suspects.map((row) => (
                <div key={row.invoice_key} className="break-words">
                  #{row.invoice_no} · {row.customer}:{' '}
                  {brokers[row.invoice_key].domains
                    .filter((d) => SUSPECT.includes(d.status))
                    .map((d) => `${d.domain} (${d.detail})`)
                    .join('; ')}
                </div>
              ))}
            </div>
          )}
          {doubtful.length > 0 && (
            <div className="border border-border px-4 py-3 text-sm text-yellow">
              <div className="font-semibold">
                ! Possible misspelled domain on {doubtful.length} invoice{doubtful.length === 1 ? '' : 's'}
              </div>
              {doubtful.map((row) => (
                <div key={row.invoice_key} className="break-words">
                  #{row.invoice_no} · {row.customer}:{' '}
                  {brokers[row.invoice_key].domains
                    .filter((d) => d.status === 'doubtful')
                    .map((d) => `${d.domain} (${d.detail})`)
                    .join('; ')}
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatCard label="Invoices" value={invoices.length} sub={`${readCount} read`} />
            <StatCard label="Correct" value={checked('match')} sub="billed as on the RC" valueClassName="text-green" />
            <StatCard label="Don't match" value={checked('mismatch')} sub="check the billing" valueClassName="text-red" />
            <StatCard label="To verify" value={checked('unverified')} sub="check by hand" valueClassName="text-yellow" />
            <StatCard
              label="Not read"
              value={skippedCount + failedCount}
              sub={`${skippedCount} skipped · ${failedCount} failed`}
              valueClassName="text-muted"
            />
          </div>

          <Section title="Invoices" count={invoices.length} noPadding>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] table-fixed text-sm" data-no-sort>
                <colgroup>
                  <col className="w-[24%]" />
                  <col className="w-[18%]" />
                  <col className="w-[23%]" />
                  <col className="w-[17%]" />
                  <col className="w-[18%]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-border bg-surface">
                    {['Invoice', 'Amount · Load #', 'Broker · Carrier', 'Route', 'Broker domains'].map((h) => (
                      <th key={h} className={th}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((row) => {
                    const result = results[row.invoice_key];
                    const doc = result?.kind === 'doc' ? result : null;
                    const read = readings[row.invoice_key];
                    const check = checks[row.invoice_key];
                    const broker = brokers[row.invoice_key];
                    const pages = doc ? pageSummary(doc.pages) : null;
                    const amountOff = read?.rateCon.amount == null ? 0 : Math.round(row.amount * 100) - Math.round(read.rateCon.amount * 100);
                    return (
                      <tr key={row.invoice_key} className="row-hover border-b border-border align-top last:border-b-0">
                        <td className={`${td} ${check ? STRIPE[check.status] : ''}`}>
                          <div className="flex items-baseline gap-2">
                            <span className="text-base font-semibold text-ink">#{row.invoice_no}</span>
                            {doc && teachPages(doc.pages).length > 0 && (
                              <button
                                type="button"
                                onClick={() => setTeaching(row)}
                                className="ml-auto border border-border px-2 py-0.5 text-xs text-accent hover:border-accent"
                              >
                                Teach
                              </button>
                            )}
                          </div>
                          <div className="break-words text-xs text-muted">{row.customer}</div>
                          {check && (
                            <div className="mt-2">
                              <Verdict check={check} />
                              {broker && <BrokerNote check={broker} />}
                            </div>
                          )}
                          {pages && (
                            <div className="mt-2 text-xs text-muted" title={pages.full}>
                              {pages.text}
                            </div>
                          )}
                          {result?.portalMerged && (
                            <div className="mt-1 text-xs text-yellow" title={MERGED_NOTE}>
                              ! {MERGED_SHORT}
                            </div>
                          )}
                          {doc?.left.map((name) => (
                            <div key={name} className="truncate text-xs text-yellow" title={name}>
                              Left out: {name}
                            </div>
                          ))}
                        </td>
                        {!read ? (
                          <td colSpan={4} className={td}>
                            {!result ? (
                              <span className="text-muted">{progress ? 'Waiting…' : 'Not read'}</span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={result.kind === 'failed' ? 'overdue' : 'closed'}>
                                  {result.kind === 'failed' ? 'Failed' : 'Skipped'}
                                </Badge>
                                <span className={result.kind === 'failed' ? 'text-red' : 'text-muted'}>
                                  {result.kind === 'doc' ? 'No page after the invoice (page 1) has text to read.' : result.reason}
                                </span>
                              </div>
                            )}
                          </td>
                        ) : (
                          <>
                            <td className={`${td} space-y-2`} title={read.rateCon.amountLine ?? undefined}>
                              <Field
                                large
                                label="Amount"
                                value={read.rateCon.amount == null ? null : money(read.rateCon.amount)}
                                ok={read.rateCon.amount != null && amountOff === 0}
                                expected={money(row.amount)}
                                note={amountOff ? `${money(Math.abs(amountOff) / 100)} ${amountOff > 0 ? 'more' : 'less'}` : undefined}
                                taught={read.taught.includes('amount')}
                              />
                              <Field
                                label="Load #"
                                value={read.rateCon.load}
                                // Without the portal's number there is nothing to compare with.
                                ok={read.loadOk}
                                expected={loads[row.invoice_key]}
                                taught={read.taught.includes('load')}
                              />
                            </td>
                            <td className={`${td} space-y-2`}>
                              <Field
                                label="Broker"
                                value={read.rateCon.broker}
                                ok={read.brokerOk}
                                expected={row.customer}
                                taught={read.taught.includes('broker')}
                              />
                              <Field
                                label="Carrier"
                                value={read.rateCon.carrier}
                                ok={read.carrierOk}
                                expected={carrierName}
                                taught={read.taught.includes('carrier')}
                              />
                            </td>
                            <td className={`${td} space-y-1.5 text-xs`}>
                              {read.rateCon.stops.length === 0 && <span className="text-muted">Not found</span>}
                              {read.rateCon.stops.map((stop) => (
                                <div key={`${stop.type}:${stop.place}`} className="flex items-start gap-2">
                                  <span
                                    className={`${stop.type === 'pickup' ? 'tag-due' : 'tag-closed'} w-9 shrink-0 justify-center !px-0`}
                                    title={stop.type === 'pickup' ? 'Pickup' : 'Delivery'}
                                  >
                                    {stop.type === 'pickup' ? 'PU' : 'DEL'}
                                  </span>
                                  <span className="min-w-0 text-ink">
                                    {stop.place} <span className="text-muted">{stop.zip}</span>
                                    {read.taught.includes(stop.type) && <Taught />}
                                  </span>
                                </div>
                              ))}
                            </td>
                            <td className={`${td} space-y-1 text-xs`}>
                              {broker && <DomainList check={broker} brokerName={row.customer} review={review} busy={saving} />}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}
      </div>

      {teaching && taughtDoc?.kind === 'doc' && batch && (
        <TeachModal
          key={teaching.invoice_key}
          broker={teaching.customer}
          invoiceNo={teaching.invoice_no}
          pages={taughtDoc.pages}
          reading={readings[teaching.invoice_key]}
          rules={rules}
          loadFile={async (name) => {
            const files = await fetchInvoiceDocuments({
              accountId: batch.accountId,
              invoice: { invoiceKey: teaching.invoice_key, invoiceNo: teaching.invoice_no },
              want: (f) => f.file_name === name,
              reuse: true,
            });
            const blob = files.find((f) => f.file_name === name)?.blob;
            if (!blob) throw new Error('That file is no longer on the invoice.');
            return bytesOf(blob);
          }}
          onChanged={refreshRules}
          onClose={() => setTeaching(null)}
        />
      )}
    </div>
  );
}
