/**
 * Overview for the new look. Same data as the classic OverviewPage, laid out on one grid:
 *   KPI row  →  [ Due this week · AAA dues · Clients to watch ] + [ Insurance · Reserves · Record payment ]
 * Every card uses the same shell (V2Card) and every list is a table with aligned columns.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { Badge } from '@/components/Badge';
import { AaaDuesSection } from '@/components/AaaDuesSection';
import { AaaPaymentForm } from '@/components/AaaPaymentForm';
import { PastCancellationActions } from '@/components/InsuranceRenewalActions';
import type { UseDataResult } from '@/hooks/useData';
import {
  fmt,
  fmtDate,
  fmtDeductionDay,
  getLoanBasePerInstallment,
  getLoanFeePerInstallment,
  getLoanOpenInstallmentDue,
  getLoanOpenInstallmentRemaining,
  getLoanProviderDisplay,
  getLoanRemaining,
  getNextDueDate,
  getReserveNextDueDate,
  isDueThisWeek,
  isLoanPastDue,
  isReserveDueThisWeek,
  isReserveOverdue,
  isToday,
} from '@/lib/utils';
import {
  getDaysUntilCancellation,
  getInsuranceCancelDateForDisplay,
  insuranceNeedsVerification,
  isInsuranceCancellationStatus,
} from '@/lib/clientInsuranceUtils';
import { riskActivity, riskScore } from '@/lib/clientRisk';
import { profileFacts } from '@/lib/clientProfile';
import { isClientVerificationAlways, isNewClientInVerificationPeriod, isNewClientNeedsReview } from '@/lib/clientUtils';
import { fatalClients } from '@/lib/motusAutoCheck';
import { useMotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { useWatchRows } from '@/lib/useWatchRows';
import { useRiskWeights } from '@/lib/clientRiskWeights';
import { ClientRiskSettings } from '@/components/ClientRiskSettings';
import { nameKey } from '@/lib/watchList';
import type { Client } from '@/types';

type Props = Pick<
  UseDataResult,
  'loans' | 'reserves' | 'clientInsurance' | 'insuranceVerification' | 'addAaaPayment' | 'aaaDues' | 'addAaaDue' | 'postAaaDeduction'
> & {
  clients?: Client[];
  onDeleteAaaDue?: (id: number) => Promise<void>;
  onUpdateClientInsurance?: UseDataResult['updateClientInsuranceById'];
  onOpenCloseInstallment: (loanId: number) => void;
  onOpenCloseDeduction: (reserveId: number) => void;
  onOpenClient?: (name: string) => void;
};

/** The one card shell: title + count on the left, optional action on the right. */
function V2Card({ title, count, action, children, className = '' }: { title: string; count?: number | string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`v2-card ${className}`}>
      <header className="v2-card__head">
        <h2>{title}</h2>
        {count !== undefined && <span className="v2-count">{count}</span>}
        {action && <div className="v2-card__action">{action}</div>}
      </header>
      {children}
    </section>
  );
}

/** The sales change for the risk score from the list's short label ("Sales −46%"); null when there is no sales data. */
function salesInput(short: string | null): { falling: boolean; percent: number | null } | null {
  const m = /Sales\s*[−-]\s*(\d+)%/.exec(short ?? '');
  return m ? { falling: true, percent: -Number(m[1]) } : null;
}

function Stat({ label, value, sub, tone = 'ink' }: { label: string; value: string; sub: string; tone?: 'ink' | 'amber' | 'orange' | 'red' }) {
  return (
    <div className="v2-stat">
      <div className="v2-stat__label">{label}</div>
      <div className={`v2-stat__value v2-tone--${tone}`}>{value}</div>
      <div className="v2-stat__sub">{sub}</div>
    </div>
  );
}

