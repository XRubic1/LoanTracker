import { useState, useEffect } from 'react';
import type { Loan } from '@/types';
import { Modal, onWholePage } from '@/components/Modal';
import { errorMessage } from '@/lib/errorMessage';
import { Icon, IconButton, Tile } from '@/components/modalParts';
import { EditLoanModal } from '@/components/modals/EditLoanModal';
import { InstallmentPaymentsList } from '@/components/InstallmentPaymentsList';
import { getInstallmentPayments } from '@/lib/loanPaymentActions';
import { WEEKDAY_LABELS, WEEKDAY_ORDER, fmt, fmtDate, getLoanInstallmentAmount, getLoanOpenInstallmentRemaining, getLoanRemaining, getScheduleDueDateOnly } from '@/lib/utils';

interface LoanDetailModalProps {
  loan: Loan | null;
  open: boolean;
  onClose: () => void;
  onMarkPaid: () => void;
  onReverse: () => void;
  onDelete: () => void;
  /** Toggle whether this loan is hidden from the dashboard lists. */
  onToggleHidden: (hidden: boolean) => void;
  /** Run destructive action only when the current user is the account admin. */
  runIfAccountAdmin: (action: () => void) => void;
  isAccountAdmin: boolean;
  onCloseLoan: () => void;
  onUpdateInstallmentNote: (index: number, note: string) => void;
  /** When set, posts paymentAmount toward the open installment (partial / full / overpay). */
  onCloseInstallmentWithNote?: (
    index: number,
    note: string,
    paidDate: string,
    paymentAmount: number
  ) => Promise<void>;
  /** Update the paid date for an already-closed installment. */
  onUpdatePaymentDate?: (index: number, date: string) => Promise<void>;
  /** Set (or clear with null) the weekday this loan is deducted. */
  onUpdateDeductionDay?: (day: number | null) => Promise<void>;
  /** Save corrected loan details (client, amounts, schedule). Shows an Edit button when set. */
  onEditLoan?: (loan: Loan) => Promise<Loan>;
}

const WEEKDAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Small note icon (click to open installment popup) */
function NoteIcon({ hasNote, onClick }: { hasNote: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="shrink-0 w-7 h-7 rounded-md flex items-center justify-center text-muted2 hover:bg-accent/10 hover:text-accent transition-colors"
      title={hasNote ? 'View or edit note' : 'Add note'}
      aria-label="Note"
    >
      {hasNote ? (
        <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
          <path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm4 18H6V4h7v5h5v11zm-2-9H8v2h8v-2zm0 4H8v2h8v-2z" />
        </svg>
      ) : (
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
          <path strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
        </svg>
      )}
    </button>
  );
}

