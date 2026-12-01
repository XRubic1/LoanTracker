import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { Section } from '@/components/Section';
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
import { pdfPageText } from '@/lib/pdfText';
import { loadRules } from '@/lib/rateConRulesDb';
import {
  fetchInvoiceDocuments,
  fetchPortalUploads,
  findPortalBatch,
  searchPortalInvoices,
  type PortalAccount,
  type PortalBatchInvoiceRow,
} from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const AT_ONCE = 3;

/** An invoice's text is kept, so newly taught rules apply at once without fetching it again. */
type Result =
  | { kind: 'doc'; pages: ReadPage[]; unread: string; left: string[] }
  | { kind: 'skipped'; reason: string }
  | { kind: 'failed'; reason: string };

const isPdf = (file: { file_name: string }) => /\.pdf$/i.test(file.file_name);

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** Read the text of one invoice's PDF documents. Only the PDFs need their bytes. */
async function readInvoice(files: { file_name: string; blob: Blob | null }[]): Promise<Result> {
  const pdfs = files.filter(isPdf);
  if (pdfs.length === 0) return { kind: 'skipped', reason: 'No PDF on this invoice' };
  const pages: ReadPage[] = [];
  /** Files that gave no pages: not PDFs, or PDFs that would not open. */
  const left = files.filter((f) => !pdfs.includes(f)).map((f) => `${f.file_name} (not a PDF)`);
  let unreadable = 0;
  for (const file of pdfs) {
    try {
      if (!file.blob) throw new Error('Not downloaded');
      const read = await pdfPageText(await bytesOf(file.blob));
      read.forEach((p, index) => pages.push({ file: file.file_name, page: index + 1, ...p }));
    } catch {
      unreadable += 1;
      left.push(`${file.file_name} (could not be opened)`);
    }
  }
  if (unreadable === pdfs.length) return { kind: 'failed', reason: 'The PDF could not be opened' };
  /** Pages that are only a picture: they look like text but hold none. */
  const pictures = pages.filter((p) => p.lines.length === 0).length;
  if (pictures === pages.length) return { kind: 'skipped', reason: 'All pages are pictures, with no text to read' };
  const unread = pictures ? `${pictures} of ${pages.length} pages are pictures and were not read` : '';
  return { kind: 'doc', pages, unread, left };
}

/** A value read from the rate confirmation, with how it compares to what the portal says. */
function Field({ value, ok, expected, taught }: { value: string | null; ok: boolean; expected: string; taught: boolean }) {
  return (
    <div className="space-y-1">
      <div className={value ? 'text-ink' : 'text-muted'}>
        {value ?? 'Not found'}
        {taught && <span className="ml-1 text-[10px] text-accent">taught</span>}
      </div>
      {ok ? (
        // A name can be confirmed from the text even when its labelled field was not read.
        <Badge variant="ok">{value ? '✓ Matches billing' : '✓ Named on the rate con'}</Badge>
      ) : (
        <span title={`Billed: ${expected}`}>
          <Badge variant={value ? 'overdue' : 'due'}>Billed: {expected}</Badge>
        </span>
      )}
    </div>
  );
}

/** The verdict on one invoice's billing. */
function BillingCell({ check }: { check: BillingCheck | undefined }) {
  if (!check) return null;
  if (check.status === 'match') return <Badge variant="ok">✓ Billed correctly</Badge>;
  return (
    <div className="space-y-1 text-xs">
      <Badge variant={check.status === 'mismatch' ? 'overdue' : 'due'}>
        {check.status === 'mismatch' ? "✗ Doesn't match RC" : 'Verify by hand'}
      </Badge>
      {check.problems.map((p) => (
        <div key={p} className="text-red">
          {p}
        </div>
      ))}
      {check.unverified.length > 0 && <div className="text-muted">Not read: {check.unverified.join(', ')}</div>}
    </div>
  );
}

