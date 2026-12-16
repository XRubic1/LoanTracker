import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchAdminPortalAccounts,
  fetchAllClientsForAdmin,
  fetchAllClientInsuranceForAdmin,
  fetchAllLoansForAdmin,
  fetchCompaniesForAdmin,
  type AdminArRow,
  type AdminClientRow,
  type AdminInsuranceRow,
  type AdminLoanRow,
  fetchAdminDashboardData,
  type AdminDashboardData,
} from '@/lib/supabase-db';
import {
  getClientInsuranceStatusLabel,
  isClientInsuranceCancellationWithDate,
} from '@/lib/clientInsuranceUtils';
import {
  fmt,
  getLoanOverdueCount,
  getLoanRemaining,
} from '@/lib/utils';
import { AdminIcon } from '@/components/superAdmin/AdminIcon';
import { MergeClientsModal, WebSetupModal } from '@/components/superAdmin/AdminClientTools';
import { TransferClientModal } from '@/components/superAdmin/TransferClientModal';
import { findDuplicateClients, type MergeCandidate } from '@/lib/clientMerge';
import { nameKey } from '@/lib/watchList';
import { refreshAnalysis } from '@/lib/clientAnalysisApi';
import type { Loan } from '@/types';
import { SyncAllButton } from '@/components/superAdmin/SyncAllButton';
import { ClientRecalc } from '@/components/superAdmin/ClientRecalc';
import { AdminClientProfile } from '@/components/superAdmin/AdminDashboardTab';

type ViewFilter = 'all' | 'risky' | 'noweb';
type WebState = 'none' | 'login' | 'data';

/** Normalize client name for joining loans / insurance / registry. */
function normName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isLoanClosed(loan: Loan): boolean {
  return loan.paidCount >= loan.totalInstallments;
}

function isInsuranceRisky(row: AdminInsuranceRow): boolean {
  const s = (row.insurance.status ?? '').trim().toLowerCase();
  if (s === 'inactive' || s === 'out') return true;
  if (s.includes('cancellation') || s.includes('cancelled') || s.includes('canceled')) return true;
  return isClientInsuranceCancellationWithDate(row.insurance);
}

interface ClientLoanSummary {
  key: string;
  clientName: string;
  companyName: string | null;
  companyId: number | null;
  totalLoans: number;
  openLoans: number;
  closedLoans: number;
  outstanding: number;
  overdueLoans: number;
  /** Worst overdue depth in weeks (installments past grace). */
  maxOverdueWeeks: number;
  risks: string[];
  insuranceLabel: string | null;
}

/** Prefer same-team match, then any team with the same client name. */
function findByClientName<T extends { companyId: number | null }>(
  items: T[],
  companyId: number | null,
  name: string,
  getName: (item: T) => string
): T | undefined {
  const n = normName(name);
  const sameTeam = items.find(
    (item) => item.companyId === companyId && normName(getName(item)) === n
  );
  if (sameTeam) return sameTeam;
  return items.find((item) => normName(getName(item)) === n);
}

/**
 * Build per-client loan + risk summaries: every client that has (or had) loans, plus every other known client
 * (the Clients registry and clients with a portal login) shown with zero loans.
 * Risk = overdue loans or insurance cancellation/inactive (not user notes).
 */
