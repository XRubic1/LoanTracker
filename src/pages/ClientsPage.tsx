import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Section } from '@/components/Section';
import { Stat } from '@/components/v2/V2Card';
import { useUiV2 } from '@/lib/uiV2';
import { TeamScopeFilter } from '@/components/TeamScopeFilter';
import { useLinkedTeams } from '@/hooks/useLinkedTeams';
import { matchesTeamScope, type TeamScopeFilterValue } from '@/lib/linkedTeams';
import { copyClientEmails } from '@/lib/clientEmails';
import {
  getNewClientsNeedingReview,
  getVerificationPeriodLabel,
  isClientVerificationAlways,
  isClientVerificationTracked,
  isNewClientInVerificationPeriod,
  isNewClientNeedsReview,
  formatExpenseFee,
  getClientExpenseAmount,
} from '@/lib/clientUtils';
import type { UseDataResult } from '@/hooks/useData';
import { ClientPortalLoginModal } from '@/components/modals/ClientPortalLoginModal';
import { fetchPortalUploads, type PortalAccount } from '@/lib/portalUpload';
import { useMotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { fatalClients } from '@/lib/motusAutoCheck';
import { profileFacts } from '@/lib/clientProfile';
import { batchChange, nameKey, salesChange } from '@/lib/watchList';
import type { BatchRow } from '@/lib/batchPattern';
import { riskActivity, riskScore } from '@/lib/clientRisk';
import { useRiskWeights } from '@/lib/clientRiskWeights';
import { ClientRiskSettings } from '@/components/ClientRiskSettings';
import { buildAging } from '@/lib/arAging';
import { listAnalysisAccounts, loadBatches, loadOpenInvoices } from '@/lib/clientAnalysisApi';
import { matchAccount } from '@/lib/clientProfile';

interface AgedPart {
  amount: number;
  count: number;
}
type ClientAging = { over45: AgedPart; over60: AgedPart } | 'none' | 'error';
/** Reading every client's open invoices from the portal takes a while, so the answers are kept for a few hours. */
const AGING_KEY = 'clientsAging';
const AGING_FRESH_MS = 3 * 60 * 60 * 1000;
const savedAging = (): { at: number; map: Map<number, ClientAging> } => {
  try {
    const raw = JSON.parse(localStorage.getItem(AGING_KEY) ?? 'null') as { at: number; data: [number, ClientAging][] } | null;
    if (raw && Array.isArray(raw.data)) return { at: Number(raw.at) || 0, map: new Map(raw.data) };
  } catch {
    /* nothing saved yet */
  }
  return { at: 0, map: new Map() };
};
const saved = savedAging();
const agingCache = saved.map;
let agingAt = saved.at;
const saveAging = () => {
  agingAt = Date.now();
  try {
    localStorage.setItem(AGING_KEY, JSON.stringify({ at: agingAt, data: [...agingCache].filter(([, v]) => v !== 'error') }));
  } catch {
    /* storage full or blocked: the numbers just are not kept */
  }
};
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

interface ClientsPageProps extends Pick<UseDataResult, 'clients' | 'loans' | 'reserves' | 'aaaDues' | 'clientInsurance'> {
  effectiveOwnerId: string;
  isAccountAdmin: boolean;
  onAddClient: () => void;
  onImportClients: () => void;
  onViewClient: (id: number) => void;
  onEditClient: (id: number) => void;
  onDeleteClient: (id: number) => Promise<void>;
}

export function ClientsPage({
  clients,
  loans,
  reserves,
  aaaDues,
  clientInsurance,
  effectiveOwnerId,
  isAccountAdmin,
  onAddClient,
  onImportClients,
  onViewClient,
  onEditClient,
  onDeleteClient,
}: ClientsPageProps) {
  const [v2] = useUiV2();
  const motus = useMotusAutoCheckContext();
  const fatalNames = new Set((motus ? fatalClients(motus.data, clientInsurance) : []).map((f) => nameKey(f.client)));
  useRiskWeights(); // re-score when the points change
  const [riskOpen, setRiskOpen] = useState(false);
  const [aging, setAging] = useState<Map<number, ClientAging>>(() => new Map(agingCache));
  const [agingProgress, setAgingProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchData, setBatchData] = useState<{ accounts: { id: number; label: string }[]; batches: BatchRow[] } | null>(null);
  const batchesByAccount = useMemo(() => {
    const m = new Map<number, BatchRow[]>();
    for (const b of batchData?.batches ?? []) m.set(b.account_id, [...(m.get(b.account_id) ?? []), b]);
    return m;
  }, [batchData]);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [portalAccounts, setPortalAccounts] = useState<PortalAccount[]>([]);
  const [canManagePortal, setCanManagePortal] = useState(false);
  const [portalClientId, setPortalClientId] = useState<number | null>(null);

  const loadPortalAccounts = useCallback(async () => {
    try {
      const overview = await fetchPortalUploads();
      setPortalAccounts(overview.accounts);
      setCanManagePortal(overview.canManage);
    } catch {
      // The upload service is optional here; the column just shows no logins.
    }
  }, []);

  useEffect(() => {
    void loadPortalAccounts();
  }, [loadPortalAccounts]);

  // The saved batches of every client (a database read, not the portal): they show when a client stopped sending or sells less.
  useEffect(() => {
    void loadBatches()
      .then(setBatchData)
      .catch(() => {
        /* the score is then made without the batch and sales signals */
      });
  }, []);
  const [copyingEmails, setCopyingEmails] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'needs_review' | 'new_client' | 'always_verified'
  >('all');
  const [teamScope, setTeamScope] = useState<TeamScopeFilterValue>(effectiveOwnerId);
  const { options: teamOptions } = useLinkedTeams(effectiveOwnerId, 'linked-group');

  useEffect(() => {
    if (!teamOptions.length) return;
    const hasSelection = teamOptions.some((o) => o.value === teamScope);
    if (hasSelection) return;
    const selfOption = teamOptions.find((o) => o.ownerId === effectiveOwnerId);
    setTeamScope(selfOption?.value ?? teamOptions[0].value);
  }, [teamOptions, teamScope, effectiveOwnerId]);

  const newClientsNeedingReview = getNewClientsNeedingReview(clients);
  const normalizedSearch = searchQuery.trim().toLowerCase();

  const handleDelete = async (id: number, name: string) => {
    if (!window.confirm(`Delete client "${name}"? This cannot be undone.`)) return;
    setDeletingId(id);
    try {
      await onDeleteClient(id);
    } catch (err) {
      // A database refusal is a plain object, not an Error. 23503: saved batches still point at this client.
      const { code, message } = (err ?? {}) as { code?: string; message?: string };
      window.alert(
        code === '23503'
          ? `"${name}" has worksheet batches, so the client cannot be deleted. To remove only its portal login, open Portal on its row and choose Remove login.`
          : message ?? String(err)
      );
    } finally {
      setDeletingId(null);
    }
  };

  const list = clients
    .filter((c) => matchesTeamScope(c.owner_id, teamScope, effectiveOwnerId))
    .filter((c) => {
      if (statusFilter === 'needs_review') return isNewClientNeedsReview(c);
      if (statusFilter === 'new_client') return isNewClientInVerificationPeriod(c);
      if (statusFilter === 'always_verified') return isClientVerificationAlways(c);
      return true;
    })
    .filter((c) => {
      if (!normalizedSearch) return true;
      const haystack = `${c.name} ${c.email ?? ''}`.toLowerCase();
      return haystack.includes(normalizedSearch);
    });

  /** Reads each listed client's open invoices from the portal, four at a time, and fills the Over 45 / Over 60 columns. */
  const loadAging = async () => {
    const todo = list.slice();
    const total = todo.length;
    setAgingProgress({ done: 0, total });
    let accounts: Awaited<ReturnType<typeof listAnalysisAccounts>>['accounts'] = [];
    try {
      accounts = (await listAnalysisAccounts()).accounts;
    } catch (err) {
      setAgingProgress(null);
      window.alert(err instanceof Error ? err.message : 'Could not read the portal logins.');
      return;
    }
    const today = todayEt();
    let done = 0;
    const next = async (): Promise<void> => {
      const c = todo.shift();
      if (!c) return;
      const account = matchAccount(accounts, c, c.name);
      let result: ClientAging = 'none';
      if (account) {
        try {
          const a = buildAging(await loadOpenInvoices(account.id), today);
          result = { over45: { amount: a.over45.amount, count: a.over45.count }, over60: { amount: a.over60.amount, count: a.over60.count } };
        } catch {
          result = 'error';
        }
      }
      agingCache.set(c.id, result);
      setAging(new Map(agingCache));
      setAgingProgress({ done: ++done, total });
      return next();
    };
    await Promise.all([next(), next(), next(), next()]);
    saveAging();
    setAgingProgress(null);
  };

  // Opening the tab reads the A/R of every client unless that was done in the last few hours.
  const autoLoaded = useRef(false);
  useEffect(() => {
    if (autoLoaded.current || list.length === 0 || Date.now() - agingAt < AGING_FRESH_MS) return;
    autoLoaded.current = true;
    void loadAging();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.length]);

  const handleCopyEmails = async () => {
    setCopyingEmails(true);
    try {
      const { copied } = await copyClientEmails(list);
      if (copied === 0) {
        window.alert('No email addresses in the current list.');
        return;
      }
      window.alert(`Copied ${copied} email address${copied !== 1 ? 'es' : ''} to clipboard.`);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      setCopyingEmails(false);
    }
  };

  // The tiles of the new look count the same team as the list.
  const teamClients = clients.filter((c) => matchesTeamScope(c.owner_id, teamScope, effectiveOwnerId));

  return (
    <>
      <ClientRiskSettings open={riskOpen} onClose={() => setRiskOpen(false)} />
      {newClientsNeedingReview.length > 0 && (
        <div className="mb-4 rounded-xl border border-accent/40 bg-accent/5 px-4 py-3 text-[13px] text-ink">
          <strong className="text-accent">{newClientsNeedingReview.length}</strong> new client
          {newClientsNeedingReview.length !== 1 ? 's' : ''} need verification review.
        </div>
      )}

      {v2 && (
        <div className="v2-stats mb-4">
          <Stat label="Clients" value={String(teamClients.length)} sub="on your list" />
          <Stat label="Need review" value={String(teamClients.filter(isNewClientNeedsReview).length)} sub="new clients to verify" tone={teamClients.some(isNewClientNeedsReview) ? 'amber' : 'ink'} />
          <Stat label="In verification" value={String(teamClients.filter(isNewClientInVerificationPeriod).length)} sub="new client period" />
          <Stat label="Always verified" value={String(teamClients.filter(isClientVerificationAlways).length)} sub="checked every time" />
        </div>
      )}

      <div className="page-header">
        <h1 className="page-title">Clients</h1>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void loadAging()}
            disabled={agingProgress != null || list.length === 0}
            title="Reads every listed client's open invoices from the portal. It takes a minute."
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5 disabled:opacity-50"
          >
            {agingProgress ? `Reading A/R… ${agingProgress.done}/${agingProgress.total}` : aging.size ? 'Refresh A/R aging' : 'Load A/R aging'}
          </button>
          <button
            type="button"
            onClick={() => setRiskOpen(true)}
            title="Change how many points each risk signal adds"
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5"
          >
            Risk points
          </button>
          <button
            type="button"
            onClick={() => void handleCopyEmails()}
            disabled={copyingEmails || list.length === 0}
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5 disabled:opacity-50"
          >
            {copyingEmails ? 'Copying…' : 'Copy all emails'}
          </button>
          <button
            type="button"
            onClick={onImportClients}
            className="inline-flex items-center gap-1.5 py-1.5 px-3.5 rounded-lg border border-border text-xs font-medium text-muted2 bg-transparent transition-all hover:border-accent hover:text-accent hover:bg-accent/5"
          >
            Import clients
          </button>
          <button type="button" onClick={onAddClient} className="btn-primary">
            Add client
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 mb-4 items-end">
        <TeamScopeFilter value={teamScope} options={teamOptions} onChange={setTeamScope} />
        <input
          type="search"
          placeholder="Search clients…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="flex-1 min-w-[200px] rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="rounded-lg border border-border bg-surface px-3 py-2 text-[13px] text-ink"
        >
          <option value="all">All clients</option>
          <option value="new_client">In verification period</option>
          <option value="needs_review">Needs review</option>
          <option value="always_verified">Always verified</option>
        </select>
      </div>

      <Section title={`${list.length} client${list.length !== 1 ? 's' : ''}`}>
        <div className="overflow-x-auto -mx-1">
          <table className="w-full min-w-[760px] border-collapse text-[13px] tabular-nums">
            <thead>
              <tr className="border-b border-[rgba(128,128,128,0.22)] text-left text-[11px] font-normal text-muted2">
                <th className="px-2 py-1 font-normal">Client</th>
                <th className="px-2 py-1 font-normal">Email</th>
                <th className="px-2 py-1 font-normal">Expenses</th>
                <th className="px-2 py-1 font-normal">Warning</th>
                <th className="px-2 py-1 text-right font-normal" title="Open invoices older than 45 days (click Load A/R aging)">Over 45</th>
                <th className="px-2 py-1 text-right font-normal" title="Open invoices older than 60 days">Over 60</th>
                <th className="px-2 py-1 text-center font-normal" title="0 to 100, from insurance, accidents, loans, fuel / AAA dues, warning note and verification. Hover a score for the reasons.">Risk</th>
                <th className="px-2 py-1 font-normal">Verification</th>
                <th className="px-2 py-1 font-normal">Portal</th>
                <th className="px-2 py-1"></th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                const needsReview = isNewClientNeedsReview(c);
                const periodLabel = getVerificationPeriodLabel(c);
                const emails = (c.email ?? '').split(/[;,]+/).map((e) => e.trim()).filter(Boolean);
                const warning = c.warning_note?.trim();
                const login = portalAccounts.find((a) => a.client_id === c.id);
                const clientAging = aging.get(c.id);
                const account = batchData ? matchAccount(batchData.accounts.map((a) => ({ ...a, client_id: null as number | null })), c, c.name) : null;
                const rows = account ? (batchesByAccount.get(account.id) ?? []) : null;
                const today = todayEt();
                const newClientNow = isNewClientInVerificationPeriod(c);
                const activity = rows ? riskActivity(batchChange(rows, today), salesChange(rows, today), newClientNow) : null;
                const risk = riskScore({
                  client: c,
                  facts: profileFacts(c.name, { loans, reserves, aaaDues, clientInsurance }),
                  fatalAccident: fatalNames.has(nameKey(c.name)),
                  needsReview,
                  newClient: isNewClientInVerificationPeriod(c),
                  alwaysVerified: isClientVerificationAlways(c),
                  batches: activity?.batches ?? null,
                  sales: activity?.sales ?? null,
                  aging: typeof clientAging === 'object' ? { over45: clientAging.over45.count, over60: clientAging.over60.count } : null,
                });
                return (
                  <tr key={c.id} className={`border-b border-[rgba(128,128,128,0.14)] hover:bg-surface/60 ${needsReview ? 'bg-accent/5' : ''}`}>
                    <td className="max-w-[220px] truncate px-2 py-1 font-semibold text-ink">
                      <button type="button" onClick={() => onViewClient(c.id)} className="max-w-full truncate text-left hover:text-accent hover:underline" title={`View ${c.name}`}>
                        {c.name}
                      </button>
                    </td>
                    <td className="max-w-[220px] truncate px-2 py-1 text-[12px] text-muted2" title={emails.join('; ')}>
                      {emails.length ? emails[0] : '—'}
                      {emails.length > 1 && <span className="ml-1 text-[10px]">+{emails.length - 1}</span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1">
                      <span className="text-ink">{c.expenses ?? '—'}</span>
                      <span className="ml-1.5 tabular-nums text-muted2">{formatExpenseFee(getClientExpenseAmount(c))}</span>
                    </td>
                    <td className="max-w-[220px] px-2 py-1">
                      {warning ? (
                        <span className="block truncate text-[12px] text-accent" title={warning}>
                          {warning}
                        </span>
                      ) : (
                        <span className="text-muted2">—</span>
                      )}
                    </td>
                    {(['over45', 'over60'] as const).map((k) => (
                      <td key={k} className="whitespace-nowrap px-2 py-1 text-right text-[12px]">
                        {clientAging == null ? (
                          <span className="text-muted2">·</span>
                        ) : clientAging === 'none' ? (
                          <span className="text-muted2" title="No portal login for this client">n/a</span>
                        ) : clientAging === 'error' ? (
                          <span className="text-red" title="Could not read the portal">error</span>
                        ) : clientAging[k].count === 0 ? (
                          <span className="text-muted2">—</span>
                        ) : (
                          <span className={k === 'over60' ? 'font-medium text-red' : 'font-medium text-yellow'}>
                            {money(clientAging[k].amount)} <span className="text-[10px] text-muted2">· {clientAging[k].count}</span>
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="px-2 py-1 text-center">
                      <span
                        className={`inline-block min-w-[2rem] rounded px-1.5 text-[12px] font-semibold ${risk.level === 'high' ? 'bg-red/15 text-red' : risk.level === 'medium' ? 'bg-yellow/15 text-yellow' : 'text-muted2'}`}
                        title={risk.reasons.length ? risk.reasons.join(' · ') : 'No risk signals'}
                      >
                        {risk.score}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-[12px]">
                      {isClientVerificationTracked(c) ? (
                        needsReview ? (
                          <span className="font-medium text-accent">{periodLabel}</span>
                        ) : isClientVerificationAlways(c) || periodLabel === 'Reviewed' ? (
                          <span className="text-green">{periodLabel}</span>
                        ) : (
                          <span className="text-muted2">{periodLabel}</span>
                        )
                      ) : (
                        <span className="text-muted2">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-[12px]">
                      <button
                        type="button"
                        onClick={() => setPortalClientId(c.id)}
                        className={login ? 'text-green hover:underline' : 'text-muted2 hover:text-accent'}
                      >
                        {login ? `✓ ${login.username}` : 'Set up'}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">
                      <button type="button" onClick={() => onViewClient(c.id)} className="mr-3 text-xs text-muted2 hover:text-accent">
                        View
                      </button>
                      <button type="button" onClick={() => onEditClient(c.id)} className="mr-3 text-xs text-muted2 hover:text-accent">
                        Edit
                      </button>
                      {isAccountAdmin && (
                        <button
                          type="button"
                          onClick={() => void handleDelete(c.id, c.name)}
                          disabled={deletingId === c.id}
                          className="text-xs text-muted2 hover:text-red disabled:opacity-50"
                        >
                          {deletingId === c.id ? '…' : 'Delete'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.length === 0 && (
            <p className="text-muted2 text-[13px] py-6 text-center">No clients match your filters.</p>
          )}
        </div>
      </Section>

      {portalClientId != null && (
        <ClientPortalLoginModal
          open
          clientId={portalClientId}
          clientName={clients.find((c) => c.id === portalClientId)?.name ?? ''}
          account={portalAccounts.find((a) => a.client_id === portalClientId) ?? null}
          canManage={canManagePortal}
          onClose={() => setPortalClientId(null)}
          onChanged={() => void loadPortalAccounts()}
        />
      )}
    </>
  );
}
