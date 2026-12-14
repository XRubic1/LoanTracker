import { useEffect, useMemo, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { Section } from '@/components/Section';
import { Modal } from '@/components/Modal';
import {
  buildClientInsuranceList,
  getInsuranceListItemName,
  getInsuranceListItemOwnerId,
  type ClientInsuranceListItem,
} from '@/lib/clientInsuranceList';
import { TeamScopeFilter } from '@/components/TeamScopeFilter';
import { useLinkedTeams } from '@/hooks/useLinkedTeams';
import {
  matchesTeamScope,
  type TeamScopeFilterValue,
} from '@/lib/linkedTeams';
import {
  getClientInsuranceStatusLabel,
  isClientInsuranceCancellationSoon,
  isClientInsuranceWarning,
  isClientInsuranceOut,
  isInsuranceCancellationStatus,
} from '@/lib/clientInsuranceUtils';
import { printCancellationReport } from '@/lib/printClientInsurance';
import { Stat } from '@/components/v2/V2Card';
import { useUiV2 } from '@/lib/uiV2';
import { checkAccidents, loadCachedChecks, type CrashCheck } from '@/lib/crashCheckApi';
import { cleanDot, crashBadge } from '@/lib/crashSummary';
import type { UseDataResult } from '@/hooks/useData';
import type { Client } from '@/types';

interface ClientInsurancePageProps extends Pick<
  UseDataResult,
  | 'clientInsurance'
  | 'insuranceVerification'
  | 'updateInsuranceVerification'
> {
  effectiveOwnerId: string;
  clients: Client[];
  onAddInsurance: () => void;
  onAddInsuranceForClient: (clientName: string) => void;
  onViewInsurance: (id: number) => void;
}

export function ClientInsurancePage({
  clientInsurance,
  effectiveOwnerId,
  clients,
  insuranceVerification,
  updateInsuranceVerification,
  onAddInsurance,
  onAddInsuranceForClient,
  onViewInsurance,
}: ClientInsurancePageProps) {
  const [v2] = useUiV2();
  const [hideInactive, setHideInactive] = useState(true);
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'ok' | 'inactive' | 'out' | 'cancellation' | 'no_insurance'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [recordVerificationOpen, setRecordVerificationOpen] = useState(false);
  const [recordDate, setRecordDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [recordCheckedBy, setRecordCheckedBy] = useState('');
  const [savingVerification, setSavingVerification] = useState(false);
  const [teamScope, setTeamScope] = useState<TeamScopeFilterValue>(effectiveOwnerId);
  const { options: teamOptions } = useLinkedTeams(effectiveOwnerId, 'linked-group');
  const [crashChecks, setCrashChecks] = useState<Record<string, CrashCheck>>(() => loadCachedChecks());
  const [crashBusy, setCrashBusy] = useState<{ done: number; total: number } | null>(null);
  const [crashNote, setCrashNote] = useState<string | null>(null);
  const [crashError, setCrashError] = useState<string | null>(null);
  const [crashOpen, setCrashOpen] = useState<{ client: string; dot: string } | null>(null);

  useEffect(() => {
    if (!teamOptions.length) return;
    const hasSelection = teamOptions.some((o) => o.value === teamScope);
    if (hasSelection) return;
    const selfOption = teamOptions.find((o) => o.ownerId === effectiveOwnerId);
    setTeamScope(selfOption?.value ?? teamOptions[0].value);
  }, [teamOptions, teamScope, effectiveOwnerId]);

  /** Maps record status to filter dropdown value. */
  type StatusFilterValue = 'all' | 'ok' | 'inactive' | 'out' | 'cancellation';

  const getFilterValueFromRecord = (status: string): StatusFilterValue => {
    const normalizedStatus = (status ?? '').trim().toLowerCase();
    if (normalizedStatus === 'ok') return 'ok';
    if (normalizedStatus === 'inactive') return 'inactive';
    if (normalizedStatus === 'out') return 'out';
    if (normalizedStatus.includes('cancellation')) return 'cancellation';
    return 'all';
  };

  const handleRecordVerification = async () => {
    const name = recordCheckedBy.trim();
    if (!name) return;
    setSavingVerification(true);
    try {
      await updateInsuranceVerification({ last_checked_date: recordDate, checked_by: name });
      setRecordVerificationOpen(false);
      setRecordCheckedBy('');
      setRecordDate(new Date().toISOString().split('T')[0]);
    } finally {
      setSavingVerification(false);
    }
  };

  const mergedList = useMemo(
    () => buildClientInsuranceList(clientInsurance, clients),
    [clientInsurance, clients]
  );

  /** USDOT numbers of this company's own clients: the only ones the accident check will read. */
  const ownDots = useMemo(
    () => [
      ...new Set(
        clientInsurance
          .filter((c) => (c.owner_id ?? effectiveOwnerId) === effectiveOwnerId)
          .map((c) => cleanDot(c.dot))
          .filter(Boolean)
      ),
    ],
    [clientInsurance, effectiveOwnerId]
  );

  const runCrashCheck = async () => {
    setCrashError(null);
    setCrashNote(null);
    setCrashBusy({ done: 0, total: ownDots.length });
    try {
      const r = await checkAccidents(ownDots, setCrashBusy);
      setCrashChecks(r.checks);
      if (r.problems.length) setCrashError(r.problems.join(' '));
      else
        setCrashNote(
          `Checked ${ownDots.length} client${ownDots.length === 1 ? '' : 's'} with ${r.requests} request${r.requests === 1 ? '' : 's'} to BrokerSnapshot${
            r.mode === 'single' ? ' (BrokerSnapshot would not take a list, so it was one request per client)' : ''
          }.`
        );
    } catch (err) {
      setCrashError(err instanceof Error ? err.message : 'The accident check failed');
    } finally {
      setCrashBusy(null);
    }
  };

  const fatalClients = ownDots.filter((d) => crashChecks[d]?.summary.severity === 'fatal').length;

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const list = mergedList
    .filter((item) =>
      matchesTeamScope(getInsuranceListItemOwnerId(item), teamScope, effectiveOwnerId)
    )
    .filter((item) => {
      if (item.kind === 'registry') {
        if (statusFilter !== 'all' && statusFilter !== 'no_insurance') return false;
        return true;
      }
      const c = item.record;
      if (!hideInactive || !isClientInsuranceOut(c)) {
        const normalizedStatus = (c.status ?? '').trim().toLowerCase();
        if (statusFilter === 'all') return true;
        if (statusFilter === 'no_insurance') return false;
        if (statusFilter === 'ok') return normalizedStatus === 'ok';
        if (statusFilter === 'inactive') return normalizedStatus === 'inactive';
        if (statusFilter === 'out') return normalizedStatus === 'out';
        if (statusFilter === 'cancellation') return normalizedStatus.includes('cancellation');
      }
      return false;
    })
    .filter((item) => {
      if (!normalizedSearch) return true;
      const name = getInsuranceListItemName(item).toLowerCase();
      if (name.includes(normalizedSearch)) return true;
      if (item.kind === 'insurance') {
        return (
          item.record.mc.toLowerCase().includes(normalizedSearch) ||
          item.record.dot.toLowerCase().includes(normalizedSearch) ||
          getClientInsuranceStatusLabel(item.record).toLowerCase().includes(normalizedSearch)
        );
      }
      return false;
    });

  // Figures for the tiles of the new look, for the team picked here.
  const records = clientInsurance.filter((c) => matchesTeamScope(c.owner_id, teamScope, effectiveOwnerId));
  const pending = records.filter((c) => isInsuranceCancellationStatus(c.status));

  return (
    <>
      {v2 && (
        <div className="v2-stats mb-4">
          <Stat label="Insurance records" value={String(records.length)} sub={`${records.filter((c) => (c.status ?? '').trim().toLowerCase() === 'ok').length} OK`} />
          <Stat label="Pending cancellation" value={String(pending.length)} sub="need attention" tone={pending.length ? 'red' : 'ink'} />
          <Stat label="Inactive" value={String(records.filter((c) => (c.status ?? '').trim().toLowerCase() === 'inactive').length)} sub="not active" tone="amber" />
          <Stat label="Out" value={String(records.filter(isClientInsuranceOut).length)} sub="no longer covered" />
        </div>
      )}

      {/* Last verified: date + name; button to record verification */}
      <div className="mb-4 rounded-xl border border-border bg-panel px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-[13px] text-muted2">
          {insuranceVerification?.last_checked_date && insuranceVerification?.checked_by ? (
            <>
              Last verified:{' '}
              <span className="text-ink font-medium">
                {new Date(insuranceVerification.last_checked_date).toLocaleDateString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </span>
              {' by '}
              <span className="text-ink font-medium">{insuranceVerification.checked_by}</span>
            </>
          ) : (
            <span className="text-muted">Not verified yet. Record a verification after reviewing client insurance.</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setRecordVerificationOpen(true)}
          className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Record verification
        </button>
      </div>

      <div className="flex flex-col gap-2 mb-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="page-title">Client Insurance</h1>
        <div className="flex flex-wrap gap-2 justify-start sm:justify-end items-center">
          <button
            type="button"
            onClick={() => setHideInactive((v) => !v)}
            className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border transition-colors ${
              hideInactive
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-border bg-surface text-muted2 hover:text-ink'
            }`}
          >
            <span
              className={`w-[14px] h-[14px] border flex items-center justify-center text-[10px] ${
                hideInactive ? 'bg-accent border-accent text-white' : 'border-border'
              }`}
            >
              {hideInactive ? '✓' : ''}
            </span>
            <span>Hide OUT clients</span>
          </button>
          <button
            type="button"
            onClick={() => printCancellationReport(clientInsurance)}
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
            </svg>
            Print cancellation report
          </button>
          <button
            type="button"
            onClick={onAddInsurance}
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg btn-primary text-xs font-medium transition-colors hover:opacity-90"
          >
            + Add insurance
          </button>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <TeamScopeFilter value={teamScope} options={teamOptions} onChange={setTeamScope} />
        <div className="relative flex-1 min-w-[200px]">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by client, MC, DOT, or status"
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted2"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="select-field w-full sm:w-[220px] text-[13px] py-2 px-3"
          aria-label="Filter by status"
        >
          <option value="all">All statuses</option>
          <option value="ok">OK</option>
          <option value="inactive">Inactive</option>
          <option value="out">OUT</option>
          <option value="cancellation">Cancellation</option>
          <option value="no_insurance">No insurance record</option>
        </select>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-panel px-4 py-3">
        <button
          type="button"
          disabled={crashBusy != null || ownDots.length === 0}
          onClick={() => void runCrashCheck()}
          className="rounded-lg btn-primary px-3 py-1.5 text-xs font-medium disabled:opacity-60"
          title="Reads each client's accidents from BrokerSnapshot: up to 100 clients per request"
        >
          {crashBusy ? `Checking ${Math.min(crashBusy.done + 1, crashBusy.total)} of ${crashBusy.total}…` : 'Check accidents'}
        </button>
        <span className="text-xs text-muted2">
          {ownDots.length} client{ownDots.length === 1 ? '' : 's'} with a USDOT number, checked together (up to 100 per BrokerSnapshot request).
        </span>
        {fatalClients > 0 && (
          <span className="rounded bg-red/10 px-2 py-0.5 text-xs font-semibold text-red" role="alert">
            ⚠ {fatalClients} client{fatalClients === 1 ? ' has' : 's have'} a fatal accident in the last 6 months
          </span>
        )}
        {crashNote && <span className="text-xs text-green">{crashNote}</span>}
        {crashError && <span className="text-xs text-red">{crashError}</span>}
      </div>

      <Section title="Clients" count={list.length}>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border">
                Client
              </th>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border">
                MC
              </th>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border">
                DOT
              </th>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border">
                Status
              </th>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border">
                Accidents (6 mo)
              </th>
              <th className="text-[10px] text-label uppercase tracking-widest py-0 pb-1.5 pr-2 text-left border-b border-border w-16" />
            </tr>
          </thead>
          <tbody>
            {list.length === 0 ? (
              <tr>
                <td colSpan={6} className="text-center py-6 text-muted text-[13px]">
                  {mergedList.length === 0
                    ? 'No clients yet. Add clients on the Clients tab or add insurance here.'
                    : 'No clients to show. Turn off "Hide OUT clients" or change filters.'}
                </td>
              </tr>
            ) : (
              list.map((item) => (
                <InsuranceTableRow
                  key={item.kind === 'insurance' ? `ins-${item.record.id}` : `reg-${item.client.id}`}
                  item={item}
                  searchQuery={searchQuery}
                  onSearchQuery={setSearchQuery}
                  onStatusFilter={setStatusFilter}
                  getFilterValueFromRecord={getFilterValueFromRecord}
                  onViewInsurance={onViewInsurance}
                  onAddInsuranceForClient={onAddInsuranceForClient}
                  crash={crashChecks[cleanDot(item.kind === 'insurance' ? item.record.dot : '')]}
                  onOpenCrash={(client, dot) => setCrashOpen({ client, dot })}
                />
              ))
            )}
          </tbody>
        </table>
      </Section>

      <Modal
        open={crashOpen != null}
        onClose={() => setCrashOpen(null)}
        title={crashOpen ? `Accidents: ${crashOpen.client}` : 'Accidents'}
      >
        {crashOpen && crashChecks[crashOpen.dot] && (
          <div className="space-y-3 text-[13px]">
            <p className="text-muted2">
              DOT {crashOpen.dot} · last 6 months · checked {crashChecks[crashOpen.dot].checkedAt.slice(0, 10)}
            </p>
            <p className={crashChecks[crashOpen.dot].summary.severity === 'fatal' ? 'font-semibold text-red' : 'text-ink'}>
              {crashChecks[crashOpen.dot].summary.total} accident{crashChecks[crashOpen.dot].summary.total === 1 ? '' : 's'}
              {crashChecks[crashOpen.dot].summary.fatalities > 0
                ? `, ${crashChecks[crashOpen.dot].summary.fatalities} fatalit${crashChecks[crashOpen.dot].summary.fatalities === 1 ? 'y' : 'ies'}`
                : ', no fatalities'}
              , {crashChecks[crashOpen.dot].summary.injuries} injur{crashChecks[crashOpen.dot].summary.injuries === 1 ? 'y' : 'ies'},{' '}
              {crashChecks[crashOpen.dot].summary.towAways} towaway
            </p>
            {crashChecks[crashOpen.dot].summary.truncated && (
              <p className="text-red">This company has more crashes than were read, so the counts may be low.</p>
            )}
            <table className="w-full tabular-nums">
              <thead>
                <tr className="text-left text-[11px] text-muted2">
                  <th className="pb-1 font-medium">Date</th>
                  <th className="pb-1 font-medium">State</th>
                  <th className="pb-1 font-medium">Report #</th>
                  <th className="pb-1 text-right font-medium">Fatal</th>
                  <th className="pb-1 text-right font-medium">Injured</th>
                </tr>
              </thead>
              <tbody>
                {crashChecks[crashOpen.dot].summary.crashes.map((r, i) => (
                  <tr key={i} className={`border-t border-border/60 ${r.fatalities > 0 ? 'font-semibold text-red' : 'text-ink'}`}>
                    <td className="py-1">{r.date.slice(5, 7)}/{r.date.slice(8, 10)}/{r.date.slice(0, 4)}</td>
                    <td className="py-1">{r.state || '—'}</td>
                    <td className="py-1 font-mono text-[12px]">{r.reportNumber || '—'}</td>
                    <td className="py-1 text-right">{r.fatalities || '—'}</td>
                    <td className="py-1 text-right">{r.injuries || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {crashChecks[crashOpen.dot].summary.total > crashChecks[crashOpen.dot].summary.crashes.length && (
              <p className="text-muted2">
                Showing the {crashChecks[crashOpen.dot].summary.crashes.length} most important (fatal first, then newest).
              </p>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={recordVerificationOpen}
        onClose={() => !savingVerification && setRecordVerificationOpen(false)}
        title="Record insurance verification"
      >
        <p className="text-[13px] text-muted2 mb-4">
          Set the date and name of the person who reviewed client insurance. Verification is per week (Monday–Sunday); the Overview will show a warning each new week until you verify.
        </p>
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-muted2 mb-1.5">Date checked</label>
            <input
              type="date"
              value={recordDate}
              onChange={(e) => setRecordDate(e.target.value)}
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-muted2 mb-1.5">Checked by</label>
            <input
              type="text"
              value={recordCheckedBy}
              onChange={(e) => setRecordCheckedBy(e.target.value)}
              placeholder="Name of reviewer"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink placeholder:text-muted2"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-6">
          <button
            type="button"
            onClick={() => !savingVerification && setRecordVerificationOpen(false)}
            className="py-1.5 px-3.5 rounded-lg border border-border text-muted2 text-xs font-medium hover:border-accent hover:text-accent"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleRecordVerification}
            disabled={!recordCheckedBy.trim() || savingVerification}
            className="py-1.5 px-3.5 rounded-lg btn-primary text-xs font-medium disabled:opacity-50 disabled:cursor-not-allowed hover:opacity-90"
          >
            {savingVerification ? 'Saving…' : 'Save'}
          </button>
        </div>
      </Modal>
    </>
  );
}

function InsuranceTableRow({
  item,
  searchQuery,
  onSearchQuery,
  onStatusFilter,
  getFilterValueFromRecord,
  onViewInsurance,
  onAddInsuranceForClient,
  crash,
  onOpenCrash,
}: {
  crash: CrashCheck | undefined;
  onOpenCrash: (client: string, dot: string) => void;
  item: ClientInsuranceListItem;
  searchQuery: string;
  onSearchQuery: (q: string) => void;
  onStatusFilter: React.Dispatch<
    React.SetStateAction<'all' | 'ok' | 'inactive' | 'out' | 'cancellation' | 'no_insurance'>
  >;
  getFilterValueFromRecord: (status: string) => 'all' | 'ok' | 'inactive' | 'out' | 'cancellation';
  onViewInsurance: (id: number) => void;
  onAddInsuranceForClient: (clientName: string) => void;
}) {
  if (item.kind === 'registry') {
    const name = item.client.name;
    const applyClientFilter = () => {
      onSearchQuery(
        searchQuery.trim().toLowerCase() === name.toLowerCase() ? '' : name
      );
    };
    return (
      <tr className="row-hover transition-colors bg-surface/30">
        <td className="py-1.5 pr-2 border-b border-divider align-middle">
          <button
            type="button"
            onClick={applyClientFilter}
            className="font-medium text-ink hover:text-accent transition-colors"
          >
            {name}
          </button>
          <span className="ml-1.5 text-[10px] text-muted2 uppercase tracking-wide">Clients</span>
        </td>
        <td className="py-1.5 pr-2 border-b border-divider align-middle text-muted2 text-[13px]">—</td>
        <td className="py-1.5 pr-2 border-b border-divider align-middle text-muted2 text-[13px]">—</td>
        <td className="py-1.5 pr-2 border-b border-divider align-middle text-muted2 text-[12px] italic">
          No insurance record
        </td>
        <td className="py-1.5 pr-2 border-b border-divider align-middle text-muted2 text-[13px]">—</td>
        <td className="py-1.5 pr-2 border-b border-divider align-middle">
          <button
            type="button"
            onClick={() => onAddInsuranceForClient(name)}
            className="text-[11px] text-accent hover:underline"
          >
            Add insurance
          </button>
        </td>
      </tr>
    );
  }

  const c = item.record;
  const isOut = isClientInsuranceOut(c);
  const isWarning = isClientInsuranceWarning(c);
  const isCancellationSoon = isClientInsuranceCancellationSoon(c, 10);
  const statusLabel = getClientInsuranceStatusLabel(c);
  const statusFilterValue = getFilterValueFromRecord(c.status);
  const applyClientFilter = () => {
    onSearchQuery(
      searchQuery.trim().toLowerCase() === c.client.toLowerCase() ? '' : c.client
    );
  };
  const applyStatusFilter = () => {
    if (statusFilterValue === 'all') return;
    onStatusFilter((prev) => (prev === statusFilterValue ? 'all' : statusFilterValue));
  };

  return (
    <tr className="row-hover transition-colors">
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        <button
          type="button"
          onClick={applyClientFilter}
          className="font-medium text-ink hover:text-accent transition-colors"
          title="Filter by this client"
        >
          {c.client}
        </button>
      </td>
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        <div className="flex items-center gap-1.5 font-mono text-[13px]">
          <CopyButton text={c.mc} label="Copy MC" />
          {c.mc}
        </div>
      </td>
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        {c.dot.trim() ? (
          <div className="flex items-center gap-1.5 font-mono text-[13px]">
            <CopyButton text={c.dot.trim()} label="Copy DOT" />
            {c.dot}
          </div>
        ) : (
          <span className="text-muted2 text-[13px]">—</span>
        )}
      </td>
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        <button
          type="button"
          onClick={applyStatusFilter}
          title={
            statusFilterValue === 'all'
              ? 'Status not available in quick filter'
              : 'Filter by this status'
          }
          className={
            isOut || isCancellationSoon
              ? 'text-red font-medium hover:opacity-80 transition-opacity'
              : isWarning
                ? 'text-accent font-medium hover:opacity-80 transition-opacity'
                : statusLabel.toLowerCase() === 'ok'
                  ? 'text-green hover:opacity-80 transition-opacity'
                  : 'hover:text-accent transition-colors'
          }
        >
          {statusLabel}
        </button>
      </td>
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        {crash ? (
          <button
            type="button"
            onClick={() => onOpenCrash(c.client, cleanDot(c.dot))}
            title={`Checked ${crash.checkedAt.slice(0, 10)}. Click for the accidents.`}
            className={
              crash.summary.severity === 'fatal'
                ? 'rounded bg-red/10 px-1.5 py-0.5 text-[12px] font-semibold text-red hover:opacity-80'
                : crash.summary.severity === 'accidents'
                  ? 'text-[12px] font-medium text-accent hover:underline'
                  : 'text-[12px] text-muted2 hover:underline'
            }
          >
            {crash.summary.severity === 'fatal' ? '⚠ ' : ''}
            {crashBadge(crash.summary)}
          </button>
        ) : (
          <span className="text-muted2 text-[13px]">{c.dot.trim() ? 'Not checked' : '—'}</span>
        )}
      </td>
      <td className="py-1.5 pr-2 border-b border-divider align-middle">
        <button
          type="button"
          onClick={() => onViewInsurance(c.id)}
          className="text-[11px] text-accent hover:underline"
        >
          View
        </button>
      </td>
    </tr>
  );
}
