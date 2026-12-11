import { useEffect, useState } from 'react';
import type { AaaDue } from '@/types';
import { Modal } from '@/components/Modal';
import { Icon, IconButton } from '@/components/modalParts';
import { aaaDuePaid, aaaDueRemaining, aaaDueStatus, dayLabel, sortedDeductions, weekLabel } from '@/lib/aaaDues';
import { fmt } from '@/lib/utils';

interface AaaDueModalProps {
  due: AaaDue | null;
  open: boolean;
  onClose: () => void;
  onPost: (due: AaaDue, deduction: { amount: number; date: string; note?: string }) => Promise<{ closed: boolean }>;
  onDelete?: (id: number) => Promise<void>;
}

const todayStr = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};


/** Post a full or partial deduction toward a weekly AAA payment; shows every deduction by day. */
export function AaaDueModal({ due, open, onClose, onPost, onDelete }: AaaDueModalProps) {
  const [amountStr, setAmountStr] = useState('');
  const [date, setDate] = useState(todayStr);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  const dueId = due?.id;
  const remaining = due ? aaaDueRemaining(due) : 0;

  useEffect(() => {
    if (!open || !due) return;
    setAmountStr(remaining > 0 ? String(remaining) : '');
    setDate(todayStr());
    setNote('');
    setError(null);
    setConfirmingRemove(false);
    // Reset the form whenever a different payment is opened or its remaining balance changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, dueId, remaining]);

  if (!due) return null;

  const paid = aaaDuePaid(due);
  const status = aaaDueStatus(due);
  const amountNum = amountStr.trim() ? parseFloat(amountStr) : NaN;
  const valid = Number.isFinite(amountNum) && amountNum > 0;
  const isPartial = valid && amountNum + 0.009 < remaining;
  const deductions = sortedDeductions(due.deductions);

  const post = async () => {
    setError(null);
    if (!valid) return setError('Enter an amount greater than 0.');
    if (amountNum > remaining + 0.009) return setError(`That is more than the ${fmt(remaining)} still owed.`);
    setSubmitting(true);
    try {
      const { closed } = await onPost(due, {
        amount: Math.round(amountNum * 100) / 100,
        date: date || todayStr(),
        note: note.trim() || undefined,
      });
      setNote('');
      if (closed) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async () => {
    if (!onDelete) return;
    setSubmitting(true);
    try {
      await onDelete(due.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const share = due.amount > 0 ? Math.min(100, (paid / due.amount) * 100) : 0;
  const field = 'w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-[13px] text-ink outline-none transition-colors focus:border-accent';

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={due.client}
      subtitle={
        <>
          <span className="truncate">{due.payee}</span>
          <span className="inline-flex items-center gap-1">
            <Icon.calendar className="h-3.5 w-3.5" />
            {weekLabel(due.weekStart)}
          </span>
          {status === 'past_due' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-red/10 px-2 py-0.5 text-[11px] font-medium text-red">
              <Icon.alert className="h-3 w-3" />
              Past due
            </span>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-surface p-3.5">
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <div className="mb-1 flex items-center gap-1.5 text-muted" title="Left to close">
                <Icon.coins />
                <span className="text-[10px] font-medium uppercase tracking-widest">Left</span>
              </div>
              <div className="font-mono text-[26px] font-semibold leading-none tabular-nums text-accent">{fmt(remaining)}</div>
            </div>
            <div className="text-right font-mono text-[12px] leading-5 tabular-nums text-muted2">
              <div title="Amount due">{fmt(due.amount)}</div>
              {paid > 0 && (
                <div className="text-green" title="Deducted so far">
                  − {fmt(paid)}
                </div>
              )}
            </div>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-border">
            <div className="h-full rounded-full bg-green transition-all" style={{ width: `${share}%` }} />
          </div>
        </div>

        {deductions.length > 0 && (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {deductions.map((d, i) => (
              <li key={`${d.date}-${i}`} className="flex items-center gap-3 px-3 py-2 text-[12px]">
                <span className="w-24 shrink-0 text-ink">{dayLabel(d.date)}</span>
                <span className="min-w-0 flex-1 truncate text-muted">
                  {d.by === 'fuel' ? 'AAA Fuel' : ''}
                  {d.by === 'fuel' && d.note ? ' · ' : ''}
                  {d.note}
                </span>
                <span className="font-mono font-medium tabular-nums text-green">{fmt(d.amount)}</span>
              </li>
            ))}
          </ul>
        )}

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
              aria-label="Amount deducted"
              className={`${field} tabular-nums`}
            />
          </div>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
              <Icon.calendar className="h-4 w-4" />
            </span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Day" className={field} />
          </div>
          <div className="relative col-span-2">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted">
              <Icon.note className="h-4 w-4" />
            </span>
            <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note" aria-label="Note (optional)" className={field} />
          </div>
        </div>

        {error && (
          <p className="text-[12px] text-red" role="alert">
            {error}
          </p>
        )}

        {confirmingRemove ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red/40 bg-red/10 px-3 py-2">
            <span className="min-w-0 flex-1 text-[12px] text-red" title={paid > 0 ? 'Deductions already posted stay in AAA Payments.' : undefined}>
              Remove this payment?
            </span>
            <button
              type="button"
              onClick={() => setConfirmingRemove(false)}
              disabled={submitting}
              className="rounded-lg border border-border px-3 py-1 text-xs text-muted2 hover:text-ink disabled:opacity-50"
            >
              Keep
            </button>
            <button
              type="button"
              onClick={() => void remove()}
              disabled={submitting}
              className="rounded-lg bg-red px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
            >
              {submitting ? '…' : 'Remove'}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            {onDelete ? (
              <IconButton label="Remove this payment" tone="danger" onClick={() => setConfirmingRemove(true)} disabled={submitting}>
                <Icon.trash />
              </IconButton>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => void post()}
              disabled={submitting || !valid}
              className="btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-[13px] font-medium disabled:opacity-50"
            >
              <Icon.check className="h-4 w-4" />
              {submitting ? 'Posting…' : isPartial ? 'Post partial' : 'Post & close'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
