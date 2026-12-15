import { useState, useEffect } from 'react';
import type { Loan } from '@/types';
import { Modal } from '@/components/Modal';
import { errorMessage } from '@/lib/errorMessage';
import { Icon } from '@/components/modalParts';
import { InstallmentPaymentsList } from '@/components/InstallmentPaymentsList';
import { getInstallmentPayments } from '@/lib/loanPaymentActions';
import {
  fmt,
  fmtDate,
  getLoanBasePerInstallment,
  getLoanFeePerInstallment,
  getLoanInstallmentAmount,
  getLoanOpenInstallmentRemaining,
  scheduleDueDateToLocalDate,
} from '@/lib/utils';

/** Modal: post a payment toward the next open installment (partial, full, or overpay). */
interface CloseInstallmentModalProps {
  loan: Loan | null;
  open: boolean;
  onClose: () => void;
  /**
   * Posts paymentAmount toward the open installment.
   * paidDate is YYYY-MM-DD (default today). Parent should run buildPostInstallmentPayment.
   */
  onCloseInstallment: (note: string, paidDate: string, paymentAmount: number) => Promise<void>;
}

export function CloseInstallmentModal({
  loan,
  open,
  onClose,
  onCloseInstallment,
}: CloseInstallmentModalProps) {
  const [note, setNote] = useState('');
  const [closeDate, setCloseDate] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const todayStr = () => new Date().toISOString().split('T')[0];
  const index = loan ? loan.paidCount : 0;

  useEffect(() => {
    if (loan && open) {
      // Always start blank — do not prefill with existing installment notes.
      // Those include auto "Partial $X on DATE" lines; resubmitting them
      // compounds notes on every payment.
      setNote('');
      setCloseDate(todayStr());
      setLocalError(null);
      const remaining = getLoanOpenInstallmentRemaining(loan);
      setAmountStr(remaining > 0 ? String(remaining) : String(loan.installment));
    }
  }, [loan, index, open]);

  if (!loan) return null;

  const alreadyPartial = Number(loan.partialPaidAmount ?? 0) || 0;
  const remainingDue = getLoanOpenInstallmentRemaining(loan);
  const creatingNextWeek = loan.paidCount >= loan.totalInstallments;
  const displayIndex = creatingNextWeek ? loan.totalInstallments : index;
  const scheduledDate = scheduleDueDateToLocalDate(
    loan.startDate,
    displayIndex,
    loan.freqDays ?? 7
  );
  const installmentDueLabel = creatingNextWeek
    ? loan.installment
    : getLoanInstallmentAmount(loan, index);

  const amountNum = amountStr.trim() ? parseFloat(amountStr) : NaN;
  const amountValid = Number.isFinite(amountNum) && amountNum > 0;

  const handlePostPayment = async () => {
    setLocalError(null);
    if (!amountValid) {
      setLocalError('Enter a payment amount greater than 0.');
      return;
    }
    setSubmitting(true);
    try {
      await onCloseInstallment(note.trim(), closeDate || todayStr(), amountNum);
      onClose();
    } catch (err) {
      setLocalError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const field = 'w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-[13px] text-ink outline-none transition-colors focus:border-accent';
  const left = creatingNextWeek ? loan.installment : remainingDue;
  const share = alreadyPartial > 0 && installmentDueLabel > 0 ? Math.min(100, (alreadyPartial / installmentDueLabel) * 100) : 0;
  const hasFee = loan.factoringFee != null && loan.factoringFee > 0;
  const isPartial = amountValid && amountNum + 0.009 < remainingDue && !creatingNextWeek;
  const isOver = amountValid && amountNum > remainingDue + 0.009 && !creatingNextWeek;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={loan.client}
      subtitle={
        <>
          <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted2">
            {creatingNextWeek ? `New #${loan.totalInstallments + 1}` : `#${index + 1} / ${loan.totalInstallments}`}
          </span>
          <span className="inline-flex items-center gap-1">
            <Icon.calendar className="h-3.5 w-3.5" />
            {fmtDate(scheduledDate)}
          </span>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-surface p-3.5">
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="mb-1 flex items-center gap-1.5 text-muted" title="Remaining to close">
                <Icon.coins />
                <span className="text-[10px] font-medium uppercase tracking-widest">Remaining</span>
              </div>
              <div className="font-mono text-[26px] font-semibold leading-none tabular-nums text-accent">{fmt(left)}</div>
            </div>
            <div className="text-right font-mono text-[12px] leading-5 tabular-nums text-muted2">
              <div
                title={
                  hasFee
                    ? `Installment due: ${fmt(getLoanBasePerInstallment(loan))} + ${fmt(getLoanFeePerInstallment(loan))} factoring fee`
                    : 'Installment due'
                }
              >
                {fmt(installmentDueLabel)}
              </div>
              {alreadyPartial > 0 && (
                <div className="text-green" title="Already posted">
                  − {fmt(alreadyPartial)}
                </div>
              )}
            </div>
          </div>
          {share > 0 && (
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border">
              <div className="h-full rounded-full bg-green transition-all" style={{ width: `${share}%` }} />
            </div>
          )}
        </div>

        {!creatingNextWeek && <InstallmentPaymentsList payments={getInstallmentPayments(loan, index)} compact />}

        <div className="grid grid-cols-2 gap-2.5">
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
              <Icon.dollar className="h-4 w-4" />
            </span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              aria-label="Payment amount"
              title="Less than the remaining amount leaves the installment open. More closes it and the difference goes to the next installment."
              className={`${field} tabular-nums`}
            />
          </div>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
              <Icon.calendar className="h-4 w-4" />
            </span>
            <input type="date" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} aria-label="Payment date" className={field} />
          </div>
          <div className="relative col-span-2">
            <span className="pointer-events-none absolute left-3 top-3 text-muted">
              <Icon.note className="h-4 w-4" />
            </span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note"
              aria-label="Note for this payment"
              rows={2}
              className={`${field} resize-none placeholder:text-muted`}
            />
          </div>
        </div>

        {(isPartial || isOver) && (
          <p className="flex items-center gap-1.5 text-[12px] text-muted2">
            <Icon.alert className="h-3.5 w-3.5" />
            {isPartial ? `${fmt(remainingDue - amountNum)} stays open` : `${fmt(amountNum - remainingDue)} goes to the next installment`}
          </p>
        )}

        {localError && (
          <p className="text-[12px] text-red" role="alert">
            {localError}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handlePostPayment()}
            disabled={submitting || !amountValid}
            className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon.check className="h-4 w-4" />
            {submitting ? 'Posting…' : isPartial ? 'Post partial' : 'Post'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