export function OverviewV2({
  loans,
  reserves,
  clientInsurance = [],
  insuranceVerification = null,
  addAaaPayment,
  aaaDues = [],
  addAaaDue,
  postAaaDeduction,
  clients = [],
  onDeleteAaaDue,
  onUpdateClientInsurance,
  onOpenCloseInstallment,
  onOpenCloseDeduction,
  onOpenClient,
}: Props) {
  const [showUpcoming, setShowUpcoming] = useState(false);
  const [showAllWatch, setShowAllWatch] = useState(false);
  const [showAllCancel, setShowAllCancel] = useState(false);
  const [riskOpen, setRiskOpen] = useState(false);
  const riskWeights = useRiskWeights();
  const motus = useMotusAutoCheckContext();

  const link = (name: string) =>
    onOpenClient ? (
      <button
        type="button"
        className="v2-link"
        onClick={(e) => {
          e.stopPropagation();
          onOpenClient(name);
        }}
        onKeyDown={(e) => e.stopPropagation()}
        title={`Open ${name}`}
      >
        {name}
      </button>
    ) : (
      name
    );

  const visibleLoans = loans.filter((l) => !l.hidden);
  const activeLoans = visibleLoans.filter((l) => l.paidCount < l.totalInstallments);
  const closedCount = visibleLoans.length - activeLoans.length;
  const dueLoans = activeLoans.filter(isDueThisWeek);
  const totalOutstanding = activeLoans.reduce((s, l) => s + getLoanRemaining(l), 0);
  const weekDue = dueLoans.reduce((s, l) => s + l.installment, 0);
  const pastDueCount = dueLoans.filter(isLoanPastDue).length;
  const resWeek = reserves.filter(isReserveDueThisWeek);
  const resWeekTotal = resWeek.reduce((s, r) => s + r.amount / r.installments, 0);
  const upcoming = activeLoans
    .filter((l) => !isDueThisWeek(l))
    .map((l) => ({ l, next: getNextDueDate(l) }))
    .filter((x) => x.next)
    .sort((a, b) => a.next!.getTime() - b.next!.getTime());

  const activeLoanClients = new Set(activeLoans.map((l) => l.client.trim().toLowerCase()));
  const cancellations = clientInsurance
    .filter((c) => isInsuranceCancellationStatus(c.status))
    .map((c) => ({
      c,
      days: getDaysUntilCancellation(c),
      date: getInsuranceCancelDateForDisplay(c),
      hasLoan: activeLoanClients.has(c.client.trim().toLowerCase()),
    }))
    .sort(
      (a, b) =>
        Number((b.days ?? 0) < 0) - Number((a.days ?? 0) < 0) ||
        Number(b.hasLoan) - Number(a.hasLoan) ||
        (a.days ?? Infinity) - (b.days ?? Infinity)
    );
  const urgentCount = cancellations.filter((x) => x.days != null && x.days >= 0 && x.days <= 7).length;
  const loanRiskCount = cancellations.filter((x) => x.hasLoan).length;
  const needsVerification = clientInsurance.length > 0 && insuranceNeedsVerification(insuranceVerification);

  // Clients to watch, ranked by the same client risk score the Clients page shows.
  const watch = useWatchRows(loans, aaaDues, clientInsurance);
  const fatalNames = useMemo(
    () => new Set((motus ? fatalClients(motus.data, clientInsurance) : []).map((f) => nameKey(f.client))),
    [motus, clientInsurance]
  );
  const ranked = useMemo(() => {
    const byName = new Map(clients.map((c) => [nameKey(c.name), c]));
    return watch
      .map((r) => {
        const client = byName.get(nameKey(r.label));
        const newClient = client ? isNewClientInVerificationPeriod(client) : false;
        const activity = riskActivity({ kind: r.batch.kind, daysSince: r.batch.daysSince }, salesInput(r.salesShort), newClient);
        const risk = riskScore({
          client: { warning_note: client?.warning_note ?? null },
          facts: profileFacts(r.label, { loans, reserves, aaaDues, clientInsurance }),
          fatalAccident: fatalNames.has(nameKey(r.label)) || r.accident != null,
          needsReview: client ? isNewClientNeedsReview(client) : false,
          newClient,
          alwaysVerified: client ? isClientVerificationAlways(client) : false,
          batches: activity.batches,
          sales: activity.sales,
        });
        return { r, risk };
      })
      .sort((a, b) => b.risk.score - a.risk.score || b.r.score - a.r.score);
    // riskWeights: re-score when the points change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch, clients, loans, reserves, aaaDues, clientInsurance, fatalNames, riskWeights]);

  const WATCH_SHOWN = 6;
  const CANCEL_SHOWN = 5;
  const watchRows = showAllWatch ? ranked : ranked.slice(0, WATCH_SHOWN);
  const cancelRows = showAllCancel ? cancellations : cancellations.slice(0, CANCEL_SHOWN);

  return (
    <div className="v2-overview">
      <ClientRiskSettings open={riskOpen} onClose={() => setRiskOpen(false)} />
      {needsVerification && (
        <div className="v2-notice" role="alert">
          <span className="v2-notice__dot" aria-hidden />
          <strong>Insurance needs verification</strong>
          <span>
            not verified this week.
            {insuranceVerification?.last_checked_date && insuranceVerification?.checked_by
              ? ` Last: ${new Date(insuranceVerification.last_checked_date).toLocaleDateString('en-US')} by ${insuranceVerification.checked_by}.`
              : ''}
          </span>
        </div>
      )}

      <div className="v2-stats">
        <Stat label="Outstanding" value={fmt(totalOutstanding)} sub={`${activeLoans.length} active loans · ${closedCount} closed`} />
        <Stat label="Due this week" value={fmt(weekDue)} sub={`${dueLoans.length} payments${pastDueCount ? ` · ${pastDueCount} past due` : ''}`} tone="amber" />
        <Stat label="Reserve due" value={fmt(resWeekTotal)} sub={`${resWeek.length} deductions`} tone="orange" />
        <Stat
          label="Insurance alerts"
          value={String(cancellations.length)}
          sub={cancellations.length === 0 ? 'No pending cancellations' : `${urgentCount} within 7 days · ${loanRiskCount} with active loans`}
          tone={urgentCount > 0 ? 'red' : 'ink'}
        />
      </div>

      <div className="v2-grid">
        <div className="v2-col">
          {/* ── Due this week ── */}
          <V2Card title="Due this week" count={dueLoans.length}>
            <div className="v2-table-wrap">
              <table className="v2-table v2-table--due">
                <thead>
                  <tr>
                    <th>Client</th>
                    <th>Provider</th>
                    <th className="num">Installment</th>
                    <th className="num">Remaining</th>
                    <th className="num">Left</th>
                    <th>Day</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {dueLoans.length === 0 && (
                    <tr>
                      <td colSpan={7} className="v2-empty">No loans due this week</td>
                    </tr>
                  )}
                  {dueLoans.map((l) => {
                    const pastDue = isLoanPastDue(l);
                    const openDue = getLoanOpenInstallmentDue(l);
                    const openLeft = getLoanOpenInstallmentRemaining(l);
                    const partialPaid = Number(l.partialPaidAmount ?? 0) || 0;
                    const copyLine = `${l.client} ${l.ref} ${fmt(getLoanBasePerInstallment(l))} ( ${getLoanProviderDisplay(l)} )`;
                    return (
                      <tr
                        key={l.id}
                        role="button"
                        tabIndex={0}
                        className="v2-row--click"
                        onClick={() => onOpenCloseInstallment(l.id)}
                        onKeyDown={(e) => e.key === 'Enter' && onOpenCloseInstallment(l.id)}
                      >
                        <td data-c="client">
                          <div className="v2-strong">{link(l.client)}</div>
                          <div className="v2-sub">
                            {l.ref}
                            <CopyButton text={copyLine} label="Copy loan line" />
                          </div>
                        </td>
                        <td data-c="provider">
                          <div>{getLoanProviderDisplay(l)}</div>
                        </td>
                        <td className="num" data-c="inst" data-label="Installment">
                          {partialPaid > 0 ? (
                            <>
                              <div className="v2-strong v2-tone--amber">{fmt(openLeft)} <span className="v2-sub">left</span></div>
                              <div className="v2-meter"><span style={{ width: `${Math.min(100, (partialPaid / openDue) * 100)}%` }} /></div>
                              <div className="v2-sub">{fmt(partialPaid)} of {fmt(openDue)} paid</div>
                            </>
                          ) : (
                            <>
                              <div className="v2-strong v2-tone--amber">{fmt(openDue)}</div>
                            </>
                          )}
                        </td>
                        <td className="num" data-c="rem" data-label="Remaining">
                          <div className="v2-strong">{fmt(getLoanRemaining(l))}</div>
                          {partialPaid <= 0 && l.factoringFee != null && l.factoringFee > 0 && (
                            <div className="v2-sub v2-sub--end">{fmt(getLoanBasePerInstallment(l))} + {fmt(getLoanFeePerInstallment(l))} fee</div>
                          )}
                          {l.factoringFee != null && l.factoringFee > 0 && <div className="v2-sub v2-sub--end">Fee {fmt(l.factoringFee)}</div>}
                        </td>
                        <td className="num" data-c="left" data-label="Installments left">
                          <div>{l.totalInstallments - l.paidCount}</div>
                        </td>
                        <td data-c="day" data-label="Day" className={l.deductionDay != null ? '' : 'v2-muted'}>{fmtDeductionDay(l.deductionDay)}</td>
                        <td data-c="status">
                          <div className="v2-stack">
                            {pastDue ? <Badge variant="overdue">Past due</Badge> : <Badge variant="due">Due</Badge>}
                            {partialPaid > 0 && <Badge variant="ok">Partial</Badge>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <button type="button" className="v2-drop" aria-expanded={showUpcoming} onClick={() => setShowUpcoming((o) => !o)}>
              <span>Upcoming loans</span>
              <span className="v2-count">{upcoming.length}</span>
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            {showUpcoming && (
              <div className="v2-table-wrap v2-reveal">
                <table className="v2-table">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Provider</th>
                      <th className="num">Installment</th>
                      <th>Next due</th>
                      <th className="num">Left</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upcoming.length === 0 && (
                      <tr>
                        <td colSpan={5} className="v2-empty">No upcoming loans</td>
                      </tr>
                    )}
                    {upcoming.map(({ l, next }) => (
                      <tr key={l.id}>
                        <td>
                          <div className="v2-strong">{link(l.client)}</div>
                          <div className="v2-sub">{l.ref}</div>
                        </td>
                        <td>{getLoanProviderDisplay(l)}</td>
                        <td className="num v2-strong v2-tone--amber">{fmt(l.installment)}</td>
                        <td>{next ? fmtDate(next) : '—'}</td>
                        <td className="num">{l.totalInstallments - l.paidCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </V2Card>

          {/* ── AAA payments due (existing component, same card look) ── */}
          <div className="v2-legacy">
            <AaaDuesSection
              dues={aaaDues}
              clientInsurance={clientInsurance}
              onAdd={addAaaDue}
              onPostDeduction={postAaaDeduction}
              onDelete={onDeleteAaaDue}
            />
          </div>

          {/* ── Clients to watch ── */}
          {ranked.length > 0 && (
            <V2Card
              title="Clients to watch"
              count={ranked.length}
              action={
                <>
                  <button type="button" className="v2-textbtn" onClick={() => setRiskOpen(true)} title="Change how many points each risk signal adds">
                    Edit risk points
                  </button>
                  {ranked.length > WATCH_SHOWN && (
                    <button type="button" className="v2-textbtn" onClick={() => setShowAllWatch((v) => !v)}>
                      {showAllWatch ? 'Show fewer' : `Show all ${ranked.length}`}
                    </button>
                  )}
                </>
              }
            >
              <div className="v2-table-wrap">
                <table className="v2-table">
                  <thead>
                    <tr>
                      <th>Client</th>
                      <th>Why</th>
                      <th className="num">Risk</th>
                      <th className="num">A/R balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {watchRows.map(({ r, risk }) => (
                      <tr key={r.id}>
                        <td className="v2-strong">{link(r.label)}</td>
                        <td>
                          <div className="v2-chips">
                            {r.accident && <span className="v2-chip v2-chip--red" title={r.accident.note}>{r.accident.short}</span>}
                            {r.insurance && <span className="v2-chip v2-chip--red" title={r.insurance.note}>{r.insurance.short}</span>}
                            {r.salesShort && <span className="v2-chip v2-chip--red" title={r.salesNote ?? undefined}>{r.salesShort}</span>}
                            {r.limitShort && <span className="v2-chip v2-chip--red" title={r.limitNote ?? undefined}>{r.limitShort}</span>}
                            {r.batchShort && <span className="v2-chip v2-chip--amber" title={r.batch.note ?? undefined}>Batches {r.batchShort}</span>}
                            {r.owes.loan + r.owes.fuel > 0 && (
                              <span className="v2-chip v2-chip--blue" title={`Owes us: loan ${fmt(r.owes.loan)}, fuel ${fmt(r.owes.fuel)}`}>
                                Owes {fmt(r.owes.loan + r.owes.fuel)}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="num">
                          <span className={`v2-risk v2-risk--${risk.level}`} title={risk.reasons.join('\n')}>{risk.score}</span>
                        </td>
                        <td className="num">{r.balance != null ? fmt(r.balance) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </V2Card>
          )}
        </div>

        <div className="v2-col">
          {/* ── Insurance cancellations ── */}
          <V2Card
            title="Insurance cancellations"
            count={cancellations.length}
            action={
              cancellations.length > CANCEL_SHOWN ? (
                <button type="button" className="v2-textbtn" onClick={() => setShowAllCancel((v) => !v)}>
                  {showAllCancel ? 'Show fewer' : `Show all ${cancellations.length}`}
                </button>
              ) : undefined
            }
          >
            {cancellations.length === 0 ? (
              <div className="v2-empty">No pending insurance cancellations</div>
            ) : (
              <ul className="v2-list">
                {cancelRows.map(({ c, days, date, hasLoan }) => {
                  const passed = days != null && days < 0;
                  const soon = days != null && days >= 0 && days <= 7;
                  return (
                    <li key={c.id} className="v2-list__item">
                      <div className="v2-list__main">
                        <div className="v2-strong">{link(c.client)}</div>
                        <div className="v2-sub">
                          {date ? fmtDate(new Date(date + 'T00:00:00')) : 'No date'}
                          {hasLoan && <span className="v2-chip v2-chip--blue">Active loan</span>}
                        </div>
                        {(passed || days === 0) && <PastCancellationActions record={c} onSave={onUpdateClientInsurance} />}
                      </div>
                      <div>
                        {days != null &&
                          (passed ? (
                            <Badge variant="overdue">{Math.abs(days)}d past</Badge>
                          ) : soon ? (
                            <Badge variant="overdue">{days === 0 ? 'Today' : `in ${days}d`}</Badge>
                          ) : (
                            <Badge variant="due">in {days}d</Badge>
                          ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </V2Card>

          {/* ── Reserves due this week ── */}
          <V2Card title="Reserves due this week" count={resWeek.length}>
            {resWeek.length === 0 ? (
              <div className="v2-empty">No reserve deductions this week</div>
            ) : (
              <ul className="v2-list">
                {resWeek.map((r) => {
                  const nextDue = getReserveNextDueDate(r);
                  const today = nextDue && isToday(nextDue);
                  const overdue = isReserveOverdue(r);
                  return (
                    <li
                      key={r.id}
                      role="button"
                      tabIndex={0}
                      className="v2-list__item v2-row--click"
                      onClick={() => onOpenCloseDeduction(r.id)}
                      onKeyDown={(e) => e.key === 'Enter' && onOpenCloseDeduction(r.id)}
                    >
                      <div className="v2-list__main">
                        <div className="v2-strong">
                          {link(r.client)} <span className="v2-sub">{r.paidCount + 1}/{r.installments}</span>
                        </div>
                        <div className="v2-sub">
                          {nextDue ? fmtDate(nextDue) : '—'}
                          {r.note ? ` · ${r.note}` : ''}
                        </div>
                      </div>
                      <div className="v2-right">
                        <div className="v2-strong v2-tone--orange">{fmt(r.amount / r.installments)}</div>
                        {today ? <Badge variant="ok">Today</Badge> : overdue ? <Badge variant="overdue">Overdue</Badge> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </V2Card>

          {/* ── Record AAA payment ── */}
          <V2Card title="Record AAA payment">
            <div className="v2-form">
              <AaaPaymentForm
                compact
                clientInsurance={clientInsurance}
                onSubmit={async (payload) => {
                  await addAaaPayment(payload);
                }}
              />
            </div>
          </V2Card>
        </div>
      </div>
    </div>
  );
}