export function LoanDetailModal({
  loan,
  open,
  onClose,
  onMarkPaid,
  onReverse,
  onDelete,
  onToggleHidden,
  runIfAccountAdmin,
  isAccountAdmin,
  onCloseLoan,
  onUpdateInstallmentNote,
  onCloseInstallmentWithNote,
  onUpdatePaymentDate,
  onUpdateDeductionDay,
  onEditLoan,
}: LoanDetailModalProps) {
  const [editOpen, setEditOpen] = useState(false);
  const [selectedInstallmentIndex, setSelectedInstallmentIndex] = useState<number | null>(null);
  const [popupNote, setPopupNote] = useState('');
  const [popupCloseDate, setPopupCloseDate] = useState('');
  const [popupAmount, setPopupAmount] = useState('');
  const [popupError, setPopupError] = useState<string | null>(null);
  const [popupSubmitting, setPopupSubmitting] = useState(false);

  const todayStr = () => new Date().toISOString().split('T')[0];

  useEffect(() => {
    if (loan && selectedInstallmentIndex !== null) {
      const notes = loan.paymentNotes ?? [];
      // Open installment: blank note for this payment only (avoid re-posting
      // prior auto "Partial $X on DATE" lines). Paid slots: edit existing note.
      if (selectedInstallmentIndex === loan.paidCount) {
        setPopupNote('');
      } else {
        setPopupNote(notes[selectedInstallmentIndex] ?? '');
      }
      const existingPaidDate = loan.paymentDates?.[selectedInstallmentIndex];
      setPopupCloseDate(existingPaidDate ?? todayStr());
      setPopupError(null);
      if (selectedInstallmentIndex === loan.paidCount) {
        const rem = getLoanOpenInstallmentRemaining(loan);
        setPopupAmount(String(rem > 0 ? rem : loan.installment));
      } else {
        setPopupAmount('');
      }
    }
  }, [loan, selectedInstallmentIndex]);

  if (!loan) return null;

  const remaining = getLoanRemaining(loan);
  const isFullyPaid = loan.paidCount >= loan.totalInstallments;
  const canReverse =
    loan.paidCount > 0 ||
    (Number(loan.partialPaidAmount ?? 0) || 0) > 0 ||
    (loan.installmentPayments?.[loan.paidCount]?.length ?? 0) > 0;
  const notes = loan.paymentNotes ?? [];
  const openPartial = Number(loan.partialPaidAmount ?? 0) || 0;

  const handleDelete = () => {
    runIfAccountAdmin(() => {
      if (!window.confirm('Delete this loan?')) return;
      onDelete();
    });
  };

  const handleReverse = () => {
    runIfAccountAdmin(() => onReverse());
  };

  const handleCloseLoan = () => {
    if (!window.confirm('Mark this loan as fully paid (close it)?')) return;
    onCloseLoan();
  };

  const openInstallmentPopup = (index: number) => {
    setSelectedInstallmentIndex(index);
    // Blank for open installment payments; keep existing text when editing paid notes.
    setPopupNote(index === loan.paidCount ? '' : (notes[index] ?? ''));
  };

  const closeInstallmentPopup = () => {
    setSelectedInstallmentIndex(null);
  };

  /** Post payment toward the next unpaid installment (partial / full / overpay). */
  const handleCloseInstallment = async () => {
    if (selectedInstallmentIndex === null) return;

    if (selectedInstallmentIndex < loan.paidCount) {
      const msg = `Installment #${selectedInstallmentIndex + 1} is already fully paid. Nothing left to post on this installment.`;
      setPopupError(msg);
      window.alert(msg);
      return;
    }

    if (selectedInstallmentIndex !== loan.paidCount) {
      onUpdateInstallmentNote(selectedInstallmentIndex, popupNote.trim());
      closeInstallmentPopup();
      return;
    }

    const amountNum = popupAmount.trim() ? parseFloat(popupAmount) : NaN;
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setPopupError('Enter a payment amount greater than 0.');
      return;
    }

    setPopupSubmitting(true);
    setPopupError(null);
    try {
      if (onCloseInstallmentWithNote) {
        await onCloseInstallmentWithNote(
          selectedInstallmentIndex,
          popupNote.trim(),
          popupCloseDate || todayStr(),
          amountNum
        );
      } else {
        onUpdateInstallmentNote(selectedInstallmentIndex, popupNote.trim());
        await onMarkPaid();
      }
      closeInstallmentPopup();
    } catch (err) {
      setPopupError(errorMessage(err));
    } finally {
      setPopupSubmitting(false);
    }
  };

  const handleSaveNoteOnly = () => {
    if (selectedInstallmentIndex === null) return;
    onUpdateInstallmentNote(selectedInstallmentIndex, popupNote.trim());
    closeInstallmentPopup();
  };

  const handleSaveDate = async () => {
    if (selectedInstallmentIndex === null || !onUpdatePaymentDate || !popupCloseDate) return;
    await onUpdatePaymentDate(selectedInstallmentIndex, popupCloseDate);
  };

  const selectedIsPaid = selectedInstallmentIndex !== null && selectedInstallmentIndex < loan.paidCount;

  const isInstallmentPopupOpen = selectedInstallmentIndex !== null;
  const selectedIsNextUnpaid = selectedInstallmentIndex === loan.paidCount;

  /** Open print-friendly loan details in a new window with TRUFUNDING LLC as provider. */
  const handlePrint = () => {
    const printDate = new Date().toLocaleDateString('en-US', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    const rows = Array.from({ length: loan.totalInstallments }, (_, i) => {
      const dueStr = getScheduleDueDateOnly(loan.startDate, i, loan.freqDays ?? 7);
      const [sy, sm, sd] = dueStr.split('-').map(Number);
      const scheduledStr = new Date(sy, sm - 1, sd).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      const actualStr = loan.paymentDates?.[i]
        ? new Date(loan.paymentDates[i]).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : '—';
      const noteStr = (notes[i] ?? '').trim() || '—';
      const status = i < loan.paidCount ? 'Paid' : i === loan.paidCount ? 'Next' : 'Pending';
      return `<tr>
        <td>${i + 1}</td>
        <td>${scheduledStr}</td>
        <td>${actualStr}</td>
        <td>${fmt(loan.installment)}</td>
        <td>${status}</td>
        <td style="max-width:200px;word-break:break-word">${noteStr.replace(/</g, '&lt;')}</td>
      </tr>`;
    }).join('');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Loan Details — ${loan.client} (${loan.ref})</title>
  <style>
    body { font-family: system-ui, sans-serif; padding: 24px; color: #1a1a1a; font-size: 13px; }
    .provider { font-size: 18px; font-weight: 700; margin-bottom: 4px; }
    .sub { font-size: 11px; color: #666; margin-bottom: 20px; }
    h2 { font-size: 16px; margin: 20px 0 12px; border-bottom: 1px solid #ddd; padding-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
    th, td { border: 1px solid #ddd; padding: 8px 10px; text-align: left; }
    th { background: #f5f5f5; font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
    .summary-table td:first-child { color: #666; width: 140px; }
    .summary-table td:last-child { font-weight: 600; }
    .footer { margin-top: 24px; font-size: 11px; color: #666; }
  </style>
</head>
<body>
  <div class="provider">TRUFUNDING LLC</div>
  <div class="sub">Loan details — printed ${printDate}</div>

  <h2>Loan summary</h2>
  <table class="summary-table">
    <tr><td>Client</td><td>${loan.client}</td></tr>
    <tr><td>Reference</td><td>${loan.ref || '—'}</td></tr>
    <tr><td>Total loan</td><td>${fmt(loan.total)}</td></tr>
    <tr><td>Installment amount</td><td>${fmt(loan.installment)}</td></tr>
    <tr><td>Total installments</td><td>${loan.totalInstallments}</td></tr>
    <tr><td>Paid</td><td>${loan.paidCount}</td></tr>
    <tr><td>Remaining balance</td><td>${fmt(remaining)}</td></tr>
    <tr><td>Start date</td><td>${new Date(loan.startDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td></tr>
    ${loan.note ? `<tr><td>Loan note</td><td>${loan.note.replace(/</g, '&lt;')}</td></tr>` : ''}
  </table>

  <h2>Installments & notes</h2>
  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Scheduled date</th>
        <th>Paid date</th>
        <th>Amount</th>
        <th>Status</th>
        <th>Note</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>

  <div class="footer">TRUFUNDING LLC — Loan reference: ${loan.ref || loan.client}</div>
</body>
</html>`;

    const w = window.open('', '_blank');
    if (w) {
      w.document.write(html);
      w.document.close();
      w.focus();
      setTimeout(() => {
        w.print();
        w.close();
      }, 250);
    }
  };

  const field = 'w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-[13px] text-ink outline-none transition-colors focus:border-accent';
  const share = loan.totalInstallments > 0 ? Math.min(100, (loan.paidCount / loan.totalInstallments) * 100) : 0;
  const hidden = loan.hidden ?? false;
  const popupDue = (() => {
    if (selectedInstallmentIndex === null) return null;
    const dueStr = getScheduleDueDateOnly(loan.startDate, selectedInstallmentIndex, loan.freqDays ?? 7);
    const [sy, sm, sd] = dueStr.split('-').map(Number);
    return fmtDate(new Date(sy, sm - 1, sd));
  })();

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={loan.client}
        subtitle={
          <>
            <span className="font-mono">{loan.ref}</span>
            {isFullyPaid && (
              <span className="inline-flex items-center gap-1 rounded-full bg-green/10 px-2 py-0.5 text-[11px] font-medium text-green">
                <Icon.check className="h-3 w-3" />
                Paid
              </span>
            )}
            {hidden && (
              <span className="inline-flex items-center gap-1 rounded-full bg-border/60 px-2 py-0.5 text-[11px] text-muted2">
                <Icon.eyeOff className="h-3 w-3" />
                Hidden
              </span>
            )}
          </>
        }
        panelClassName="panel-surface rounded-2xl p-5 w-[480px] max-w-[95vw] max-h-[92vh] overflow-y-auto scrollable"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-3 rounded-xl bg-surface p-3.5">
              <div className="mb-1 flex items-center gap-1.5 text-muted" title="Remaining balance">
                <Icon.coins />
                <span className="text-[10px] font-medium uppercase tracking-widest">Remaining</span>
              </div>
              <div className="font-mono text-[26px] font-semibold leading-none tabular-nums text-accent">{fmt(remaining)}</div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border" title={`${loan.paidCount} of ${loan.totalInstallments} paid`}>
                <div className="h-full rounded-full bg-green transition-all" style={{ width: `${share}%` }} />
              </div>
            </div>
            <Tile icon={<Icon.dollar />} label="Total loan" value={fmt(loan.total)} />
            <Tile icon={<Icon.repeat />} label="Installment" value={fmt(loan.installment)} tone="yellow" />
            <Tile icon={<Icon.checkCircle />} label="Paid" value={`${loan.paidCount}/${loan.totalInstallments}`} tone="green" />
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5" title="Deduction day">
            <span className="flex shrink-0 items-center gap-1.5 text-muted">
              <Icon.calendar />
              <span className="text-[10px] font-medium uppercase tracking-widest">Deduction day</span>
            </span>
            {onUpdateDeductionDay ? (
              <div className="flex flex-wrap gap-1">
                {WEEKDAY_ORDER.map((d) => {
                  const active = loan.deductionDay === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => void onUpdateDeductionDay(active ? null : d)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        active ? 'bg-accent/15 text-accent' : 'bg-surface text-muted hover:text-ink'
                      }`}
                      title={active ? 'Click to clear' : `Deduct on ${WEEKDAY_FULL[d]}`}
                    >
                      {WEEKDAY_LABELS[d]}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span className="text-[13px] font-medium text-accent">{loan.deductionDay != null ? WEEKDAY_FULL[loan.deductionDay] : '—'}</span>
            )}
          </div>

          {loan.note && (
            <div className="flex items-start gap-2.5 text-[12px] text-muted2">
              <span className="mt-0.5 shrink-0 text-muted">
                <Icon.note />
              </span>
              <span className="min-w-0 break-words">{loan.note}</span>
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center gap-1.5 text-muted" title="Click an installment to see its payments, add a note or post a payment">
              <Icon.list className="h-3.5 w-3.5" />
              <span className="text-[10px] font-medium uppercase tracking-widest">Installments</span>
              <span className="text-[11px] tabular-nums">{loan.totalInstallments}</span>
            </div>
            <div className="scrollable flex max-h-[240px] flex-col gap-1 overflow-y-auto">
              {Array.from({ length: loan.totalInstallments }, (_, i) => {
                const paid = i < loan.paidCount;
                const isNext = i === loan.paidCount;
                const partialHere = isNext && openPartial > 0 ? openPartial : 0;
                const dueStr = getScheduleDueDateOnly(loan.startDate, i, loan.freqDays ?? 7);
                const [sy, sm, sd] = dueStr.split('-').map(Number);
                const scheduledDate = new Date(sy, sm - 1, sd);
                const actualDate = loan.paymentDates?.[i] ? fmtDate(loan.paymentDates[i]) : null;
                const hasNote = !!(notes[i] ?? '').trim();
                const paymentCount = getInstallmentPayments(loan, i).length;
                const slotAmount = getLoanInstallmentAmount(loan, i);
                return (
                  <div
                    key={i}
                    role="button"
                    tabIndex={0}
                    onClick={() => openInstallmentPopup(i)}
                    onKeyDown={(e) => e.key === 'Enter' && openInstallmentPopup(i)}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg bg-surface px-2.5 py-1.5 text-[13px] transition-colors hover:bg-border/60 ${paid ? 'opacity-80' : ''}`}
                  >
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                        paid ? 'bg-green/15 text-green' : isNext ? 'bg-yellow/15 text-yellow' : 'bg-border/60 text-muted'
                      }`}
                      title={paid ? 'Paid' : partialHere > 0 ? 'Partly paid' : isNext ? 'Next' : 'Pending'}
                    >
                      {paid ? <Icon.check className="h-3 w-3" /> : <span className="text-[10px] font-semibold">{i + 1}</span>}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-muted2">
                      {fmtDate(scheduledDate)}
                      {actualDate && <span className="ml-1.5 text-green">{actualDate}</span>}
                    </span>
                    {paymentCount > 0 && (
                      <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent" title={`${paymentCount} payment${paymentCount === 1 ? '' : 's'}`}>
                        ×{paymentCount}
                      </span>
                    )}
                    <span className={`shrink-0 font-mono text-[12px] tabular-nums ${partialHere > 0 ? 'text-yellow' : 'text-ink'}`}>
                      {partialHere > 0 ? `${fmt(partialHere)} / ${fmt(slotAmount)}` : fmt(slotAmount)}
                    </span>
                    <NoteIcon hasNote={hasNote || paymentCount > 0} onClick={() => openInstallmentPopup(i)} />
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <IconButton label={hidden ? 'Hidden from the dashboard lists: show it again' : 'Hide this loan from the dashboard'} onClick={() => onToggleHidden(!hidden)}>
              {hidden ? <Icon.eyeOff /> : <Icon.eye />}
            </IconButton>
            {onEditLoan && (
              <IconButton label="Edit" onClick={() => setEditOpen(true)}>
                <Icon.edit />
              </IconButton>
            )}
            <IconButton label="Print loan details" onClick={handlePrint}>
              <Icon.print />
            </IconButton>
            {isAccountAdmin && (
              <IconButton label="Delete" tone="danger" onClick={handleDelete}>
                <Icon.trash />
              </IconButton>
            )}
            <span className="flex-1" />
            {isAccountAdmin && (
              <IconButton label="Reverse the last payment" onClick={handleReverse} disabled={!canReverse}>
                <Icon.undo />
              </IconButton>
            )}
            {!isFullyPaid && (
              <IconButton label="Close loan (mark fully paid)" onClick={handleCloseLoan}>
                <Icon.checkCircle />
              </IconButton>
            )}
            <button
              type="button"
              onClick={onMarkPaid}
              disabled={isFullyPaid}
              className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon.check className="h-4 w-4" />
              {isFullyPaid ? 'Paid' : 'Next paid'}
            </button>
          </div>
        </div>
      </Modal>

      {/* One installment: its payments, a note, and posting a payment */}
      {isInstallmentPopupOpen && selectedInstallmentIndex !== null && onWholePage(
        <div
          className="popup fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm"
          onClick={closeInstallmentPopup}
          role="dialog"
          aria-modal="true"
          aria-labelledby="installment-modal-title"
        >
          <div
            className="panel-surface scrollable max-h-[92vh] w-[400px] max-w-[95vw] overflow-y-auto rounded-2xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 id="installment-modal-title" className="text-[15px] font-semibold tracking-tight text-ink">
                  Installment {selectedInstallmentIndex + 1}
                </h3>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-muted2">
                  <span className="inline-flex items-center gap-1">
                    <Icon.calendar className="h-3.5 w-3.5" />
                    {popupDue}
                  </span>
                  {loan.paymentDates?.[selectedInstallmentIndex] && (
                    <span className="inline-flex items-center gap-1 text-green">
                      <Icon.check className="h-3.5 w-3.5" />
                      {fmtDate(loan.paymentDates[selectedInstallmentIndex])}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={closeInstallmentPopup}
                aria-label="Close dialog"
                title="Close"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-[var(--color-row-hover)] hover:text-ink"
              >
                <Icon.x />
              </button>
            </div>

            <InstallmentPaymentsList payments={getInstallmentPayments(loan, selectedInstallmentIndex)} compact />

            <div className="space-y-2.5">
              {selectedIsNextUnpaid && openPartial > 0 && (
                <div className="flex items-center justify-between rounded-lg bg-surface px-3 py-2 text-[12px]">
                  <span className="font-mono tabular-nums text-green" title="Already posted">
                    {fmt(openPartial)}
                  </span>
                  <span className="font-mono tabular-nums text-yellow" title="Remaining">
                    {fmt(getLoanOpenInstallmentRemaining(loan))}
                  </span>
                </div>
              )}
              <div className={`grid gap-2.5 ${selectedIsNextUnpaid ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {selectedIsNextUnpaid && (
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
                      <Icon.dollar className="h-4 w-4" />
                    </span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={popupAmount}
                      onChange={(e) => setPopupAmount(e.target.value)}
                      aria-label="Payment amount"
                      className={`${field} tabular-nums`}
                    />
                  </div>
                )}
                <div className="relative">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
                    <Icon.calendar className="h-4 w-4" />
                  </span>
                  <input type="date" value={popupCloseDate} onChange={(e) => setPopupCloseDate(e.target.value)} aria-label="Payment date" className={field} />
                </div>
              </div>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-3 text-muted">
                  <Icon.note className="h-4 w-4" />
                </span>
                <textarea
                  value={popupNote}
                  onChange={(e) => setPopupNote(e.target.value)}
                  placeholder="Note"
                  aria-label={selectedIsNextUnpaid ? 'Note for this payment' : 'Installment note'}
                  rows={2}
                  className={`${field} resize-none placeholder:text-muted`}
                />
              </div>
            </div>
            {popupError && (
              <p className="mt-2 text-[12px] text-red" role="alert">
                {popupError}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {selectedIsNextUnpaid && !isFullyPaid ? (
                <button
                  type="button"
                  onClick={() => void handleCloseInstallment()}
                  disabled={popupSubmitting}
                  className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
                >
                  <Icon.check className="h-4 w-4" />
                  {popupSubmitting ? 'Posting…' : 'Post'}
                </button>
              ) : (
                <>
                  {selectedIsPaid && onUpdatePaymentDate && (
                    <button
                      type="button"
                      onClick={() => void handleSaveDate()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-[13px] text-muted2 hover:border-accent hover:text-accent"
                    >
                      <Icon.calendar className="h-4 w-4" />
                      Save date
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveNoteOnly}
                    className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium hover:opacity-90"
                  >
                    <Icon.check className="h-4 w-4" />
                    Save note
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
      {onEditLoan && (
        <EditLoanModal open={editOpen} loan={loan} onClose={() => setEditOpen(false)} onSave={onEditLoan} />
      )}
    </>
  );
}
