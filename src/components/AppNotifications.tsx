import { useEffect, useRef, useState } from 'react';
import type { ClientInsurance, Loan } from '@/types';
import { Modal } from '@/components/Modal';
import { fmt, getDateWeekLabel } from '@/lib/utils';
import {
  getDaysUntilCancellation,
  isClientInsuranceCancellationSoon,
  isClientInsuranceCancellationWithDate,
} from '@/lib/clientInsuranceUtils';
import { getNewClientsNeedingReview } from '@/lib/clientUtils';
import type { AaaPayment, Client } from '@/types';
import { hasActiveNotifications } from '@/lib/notificationsBanner';
import { isNewLoan } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';

interface AppNotificationsProps {
  loans: Loan[];
  clientInsurance: ClientInsurance[];
  clients?: Client[];
  /** Open issues from the automatic MOTUS check. */
  motusIssueCount?: number;
  motusLastRun?: string | null;
  onOpenMotusAutoCheck?: () => void;
  /** AAA Mega Fuel payments AAA Fuel marked as not received that this team has not dismissed yet. */
  aaaNotReceived?: AaaPayment[];
  onOpenAaaPayments?: () => void;
  onDismissAaaNotReceived?: (ids: number[]) => void;
  /** Mega Fuel deductions posted by someone else, not dismissed yet. */
  aaaDeducted?: AaaPayment[];
  onDismissAaaDeducted?: (ids: number[]) => void;
  /** Broker limits that are over (a client's limit with a broker, or the team's own limit on it): "Broker X went over the limit with client Y". */
  brokerLimitWarnings?: { text: string }[];
  onOpenBrokers?: () => void;
  /** New look: collapse the banners into a header bell with a popover. */
  compact?: boolean;
}

