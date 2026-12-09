/** The AI summary of an aging invoice: newest first, suggested categories to approve by hand, and the earlier summaries. */
import { useEffect, useState } from 'react';
import { loadSummaryHistory, setInvoiceCategories, type InvoiceCategory, type SummaryRecord } from '@/lib/agingInvoicesApi';
import type { ListRow } from '@/lib/agingInvoices';
import { formatMoney } from '@/lib/reserveAnalysis';

const niceDate = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(2, 4)}` : 'unknown');
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
const STATUS = { open: 'Open, unpaid', partially_paid: 'Partially paid', paid: 'Paid' } as const;
const EXPECTED = { yes: 'Yes', no: 'No', unknown: 'Unknown' } as const;

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2 py-1 text-[12px]">
      <span className="text-muted">{k}</span>
      <span className="text-ink">{children}</span>
    </div>
  );
}

function Summary({ rec, row, categories, onApplied, canApply }: { rec: SummaryRecord; row: ListRow; categories: InvoiceCategory[]; onApplied: (ids: number[]) => void; canApply: boolean }) {
  const s = rec.summary;
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apply = async (id: number) => {
    setBusy(id);
    setError(null);
    try {
      onApplied((await setInvoiceCategories(row.accountId, row.invoiceKey, [id], [])).categoryIds);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply.');
    } finally {
      setBusy(null);
    }
  };
  const suggestions = s.suggestedCategories.filter((c) => categories.some((x) => x.id === c.id));
  return (
    <div className="divide-y divide-[rgba(128,128,128,0.16)]">
      <Row k="Last note">{niceDate(s.lastNoteDate)}{s.noteCount ? ` · ${s.noteCount} note${s.noteCount === 1 ? '' : 's'}` : ''}</Row>
      <Row k="What is wrong">{s.whatIsWrong}</Row>
      <Row k="With the broker">{s.brokerSituation}</Row>
      <Row k="Payment expected">{EXPECTED[s.paymentExpected]} <span className="text-muted">· {s.paymentExpectedBasis}</span></Row>
      <Row k="Pay date confirmed">{s.paymentDateConfirmed ? `Yes, ${niceDate(s.confirmedPaymentDate)}` : 'No'}</Row>
      <Row k="Payment status">{STATUS[s.paymentStatus]} · balance {formatMoney(s.balance)} of {formatMoney(s.amount)}</Row>
      {s.paymentStatus === 'paid' && <Row k="Paid on">{niceDate(s.actualPaymentDate)}</Row>}
      <Row k="Suggested categories">
        {suggestions.length === 0 ? (
          <span className="text-muted">none</span>
        ) : (
          <span className="flex flex-wrap gap-1.5">
            {suggestions.map((c) => {
              const has = row.categoryIds.includes(c.id);
              return (
                <button key={c.id} type="button" disabled={has || busy === c.id || !canApply} onClick={() => apply(c.id)} className={`rounded-full border px-2.5 py-0.5 text-[12px] ${has ? 'border-border text-muted' : 'border-accent text-accent hover:bg-accent/15'}`}>
                  {has ? `✓ ${c.name}` : `+ ${c.name}`}
                </button>
              );
            })}
            <span className="self-center text-[11px] text-muted">suggestions only, tap to apply</span>
          </span>
        )}
      </Row>
      {(s.confirmed.length > 0 || s.assumptions.length > 0) && (
        <Row k="Confirmed / assumed">
          <ul className="list-disc pl-4">
            {s.confirmed.map((t, i) => <li key={`c${i}`}><b className="text-green">Confirmed:</b> {t}</li>)}
            {s.assumptions.map((t, i) => <li key={`a${i}`}><b className="text-yellow">Assumption:</b> {t}</li>)}
          </ul>
        </Row>
      )}
      <div className="py-1 text-[11px] text-muted2">Generated {when(rec.createdAt)} by {rec.requestedBy || 'unknown'}{rec.model ? ` · ${rec.model}` : s.noNotes ? ' · no AI used (no notes)' : ''}</div>
      {error && <p className="text-xs text-red">{error}</p>}
    </div>
  );
}

export function InvoiceSummarySection({
  row,
  categories,
  version,
  generating,
  onGenerate,
  onCategories,
}: {
  row: ListRow;
  categories: InvoiceCategory[];
  /** Changes when a new summary was saved, so the history is read again. */
  version: number;
  generating: boolean;
  onGenerate: () => void;
  onCategories: (ids: number[]) => void;
}) {
  const [records, setRecords] = useState<SummaryRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadSummaryHistory(row.accountId, row.invoiceKey).then((r) => live && setRecords(r.summaries), (e) => live && setError(e instanceof Error ? e.message : 'Could not load the summaries.'));
    return () => {
      live = false;
    };
  }, [row.accountId, row.invoiceKey, version]);
  const [latest, ...older] = records ?? [];
  return (
    <div className="mt-3">
      <div className="flex items-center gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-label">AI summary</span>
        <button type="button" disabled={generating} onClick={onGenerate} className="rounded border border-border px-2 py-0.5 text-[11px] text-ink hover:bg-surface disabled:opacity-50">
          {generating ? 'Generating…' : latest ? 'Generate new summary' : 'Generate summary'}
        </button>
      </div>
      {error ? (
        <p className="mt-1 text-sm text-red">{error}</p>
      ) : !records ? (
        <p className="mt-1 text-sm text-muted">Loading…</p>
      ) : !latest ? (
        <p className="mt-1 text-sm text-muted">No summary yet. It is only generated when you ask for it.</p>
      ) : (
        <div className="mt-1 rounded-lg border border-border px-3 py-1">
          <Summary rec={latest} row={row} categories={categories} onApplied={onCategories} canApply />
        </div>
      )}
      {older.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-label">Previous summaries ({older.length})</summary>
          {older.map((r) => (
            <div key={r.id} className="mt-2 rounded-lg border border-border px-3 py-1 opacity-80">
              <Summary rec={r} row={row} categories={categories} onApplied={onCategories} canApply={false} />
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