function buildClientSummaries(
  loans: AdminLoanRow[],
  insurance: AdminInsuranceRow[],
  others: { name: string; companyId: number | null; companyName: string | null }[] = []
): ClientLoanSummary[] {
  const map = new Map<string, ClientLoanSummary>();

  const ensure = (clientName: string, companyId: number | null, companyName: string | null) => {
    const key = `${companyId ?? 'x'}|${normName(clientName)}`;
    let row = map.get(key);
    if (!row) {
      row = {
        key,
        clientName,
        companyName,
        companyId,
        totalLoans: 0,
        openLoans: 0,
        closedLoans: 0,
        outstanding: 0,
        overdueLoans: 0,
        maxOverdueWeeks: 0,
        risks: [],
        insuranceLabel: null,
      };
      map.set(key, row);
    }
    return row;
  };

  for (const { loan, companyId, companyName } of loans) {
    const row = ensure(loan.client, companyId, companyName);
    row.totalLoans += 1;
    if (isLoanClosed(loan)) {
      row.closedLoans += 1;
    } else {
      row.openLoans += 1;
      row.outstanding += getLoanRemaining(loan);
      try {
        const weeks = getLoanOverdueCount(loan);
        if (weeks > 0) {
          row.overdueLoans += 1;
          if (weeks > row.maxOverdueWeeks) row.maxOverdueWeeks = weeks;
        }
      } catch {
        // skip bad schedule
      }
    }
  }

  // Clients without any loan: added once per name, and only when no loan row already carries that name (a login may sit
  // under another team than the loans do).
  const seen = new Set([...map.values()].map((r) => normName(r.clientName)));
  for (const o of others) {
    const n = normName(o.name);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    ensure(o.name, o.companyId, o.companyName);
  }
  const withLoans = [...map.values()];

  for (const row of withLoans) {
    const risks: string[] = [];
    if (row.maxOverdueWeeks > 0) {
      risks.push(
        row.maxOverdueWeeks === 1 ? 'Due 1 week' : `Due ${row.maxOverdueWeeks} weeks`
      );
    }

    const ins = findByClientName(
      insurance,
      row.companyId,
      row.clientName,
      (i) => i.insurance.client
    );
    if (ins) {
      row.insuranceLabel = getClientInsuranceStatusLabel(ins.insurance);
      if (isInsuranceRisky(ins)) {
        const label = getClientInsuranceStatusLabel(ins.insurance);
        risks.push(label === '—' ? 'Insurance risk' : `Insurance: ${label}`);
      }
    }

    row.risks = risks;
  }

  return withLoans.sort((a, b) => {
    const aRisk = a.risks.length > 0 ? 0 : 1;
    const bRisk = b.risks.length > 0 ? 0 : 1;
    if (aRisk !== bRisk) return aRisk - bRisk;
    if (b.outstanding !== a.outstanding) return b.outstanding - a.outstanding;
    return a.clientName.localeCompare(b.clientName);
  });
}

/**
 * Super Admin view: every client (with or without loans), loan counts, and risk signals.
 */