export function AppNotifications({
  loans,
  clientInsurance,
  clients = [],
  motusIssueCount = 0,
  motusLastRun = null,
  onOpenMotusAutoCheck,
  aaaNotReceived = [],
  onOpenAaaPayments,
  onDismissAaaNotReceived,
  aaaDeducted = [],
  onDismissAaaDeducted,
  brokerLimitWarnings = [],
  onOpenBrokers,
  compact = false,
}: AppNotificationsProps) {
  const { isPlatformAdmin } = useAuth();
  const [cancellationPopupOpen, setCancellationPopupOpen] = useState(false);
  const [newClientPopupOpen, setNewClientPopupOpen] = useState(false);

  // New-client review is team-only — never surface it on the Super Admin portal.
  const clientsForReview = isPlatformAdmin ? [] : clients;

  if (!hasActiveNotifications(loans, clientInsurance, clientsForReview, motusIssueCount, aaaNotReceived.length, aaaDeducted.length, brokerLimitWarnings.length)) {
    return null;
  }

  const visibleLoans = loans.filter((l) => !l.hidden);
  const activeLoans = visibleLoans.filter((l) => l.paidCount < l.totalInstallments);
  const newLoans = activeLoans.filter(isNewLoan);

  const cancellationWithDate = clientInsurance
    .filter(isClientInsuranceCancellationWithDate)
    .map((c) => ({ ...c, _sortDate: c.expiration_date ? new Date(c.expiration_date).getTime() : 0 }))
    .sort((a, b) => a._sortDate - b._sortDate)
    .map(({ _sortDate: _, ...c }) => c);

  const cancellationSoon = cancellationWithDate
    .filter((c) => isClientInsuranceCancellationSoon(c, 7))
    .map((c) => ({ ...c, daysUntil: getDaysUntilCancellation(c) ?? 0 }))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  const newClientsNeedingReview = getNewClientsNeedingReview(clientsForReview);

  const showCancellation = cancellationWithDate.length > 0;
  const showNewLoans = newLoans.length > 0;
  const showNewClientReview = newClientsNeedingReview.length > 0;

  const inner = (
    <>
      <div className={compact ? 'v2-notif-list' : 'w-full flex-shrink-0 flex flex-col gap-[6px] px-6 py-[10px] bg-page border-b border-divider'}>
        {aaaNotReceived.length > 0 && (
          <div className="alert-banner-warn" role="alert">
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <button
              type="button"
              onClick={onOpenAaaPayments}
              className="flex-1 min-w-0 truncate text-left"
              style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
            >
              <strong className="font-medium">AAA payment not received</strong>
              {' — '}
              {aaaNotReceived
                .slice(0, 2)
                .map((p) => `${p.client} · ${fmt(p.amount)}`)
                .join(' / ')}
              {aaaNotReceived.length > 2 ? ` +${aaaNotReceived.length - 2} more` : ''}
              {' · marked by AAA Mega Fuel'}
            </button>
            <button
              type="button"
              onClick={() => onDismissAaaNotReceived?.(aaaNotReceived.map((p) => p.id))}
              className="flex-shrink-0 text-[11px] underline opacity-80 hover:opacity-100"
              style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
            >
              Dismiss
            </button>
          </div>
        )}

        {aaaDeducted.length > 0 && (
          <div className="alert-banner-info" role="alert">
            <button
              type="button"
              onClick={onOpenAaaPayments}
              className="flex-1 min-w-0 truncate text-left"
              style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
            >
              <strong className="font-medium">Fuel deducted</strong>
              {' — '}
              {aaaDeducted
                .slice(0, 2)
                .map((p) => `${p.client} · ${fmt(p.amount)}`)
                .join(' / ')}
              {aaaDeducted.length > 2 ? ` +${aaaDeducted.length - 2} more` : ''}
            </button>
            <button
              type="button"
              onClick={() => onDismissAaaDeducted?.(aaaDeducted.map((p) => p.id))}
              className="flex-shrink-0 text-[11px] underline opacity-80 hover:opacity-100"
              style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
            >
              Dismiss
            </button>
          </div>
        )}

        {brokerLimitWarnings.length > 0 && (
          <button type="button" onClick={onOpenBrokers} className="alert-banner-warn transition-colors" role="alert">
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="flex-1 min-w-0 truncate text-left">
              <strong className="font-medium">Broker limit exceeded</strong>
              {' — '}
              {brokerLimitWarnings.slice(0, 2).map((w) => w.text).join(' / ')}
              {brokerLimitWarnings.length > 2 ? ` +${brokerLimitWarnings.length - 2} more` : ''}
            </span>
          </button>
        )}

        {motusIssueCount > 0 && (
          <button
            type="button"
            onClick={onOpenMotusAutoCheck}
            className="alert-banner-warn transition-colors"
            role="alert"
          >
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="flex-1 min-w-0 truncate">
              <strong className="font-medium">MOTUS auto-check</strong>
              {' — '}
              {motusIssueCount} issue{motusIssueCount === 1 ? '' : 's'} found
              {motusLastRun ? ` · last run ${new Date(motusLastRun).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}
            </span>
            <svg className="w-[12px] h-[12px] flex-shrink-0 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {showCancellation && (
          <button
            type="button"
            onClick={() => setCancellationPopupOpen(true)}
            className="alert-banner-warn transition-colors"
            role="alert"
          >
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="flex-1 min-w-0 truncate">
              <strong className="font-medium">
                {cancellationSoon.length > 0 ? 'Insurance cancellation upcoming' : 'Client insurance'}
              </strong>
              {' — '}
              {cancellationSoon.length > 0
                ? cancellationSoon
                    .slice(0, 2)
                    .map((c) => {
                      const d = c.expiration_date
                        ? new Date(c.expiration_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                        : 'No date';
                      return `${c.client} · ${d}, in ${c.daysUntil} day${c.daysUntil === 1 ? '' : 's'}`;
                    })
                    .join(' / ') + (cancellationSoon.length > 2 ? ` +${cancellationSoon.length - 2} more` : '')
                : `${cancellationWithDate.length} client${cancellationWithDate.length !== 1 ? 's' : ''} with cancellation date`}
            </span>
            <svg className="w-[12px] h-[12px] flex-shrink-0 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {showNewClientReview && (
          <button
            type="button"
            onClick={() => setNewClientPopupOpen(true)}
            className="alert-banner-warn transition-colors"
            role="alert"
          >
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <span className="flex-1 min-w-0 truncate">
              <strong className="font-medium">New client review</strong>
              {' — '}
              {newClientsNeedingReview
                .slice(0, 3)
                .map((c) => c.name)
                .join(', ')}
              {newClientsNeedingReview.length > 3
                ? ` +${newClientsNeedingReview.length - 3} more`
                : ''}
            </span>
            <svg className="w-[12px] h-[12px] flex-shrink-0 opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        )}

        {showNewLoans && (
          <div className="alert-banner-info" role="alert">
            <svg className="h-[14px] w-[14px] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span className="flex-1 min-w-0">
              <strong className="font-medium">{newLoans.length} new loan{newLoans.length !== 1 ? 's' : ''}</strong>
              {' — first installment due soon · '}
              {newLoans.map((l, i) => {
                const weekLabel = getDateWeekLabel(l.startDate);
                const isThisWeek = weekLabel === 'this_week';
                return (
                  <span key={l.id}>
                    {i > 0 && ', '}
                    {l.client}
                    <span
                      className={
                        isThisWeek ? 'alert-week-badge' : 'alert-week-badge alert-week-badge--next'
                      }
                    >
                      {isThisWeek ? 'THIS WEEK' : 'NEXT WEEK'}
                    </span>
                  </span>
                );
              })}
            </span>
          </div>
        )}
      </div>

      {showNewClientReview && (
        <Modal
          open={newClientPopupOpen}
          onClose={() => setNewClientPopupOpen(false)}
          title="New clients — review required"
        >
          <p className="text-[13px] text-muted2 mb-3">
            These clients passed the verification period. Open them on the Clients tab to mark reviewed or extend.
          </p>
          <ul className="space-y-2 max-h-[50vh] overflow-y-auto">
            {newClientsNeedingReview.map((c) => (
              <li
                key={c.id}
                className="flex justify-between items-center py-2 border-b border-divider text-[13px]"
              >
                <span className="font-medium">{c.name}</span>
              </li>
            ))}
          </ul>
          <div className="flex justify-end pt-4">
            <button
              type="button"
              onClick={() => setNewClientPopupOpen(false)}
              className="py-1.5 px-3.5 rounded-lg border border-border text-muted2 text-xs font-medium hover:border-accent hover:text-accent"
            >
              Close
            </button>
          </div>
        </Modal>
      )}

      {showCancellation && (
        <Modal
          open={cancellationPopupOpen}
          onClose={() => setCancellationPopupOpen(false)}
          title="Clients with cancellation (by date, oldest first)"
        >
          <div className="max-h-[70vh] overflow-y-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th className="text-[10px] text-label uppercase tracking-widest py-2 pr-3 text-left border-b border-border">
                    Client
                  </th>
                  <th className="text-[10px] text-label uppercase tracking-widest py-2 pr-3 text-left border-b border-border">
                    MC
                  </th>
                  <th className="text-[10px] text-label uppercase tracking-widest py-2 pr-3 text-left border-b border-border">
                    Cancellation
                  </th>
                </tr>
              </thead>
              <tbody>
                {cancellationWithDate.map((c) => (
                  <tr key={c.id} className="border-b border-divider">
                    <td className="py-1.5 pr-2 font-medium">{c.client}</td>
                    <td className="py-1.5 pr-2 font-mono">{c.mc}</td>
                    <td className="py-1.5 pr-2 font-mono text-muted2">
                      {c.expiration_date
                        ? new Date(c.expiration_date).toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end pt-3">
            <button
              type="button"
              onClick={() => setCancellationPopupOpen(false)}
              className="py-1.5 px-3.5 rounded-lg border border-border text-muted2 text-xs font-medium hover:border-accent hover:text-accent"
            >
              Close
            </button>
          </div>
        </Modal>
      )}
    </>
  );
  return compact ? <BellShell>{inner}</BellShell> : inner;
}

/** Bell button with an unread count; opens the banner list in a rounded popover. */
function BellShell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const n = root.current?.querySelector('.v2-notif-list')?.querySelectorAll(':scope > [role="alert"], :scope > .alert-banner-info').length ?? 0;
    setCount(n);
  });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="v2-notif" ref={root}>
      <button type="button" className="v2-bell" aria-label="Notifications" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 01-3.4 0" /></svg>
        {count > 0 && <span className="v2-bell__count">{count}</span>}
      </button>
      <div className="v2-notif-pop" data-open={open ? '1' : '0'}>{children}</div>
    </div>
  );
}