/** Test page: read the rate confirmations of a client's batch and compare them with the portal. */
export function BatchesPage() {
  const [accounts, setAccounts] = useState<PortalAccount[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<number | ''>('');
  const [batchNo, setBatchNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<PortalBatchInvoiceRow[] | null>(null);
  const [results, setResults] = useState<Record<number, Result>>({});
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
      // Pick up rules a teammate taught since the page was opened.
      void refreshRules();
      let done = 0;
      let cursor = 0;
      setProgress({ done, total: found.invoices.length });
      const worker = async () => {
        while (mine === run.current && cursor < found.invoices.length) {
          const row = found.invoices[cursor++];
          let result: Result;
          // The portal's load number, to compare with; the batch list does not carry it.
          const portalLoad = searchPortalInvoices({ accountId: account.id, invoice: row.invoice_no })
            .then(({ invoices: matches }) => matches.find((m) => m.invoiceKey === row.invoice_key)?.poId ?? '')
            .catch(() => '');
          try {
            const files = await fetchInvoiceDocuments({
              accountId: account.id,
              invoice: { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no },
              want: isPdf,
            });
            result = await readInvoice(files);
          } catch (err) {
            result = { kind: 'failed', reason: err instanceof Error ? err.message : 'Could not get the documents' };
          }
          const load = await portalLoad;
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
  /** Each read invoice's billing against its rate confirmation. */
  const checks: Record<number, BillingCheck> = {};
  for (const row of invoices ?? []) {
    const reading = readings[row.invoice_key];
    if (reading) {
      checks[row.invoice_key] = checkBilling(reading, {
        load: loads[row.invoice_key] ?? '',
        amount: row.amount,
        broker: row.customer,
        carrier: carrierName,
      });
    }
  }
  const checked = (status: BillingCheck['status']) => Object.values(checks).filter((c) => c.status === status).length;
  const all = Object.values(results);
  const readCount = Object.keys(readings).length;
  const failedCount = all.filter((r) => r.kind === 'failed').length;
  const taughtDoc = teaching ? results[teaching.invoice_key] : null;
  const th = 'px-3 py-2 text-left text-[10px] font-medium uppercase tracking-widest text-label';

  return (
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="page-title">Batches</h1>
      </div>
      <p className="text-sm text-muted2">
        Test: reads the rate confirmation of every invoice in a batch and compares it with the portal. Only PDFs with
        text can be read. Nothing is changed or sent.
      </p>
      {loadError && <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{loadError}</p>}

      {rulesError && <p className="rounded-lg border border-border px-3 py-2 text-sm text-yellow">{rulesError}</p>}

      <Section title="Read a batch" noPadding>
        <div className="space-y-4 px-4 py-4">
          {accounts && accounts.length === 0 ? (
            <p className="text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
          ) : (
            <form onSubmit={(e) => void start(e)} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[240px]">
                <label className={labelClass}>Client</label>
                <select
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
              <div>
                <label className={labelClass}>Batch #</label>
                <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} disabled={running} placeholder="123456" className={inputClass} />
              </div>
              <button type="submit" disabled={running || accountId === '' || !batchNo.trim()} className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60">
                {finding ? 'Searching…' : 'Read rate cons'}
              </button>
            </form>
          )}

          {error && <p className="text-sm text-red">{error}</p>}

          {invoices && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-ink">
              <span>
                {invoices.length} invoice{invoices.length === 1 ? '' : 's'} · {readCount} read ·{' '}
                {all.length - readCount - failedCount} skipped
                {failedCount > 0 && <span className="text-red"> · {failedCount} failed</span>}
              </span>
              <span>
                Billing: <span className="text-green">{checked('match')} correct</span> ·{' '}
                <span className="text-red">{checked('mismatch')} don't match</span> ·{' '}
                <span className="text-yellow">{checked('unverified')} to verify</span>
              </span>
              {progress && (
                <>
                  <span className="text-muted">
                    Reading {progress.done} of {progress.total}…
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      run.current += 1;
                      setProgress(null);
                    }}
                    className="text-xs text-muted underline hover:text-red"
                  >
                    Stop
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {invoices && (
          <div className="overflow-x-auto border-t border-border">
            <table className="w-full min-w-[1320px] text-sm" data-no-sort>
              <thead>
                <tr className="border-b border-border">
                  {['Invoice', 'Billing check', 'Load #', 'Amount', 'Broker', 'Carrier', 'Destinations', 'Email domains'].map((h) => (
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
                  return (
                    <tr key={row.invoice_key} className="border-b border-border align-top">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-ink">#{row.invoice_no}</div>
                        <div className="text-xs text-muted">{row.customer}</div>
                        {doc && (
                          <ul className="mt-1 max-w-[260px] text-xs">
                            {describePages(doc.pages).map((p) => (
                              <li
                                key={p.number}
                                title={p.file}
                                className={p.kind === 'rate con' ? 'text-ink' : p.kind === 'picture' ? 'text-yellow' : 'text-muted'}
                              >
                                Page {p.number}:{' '}
                                {p.kind === 'rate con'
                                  ? 'rate con'
                                  : p.kind === 'picture'
                                    ? 'picture, not read'
                                    : 'invoice'}
                              </li>
                            ))}
                            {doc.left.map((name) => (
                              <li key={name} className="truncate text-yellow" title={name}>
                                {name}
                              </li>
                            ))}
                          </ul>
                        )}
                        {doc && teachPages(doc.pages).length > 0 && (
                          <button type="button" onClick={() => setTeaching(row)} className="text-xs text-accent hover:underline">
                            Teach
                          </button>
                        )}
                      </td>
                      {!read ? (
                        <td colSpan={7} className={`px-3 py-2 ${result?.kind === 'failed' ? 'text-red' : 'text-muted'}`}>
                          {!result
                            ? progress
                              ? 'Waiting…'
                              : 'Not read'
                            : result.kind === 'doc'
                              ? 'Skipped: No page after the invoice (page 1) has text to read.'
                              : result.kind === 'skipped'
                                ? `Skipped: ${result.reason}`
                                : result.reason}
                        </td>
                      ) : (
                        <>
                          <td className="max-w-[260px] px-3 py-2">
                            <BillingCell check={checks[row.invoice_key]} />
                          </td>
                          <td className="px-3 py-2">
                            {read.loadOk == null ? (
                              // Without the portal's number there is nothing to compare with.
                              <div className={read.rateCon.load ? 'text-ink' : 'text-muted'}>{read.rateCon.load ?? 'Not found'}</div>
                            ) : (
                              <Field
                                value={read.rateCon.load}
                                ok={read.loadOk}
                                expected={loads[row.invoice_key]}
                                taught={read.taught.includes('load')}
                              />
                            )}
                          </td>
                          <td className="px-3 py-2" title={read.rateCon.amountLine ?? undefined}>
                            <Field
                              value={read.rateCon.amount == null ? null : money(read.rateCon.amount)}
                              ok={read.rateCon.amount != null && Math.round(read.rateCon.amount * 100) === Math.round(row.amount * 100)}
                              expected={money(row.amount)}
                              taught={read.taught.includes('amount')}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <Field
                              value={read.rateCon.broker}
                              ok={read.brokerOk}
                              expected={row.customer}
                              taught={read.taught.includes('broker')}
                            />
                          </td>
                          <td className="px-3 py-2">
                            <Field
                              value={read.rateCon.carrier}
                              ok={read.carrierOk}
                              expected={carrierName}
                              taught={read.taught.includes('carrier')}
                            />
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {read.rateCon.stops.length === 0 && <span className="text-muted">Not found</span>}
                            {read.rateCon.stops.map((stop) => (
                              <div key={`${stop.type}:${stop.place}`} className="text-ink">
                                <span className="inline-block w-14 text-muted">{stop.type === 'pickup' ? 'Pickup' : 'Deliver'}</span>
                                {stop.place} {stop.zip}
                                {read.taught.includes(stop.type) && <span className="ml-1 text-[10px] text-accent">taught</span>}
                              </div>
                            ))}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {read.rateCon.domains.length === 0 && <span className="text-muted">Not found</span>}
                            {read.rateCon.domains.map((d) => (
                              <div key={d.domain} className="text-ink">
                                {d.domain}
                                {d.free && <span className="text-yellow"> · free email</span>}
                                {d.carrier && <span className="text-muted"> · carrier</span>}
                                {read.brokerDomains?.expected.includes(d.domain) && <span className="text-green"> · ✓ broker</span>}
                              </div>
                            ))}
                            {read.brokerDomains && read.brokerDomains.present.length === 0 && (
                              <div className="mt-1">
                                <Badge variant="overdue">Broker domain missing: {read.brokerDomains.expected.join(', ')}</Badge>
                              </div>
                            )}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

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
