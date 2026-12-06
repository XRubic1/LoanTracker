import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchAdminDashboardData, type AdminDashboardData } from '@/lib/supabase-db';
import { buildAdminDashboard, type ClientRisk, type RiskLevel, type DayMoney } from '@/lib/adminDashboard';
import { Badge } from '@/components/Badge';
import { Modal } from '@/components/Modal';
import { AdminIcon, type AdminIconName } from '@/components/superAdmin/AdminIcon';
import { getClientInsuranceStatusLabel } from '@/lib/clientInsuranceUtils';
import { fmtDate } from '@/lib/utils';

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

const WEEK_SHADES = { loans: 'bg-ink', reserves: 'bg-ink/55', fuel: 'bg-ink/25' } as const;

const DOW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function DaysChart({ weeks }: { weeks: DayMoney[] }) {
  const max = Math.max(1, ...weeks.map((w) => w.total));
  return (
    <div>
      <div className="flex items-end gap-1.5 h-28">
        {weeks.map((w) => (
          <div key={w.day} className="flex-1 h-full flex flex-col justify-end" title={`${fmtDate(w.day)} · ${money(w.total)}`}>
            <div className="flex flex-col-reverse" style={{ height: `${(w.total / max) * 100}%` }}>
              {(['loans', 'reserves', 'fuel'] as const).map((k) => (
                <div key={k} className={WEEK_SHADES[k]} style={{ height: w.total ? `${(w[k] / w.total) * 100}%` : 0 }} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="flex gap-1.5 mt-1">
        {weeks.map((w) => (
          <div key={w.day} className="flex-1 text-center text-[9px] text-muted leading-tight">
            {DOW[new Date(w.day + 'T12:00:00').getDay()]}
            <div>{w.day.slice(8)}</div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-2 text-[10px] text-muted">
        {(['loans', 'reserves', 'fuel'] as const).map((k) => (
          <span key={k} className="flex items-center gap-1 capitalize">
            <span className={`w-2 h-2 ${WEEK_SHADES[k]}`} />
            {k}
          </span>
        ))}
      </div>
    </div>
  );
}

function ClientDetail({ c, onClose }: { c: ClientRisk; onClose: () => void }) {
  const reg = c.registry;
  return (
    <Modal open onClose={onClose} title={c.name} panelClassName="panel-surface rounded-xl p-5 w-[640px] max-w-[95vw] max-h-[88vh] overflow-auto">
      <div className="flex items-center justify-between gap-3 -mt-1 mb-3 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <AdminIcon name="building" className="w-3.5 h-3.5" />
          {c.companyName ?? 'No team'}
        </span>
        <span className="flex items-center gap-1.5 text-ink">
          <RiskDot level={c.level} />
          <span className="tabular-nums">{c.score}</span>
        </span>
      </div>

      {c.signals.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 mb-4">
          {c.signals.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1 border border-border px-2 py-0.5 text-[11px] text-ink">
              <AdminIcon name="alert" className="w-3 h-3" />
              {s.label}
            </span>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-1.5 mb-4 text-xs text-muted">
          <AdminIcon name="check" className="w-3.5 h-3.5" /> No warnings
        </div>
      )}

      <div className="grid grid-cols-3 gap-3 mb-4">
        <Stat label="Loans owed" value={money(c.loanOutstanding)} />
        <Stat label="Reserve left" value={money(c.reserveRemaining)} />
        <Stat label="Fuel owed" value={money(c.fuelOwed)} />
      </div>

      {c.ar && (
        <DetailList icon="bank" title="A/R & sales">
          <DetailRow left="A/R" right={c.ar.change30 != null ? <span className="text-[11px] text-muted tabular-nums">{c.ar.change30 >= 0 ? '+' : '-'}{short(Math.abs(c.ar.change30))} / 30d</span> : null} value={money(c.ar.balance)} />
          {c.ar.creditLimit > 0 && <DetailRow left="Credit limit" right={<span className="text-[11px] text-muted tabular-nums">{Math.round(c.ar.usedPercent)}% used</span>} value={money(c.ar.creditLimit)} />}
          <DetailRow left="Reserves (cash / escrow)" right={null} value={`${money(c.ar.cashReserves)} / ${money(c.ar.escrowReserves)}`} />
          {c.ar.months.map((m) => (
            <DetailRow key={m.month} left={`Sales ${m.month.slice(0, 7)}`} right={m.invoiceCount != null ? <span className="text-[11px] text-muted">{m.invoiceCount} inv</span> : null} value={m.sales != null ? money(m.sales) : '—'} />
          ))}
        </DetailList>
      )}
      {c.loans.length > 0 && (
        <DetailList icon="coins" title="Loans">
          {c.loans.map(({ loan, remaining, overdueWeeks }) => (
            <DetailRow
              key={loan.id}
              left={`${loan.ref || `#${loan.id}`} · ${loan.paidCount}/${loan.totalInstallments}`}
              right={loan.paidCount >= loan.totalInstallments ? <Badge variant="closed">Closed</Badge> : overdueWeeks > 0 ? <Badge variant="overdue">{overdueWeeks}w late</Badge> : <Badge variant="ok">On track</Badge>}
              value={money(remaining)}
            />
          ))}
        </DetailList>
      )}
      {c.reserves.length > 0 && (
        <DetailList icon="wallet" title="Reserves">
          {c.reserves.map(({ reserve, remaining, overdue }) => (
            <DetailRow
              key={reserve.id}
              left={`${reserve.paidCount}/${reserve.installments} deducted`}
              right={reserve.paidCount >= reserve.installments ? <Badge variant="closed">Done</Badge> : overdue ? <Badge variant="overdue">Late</Badge> : <Badge variant="ok">On track</Badge>}
              value={money(remaining)}
            />
          ))}
        </DetailList>
      )}
      {c.dues.length > 0 && (
        <DetailList icon="fuel" title="Fuel">
          {c.dues.map(({ due, remaining, status }) => (
            <DetailRow
              key={due.id}
              left={`${due.payee} · week ${fmtDate(due.weekStart)}`}
              right={status === 'past_due' ? <Badge variant="overdue">Past due</Badge> : <Badge variant="due">Open</Badge>}
              value={money(remaining)}
            />
          ))}
        </DetailList>
      )}
      {c.insurance && (
        <DetailList icon="shield" title="Insurance">
          <DetailRow left={`MC ${c.insurance.mc || '—'} · DOT ${c.insurance.dot || '—'}`} right={null} value={getClientInsuranceStatusLabel(c.insurance)} />
        </DetailList>
      )}
      {reg && (
        <DetailList icon="users" title="Client">
          <DetailRow left="Pays by" right={null} value={reg.expenses ?? '—'} />
          {reg.email && (
            <DetailRow left={<span className="flex items-center gap-1.5"><AdminIcon name="mail" className="w-3.5 h-3.5" />Email</span>} right={null} value={reg.email.split(';')[0]} />
          )}
          {reg.started_date && <DetailRow left="Started" right={null} value={fmtDate(reg.started_date)} />}
          {reg.warning_note?.trim() && <DetailRow left="Note" right={null} value={reg.warning_note} />}
        </DetailList>
      )}

      <div className="flex justify-end mt-4">
        <button type="button" onClick={onClose} className="rounded border border-border bg-surface px-3 py-1 text-[12px] text-ink hover:bg-[var(--color-row-hover)]">
          Close
        </button>
      </div>
    </Modal>
  );
}

function DetailList({ icon, title, children }: { icon: AdminIconName; title: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <div className="flex items-center gap-1.5 text-[10px] text-label uppercase tracking-[0.05em] mb-1">
        <AdminIcon name={icon} className="w-3.5 h-3.5" />
        {title}
      </div>
      <div className="border border-border divide-y divide-[var(--color-border-subtle)]">{children}</div>
    </div>
  );
}

function DetailRow({ left, right, value }: { left: React.ReactNode; right: React.ReactNode; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm">
      <span className="min-w-0 truncate text-muted">{left}</span>
      <span className="flex items-center gap-2 shrink-0">
        {right}
        <span className="tabular-nums text-ink max-w-[220px] truncate">{value}</span>
      </span>
    </div>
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
  const [showAll, setShowAll] = useState(false);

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
    return base.slice(0, q || showAll ? 200 : 12);
  }, [dash, q, showAll]);
  const opened = dash?.clients.find((c) => c.key === open) ?? null;

  if (loading && !data) return <div className="p-6 text-sm text-muted">Loading…</div>;
  if (error && !data) return <div className="p-6 text-sm text-red">{error}</div>;
  if (!dash || !data) return null;

  const growth = dash.payments.previous30 > 0 ? (dash.payments.last30 - dash.payments.previous30) / dash.payments.previous30 : null;
  const totalProviders = Math.max(1, dash.payments.byProvider.reduce((s, p) => s + p.outstanding, 0));
  const m = dash.payments.byMethod;
  const mTotal = Math.max(1, m.wire + m.ach + m.none);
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
        <Kpi icon="alert" label="At risk" value={String(dash.totals.atRisk)} sub={`${dash.totals.mediumRisk} watch · ${dash.totals.clients} clients`} onClick={() => { setShowAll(false); document.getElementById('admin-risk')?.scrollIntoView({ behavior: 'smooth' }); }} />
        <Kpi icon="bank" label="A/R" value={dash.ar.clients ? short(dash.ar.balance) : '—'} sub={dash.ar.clients ? `${short(dash.ar.salesThisMonth)} sales this month` : 'No portal data'} />
        <Kpi icon="coins" label="Loans" value={short(dash.loans.outstanding)} sub={`${dash.loans.open} open · ${dash.loans.overdue.count} late`} />
        <Kpi icon="wallet" label="Reserves" value={short(dash.reserves.remaining)} sub={`${dash.ar.negativeReserves.length} negative · ${dash.reserves.overdue.count} late`} />
        <Kpi icon="fuel" label="Fuel owed" value={short(dash.fuel.owed)} sub={`${dash.fuel.pastDue.count} past due`} />
        <Kpi icon="trend" label="In, 30 days" value={short(dash.payments.last30)} sub={growth == null ? undefined : `${growth >= 0 ? '+' : ''}${Math.round(growth * 100)}% vs before`} />
        <Kpi icon="check" label="On time" value={pct(dash.payments.onTimeLoanRate)} sub="open loans" />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        {/* Risk */}
        <div id="admin-risk" className="lg:col-span-3">
          <Panel
            icon="alert"
            title="Client risk"
            right={
              <div className="flex items-center gap-2">
                <div className="relative">
                  <AdminIcon name="search" className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} className="rounded border border-border bg-surface pl-7 pr-2 py-1 text-[12px] text-ink w-32" placeholder="Client" aria-label="Find client" />
                </div>
                <button type="button" onClick={() => setShowAll((v) => !v)} className="text-xs text-muted hover:text-ink underline">
                  {showAll ? 'Risky' : 'All'}
                </button>
              </div>
            }
          >
            {list.length === 0 ? (
              <div className="flex items-center gap-2 text-sm text-muted py-6 justify-center">
                <AdminIcon name="check" /> Nothing to flag
              </div>
            ) : (
              <ul className="divide-y divide-[var(--color-border-subtle)] -my-1.5">
                {list.map((c) => (
                  <li key={c.key}>
                    <button type="button" onClick={() => setOpen(c.key)} className="w-full flex items-center gap-3 py-2 text-left hover:bg-[var(--color-row-hover)] px-1">
                      <RiskDot level={c.level} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink">{c.name}</span>
                        <span className="block truncate text-[11px] text-muted">
                          {c.companyName ?? 'No team'}
                          {c.signals.length > 0 && ` · ${c.signals.slice(0, 2).map((s) => s.label).join(' · ')}`}
                        </span>
                      </span>
                      <span className="hidden sm:block w-16 h-1 bg-[var(--color-border-subtle)] shrink-0">
                        <span className="block h-full bg-ink" style={{ width: `${c.score}%` }} />
                      </span>
                      <span className="w-14 text-right text-xs tabular-nums text-ink shrink-0">{c.loanOutstanding > 0 ? short(c.loanOutstanding) : '—'}</span>
                      <AdminIcon name="chevron" className="w-3.5 h-3.5 text-muted shrink-0" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        {/* Payments */}
        <div className="lg:col-span-2">
          <Panel icon="trend" title="Money in · Mon–Fri">
            <DaysChart weeks={dash.payments.days} />
            <div className="grid grid-cols-3 gap-3 mt-4 pt-3 border-t border-border">
              <Stat label="Wire" value={String(m.wire)} sub={pct(m.wire / mTotal)} />
              <Stat label="ACH" value={String(m.ach)} sub={pct(m.ach / mTotal)} />
              <Stat label="Unset" value={String(m.none)} sub={pct(m.none / mTotal)} />
            </div>
          </Panel>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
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
        <Panel icon="users" title="Clients" right={<span className="text-[11px] text-muted tabular-nums">{dash.clients.length}</span>}>
          <div className="overflow-auto max-h-[420px] -mx-3.5 -my-3.5">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-[10px] uppercase tracking-[0.05em] text-label">
                <tr>
                  <th className="text-left font-medium px-3 py-2">Client</th>
                  <th className="text-right font-medium px-2 py-2">A/R</th>
                  <th className="text-right font-medium px-2 py-2">Sales</th>
                  <th className="text-right font-medium px-2 py-2">Owed</th>
                  <th className="text-left font-medium px-2 py-2">Pays</th>
                  <th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--color-border-subtle)]">
                {dash.clients.map((c) => (
                  <tr key={c.key} onClick={() => setOpen(c.key)} className="cursor-pointer hover:bg-[var(--color-row-hover)]">
                    <td className="px-3 py-1.5 max-w-[180px]">
                      <span className="flex items-center gap-2">
                        <RiskDot level={c.level} />
                        <span className="truncate text-ink">{c.name}</span>
                      </span>
                    </td>
                    <td className="px-2 text-right tabular-nums text-ink">{c.ar ? short(c.ar.balance) : '—'}</td>
                    <td className="px-2 text-right tabular-nums text-ink">{c.ar && (c.ar.salesThisMonth ?? c.ar.salesLastMonth) != null ? short((c.ar.salesThisMonth ?? c.ar.salesLastMonth)!) : '—'}</td>
                    <td className="px-2 text-right tabular-nums text-ink">{short(c.loanOutstanding + c.reserveRemaining + c.fuelOwed)}</td>
                    <td className="px-2 text-muted">{c.registry?.expenses ?? '—'}</td>
                    <td className="px-2 text-muted"><AdminIcon name="chevron" className="w-3.5 h-3.5" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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

      {opened && <ClientDetail c={opened} onClose={() => setOpen(null)} />}
    </div>
  );
}
