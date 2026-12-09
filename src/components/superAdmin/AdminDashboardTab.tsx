import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchAdminDashboardData, type AdminDashboardData } from '@/lib/supabase-db';
import { buildAdminDashboard, type RiskLevel } from '@/lib/adminDashboard';
import { AdminDetailView, type DetailKind } from '@/components/superAdmin/AdminDetailView';
import { ClientProfile } from '@/components/ClientProfile';
import { setAnalysisOwner, snapshotAnalysis } from '@/lib/clientAnalysisApi';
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

function Panel({
  icon,
  title,
  right,
  children,
  fill,
  flush,
  onOpen,
  className = '',
}: {
  icon: AdminIconName;
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  /** Stretch to the height the grid gives it; the body scrolls. */
  fill?: boolean;
  /** No padding around the body (tables). */
  flush?: boolean;
  /** Makes the header a button that opens the full list. */
  onOpen?: () => void;
  className?: string;
}) {
  return (
    <section className={`panel-surface min-w-0 ${fill ? 'flex flex-col min-h-0 h-full' : ''} ${className}`}>
      <div
        className={`flex items-center justify-between gap-2 px-4 py-[11px] border-b border-border shrink-0 ${onOpen ? 'cursor-pointer hover:bg-[var(--color-row-hover)]' : ''}`}
        onClick={onOpen}
        role={onOpen ? 'button' : undefined}
        title={onOpen ? 'View details' : undefined}
      >
        <span className="flex items-center gap-2 text-[11px] font-medium text-ink uppercase tracking-[0.04em]">
          <AdminIcon name={icon} className="w-4 h-4 text-muted" />
          {title}
        </span>
        {right ?? (onOpen && <AdminIcon name="chevron" className="w-3.5 h-3.5 text-muted" />)}
      </div>
      <div className={`${flush ? '' : 'p-3.5'} ${fill ? 'flex-1 min-h-0 overflow-auto admin-table-scroll' : ''}`}>{children}</div>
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
                <div className="h-full bg-ink" style={{ width: `${Math.max(1, (m.sales / max) * 100)}%`, opacity: partial ? 0.45 : 1 }} />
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
    { label: '0–45 days', amount: aging.current, opacity: 0.25 },
    { label: '46–60', amount: mid, opacity: 0.55 },
    { label: '60+', amount: aging.over60, opacity: 1 },
  ];
  return (
    <div>
      <div className="flex h-3 w-full">
        {parts.map((p) => (
          <div key={p.label} className="bg-ink" style={{ width: `${(p.amount / total) * 100}%`, opacity: p.opacity }} title={`${p.label}: ${money(p.amount)}`} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3 mt-3">
        {parts.map((p) => (
          <div key={p.label}>
            <div className="flex items-center gap-1.5 text-[10px] text-label uppercase tracking-[0.05em]">
              <span className="w-2 h-2 bg-ink" style={{ opacity: p.opacity }} />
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
export function AdminClientProfile({ ownerId, onClose, ...props }: { ownerId: string | null } & React.ComponentProps<typeof ClientProfile>) {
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
  const [view, setView] = useState<DetailKind | null>(null);
  /** Progress of "Populate" (A/R aging), null when not running. */
  const [fill, setFill] = useState<{ done: number; total: number; failed: number } | null>(null);
  const stopFill = useRef(false);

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

  /** Temporary: reads today's portal figures (with A/R aging) for every client that has none yet, a few at a time. */
  const populateAging = async () => {
    if (!data || fill) return;
    const todo = data.ar.filter((r) => !r.aging).map((r) => ({ id: r.accountId, owner: data.companies.find((c) => c.id === r.companyId)?.ownerId ?? null }));
    if (todo.length === 0) return;
    stopFill.current = false;
    const progress = { done: 0, total: todo.length, failed: 0 };
    setFill({ ...progress });
    let next = 0;
    const worker = async () => {
      while (!stopFill.current && next < todo.length) {
        const job = todo[next++];
        try {
          await snapshotAnalysis(job.id, job.owner);
        } catch {
          progress.failed += 1;
        }
        progress.done += 1;
        setFill({ ...progress });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setFill(null);
    await load();
  };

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
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Kpi icon="alert" label="At risk" value={String(dash.totals.atRisk)} sub={`${dash.totals.mediumRisk} watch · ${dash.totals.clients} clients`} onClick={() => { setShowAll(false); setQuery(''); document.getElementById('admin-risk')?.scrollIntoView({ behavior: 'smooth' }); }} />
        <Kpi onClick={() => setView('sales')} icon="bank" label="A/R" value={dash.ar.clients ? short(dash.ar.balance) : '—'} sub={dash.ar.clients ? `${short(dash.ar.salesThisMonth)} sales this month` : 'No portal data'} />
        <Kpi onClick={() => setView('loans')} icon="coins" label="Loans" value={short(dash.loans.outstanding)} sub={`${dash.loans.open} open · ${dash.loans.overdue.count} late`} />
        <Kpi onClick={() => setView('reserves')} icon="wallet" label="Reserves" value={short(dash.reserves.remaining)} sub={`${dash.ar.negativeReserves.length} negative · ${dash.reserves.overdue.count} late`} />
        <Kpi onClick={() => setView('fuel')} icon="fuel" label="Fuel owed" value={short(dash.fuel.owed)} sub={`${dash.fuel.pastDue.count} past due`} />
        <Kpi icon="trend" label="In, 30 days" value={short(dash.payments.last30)} sub={growth == null ? undefined : `${growth >= 0 ? '+' : ''}${Math.round(growth * 100)}% vs before`} />
      </div>

      {/* Clients (wide) next to Sales and top A/R, one fixed height */}
      <div className="grid gap-4 lg:grid-cols-12 lg:h-[500px]">
        {/* Clients: risk and details in one table */}
        <div id="admin-risk" className="lg:col-span-8 min-h-0">
          <Panel
            fill
            flush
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
              <div className="flex items-center gap-2 text-sm text-muted py-10 justify-center">
                <AdminIcon name="check" /> Nothing to show
              </div>
            ) : (
              <div>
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

        <div className="lg:col-span-4 flex flex-col gap-4 min-h-0">
          <Panel icon="trend" title="Sales" onOpen={() => setView('sales')}>
            {dash.ar.salesByMonth.length === 0 ? (
              <div className="text-sm text-muted py-6 text-center">No portal data yet</div>
            ) : (
              <SalesChart months={dash.ar.salesByMonth} currentMonth={todayLocal().slice(0, 7)} />
            )}
          </Panel>
          <div className="flex-1 min-h-0">
            <Panel fill icon="bank" title="Biggest A/R" onOpen={() => setView('sales')}>
              {dash.ar.top.length === 0 ? (
                <div className="text-sm text-muted py-4 text-center">No portal data yet</div>
              ) : (
                <div className="space-y-2.5">
                  {dash.ar.top.map((t) => (
                    <button key={t.key} type="button" onClick={() => setOpen(t.key)} className="block w-full text-left">
                      <Meter label={t.name} value={short(t.balance)} share={t.balance / Math.max(1, dash.ar.top[0].balance)} />
                    </button>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        </div>
      </div>

      {/* Money panels: all the same size */}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel
          icon="clock"
          title="A/R aging"
          right={
            fill ? (
              <span className="flex items-center gap-2 text-[11px] text-muted tabular-nums">
                {fill.done}/{fill.total}
                {fill.failed > 0 && ` · ${fill.failed} failed`}
                <button type="button" onClick={() => (stopFill.current = true)} className="underline hover:text-ink">
                  Stop
                </button>
              </span>
            ) : data.ar.some((r) => !r.aging) ? (
              <button
                type="button"
                onClick={() => void populateAging()}
                className="flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-0.5 text-[11px] text-ink hover:bg-[var(--color-row-hover)]"
                title="Read today's A/R aging from the portal for every client that has none"
              >
                <AdminIcon name="refresh" className="w-3 h-3" />
                Populate ({data.ar.filter((r) => !r.aging).length})
              </button>
            ) : undefined
          }
        >
          {dash.ar.aging == null ? (
            <div className="text-sm text-muted py-6 text-center">Fills in after the next daily check</div>
          ) : (
            <AgingBlock aging={dash.ar.aging} onOpen={setOpen} />
          )}
        </Panel>

        <Panel icon="wallet" title="Reserves" onOpen={() => setView('reserves')}>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Left to deduct" value={money(dash.reserves.remaining)} sub={`${dash.reserves.open} open · ${dash.reserves.overdue.count} late`} />
            <Stat label="Negative" value={String(dash.ar.negativeReserves.length)} sub={dash.ar.negativeReserves.length ? `-${money(Math.abs(dash.ar.negativeReserves.reduce((t, n) => t + n.amount, 0)))}` : undefined} />
          </div>
          {dash.ar.negativeReserves.length > 0 && (
            <ul className="mt-3 pt-3 border-t border-border space-y-1 max-h-32 overflow-auto admin-table-scroll">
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
        </Panel>

        <Panel icon="coins" title="Loans" onOpen={() => setView('loans')}>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Owed" value={money(dash.loans.outstanding)} sub={`${dash.loans.open} open · ${dash.loans.closed} closed`} />
            <Stat label="Late" value={String(dash.loans.overdue.count)} sub={dash.loans.overdue.count ? `${money(dash.loans.overdue.amount)} · up to ${dash.loans.worstLoanWeeks}w` : undefined} />
          </div>
          <div className="mt-3 pt-3 border-t border-border space-y-2">
            {dash.payments.byProvider.slice(0, 4).map((p) => (
              <Meter key={p.name} label={p.name} value={short(p.outstanding)} sub={String(p.count)} share={p.outstanding / totalProviders} />
            ))}
          </div>
        </Panel>

        <Panel icon="fuel" title="Fuel" onOpen={() => setView('fuel')}>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Owed" value={money(dash.fuel.owed)} sub={`${dash.fuel.openDues} open`} />
            <Stat label="Past due" value={String(dash.fuel.pastDue.count)} sub={dash.fuel.pastDue.count ? money(dash.fuel.pastDue.amount) : undefined} />
            <Stat label="Paid, 30 days" value={money(dash.fuel.collected30)} />
            <Stat label="Not received" value={String(dash.fuel.notReceived.count)} sub={dash.fuel.notReceived.count ? money(dash.fuel.notReceived.amount) : undefined} />
          </div>
        </Panel>

        <Panel icon="shield" title="Insurance">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Out" value={String(dash.insurance.out)} />
            <Stat label="Cancelling" value={String(dash.insurance.cancelling)} sub={dash.insurance.cancellingSoon ? `${dash.insurance.cancellingSoon} within 7d` : undefined} />
            <Stat label="OK" value={String(dash.insurance.ok)} />
            <Stat label="New clients" value={String(dash.totals.newClients)} />
          </div>
        </Panel>

        <Panel icon="building" title="Teams" onOpen={() => setView('teams')}>
          <div className="space-y-2.5">
            {dash.companies.slice(0, 5).map((c) => (
              <Meter key={c.id ?? 'x'} label={c.name} value={short(c.exposure)} sub={c.atRisk ? `${c.atRisk} at risk` : `${c.clients}`} share={c.exposure / exposureMax} />
            ))}
          </div>
        </Panel>
      </div>

      {view && <AdminDetailView kind={view} dash={dash} onClose={() => setView(null)} onOpenClient={setOpen} onPickTeam={(id) => setCompany(id ?? 'all')} />}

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
