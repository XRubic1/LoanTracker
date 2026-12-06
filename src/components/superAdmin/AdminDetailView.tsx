import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { Badge } from '@/components/Badge';
import { AdminIcon, type AdminIconName } from '@/components/superAdmin/AdminIcon';
import {
  fuelDetailRows,
  loanDetailRows,
  reserveDetailRows,
  salesDetailRows,
  type AdminDashboard,
} from '@/lib/adminDashboard';
import { fmtDate } from '@/lib/utils';

export type DetailKind = 'loans' | 'reserves' | 'fuel' | 'teams' | 'sales';

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface Column<T> {
  label: string;
  align?: 'right';
  /** Value used for sorting. */
  sort: (row: T) => number | string;
  cell: (row: T) => React.ReactNode;
}

/** A small sortable table; clicking a header sorts, clicking a row calls onRow. */
function DataTable<T>({ rows, columns, onRow, empty }: { rows: T[]; columns: Column<T>[]; onRow?: (row: T) => void; empty: string }) {
  const [sortBy, setSortBy] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const sorted = useMemo(() => {
    if (!sortBy) return rows;
    const col = columns[sortBy.col];
    return [...rows].sort((a, b) => {
      const x = col.sort(a);
      const y = col.sort(b);
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * sortBy.dir;
    });
  }, [rows, columns, sortBy]);

  if (rows.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
        <AdminIcon name="check" /> {empty}
      </div>
    );
  }
  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 bg-surface text-[10px] uppercase tracking-[0.05em] text-label">
        <tr>
          {columns.map((c, i) => (
            <th key={c.label} className={`font-medium px-3 py-2 ${c.align === 'right' ? 'text-right' : 'text-left'}`}>
              <button type="button" onClick={() => setSortBy((s) => (s?.col === i ? { col: i, dir: (s.dir * -1) as 1 | -1 } : { col: i, dir: -1 }))} className="uppercase tracking-[0.05em] hover:text-ink">
                {c.label}
                {sortBy?.col === i && <span className="ml-1">{sortBy.dir === 1 ? '↑' : '↓'}</span>}
              </button>
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--color-border-subtle)]">
        {sorted.map((row, i) => (
          <tr key={i} onClick={onRow ? () => onRow(row) : undefined} className={onRow ? 'cursor-pointer hover:bg-[var(--color-row-hover)]' : ''}>
            {columns.map((c) => (
              <td key={c.label} className={`px-3 py-1.5 ${c.align === 'right' ? 'text-right tabular-nums' : ''} text-ink`}>
                {c.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Summary({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-2 mb-3">
      {items.map((i) => (
        <div key={i.label}>
          <div className="text-[10px] text-label uppercase tracking-[0.05em]">{i.label}</div>
          <div className="text-lg font-medium text-ink tabular-nums leading-tight">{i.value}</div>
        </div>
      ))}
    </div>
  );
}

const Muted = ({ children }: { children: React.ReactNode }) => <span className="text-muted">{children}</span>;

const TITLES: Record<DetailKind, { title: string; icon: AdminIconName }> = {
  loans: { title: 'Loans', icon: 'coins' },
  reserves: { title: 'Reserves', icon: 'wallet' },
  fuel: { title: 'Fuel', icon: 'fuel' },
  teams: { title: 'Teams', icon: 'building' },
  sales: { title: 'Sales', icon: 'trend' },
};

/**
 * The full list behind a dashboard panel. Rows open the client; on Teams a row narrows the whole dashboard to that team.
 */
export function AdminDetailView({
  kind,
  dash,
  onClose,
  onOpenClient,
  onPickTeam,
}: {
  kind: DetailKind;
  dash: AdminDashboard;
  onClose: () => void;
  onOpenClient: (key: string) => void;
  onPickTeam: (id: number | null) => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const match = (...parts: string[]) => !q || parts.some((p) => p.toLowerCase().includes(q));
  const open = (key: string) => {
    onClose();
    onOpenClient(key);
  };

  let body: React.ReactNode = null;
  if (kind === 'loans') {
    const rows = loanDetailRows(dash.clients).filter((r) => match(r.client, r.team, r.provider, r.ref));
    body = (
      <>
        <Summary items={[{ label: 'Owed', value: money(dash.loans.outstanding) }, { label: 'Open', value: String(dash.loans.open) }, { label: 'Late', value: `${dash.loans.overdue.count} · ${money(dash.loans.overdue.amount)}` }]} />
        <DataTable
          rows={rows}
          empty="No open loans"
          onRow={(r) => open(r.key)}
          columns={[
            { label: 'Client', sort: (r) => r.client, cell: (r) => r.client },
            { label: 'Team', sort: (r) => r.team, cell: (r) => <Muted>{r.team}</Muted> },
            { label: 'Provider', sort: (r) => r.provider, cell: (r) => <Muted>{r.provider}</Muted> },
            { label: 'Ref', sort: (r) => r.ref, cell: (r) => <Muted>{r.ref}</Muted> },
            { label: 'Paid', align: 'right', sort: (r) => r.paid / Math.max(1, r.total), cell: (r) => `${r.paid}/${r.total}` },
            { label: 'Owed', align: 'right', sort: (r) => r.remaining, cell: (r) => money(r.remaining) },
            { label: 'Status', sort: (r) => r.lateWeeks, cell: (r) => (r.lateWeeks > 0 ? <Badge variant="overdue">{r.lateWeeks}w late</Badge> : <Badge variant="ok">On track</Badge>) },
          ]}
        />
      </>
    );
  } else if (kind === 'reserves') {
    const running = reserveDetailRows(dash.clients).filter((r) => match(r.client, r.team));
    const negative = dash.ar.negativeReserves.filter((n) => match(n.name));
    body = (
      <>
        <Summary
          items={[
            { label: 'Left to deduct', value: money(dash.reserves.remaining) },
            { label: 'Late', value: `${dash.reserves.overdue.count} · ${money(dash.reserves.overdue.amount)}` },
            { label: 'Negative', value: String(dash.ar.negativeReserves.length) },
          ]}
        />
        <SectionTitle>Negative reserves (portal)</SectionTitle>
        <DataTable
          rows={negative}
          empty="No negative reserves"
          onRow={(r) => open(r.key)}
          columns={[
            { label: 'Client', sort: (r) => r.name, cell: (r) => r.name },
            { label: 'Cash', align: 'right', sort: (r) => r.cash, cell: (r) => money(r.cash) },
            { label: 'Escrow', align: 'right', sort: (r) => r.escrow, cell: (r) => money(r.escrow) },
            { label: 'Negative', align: 'right', sort: (r) => r.amount, cell: (r) => money(r.amount) },
          ]}
        />
        <SectionTitle>Reserve deductions running</SectionTitle>
        <DataTable
          rows={running}
          empty="No reserve deductions running"
          onRow={(r) => open(r.key)}
          columns={[
            { label: 'Client', sort: (r) => r.client, cell: (r) => r.client },
            { label: 'Team', sort: (r) => r.team, cell: (r) => <Muted>{r.team}</Muted> },
            { label: 'Deducted', align: 'right', sort: (r) => r.paid / Math.max(1, r.total), cell: (r) => `${r.paid}/${r.total}` },
            { label: 'Left', align: 'right', sort: (r) => r.remaining, cell: (r) => money(r.remaining) },
            { label: 'Status', sort: (r) => Number(r.late), cell: (r) => (r.late ? <Badge variant="overdue">Late</Badge> : <Badge variant="ok">On track</Badge>) },
          ]}
        />
      </>
    );
  } else if (kind === 'fuel') {
    const rows = fuelDetailRows(dash.clients).filter((r) => match(r.client, r.team, r.payee));
    body = (
      <>
        <Summary
          items={[
            { label: 'Owed', value: money(dash.fuel.owed) },
            { label: 'Past due', value: `${dash.fuel.pastDue.count} · ${money(dash.fuel.pastDue.amount)}` },
            { label: 'Paid, 30 days', value: money(dash.fuel.collected30) },
            { label: 'Not received', value: String(dash.fuel.notReceived.count) },
          ]}
        />
        <DataTable
          rows={rows}
          empty="No open fuel payments"
          onRow={(r) => open(r.key)}
          columns={[
            { label: 'Client', sort: (r) => r.client, cell: (r) => r.client },
            { label: 'Team', sort: (r) => r.team, cell: (r) => <Muted>{r.team}</Muted> },
            { label: 'Payee', sort: (r) => r.payee, cell: (r) => <Muted>{r.payee}</Muted> },
            { label: 'Week of', sort: (r) => r.weekStart, cell: (r) => fmtDate(r.weekStart) },
            { label: 'Amount', align: 'right', sort: (r) => r.owed, cell: (r) => money(r.owed) },
            { label: 'Owed', align: 'right', sort: (r) => r.remaining, cell: (r) => money(r.remaining) },
            { label: 'Status', sort: (r) => r.status, cell: (r) => (r.status === 'past_due' ? <Badge variant="overdue">Past due</Badge> : r.status === 'due' ? <Badge variant="due">Due</Badge> : <Badge variant="ok">Upcoming</Badge>) },
          ]}
        />
      </>
    );
  } else if (kind === 'teams') {
    const rows = dash.companies.filter((c) => match(c.name));
    body = (
      <>
        <Summary items={[{ label: 'Teams', value: String(dash.companies.length) }, { label: 'Clients', value: String(dash.totals.clients) }, { label: 'At risk', value: String(dash.totals.atRisk) }]} />
        <DataTable
          rows={rows}
          empty="No teams"
          onRow={(r) => {
            onClose();
            onPickTeam(r.id);
          }}
          columns={[
            { label: 'Team', sort: (r) => r.name, cell: (r) => r.name },
            { label: 'Clients', align: 'right', sort: (r) => r.clients, cell: (r) => String(r.clients) },
            { label: 'At risk', align: 'right', sort: (r) => r.atRisk, cell: (r) => String(r.atRisk) },
            { label: 'Exposure', align: 'right', sort: (r) => r.exposure, cell: (r) => money(r.exposure) },
          ]}
        />
        <div className="mt-2 text-[11px] text-muted">Click a team to show only that team on the dashboard.</div>
      </>
    );
  } else {
    const rows = salesDetailRows(dash.clients).filter((r) => match(r.client, r.team));
    body = (
      <>
        <div className="flex flex-wrap gap-x-8 gap-y-2 mb-3">
          {dash.ar.salesByMonth.map((m) => (
            <div key={m.month}>
              <div className="text-[10px] text-label uppercase tracking-[0.05em]">{MONTHS[Number(m.month.slice(5, 7)) - 1]}</div>
              <div className="text-lg font-medium text-ink tabular-nums leading-tight">{money(m.sales)}</div>
              <div className="text-[10px] text-muted">{m.invoices.toLocaleString('en-US')} invoices</div>
            </div>
          ))}
        </div>
        <DataTable
          rows={rows}
          empty="No sales data"
          onRow={(r) => open(r.key)}
          columns={[
            { label: 'Client', sort: (r) => r.client, cell: (r) => r.client },
            { label: 'Team', sort: (r) => r.team, cell: (r) => <Muted>{r.team}</Muted> },
            { label: 'This month', align: 'right', sort: (r) => r.thisMonth ?? -1, cell: (r) => (r.thisMonth != null ? money(r.thisMonth) : '—') },
            { label: 'Last month', align: 'right', sort: (r) => r.lastMonth ?? -1, cell: (r) => (r.lastMonth != null ? money(r.lastMonth) : '—') },
            { label: 'Change', align: 'right', sort: (r) => r.changePercent ?? 0, cell: (r) => (r.changePercent != null ? `${r.changePercent >= 0 ? '+' : ''}${Math.round(r.changePercent)}%` : '—') },
            { label: 'A/R', align: 'right', sort: (r) => r.arBalance, cell: (r) => money(r.arBalance) },
          ]}
        />
      </>
    );
  }

  const t = TITLES[kind];
  return (
    <Modal open onClose={onClose} title={t.title} panelClassName="panel-surface rounded-xl p-5 w-[1000px] max-w-[96vw] h-[86vh] flex flex-col">
      <div className="flex items-center justify-between gap-3 -mt-2 mb-3">
        <span className="flex items-center gap-2 text-muted">
          <AdminIcon name={t.icon} className="w-4 h-4" />
        </span>
        <div className="flex items-center gap-2">
          <div className="relative">
            <AdminIcon name="search" className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} className="rounded border border-border bg-surface pl-7 pr-2 py-1 text-[12px] text-ink w-44" placeholder="Search" aria-label="Search" />
          </div>
          <button type="button" onClick={onClose} className="flex items-center rounded border border-border bg-surface px-2 py-1 text-ink hover:bg-[var(--color-row-hover)]" aria-label="Close">
            <AdminIcon name="close" className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-auto admin-table-scroll">{body}</div>
    </Modal>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="text-[10px] text-label uppercase tracking-[0.05em] mt-4 mb-1">{children}</div>;
}
