import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAdminDashboardData, type AdminDashboardData } from '@/lib/supabase-db';
import { buildAdminDashboard, type RiskLevel } from '@/lib/adminDashboard';
import { ClientProfile } from '@/components/ClientProfile';
import { setAnalysisOwner } from '@/lib/clientAnalysisApi';
import { AdminIcon, type AdminIconName } from '@/components/superAdmin/AdminIcon';

const todayLocal = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

/** $12.4k / $1.2M — keeps tiles short. */
const short = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${Math.round(a / 1e3)}k` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : String(Math.round(a));
  return `${n < 0 ? '-' : ''}$${s}`;
};
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);

/** Black-and-white risk mark: filled = high, half = medium, empty = low. */
function RiskDot({ level }: { level: RiskLevel }) {
  return (
    <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0 text-ink" aria-label={`${level} risk`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {level === 'high' && <circle cx="8" cy="8" r="6" fill="currentColor" />}
      {level === 'medium' && <path d="M8 2a6 6 0 0 0 0 12Z" fill="currentColor" />}
    </svg>
  );
}

function Panel({ icon, title, right, children }: { icon: AdminIconName; title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="panel-surface min-w-0">
      <div className="flex items-center justify-between gap-2 px-4 py-[11px] border-b border-border">
        <span className="flex items-center gap-2 text-[11px] font-medium text-ink uppercase tracking-[0.04em]">
          <AdminIcon name={icon} className="w-4 h-4 text-muted" />
          {title}
        </span>
        {right}
      </div>
      <div className="p-3.5">{children}</div>
    </section>
  );
}

function Kpi({ icon, label, value, sub, onClick }: { icon: AdminIconName; label: string; value: string; sub?: string; onClick?: () => void }) {
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-[10px] text-label uppercase tracking-[0.05em] mb-2">
        <AdminIcon name={icon} className="w-3.5 h-3.5" />
        {label}
      </div>
      <div className="text-[22px] font-medium leading-none text-ink tabular-nums">{value}</div>
      {sub && <div className="text-[10px] text-muted mt-1.5 truncate">{sub}</div>}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="panel-surface px-4 py-[14px] text-left hover:bg-[var(--color-row-hover)] transition-colors">
      {body}
    </button>
  ) : (
    <div className="panel-surface px-4 py-[14px]">{body}</div>
  );
}

/** A row of label / value / thin bar. */
function Meter({ label, value, share, sub }: { label: string; value: string; share: number; sub?: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="truncate text-ink">{label}</span>
        <span className="tabular-nums text-ink">
          {value}
          {sub && <span className="text-muted"> · {sub}</span>}
        </span>
      </div>
      <div className="mt-1 h-1 bg-[var(--color-border-subtle)]">
        <div className="h-full bg-ink" style={{ width: `${Math.max(2, Math.min(100, share * 100))}%` }} />
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-[10px] text-label uppercase tracking-[0.05em]">{label}</div>
      <div className="text-lg font-medium text-ink tabular-nums leading-tight">{value}</div>
      {sub && <div className="text-[10px] text-muted">{sub}</div>}
    </div>
  );
}


const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function SalesChart({ months, currentMonth }: { months: { month: string; sales: number; invoices: number }[]; currentMonth: string }) {
  const max = Math.max(1, ...months.map((m) => m.sales));
  const done = months.filter((m) => m.month < currentMonth);
  const last = done[done.length - 1];
  const before = done[done.length - 2];
  const change = last && before && before.sales > 0 ? ((last.sales - before.sales) / before.sales) * 100 : null;
  return (
    <div>
      {last && (
        <div className="flex items-baseline gap-2 mb-4">
          <span className="text-[26px] font-medium leading-none text-ink tabular-nums">{short(last.sales)}</span>
          <span className="text-xs text-muted">{MONTHS[Number(last.month.slice(5, 7)) - 1]}</span>
          {change != null && (
            <span className="text-xs tabular-nums text-ink border border-border px-1.5 py-0.5">
              {change >= 0 ? '+' : '-'}
              {Math.abs(Math.round(change))}%
            </span>
          )}
        </div>
      )}
      <div className="space-y-2.5">
        {[...months].reverse().map((m) => {
          const partial = m.month >= currentMonth;
          return (
            <div key={m.month} title={`${m.invoices.toLocaleString('en-US')} invoices`}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="text-muted">
                  {MONTHS[Number(m.month.slice(5, 7)) - 1]}
                  {partial && ' · so far'}
                </span>
                <span className="tabular-nums text-ink">{short(m.sales)}</span>
              </div>
              <div className="mt-1 h-2 bg-[var(--color-border-subtle)]">
                <div className={`h-full ${partial ? 'bg-ink/45' : 'bg-ink'}`} style={{ width: `${Math.max(1, (m.sales / max) * 100)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AgingBlock({ aging, onOpen }: { aging: NonNullable<ReturnType<typeof buildAdminDashboard>['ar']['aging']>; onOpen: (key: string) => void }) {
  const total = Math.max(1, aging.current + aging.over45);
  const mid = Math.max(0, aging.over45 - aging.over60);
  const parts = [
    { label: '0–45 days', amount: aging.current, shade: 'bg-ink/25' },
    { label: '46–60', amount: mid, shade: 'bg-ink/55' },
    { label: '60+', amount: aging.over60, shade: 'bg-ink' },
  ];
  return (
    <div>
      <div className="flex h-3 w-full">
        {parts.map((p) => (
          <div key={p.label} className={p.shade} style={{ width: `${(p.amount / total) * 100}%` }} title={`${p.label}: ${money(p.amount)}`} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3 mt-3">
        {parts.map((p) => (
          <div key={p.label}>
            <div className="flex items-center gap-1.5 text-[10px] text-label uppercase tracking-[0.05em]">
              <span className={`w-2 h-2 ${p.shade}`} />
              {p.label}
            </div>
            <div className="text-lg font-medium text-ink tabular-nums leading-tight">{short(p.amount)}</div>
            <div className="text-[10px] text-muted">{pct(p.amount / total)}</div>
          </div>
        ))}
      </div>
      {aging.worst.length > 0 && (
        <ul className="mt-3 pt-3 border-t border-border space-y-1">
          {aging.worst.map((w) => (
            <li key={w.key}>
              <button type="button" onClick={() => onOpen(w.key)} className="w-full flex items-center justify-between gap-2 text-sm hover:bg-[var(--color-row-hover)] px-1">
                <span className="truncate text-ink">{w.name}</span>
                <span className="tabular-nums text-ink shrink-0">
                  {short(w.over60)} <span className="text-muted">· {Math.round(w.share)}%</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The client profile for another team's client: portal calls are made on that team's behalf while it is open. */
function AdminClientProfile({ ownerId, onClose, ...props }: { ownerId: string | null } & React.ComponentProps<typeof ClientProfile>) {
  // Set while rendering so it is in place before the profile starts loading. It is cleared when the profile is
  // closed (not in an effect cleanup, which React runs early in development and would drop it mid-load).
  useState(() => {
    setAnalysisOwner(ownerId);
    return null;
  });
  return (
    <ClientProfile
      {...props}
      onClose={() => {
        setAnalysisOwner(null);
        onClose();
      }}
    />
  );
}

/**
 * Super Admin home: key figures first, then risk, how clients pay, reserves, loans and fuel.
 * Reads everything once (no polling); Refresh reloads.
 */
export function AdminDashboardTab() {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [company, setCompany] = useState<number | 'all'>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchAdminDashboardData());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Never leave another team selected for Client Analysis when leaving this page.
    return () => setAnalysisOwner(null);
  }, [load]);

  const dash = useMemo(() => {
    if (!data) return null;
    const keep = <T extends { companyId: number | null }>(rows: T[]) => (company === 'all' ? rows : rows.filter((r) => r.companyId === company));
    return buildAdminDashboard(
      {
        loans: keep(data.loans),
        reserves: keep(data.reserves),
        clients: keep(data.clients),
        insurance: keep(data.insurance),
        dues: keep(data.dues),
        payments: keep(data.payments),
        ar: keep(data.ar),
      },
      todayLocal()
    );
  }, [data, company]);

  const q = query.trim().toLowerCase();
  const list = useMemo(() => {
    if (!dash) return [];
    const base = q ? dash.clients.filter((c) => c.name.toLowerCase().includes(q)) : showAll ? dash.clients : dash.clients.filter((c) => c.level !== 'low');
    return base.slice(0, 300);
  }, [dash, q, showAll]);
  const opened = dash?.clients.find((c) => c.key === open) ?? null;

  if (loading && !data) return <div className="p-6 text-sm text-muted">Loading…</div>;
  if (error && !data) return <div className="p-6 text-sm text-red">{error}</div>;
  if (!dash || !data) return null;

  const growth = dash.payments.previous30 > 0 ? (dash.payments.last30 - dash.payments.previous30) / dash.payments.previous30 : null;
  const totalProviders = Math.max(1, dash.payments.byProvider.reduce((s, p) => s + p.outstanding, 0));
  const exposureMax = Math.max(1, ...dash.companies.map((c) => c.exposure));

  return (
    <div className="h-full overflow-auto admin-table-scroll p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-base font-medium text-ink tracking-tight">Overview</h1>
        <div className="flex items-center gap-2">
          <select
            value={company}
            onChange={(e) => setCompany(e.target.value === 'all' ? 'all' : Number(e.target.value))}
            className="rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink"
            aria-label="Team"
          >
            <option value="all">All teams</option>
            {data.companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void load()} disabled={loading} className="flex items-center rounded border border-border bg-surface px-2 py-1 text-ink hover:bg-[var(--color-row-hover)] disabled:opacity-50" title="Refresh">
            <AdminIcon name="refresh" className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      {error && <div className="text-xs text-red">{error}</div>}

      {/* Key figures */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-3">
        <Kpi icon="alert" label="At risk" value={String(dash.totals.atRisk)} sub={`${dash.totals.mediumRisk} watch · ${dash.totals.clients} clients`} onClick={() => { setShowAll(false); setQuery(''); document.getElementById('admin-risk')?.scrollIntoView({ behavior: 'smooth' }); }} />
        <Kpi icon="bank" label="A/R" value={dash.ar.clients ? short(dash.ar.balance) : '—'} sub={dash.ar.clients ? `${short(dash.ar.salesThisMonth)} sales this month` : 'No portal data'} />
        <Kpi icon="coins" label="Loans" value={short(dash.loans.outstanding)} sub={`${dash.loans.open} open · ${dash.loans.overdue.count} late`} />
        <Kpi icon="wallet" label="Reserves" value={short(dash.reserves.remaining)} sub={`${dash.ar.negativeReserves.length} negative · ${dash.reserves.overdue.count} late`} />
        <Kpi icon="fuel" label="Fuel owed" value={short(dash.fuel.owed)} sub={`${dash.fuel.pastDue.count} past due`} />
        <Kpi icon="trend" label="In, 30 days" value={short(dash.payments.last30)} sub={growth == null ? undefined : `${growth >= 0 ? '+' : ''}${Math.round(growth * 100)}% vs before`} />
        <Kpi icon="check" label="On time" value={pct(dash.payments.onTimeLoanRate)} sub="open loans" />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        {/* Clients: risk and details in one table */}
        <div id="admin-risk" className="lg:col-span-3">
          <Panel
            icon="users"
            title="Clients"
            right={
              <div className="flex items-center gap-2">
                <div className="relative">
                  <AdminIcon name="search" className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} className="rounded border border-border bg-surface pl-7 pr-2 py-1 text-[12px] text-ink w-32" placeholder="Client" aria-label="Find client" />
                </div>
                <button type="button" onClick={() => setShowAll((v) => !v)} className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink underline">
                  {showAll ? 'All' : 'Risky'}
                </button>
                <span className="text-[11px] text-muted tabular-nums">{list.length}</span>
              </div>
            }
          >
            {list.length === 0 ? (
              <div className="flex items-center gap-2 text-sm text-muted py-6 justify-center">
                <AdminIcon name="check" /> Nothing to show
              </div>
            ) : (
              <div className="overflow-auto max-h-[460px] -mx-3.5 -my-3.5">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-surface text-[10px] uppercase tracking-[0.05em] text-label">
                    <tr>
                      <th className="text-left font-medium px-3 py-2">Client</th>
                      <th className="hidden sm:table-cell text-left font-medium px-2 py-2 w-20">Risk</th>
                      <th className="text-right font-medium px-2 py-2">A/R</th>
                      <th className="text-right font-medium px-2 py-2">Reserves</th>
                      <th className="text-right font-medium px-2 py-2">Owed</th>
                      <th className="text-left font-medium px-2 py-2">Pays</th>
                      <th className="px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-subtle)]">
                    {list.map((c) => (
                      <tr key={c.key} onClick={() => setOpen(c.key)} className="cursor-pointer hover:bg-[var(--color-row-hover)]">
                        <td className="px-3 py-1.5 max-w-[240px]">
                          <span className="flex items-center gap-2">
                            <RiskDot level={c.level} />
                            <span className="min-w-0">
                              <span className="block truncate text-ink">{c.name}</span>
                              <span className="block truncate text-[11px] text-muted">
                                {c.companyName ?? 'No team'}
                                {c.signals.length > 0 && ` · ${c.signals.slice(0, 2).map((x) => x.label).join(' · ')}`}
                              </span>
                            </span>
                          </span>
                        </td>
                        <td className="hidden sm:table-cell px-2">
                          <span className="block w-16 h-1 bg-[var(--color-border-subtle)]">
                            <span className="block h-full bg-ink" style={{ width: `${c.score}%` }} />
                          </span>
                        </td>
                        <td className="px-2 text-right tabular-nums text-ink">{c.ar ? short(c.ar.balance) : '—'}</td>
                        <td className={`px-2 text-right tabular-nums ${c.ar && c.ar.cashReserves + c.ar.escrowReserves < 0 ? 'text-red font-medium' : 'text-ink'}`} title={c.ar ? `Cash ${money(c.ar.cashReserves)} · Escrow ${money(c.ar.escrowReserves)}` : undefined}>
                          {c.ar ? short(c.ar.cashReserves + c.ar.escrowReserves) : '—'}
                        </td>
                        <td className="px-2 text-right tabular-nums text-ink">{short(c.loanOutstanding + c.reserveRemaining + c.fuelOwed)}</td>
                        <td className="px-2 text-muted">{c.registry?.expenses ?? '—'}</td>
                        <td className="px-2 text-muted"><AdminIcon name="chevron" className="w-3.5 h-3.5" /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        {/* Sales and how clients pay */}
        <div className="lg:col-span-2 flex flex-col gap-4">
          <Panel icon="trend" title="Sales">
            {dash.ar.salesByMonth.length === 0 ? (
              <div className="text-sm text-muted py-8 text-center">No portal data yet</div>
            ) : (
              <SalesChart months={dash.ar.salesByMonth} currentMonth={todayLocal().slice(0, 7)} />
            )}
          </Panel>
          <Panel icon="clock" title="A/R aging">
            {dash.ar.aging == null ? (
              <div className="text-sm text-muted py-4 text-center">Fills in after the next daily check</div>
            ) : (
              <AgingBlock aging={dash.ar.aging} onOpen={setOpen} />
            )}
          </Panel>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-1">
        <Panel icon="bank" title="A/R & sales">
          {dash.ar.clients === 0 ? (
            <div className="text-sm text-muted py-4 text-center">No portal data yet</div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <Stat label="A/R" value={money(dash.ar.balance)} sub={dash.ar.change30 == null ? undefined : `${dash.ar.change30 >= 0 ? '+' : '-'}${short(Math.abs(dash.ar.change30))} / 30d`} />
                <Stat label="Sales, this month" value={money(dash.ar.salesThisMonth)} />
                <Stat label="Sales, last month" value={money(dash.ar.salesLastMonth)} />
                <Stat label="Limit alerts" value={String(dash.ar.nearLimit + dash.ar.overLimit)} sub={dash.ar.salesDrops ? `${dash.ar.salesDrops} sales drops` : undefined} />
              </div>
              <div className="space-y-2">
                {dash.ar.top.map((t) => (
                  <button key={t.key} type="button" onClick={() => setOpen(t.key)} className="block w-full text-left">
                    <Meter label={t.name} value={short(t.balance)} sub={t.sales != null ? `${short(t.sales)} sales` : undefined} share={t.balance / Math.max(1, dash.ar.top[0].balance)} />
                  </button>
                ))}
              </div>
            </>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Panel icon="wallet" title="Reserves">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Left to deduct" value={money(dash.reserves.remaining)} sub={`${dash.reserves.open} open`} />
            <Stat label="Late" value={String(dash.reserves.overdue.count)} sub={dash.reserves.overdue.count ? money(dash.reserves.overdue.amount) : undefined} />
          </div>
          <div className="mt-3 pt-3 border-t border-border">
            <div className="flex items-baseline justify-between text-[10px] text-label uppercase tracking-[0.05em] mb-1.5">
              <span>Negative</span>
              <span className="tabular-nums text-ink">{dash.ar.negativeReserves.length}</span>
            </div>
            {dash.ar.negativeReserves.length === 0 ? (
              <div className="text-xs text-muted">None</div>
            ) : (
              <ul className="space-y-1 max-h-40 overflow-auto">
                {dash.ar.negativeReserves.map((n) => (
                  <li key={n.key}>
                    <button type="button" onClick={() => setOpen(n.key)} className="w-full flex items-center justify-between gap-2 text-sm hover:bg-[var(--color-row-hover)] px-1">
                      <span className="truncate text-ink">{n.name}</span>
                      <span className="tabular-nums text-ink shrink-0">-{money(Math.abs(n.amount))}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>

        <Panel icon="coins" title="Loans">
          <div className="grid grid-cols-2 gap-3 mb-3">
            <Stat label="Owed" value={money(dash.loans.outstanding)} sub={`${dash.loans.open} open · ${dash.loans.closed} closed`} />
            <Stat label="Late" value={String(dash.loans.overdue.count)} sub={dash.loans.overdue.count ? `${money(dash.loans.overdue.amount)} · up to ${dash.loans.worstLoanWeeks}w` : undefined} />
          </div>
          <div className="space-y-2">
            {dash.payments.byProvider.slice(0, 4).map((p) => (
              <Meter key={p.name} label={p.name} value={short(p.outstanding)} sub={String(p.count)} share={p.outstanding / totalProviders} />
            ))}
          </div>
        </Panel>

        <Panel icon="fuel" title="Fuel">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Owed" value={money(dash.fuel.owed)} sub={`${dash.fuel.openDues} open`} />
            <Stat label="Past due" value={String(dash.fuel.pastDue.count)} sub={dash.fuel.pastDue.count ? money(dash.fuel.pastDue.amount) : undefined} />
            <Stat label="Paid, 30 days" value={money(dash.fuel.collected30)} />
            <Stat label="Not received" value={String(dash.fuel.notReceived.count)} sub={dash.fuel.notReceived.count ? money(dash.fuel.notReceived.amount) : undefined} />
          </div>
          {data.dues.length === 0 && data.payments.length === 0 && (
            <div className="mt-3 text-[10px] text-muted">No fuel rows visible yet.</div>
          )}
        </Panel>

        <Panel icon="shield" title="Insurance">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Out" value={String(dash.insurance.out)} />
            <Stat label="Cancelling" value={String(dash.insurance.cancelling)} sub={dash.insurance.cancellingSoon ? `${dash.insurance.cancellingSoon} within 7d` : undefined} />
            <Stat label="OK" value={String(dash.insurance.ok)} />
            <Stat label="New clients" value={String(dash.totals.newClients)} />
          </div>
        </Panel>
      </div>

      {dash.companies.length > 1 && (
        <Panel icon="building" title="Teams">
          <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
            {dash.companies.slice(0, 10).map((c) => (
              <Meter key={c.id ?? 'x'} label={c.name} value={short(c.exposure)} sub={c.atRisk ? `${c.atRisk} at risk` : `${c.clients}`} share={c.exposure / exposureMax} />
            ))}
          </div>
        </Panel>
      )}

      {opened && (
        <AdminClientProfile
          key={opened.key}
          ownerId={data.companies.find((c) => c.id === opened.companyId)?.ownerId ?? null}
          name={opened.name}
          clients={data.clients.filter((r) => r.companyId === opened.companyId).map((r) => r.client)}
          loans={data.loans.filter((r) => r.companyId === opened.companyId).map((r) => r.loan)}
          reserves={data.reserves.filter((r) => r.companyId === opened.companyId).map((r) => r.reserve)}
          aaaDues={data.dues.filter((r) => r.companyId === opened.companyId).map((r) => r.due)}
          clientInsurance={data.insurance.filter((r) => r.companyId === opened.companyId).map((r) => r.insurance)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
