import { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import { useSignature } from '@/components/SignatureRow';
import { StampModal } from '@/components/StampModal';
import { buildEmailDraft, hasBrokerAddress, paperworkEmail, paperworkRecipients, splitEmails } from '@/lib/emailDraft';
import { buildPaperworkPacket, fetchNewestNoa, type PaperworkPacket } from '@/lib/packet';
import {
  fetchBatchInvoicePackage,
  findPortalBatch,
  logCombinedDownload,
  lookupBroker,
  saveBlob,
  searchPortalInvoices,
  type PortalAccount,
  type PortalBatchInvoiceRow,
  type PortalInvoice,
  type PortalPurchaseBatch,
} from '@/lib/portalUpload';
import { loadStampPlacement, saveStampPlacement, type StampPlacement } from '@/lib/stamp';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const secondary =
  'rounded-lg border border-border px-4 py-2 text-sm text-accent hover:border-accent disabled:opacity-60';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const LOOKUPS_AT_ONCE = 3;
/** Many mail servers refuse attachments larger than this. */
const LARGE_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/** What is known and what happened for one invoice of the batch. */
interface RowState {
  /** The full invoice (with its load number), once looked up. */
  invoice?: PortalInvoice;
  broker?: string;
  to?: string;
  note?: { ok: boolean; text: string };
}

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function bytesFromBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Pick a carrier's batch, then stamp its invoices and make a separate email draft (or PDF) for each one.
 * Broker emails are shown for checking before any draft is made.
 */
export function BatchSendPanel({ accounts, onDownloaded }: { accounts: PortalAccount[]; onDownloaded: () => void }) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [batchNo, setBatchNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [batch, setBatch] = useState<{ info: PortalPurchaseBatch; invoices: PortalBatchInvoiceRow[] } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [rows, setRows] = useState<Record<number, RowState>>({});
  const [includeNoa, setIncludeNoa] = useState(false);
  /** The confirmed stamp: the same spot on page one of every invoice in the batch. */
  const [stamp, setStamp] = useState<StampPlacement | null>(null);
  /** The invoice whose first page is shown in the stamp popup. */
  const [stamping, setStamping] = useState<PortalBatchInvoiceRow | null>(null);
  const [progress, setProgress] = useState<{ what: string; done: number; total: number } | null>(null);
  const [summary, setSummary] = useState<{ ok: boolean; text: string } | null>(null);
  const cancelRef = useRef(false);
  const signature = useSignature();
  const running = progress != null;

  useEffect(() => {
    if (accountId === '' && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  // Leaving the tab stops whatever is still running.
  useEffect(() => () => void (cancelRef.current = true), []);

  const reset = () => {
    setBatch(null);
    setSelected(new Set());
    setRows({});
    setStamp(null);
    setSummary(null);
    setFindError(null);
  };

  const patch = (key: number, change: Partial<RowState>) =>
    setRows((current) => ({ ...current, [key]: { ...current[key], ...change } }));

  const find = async (event: React.FormEvent) => {
    event.preventDefault();
    if (accountId === '') return;
    reset();
    setFinding(true);
    try {
      const found = await findPortalBatch({ accountId, batchNo });
      setBatch({ info: found.batch, invoices: found.invoices });
      setSelected(new Set(found.invoices.map((i) => i.invoice_key)));
    } catch (err) {
      setFindError(messageOf(err, 'Search failed'));
    } finally {
      setFinding(false);
    }
  };

  const chosen = batch?.invoices.filter((i) => selected.has(i.invoice_key)) ?? [];
  /** Chosen invoices that have someone at the broker to send to. */
  const ready = chosen.filter((i) => {
    const { valid, invalid } = splitEmails(rows[i.invoice_key]?.to ?? '');
    return invalid.length === 0 && hasBrokerAddress(valid);
  });

  const packetFor = async (
    row: PortalBatchInvoiceRow,
    noa: Awaited<ReturnType<typeof fetchNewestNoa>> | null,
    placement: StampPlacement | null
  ): Promise<PaperworkPacket> => {
    if (accountId === '' || !batch) throw new Error('Find the batch first.');
    const pkg = await fetchBatchInvoicePackage({ accountId, transKey: batch.info.trans_key, invoiceKey: row.invoice_key });
    const packet = await buildPaperworkPacket({
      invoiceNo: row.invoice_no,
      customer: row.customer,
      documents: pkg.files.map((f) => ({ fileName: f.file_name, blob: new Blob([bytesFromBase64(f.data)]) })),
      noa,
      stamp: placement,
    });
    // Never hand over a packet that is missing a document.
    if (packet.skipped.length) throw new Error(`These files could not be added: ${packet.skipped.join(', ')}.`);
    return packet;
  };

  const findEmails = async () => {
    if (accountId === '') return;
    const todo = chosen.filter((i) => !rows[i.invoice_key]?.invoice);
    if (todo.length === 0) return;
    cancelRef.current = false;
    setSummary(null);
    let done = 0;
    let cursor = 0;
    setProgress({ what: 'Finding broker emails', done, total: todo.length });

    const worker = async () => {
      while (!cancelRef.current && cursor < todo.length) {
        const row = todo[cursor++];
        try {
          const { invoices } = await searchPortalInvoices({ accountId, invoice: row.invoice_no });
          const invoice = invoices.find((i) => i.invoiceKey === row.invoice_key);
          if (!invoice) throw new Error('The invoice was not found in the portal search.');
          const result = await lookupBroker({ accountId, invoice });
          if (cancelRef.current) return;
          const email = result.broker?.email ?? '';
          setRows((current) => {
            const before = current[row.invoice_key];
            return {
              ...current,
              [row.invoice_key]: {
                invoice,
                broker: result.broker ? `MC ${result.broker.mc || '—'}` : undefined,
                // An address typed by hand is kept.
                to: before?.to?.trim() ? before.to : paperworkRecipients(email),
                note: splitEmails(email).valid.length
                  ? undefined
                  : {
                      ok: false,
                      text: result.broker ? 'No email on file. Type it.' : 'No exact broker match. Type the email.',
                    },
              },
            };
          });
        } catch (err) {
          patch(row.invoice_key, { note: { ok: false, text: messageOf(err, 'The broker search failed') } });
        }
        setProgress({ what: 'Finding broker emails', done: ++done, total: todo.length });
      }
    };
    await Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, worker));
    setProgress(null);
  };

  /** Build every chosen packet one after another, handing each to `use`. */
  const run = async (
    what: string,
    list: PortalBatchInvoiceRow[],
    use: (row: PortalBatchInvoiceRow, packet: PaperworkPacket) => Promise<string>
  ): Promise<number> => {
    if (accountId === '') return 0;
    cancelRef.current = false;
    setSummary(null);
    setProgress({ what, done: 0, total: list.length });
    let made = 0;
    try {
      // Fetched once and reused for every invoice.
      const noa = includeNoa ? await fetchNewestNoa(accountId) : null;
      for (let index = 0; index < list.length && !cancelRef.current; index += 1) {
        const row = list[index];
        patch(row.invoice_key, { note: undefined });
        try {
          const packet = await packetFor(row, noa, stamp);
          if (cancelRef.current) break;
          const text = await use(row, packet);
          patch(row.invoice_key, { note: { ok: true, text } });
          made += 1;
        } catch (err) {
          patch(row.invoice_key, { note: { ok: false, text: messageOf(err, 'Failed') } });
        }
        setProgress({ what, done: index + 1, total: list.length });
      }
    } catch (err) {
      setSummary({ ok: false, text: messageOf(err, 'Failed') });
    } finally {
      setProgress(null);
      onDownloaded();
    }
    return made;
  };

  const createDrafts = async () => {
    const list = ready;
    const skipped = chosen.length - list.length;
    const question =
      `Create ${list.length} separate email draft${list.length === 1 ? '' : 's'}?` +
      (skipped ? `\n${skipped} selected invoice${skipped === 1 ? ' has' : 's have'} no broker email and will be left out.` : '') +
      `\nStamp: ${stamp ? 'yes' : 'NO'} · NOA: ${includeNoa ? 'yes' : 'no'}` +
      '\n\nIf the browser asks, allow it to download multiple files.';
    if (!window.confirm(question)) return;
    const made = await run('Making drafts', list, async (row, packet) => {
      const state = rows[row.invoice_key];
      const to = splitEmails(state?.to ?? '').valid;
      const email = paperworkEmail(row.invoice_no, state?.invoice?.poId ?? '');
      const eml = buildEmailDraft({
        to,
        ...email,
        signatureHtml: signature.html,
        attachment: { fileName: packet.fileName, bytes: new Uint8Array(await packet.blob.arrayBuffer()) },
      });
      saveBlob(new Blob([eml], { type: 'message/rfc822' }), packet.fileName.replace(/\.pdf$/i, '.eml'));
      if (accountId !== '' && state?.invoice) {
        await logCombinedDownload({
          accountId,
          invoice: state.invoice,
          fileNames: packet.sourceNames,
          message: `Email draft to ${to.join(', ')}.`,
        }).catch(() => {});
      }
      // Browsers drop downloads that arrive all at once.
      await pause(600);
      return `Draft downloaded${packet.blob.size > LARGE_ATTACHMENT_BYTES ? ' (over 20 MB, may be rejected)' : ''}`;
    });
    setSummary((current) => current ?? {
      ok: made === list.length,
      text: `${made} of ${list.length} drafts downloaded. Open each in Outlook, check it and press Send.`,
    });
  };

  const downloadPdfs = async () => {
    if (!batch) return;
    const zip = new JSZip();
    const list = chosen;
    const made = await run('Preparing PDFs', list, async (_row, packet) => {
      zip.file(packet.fileName, packet.blob);
      return packet.stamped ? 'Stamped PDF added' : 'PDF added';
    });
    if (made === 0 || cancelRef.current) return;
    saveBlob(await zip.generateAsync({ type: 'blob' }), `Batch_${batch.info.batch_no}_packets.zip`);
    setSummary({ ok: made === list.length, text: `${made} of ${list.length} packets are in the ZIP, one PDF each.` });
  };

  if (accounts.length === 0) {
    return <div className="px-4 py-8 text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</div>;
  }

  const allSelected = batch != null && batch.invoices.length > 0 && chosen.length === batch.invoices.length;

  return (
    <div className="space-y-4 px-4 py-4">
      <form onSubmit={(e) => void find(e)} className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px]">
          <label className={labelClass}>Carrier</label>
          <select
            value={accountId}
            disabled={running}
            onChange={(e) => {
              setAccountId(Number(e.target.value));
              reset();
            }}
            className={inputClass}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Batch #</label>
          <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="134099" disabled={running} className={inputClass} />
        </div>
        <button type="submit" disabled={finding || running || !batchNo.trim()} className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60">
          {finding ? 'Searching…' : 'Show invoices'}
        </button>
      </form>

      {findError && <p className="text-sm text-red">{findError}</p>}

      {batch && (
        <>
          <p className="text-sm text-ink">
            Batch {batch.info.batch_no} · {batch.invoices.length} invoice{batch.invoices.length === 1 ? '' : 's'} ·{' '}
            {chosen.length} selected
          </p>

          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[760px] text-sm" data-no-sort>
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-widest text-label">
                  <th className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label="Select all invoices"
                      checked={allSelected}
                      disabled={running}
                      onChange={() =>
                        setSelected(allSelected ? new Set() : new Set(batch.invoices.map((i) => i.invoice_key)))
                      }
                    />
                  </th>
                  <th className="px-2 py-2">Invoice</th>
                  <th className="px-2 py-2">Broker</th>
                  <th className="px-2 py-2">Amount</th>
                  <th className="w-[38%] px-2 py-2">Send to</th>
                </tr>
              </thead>
              <tbody>
                {batch.invoices.map((row) => {
                  const key = row.invoice_key;
                  const state = rows[key];
                  const { invalid } = splitEmails(state?.to ?? '');
                  return (
                    <tr key={key} className="border-t border-border align-top">
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          aria-label={`Select invoice ${row.invoice_no}`}
                          checked={selected.has(key)}
                          disabled={running}
                          onChange={() =>
                            setSelected((current) => {
                              const next = new Set(current);
                              if (!next.delete(key)) next.add(key);
                              return next;
                            })
                          }
                        />
                      </td>
                      <td className="px-2 py-2">
                        <div className="font-semibold text-ink">#{row.invoice_no}</div>
                        {state?.invoice && <div className="text-xs text-muted">Load {state.invoice.poId || '—'}</div>}
                        <button
                          type="button"
                          disabled={running}
                          onClick={() => setStamping(row)}
                          className="text-xs text-accent hover:underline disabled:opacity-60"
                        >
                          {stamp ? 'Check stamp' : 'Place stamp'}
                        </button>
                      </td>
                      <td className="px-2 py-2 text-ink">
                        {row.customer}
                        {state?.broker && <div className="text-xs text-muted">{state.broker}</div>}
                      </td>
                      <td className="px-2 py-2 text-muted">{money(row.amount)}</td>
                      <td className="px-2 py-2">
                        <input
                          value={state?.to ?? ''}
                          disabled={running}
                          onChange={(e) => patch(key, { to: e.target.value, note: undefined })}
                          placeholder="Click “Find broker emails”"
                          aria-label={`Send invoice ${row.invoice_no} to`}
                          className="w-full rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                        />
                        {invalid.length > 0 && <p className="mt-1 text-xs text-red">Not an email address: {invalid.join(', ')}</p>}
                        {state?.note && (
                          <p className={`mt-1 text-xs ${state.note.ok ? 'text-green' : 'text-red'}`}>{state.note.text}</p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              disabled={running || chosen.length === 0}
              onClick={() => setStamping(chosen[0])}
              className={secondary}
            >
              {stamp ? 'Edit stamp' : 'Stamp all invoices'}
            </button>
            {stamp && (
              <span className="flex items-center gap-2 text-xs text-green">
                ✓ Stamp in the same spot on page 1 of every invoice
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setStamp(null)}
                  className="text-muted underline hover:text-red"
                >
                  Remove
                </button>
              </span>
            )}
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={includeNoa} disabled={running} onChange={(e) => setIncludeNoa(e.target.checked)} />
              Include NOA
            </label>
          </div>

          {signature.row}

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={running || chosen.length === 0} onClick={() => void findEmails()} className={secondary}>
              Find broker emails
            </button>
            <button
              type="button"
              disabled={running || ready.length === 0}
              onClick={() => void createDrafts()}
              className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
            >
              Create {ready.length} email draft{ready.length === 1 ? '' : 's'}
            </button>
            <button type="button" disabled={running || chosen.length === 0} onClick={() => void downloadPdfs()} className={secondary}>
              Download selected PDFs (ZIP)
            </button>
          </div>

          {progress && (
            <div className="flex items-center gap-3 text-sm text-muted">
              <span>
                {progress.what}… {progress.done} of {progress.total}
              </span>
              <button type="button" onClick={() => (cancelRef.current = true)} className="text-xs underline hover:text-red">
                Stop
              </button>
            </div>
          )}
          {summary && <p className={`text-sm ${summary.ok ? 'text-green' : 'text-red'}`}>{summary.text}</p>}
        </>
      )}

      {stamping && (
        <StampModal
          key={stamping.invoice_key}
          title={`Stamp for all invoices (showing #${stamping.invoice_no})`}
          initialPlacement={stamp ?? loadStampPlacement()}
          loadPacket={async () => (await packetFor(stamping, null, null)).blob}
          onConfirm={(placement) => {
            saveStampPlacement(placement);
            setStamp(placement);
            setStamping(null);
          }}
          onCancel={() => setStamping(null)}
        />
      )}
    </div>
  );
}