export function AdminClientsTab() {
  const [loans, setLoans] = useState<AdminLoanRow[]>([]);
  const [insurance, setInsurance] = useState<AdminInsuranceRow[]>([]);
  const [companies, setCompanies] = useState<{ id: number; name: string }[]>([]);
  const [companyFilter, setCompanyFilter] = useState<number | 'all'>('all');
  const [viewFilter, setViewFilter] = useState<ViewFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ClientLoanSummary | null>(null);
  const [portal, setPortal] = useState<AdminArRow[]>([]);
  const [registry, setRegistry] = useState<AdminClientRow[]>([]);
  const [owners, setOwners] = useState<Map<number, string | null>>(new Map());
  const [pull, setPull] = useState<{ done: number; total: number; failed: number } | null>(null);
  const stopPull = useRef(false);
  const [setup, setSetup] = useState<ClientLoanSummary | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  /** Rows picked with Ctrl+click (Cmd on a Mac), and those the move window is open for. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState<ClientLoanSummary[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const companyId = companyFilter === 'all' ? null : companyFilter;
      const [loanRows, insuranceRows, companyRows, portalRows, clientRows] = await Promise.all([
        fetchAllLoansForAdmin(companyId),
        fetchAllClientInsuranceForAdmin(companyId),
        fetchCompaniesForAdmin(),
        fetchAdminPortalAccounts(),
        fetchAllClientsForAdmin(null),
      ]);
      setPortal(portalRows.accounts);
      setOwners(portalRows.owners);
      setRegistry(clientRows);
      setLoans(loanRows);
      setInsurance(insuranceRows);
      setCompanies(companyRows.map((c) => ({ id: c.id, name: c.name })));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [companyFilter]);

  /** Only the portal logins, without reloading every loan, client and company (which flashes the whole list). */
  const reloadPortalAccounts = useCallback(async () => {
    const portalRows = await fetchAdminPortalAccounts();
    setPortal(portalRows.accounts);
    setOwners(portalRows.owners);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summaries = useMemo(() => {
    const inFilter = (id: number | null) => companyFilter === 'all' || id === companyFilter;
    const others = [
      ...registry.filter((c) => inFilter(c.companyId)).map((c) => ({ name: c.client.name, companyId: c.companyId, companyName: c.companyName })),
      ...portal.filter((a) => inFilter(a.companyId)).map((a) => ({ name: a.label, companyId: a.companyId, companyName: a.companyName })),
    ];
    return buildClientSummaries(loans, insurance, others);
  }, [loans, insurance, registry, portal, companyFilter]);

  /**
   * Web (portal) state per client name. A login belongs to a client by the registry client it is linked to, and by its
   * own label; names are compared the way the client profile does (case, punctuation and LLC/Inc ignored), across all
   * teams, because the login can sit under another team than the loans do.
   */
  const webByName = useMemo(() => {
    const nameOfClient = new Map(registry.map((c) => [c.client.id, c.client.name]));
    const out = new Map<string, WebState>();
    for (const a of portal) {
      const state: WebState = a.day == null ? 'login' : 'data';
      const names = [a.label, a.clientId != null ? nameOfClient.get(a.clientId) : undefined];
      for (const n of names) {
        if (!n) continue;
        const key = nameKey(n);
        if (out.get(key) !== 'data') out.set(key, state);
      }
    }
    return out;
  }, [portal, registry]);
  const webOf = useCallback((r: ClientLoanSummary): WebState => webByName.get(nameKey(r.clientName)) ?? 'none', [webByName]);

  /** Loans written under a name, to suggest which duplicate to keep. */
  const activityOf = useCallback(
    (companyId: number | null, name: string) => loans.filter((l) => l.companyId === companyId && normName(l.loan.client) === normName(name)).length,
    [loans]
  );
  /** Every name a client is written under: the Clients list, loans, reserves-side insurance and fuel are all joined by name. */
  const mergeCandidates = useMemo<MergeCandidate[]>(() => {
    const out: MergeCandidate[] = registry.map((r) => ({ id: r.client.id, name: r.client.name, companyId: r.companyId, companyName: r.companyName }));
    for (const l of loans) out.push({ id: null, name: l.loan.client, companyId: l.companyId, companyName: l.companyName });
    for (const i of insurance) out.push({ id: null, name: i.insurance.client, companyId: i.companyId, companyName: i.companyName });
    return out;
  }, [registry, loans, insurance]);
  const duplicateCount = useMemo(() => findDuplicateClients(mergeCandidates, () => 0).length, [mergeCandidates]);

  /** Every web login whose details were never pulled. */
  const unpulled = useMemo(() => portal.filter((a) => a.day == null), [portal]);

  const pullAll = async () => {
    if (pull || unpulled.length === 0) return;
    stopPull.current = false;
    const progress = { done: 0, total: unpulled.length, failed: 0 };
    setPull({ ...progress });
    let next = 0;
    const worker = async () => {
      while (!stopPull.current && next < unpulled.length) {
        const a = unpulled[next++];
        try {
          await refreshAnalysis(a.accountId, a.companyId != null ? owners.get(a.companyId) ?? null : null);
        } catch {
          progress.failed += 1;
        }
        progress.done += 1;
        setPull({ ...progress });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setPull(null);
    await load();
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return summaries.filter((r) => {
      if (viewFilter === 'risky' && r.risks.length === 0) return false;
      if (viewFilter === 'noweb' && webOf(r) !== 'none') return false;
      if (!q) return true;
      return (
        r.clientName.toLowerCase().includes(q) ||
        (r.companyName?.toLowerCase().includes(q) ?? false) ||
        r.risks.some((x) => x.toLowerCase().includes(q))
      );
    });
  }, [summaries, search, viewFilter, webOf]);

  const canMove = useCallback((r: ClientLoanSummary) => r.companyId != null && !!owners.get(r.companyId), [owners]);
  const togglePick = (key: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /** Picks stay while searching or filtering, so clients can be gathered from several searches. */
  const pickedRows = useMemo(() => summaries.filter((r) => picked.has(r.key)), [summaries, picked]);

  const stats = useMemo(() => {
    const risky = summaries.filter((r) => r.risks.length > 0).length;
    const openLoans = summaries.reduce((s, r) => s + r.openLoans, 0);
    const outstanding = summaries.reduce((s, r) => s + r.outstanding, 0);
    const web = summaries.filter((r) => webOf(r) !== 'none').length;
    return { clients: summaries.length, risky, openLoans, outstanding, web };
  }, [summaries, webOf]);

  /** Everything the client profile needs (reserves, dues, all clients), read once when the first client is opened. */
  const [full, setFull] = useState<AdminDashboardData | null>(null);
  const [fullError, setFullError] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || full) return;
    let live = true;
    fetchAdminDashboardData().then(
      (d) => live && setFull(d),
      (e) => live && setFullError(e instanceof Error ? e.message : 'Could not open the client.')
    );
    return () => {
      live = false;
    };
  }, [selected, full]);

  /** The portal logins that belong to the opened client (by name, or by the registry client they are linked to). */
  const selectedAccounts = useMemo(() => {
    if (!selected) return [];
    return portal
      .filter((a) => nameKey(a.label) === nameKey(selected.clientName) || (a.clientId != null && registry.some((c) => c.client.id === a.clientId && nameKey(c.client.name) === nameKey(selected.clientName))))
      .map((a) => ({ id: a.accountId, label: a.label }));
  }, [selected, portal, registry]);

  return (
    <div className="h-full min-h-0 flex flex-col gap-2">
      {error && (
        <div className="flex-shrink-0 rounded border border-red/30 bg-red/5 px-3 py-1.5 text-[12px] text-red">
          {error}
        </div>
      )}

      <div className="flex-shrink-0">
        <SyncAllButton />
      </div>

      <div className="flex-shrink-0 flex flex-wrap gap-2 items-center">
        {!loading && (
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted2 tabular-nums">
            <span>
              <span className="text-ink font-medium">{stats.clients}</span> clients
            </span>
            <span className={stats.risky > 0 ? 'text-red' : undefined}>
              <span className="font-medium">{stats.risky}</span> risky
            </span>
            <span>
              <span className="text-ink font-medium">
                {stats.web}/{stats.clients}
              </span>{' '}
              on web
            </span>
            <span>
              <span className="text-ink font-medium">{stats.openLoans}</span> open
            </span>
            <span>
              <span className="text-ink font-medium">{fmt(stats.outstanding)}</span> out
            </span>
          </div>
        )}
        <div className="flex gap-0.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'risky', label: 'Risky' },
              { id: 'noweb', label: 'No web' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setViewFilter(opt.id)}
              className={`filter-btn ${viewFilter === opt.id ? 'filter-btn-active' : ''}`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <select
          value={companyFilter === 'all' ? 'all' : String(companyFilter)}
          onChange={(e) =>
            setCompanyFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))
          }
          className="rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink min-w-[140px]"
          aria-label="Team filter"
        >
          <option value="all">All teams</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Client, team, risk…"
          className="flex-1 min-w-[140px] rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink"
        />
        {!loading && (
          <span className="text-[11px] text-muted2">{filtered.length} shown</span>
        )}
        {pickedRows.length > 0 ? (
          <span className="flex items-center gap-2 text-[11px]">
            <button type="button" onClick={() => setMoving(pickedRows)} className="rounded btn-primary px-2 py-1 font-medium">
              Move {pickedRows.length} selected
            </button>
            <button type="button" onClick={() => setPicked(new Set())} className="text-muted2 underline hover:text-ink">
              Clear
            </button>
          </span>
        ) : (
          <span className="text-[11px] text-muted2">Ctrl+click to select several</span>
        )}
        {duplicateCount > 0 && (
          <button
            type="button"
            onClick={() => setMergeOpen(true)}
            className="flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-1 text-[11px] text-ink hover:bg-[var(--color-row-hover)]"
            title="Clients written twice with the same name"
          >
            <AdminIcon name="users" className="w-3 h-3" />
            Duplicates ({duplicateCount})
          </button>
        )}
        {pull ? (
          <span className="flex items-center gap-2 text-[11px] text-muted2 tabular-nums">
            Pulling {pull.done}/{pull.total}
            {pull.failed > 0 && ` · ${pull.failed} failed`}
            <button type="button" onClick={() => (stopPull.current = true)} className="underline hover:text-ink">
              Stop
            </button>
          </span>
        ) : (
          !loading &&
          unpulled.length > 0 && (
            <button
              type="button"
              onClick={() => void pullAll()}
              className="flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-1 text-[11px] text-ink hover:bg-[var(--color-row-hover)]"
              title="Pull details from the web portal for every client that has a login but no data yet"
            >
              <AdminIcon name="refresh" className="w-3 h-3" />
              Pull from web ({unpulled.length})
            </button>
          )
        )}
      </div>

      {loading ? (
        <p className="text-muted2 text-[12px] py-6 text-center">Loading clients…</p>
      ) : filtered.length === 0 ? (
        <div className="panel-surface flex-1 flex items-center justify-center px-4 py-6">
          <p className="text-muted2 text-[12px]">
            {viewFilter === 'risky'
              ? 'No risky clients with loans.'
              : 'No clients match filters.'}
          </p>
        </div>
      ) : (
        <div className="panel-surface flex-1 min-h-0 overflow-hidden flex flex-col">
          <div className="flex-1 min-h-0 overflow-auto admin-table-scroll">
            <table className="w-full border-collapse text-[12px] min-w-[860px]">
              <thead className="sticky top-0 z-[1]">
                <tr className="border-b border-border bg-[var(--color-panel)] text-[10px] uppercase tracking-wider text-label">
                  <th className="text-left font-normal px-3 py-1.5">Client</th>
                  <th className="text-center font-normal px-3 py-1.5">Web</th>
                  <th className="text-center font-normal px-3 py-1.5">Loans</th>
                  <th className="text-center font-normal px-3 py-1.5">Open</th>
                  <th className="text-right font-normal px-3 py-1.5">Outstanding</th>
                  <th className="text-left font-normal px-3 py-1.5">Team</th>
                  <th className="text-left font-normal px-3 py-1.5">Risk</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr
                    key={r.key}
                    className={`border-b border-border last:border-b-0 row-hover cursor-pointer select-none ${picked.has(r.key) ? 'bg-accent/15' : ''}`}
                    aria-selected={picked.has(r.key)}
                    onClick={(e) => {
                      if (!e.ctrlKey && !e.metaKey) setSelected(r);
                      else if (canMove(r)) togglePick(r.key);
                    }}
                  >
                    <td className="px-3 py-1 font-medium text-ink text-accent hover:underline">
                      {r.clientName}
                    </td>
                    <td
                      className="px-3 py-1 text-center"
                      title={
                        webOf(r) === 'data'
                          ? 'Web login set up, details pulled'
                          : webOf(r) === 'login'
                            ? 'Web login set up, nothing pulled yet'
                            : 'No web login'
                      }
                    >
                      {webOf(r) === 'data' ? (
                        <AdminIcon name="check" className="w-4 h-4 inline text-ink" />
                      ) : webOf(r) === 'login' ? (
                        <AdminIcon name="clock" className="w-4 h-4 inline text-muted2" />
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSetup(r);
                          }}
                          className="text-[11px] text-muted2 underline hover:text-ink"
                          title="Set up a web login for this client"
                        >
                          Set up
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-1 text-center tabular-nums text-ink font-medium">
                      {r.totalLoans}
                    </td>
                    <td className="px-3 py-1 text-center tabular-nums text-muted2">
                      {r.openLoans}
                      <span className="text-[10px]">/{r.totalLoans}</span>
                    </td>
                    <td
                      className={`px-3 py-1 text-right tabular-nums font-medium ${
                        r.outstanding > 0 ? 'text-ink' : 'text-muted2'
                      }`}
                    >
                      {fmt(r.outstanding)}
                    </td>
                    <td className="px-3 py-1 text-muted2">
                      {r.companyName ?? 'Unassigned'}
                      {r.companyId != null && owners.get(r.companyId) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMoving([r]);
                          }}
                          className="ml-2 text-[11px] underline hover:text-ink"
                          title="Move this client to another team"
                        >
                          Move
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-1">
                      {r.risks.length === 0 ? (
                        <span className="text-muted2">—</span>
                      ) : (
                        <span className="text-red text-[11px]">{r.risks.join(' · ')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selected && !full && (
        <div className="popup fixed inset-0 z-50 flex items-center justify-center bg-black/50 text-sm text-ink" onClick={() => setSelected(null)}>
          <div className="panel-surface rounded-xl px-5 py-3">{fullError ?? 'Opening the client…'}</div>
        </div>
      )}
      {selected && full && (
        <AdminClientProfile
          key={selected.key}
          ownerId={full.companies.find((c) => c.id === selected.companyId)?.ownerId ?? null}
          name={selected.clientName}
          clients={full.clients.filter((r) => r.companyId === selected.companyId).map((r) => r.client)}
          loans={full.loans.filter((r) => r.companyId === selected.companyId).map((r) => r.loan)}
          reserves={full.reserves.filter((r) => r.companyId === selected.companyId).map((r) => r.reserve)}
          aaaDues={full.dues.filter((r) => r.companyId === selected.companyId).map((r) => r.due)}
          clientInsurance={full.insurance.filter((r) => r.companyId === selected.companyId).map((r) => r.insurance)}
          extraActions={<ClientRecalc accounts={selectedAccounts} />}
          onClose={() => setSelected(null)}
        />
      )}
      {setup && (
        <WebSetupModal
          clientName={setup.clientName}
          clientId={registry.find((c) => c.companyId === setup.companyId && normName(c.client.name) === normName(setup.clientName))?.client.id ?? registry.find((c) => normName(c.client.name) === normName(setup.clientName))?.client.id ?? null}
          teamName={setup.companyName}
          ownerId={setup.companyId != null ? owners.get(setup.companyId) ?? null : null}
          onClose={() => setSetup(null)}
          onSaved={() => {
            setSetup(null);
            void reloadPortalAccounts();
          }}
        />
      )}
      {moving && (
        <TransferClientModal
          clients={moving.filter(canMove).map((r) => ({ key: r.key, name: r.clientName, team: r.companyName ?? 'its team', ownerId: owners.get(r.companyId!)! }))}
          teams={companies.flatMap((c) => {
            const ownerId = owners.get(c.id);
            return ownerId ? [{ ownerId, name: c.name }] : [];
          })}
          onClose={() => setMoving(null)}
          onMoved={(keys) => {
            // The window stays to say what was refused; those stay selected.
            setPicked((p) => new Set([...p].filter((k) => !keys.includes(k))));
            setFull(null);
            void load();
          }}
        />
      )}
      {mergeOpen && <MergeClientsModal candidates={mergeCandidates} owners={owners} activityOf={activityOf} onClose={() => setMergeOpen(false)} onMerged={() => void load()} />}
    </div>
  );
}
