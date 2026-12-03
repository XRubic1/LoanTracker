/** Per field: how often the reader extracted it from a rate con, which rate cons it missed, and reading those again. */
import { Fragment, useRef, useState } from 'react';
import type { RuleBook } from '@/lib/batchReading';
import { readBatchInvoice } from '@/lib/batchReading';
import { loadReads } from '@/lib/autoLearnDb';
import { EXTRACTION_DETAIL_SQL_FILE, EXTRACTION_SQL_FILE, recordExtractions } from '@/lib/extractionDb';
import {
  FIELDS,
  extractionOf,
  fieldStats,
  incompleteRows,
  missingRows,
  replaceRows,
  rerunRows,
  rowId,
  type ExtractionRecord,
  type ExtractionRow,
  type FieldKey,
  type FieldStat,
} from '@/lib/extractionRate';
import { ReadScansToggle } from '@/components/ReadScansToggle';
import { readScansSetting, stopOcr } from '@/lib/ocr';
import { rerunExtractions, RERUN_AT_ONCE } from '@/lib/extractionRerun';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import type { PortalAccount } from '@/lib/portalUpload';
import { KEPT_DATA } from '@/lib/profileData';
import { clearProfileData, countProfileData, CLEAR_SQL_FILE } from '@/lib/rateConProfileDb';
import { brokerKey } from '@/lib/rateConRules';
import { readInvoiceFiles } from '@/lib/readInvoiceDocs';

const action = 'border border-border bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-50';
/** The most rate cons listed under one field; the count goes on past it. */
const MOST_LISTED = 100;
const tone = (rate: number | null) => (rate == null ? 'text-muted' : rate >= 80 ? 'text-green' : rate >= 50 ? 'text-yellow' : 'text-red');
const shown = (rate: number | null) => (rate == null ? '–' : `${rate}%`);

interface Report {
  before: FieldStat[];
  after: FieldStat[];
  done: number;
  total: number;
  failed: number;
  stopped: boolean;
  error: string | null;
}

export function ExtractionFields({
  rows,
  error,
  accounts,
  rules,
  invoiceLengths,
  onRows,
  onCleared,
}: {
  rows: ExtractionRecord[] | null;
  error: string | null;
  accounts: PortalAccount[];
  rules: RuleBook;
  invoiceLengths: Record<string, number>;
  /** Rows after some were read again. */
  onRows: (rows: ExtractionRecord[]) => void;
  /** The profile was cleared. */
  onCleared: () => void;
}) {
  const [open, setOpen] = useState<FieldKey | null>(null);
  const [running, setRunning] = useState<{ done: number; total: number; failed: number; label: string } | null>(null);
  const [stopping, setStopping] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ table: string; what: string; rows: number }[] | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const stop = useRef(false);
  /** What the run reads with: the rules as they stand when it starts. */
  const latest = useRef({ rules, invoiceLengths, accounts });
  latest.current = { rules, invoiceLengths, accounts };

  const busy = running != null;
  const stats = rows ? fieldStats(rows) : [];
  const incomplete = rows ? incompleteRows(rows) : [];
  const undetailed = rows ? rows.filter((r) => !r.detailed).length : 0;
  const clientOf = (r: ExtractionRecord) => r.clientName || accounts.find((a) => a.id === r.accountId)?.label || `#${r.accountId}`;

  const rerun = async (chosen: ExtractionRecord[], label: string) => {
    if (!rows || chosen.length === 0 || busy) return;
    stop.current = false;
    setStopping(false);
    setReport(null);
    setRunError(null);
    setCleared(false);
    setRunning({ done: 0, total: chosen.length, failed: 0, label });
    const before = fieldStats(rows);
    // Rows saved before the invoice number was kept: the ledger of reads has it.
    const numbers = new Map<string, string>();
    for (const id of new Set(chosen.filter((r) => !r.invoiceNo).map((r) => r.accountId))) {
      for (const read of await loadReads(id).catch(() => [])) numbers.set(`${read.accountId}:${read.invoiceKey}`, read.invoiceNo);
    }
    const result = await rerunExtractions(chosen, {
      stopped: () => stop.current,
      onProgress: (p) => setRunning({ ...p, label }),
      save: (row) => recordExtractions([row]),
      read: async (rec): Promise<ExtractionRow | null> => {
        const { rules: book, invoiceLengths: lengths, accounts: list } = latest.current;
        const carrier = list.find((a) => a.id === rec.accountId)?.label ?? rec.clientName ?? '';
        const invoiceNo = rec.invoiceNo || numbers.get(rowId(rec)) || '';
        const who = {
          accountId: rec.accountId,
          invoiceKey: rec.invoiceKey,
          brokerKey: rec.brokerKey || brokerKey(rec.brokerName),
          brokerName: rec.brokerName,
          invoiceNo,
          clientName: carrier,
        };
        // Documents already downloaded are used again where they were kept.
        const { result: read } = await readInvoiceFiles(rec.accountId, { invoiceKey: rec.invoiceKey, invoiceNo }, { reuse: true, ocr: readScansSetting() });
        if (read.kind === 'failed') return null;
        if (read.kind === 'skipped') return extractionOf(who, null);
        const pages = markInvoicePages(read.pages, lengths[carrierKey(carrier)] ?? 1);
        return extractionOf(who, readBatchInvoice(pages, rec.brokerName, carrier, book, ''));
      },
    });
    void stopOcr();
    const next = replaceRows(rows, result.fresh);
    onRows(next);
    setReport({
      before,
      after: fieldStats(next),
      done: result.done,
      total: result.total,
      failed: result.failed,
      stopped: result.stopped,
      error: result.error,
    });
    setRunning(null);
    setStopping(false);
  };

  const askClear = async () => {
    setClearError(null);
    try {
      setConfirm(await countProfileData());
    } catch (err) {
      setClearError(err instanceof Error ? err.message : 'Could not count the profile data');
    }
  };
  const doClear = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await clearProfileData();
      setConfirm(null);
      setReport(null);
      setCleared(true);
      onCleared();
    } catch (err) {
      setClearError(err instanceof Error ? err.message : 'Could not clear the profile data');
    }
    setClearing(false);
  };

  const heading = 'mb-1 text-[10px] font-medium uppercase tracking-widest text-label';
  const total = rows?.length ?? 0;

  return (
    <div className="space-y-3">
      <h4 className={heading}>Extraction rate per field</h4>
      {error ? (
        <p className="text-xs text-muted">
          {error}
          {(error.includes(EXTRACTION_SQL_FILE) || error.includes(EXTRACTION_DETAIL_SQL_FILE)) && ' Then press Refresh.'}
        </p>
      ) : !rows ? (
        <p className="text-xs text-muted">Loading…</p>
      ) : total === 0 ? (
        <p className="text-xs text-muted">
          {cleared ? 'Cleared. ' : ''}None yet. It fills in as batches are checked and Auto-learn runs read invoices.
        </p>
      ) : (
        <>
          <p className="max-w-[640px] text-xs text-muted">
            {total} rate cons. A field counts as extracted when the reader found it; for pickup and delivery details, when every stop had
            it. A rate con is read completely when it has the carrier, broker, load number, email domain, rate, and a pickup and delivery
            place; dates, times and reference numbers are shown below but do not count. Scans with no text count against every field. Invoices whose documents would not download are not counted.
            {undetailed > 0 &&
              ` ${undetailed} were read before the details below were recorded: read them again to fill those in.`}
          </p>
          <table className="w-full max-w-[760px] text-xs">
            <thead>
              <tr className="text-left text-muted">
                <th className="py-1 font-normal">Field</th>
                <th className="py-1 text-right font-normal">Rate cons</th>
                <th className="py-1 text-right font-normal">Extracted</th>
                <th className="py-1 text-right font-normal">%</th>
                <th className="py-1 pl-4 font-normal">Not extracted</th>
              </tr>
            </thead>
            <tbody>
              {stats.map((s, i) => {
                const missing = missingRows(rows, s.key);
                const again = rerunRows(rows, s.key);
                const minor = FIELDS.find((f) => f.key === s.key)?.minor;
                const firstMinor = minor && !FIELDS.find((f) => f.key === stats[i - 1]?.key)?.minor;
                return (
                  <Fragment key={s.key}>
                    {firstMinor && (
                      <tr>
                        <td colSpan={5} className="pb-1 pt-3 text-[10px] uppercase tracking-widest text-label">
                          Minor details: not counted as missing
                        </td>
                      </tr>
                    )}
                  <tr className={`border-t border-border align-top ${minor ? 'text-muted' : 'text-ink'}`}>
                    <td className="py-1">{s.label}</td>
                    <td className="py-1 text-right tabular-nums">{s.total}</td>
                    <td className="py-1 text-right tabular-nums">{s.extracted}</td>
                    <td className={`py-1 text-right tabular-nums ${tone(s.rate)}`}>{shown(s.rate)}</td>
                    <td className="py-1 pl-4">
                      <span className="inline-flex flex-wrap items-center gap-x-3">
                        {missing.length > 0 ? (
                          <button
                            type="button"
                            className="underline"
                            aria-expanded={open === s.key}
                            onClick={() => setOpen(open === s.key ? null : s.key)}
                          >
                            {open === s.key ? 'Hide' : 'Show'} {missing.length}
                          </button>
                        ) : (
                          <span className="text-muted">none</span>
                        )}
                        {again.length > 0 && (
                          <button
                            type="button"
                            className="text-accent underline disabled:opacity-50"
                            disabled={busy}
                            onClick={() => void rerun(again, s.label)}
                          >
                            Re-run these ({again.length})
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>

          {open && (
            <MissingList
              label={stats.find((s) => s.key === open)?.label ?? ''}
              rows={missingRows(rows, open)}
              clientOf={clientOf}
              onClose={() => setOpen(null)}
            />
          )}
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <ReadScansToggle disabled={busy} />
        <button
          type="button"
          className={action}
          disabled={busy || incomplete.length === 0}
          title="Read every rate con with something missing again, with the reader and taught rules as they are now"
          onClick={() => void rerun(incomplete, 'everything missing')}
        >
          Re-run extraction{incomplete.length > 0 ? ` (${incomplete.length})` : ''}
        </button>
        {busy && (
          <button type="button" className={action} disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>
            {stopping ? 'Stopping…' : 'Stop'}
          </button>
        )}
        <button type="button" className={`${action} text-red`} disabled={busy || clearing || !!confirm} onClick={() => void askClear()}>
          Clear profile data
        </button>
      </div>

      {running && (
        <div className="max-w-[520px] space-y-1" role="status">
          <div className="h-1.5 w-full bg-border" aria-hidden>
            <div className="h-full bg-accent" style={{ width: `${running.total ? (running.done / running.total) * 100 : 0}%` }} />
          </div>
          <p className="text-xs text-muted">
            Reading again ({running.label}): {running.done} of {running.total}
            {running.failed > 0 && `, ${running.failed} could not be downloaded`} · {RERUN_AT_ONCE} at a time
            {stopping && ' · finishing the ones under way'}
          </p>
        </div>
      )}
      {runError && <p className="text-xs text-red">{runError}</p>}

      {report && <RerunReport report={report} />}

      {confirm && (
        <div role="alertdialog" aria-label="Clear profile data" className="max-w-[640px] space-y-2 border border-red px-3 py-2 text-xs text-ink">
          <p className="font-medium">This permanently deletes the profile&rsquo;s saved statistics and extraction records:</p>
          <ul className="space-y-0.5">
            {confirm.map((c) => (
              <li key={c.table} className="flex justify-between gap-3">
                <span>
                  <span className="font-mono">{c.table}</span> <span className="text-muted">({c.what})</span>
                </span>
                <span className="tabular-nums">{c.rows} rows</span>
              </li>
            ))}
          </ul>
          <p className="font-medium">These are never deleted:</p>
          <ul className="list-disc pl-4 text-muted">
            {KEPT_DATA.map((k) => (
              <li key={k}>{k}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button type="button" className={`${action} text-red`} disabled={clearing} onClick={() => void doClear()}>
              {clearing ? 'Deleting…' : 'Delete these records'}
            </button>
            <button type="button" className={action} disabled={clearing} onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {clearError && (
        <p role="alert" className="text-xs text-red">
          {clearError}
          {clearError.includes(CLEAR_SQL_FILE) && (
            <span className="text-muted"> Run supabase/migrations/{CLEAR_SQL_FILE} in the Supabase SQL editor.</span>
          )}
        </p>
      )}
    </div>
  );
}

function MissingList({
  label,
  rows,
  clientOf,
  onClose,
}: {
  label: string;
  rows: ExtractionRecord[];
  clientOf: (r: ExtractionRecord) => string;
  onClose: () => void;
}) {
  return (
    <div className="max-w-[760px] space-y-1 border border-border px-3 py-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-ink">
          {label}: not extracted from {rows.length}
        </span>
        <button type="button" className="text-xs text-muted underline" onClick={onClose}>
          Close
        </button>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted">
            <th className="py-1 font-normal">Invoice</th>
            <th className="py-1 font-normal">Broker</th>
            <th className="py-1 font-normal">Client</th>
            <th className="py-1 font-normal">Read</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MOST_LISTED).map((r) => (
            <tr key={rowId(r)} className="border-t border-border text-ink">
              <td className="py-0.5 font-mono">{r.invoiceNo || `key ${r.invoiceKey}`}</td>
              <td className="py-0.5">{r.brokerName}</td>
              <td className="py-0.5">{clientOf(r)}</td>
              <td className="py-0.5 text-muted">{r.readAt ? new Date(r.readAt).toLocaleDateString() : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > MOST_LISTED && <p className="text-xs text-muted">Showing the first {MOST_LISTED} of {rows.length}.</p>}
    </div>
  );
}

function RerunReport({ report }: { report: Report }) {
  return (
    <div className="max-w-[520px] space-y-1">
      <p className="text-xs text-ink">
        {report.stopped ? 'Stopped: ' : 'Finished: '}read again {report.done - report.failed} of {report.total}
        {report.failed > 0 && `; ${report.failed} could not be downloaded or saved and keep their old result`}.
      </p>
      {report.error && <p className="text-xs text-red">{report.error}</p>}
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-muted">
            <th className="py-1 font-normal">Field</th>
            <th className="py-1 text-right font-normal">Before</th>
            <th className="py-1 text-right font-normal">After</th>
          </tr>
        </thead>
        <tbody>
          {report.after.map((a, i) => {
            const b = report.before[i]!;
            const better = a.rate != null && (b.rate == null || a.rate > b.rate);
            const worse = a.rate != null && b.rate != null && a.rate < b.rate;
            return (
              <tr key={a.key} className="border-t border-border text-ink">
                <td className="py-0.5">{a.label}</td>
                <td className="py-0.5 text-right tabular-nums text-muted">{shown(b.rate)}</td>
                <td className={`py-0.5 text-right tabular-nums ${better ? 'text-green' : worse ? 'text-red' : ''}`}>{shown(a.rate)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
