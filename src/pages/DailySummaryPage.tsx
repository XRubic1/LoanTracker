import { useCallback, useEffect, useMemo, useState } from 'react';
import { listAnalysisAccounts } from '@/lib/clientAnalysisApi';
import { useAuth } from '@/contexts/AuthContext';
import { loadDailyEnabled, loadDailySummary, loadInvoiceNotes, runDailySummary, setDailyEnabled, type DailySummaryData, type DayRow, type FindingRow, type PortalNote } from '@/lib/clientDailyApi';
import { BUCKETS, groupFindings, KIND_LABEL, type FindingGroup, type FindingKind, type Severity } from '@/lib/clientDaily';
import { formatCost } from '@/lib/aiCost';
import { SummaryIcon, type SummaryIconName } from '@/components/dailySummary/SummaryIcon';

const KIND_ICON: Record<FindingKind, SummaryIconName> = {
  claim: 'claim',
  chargeback: 'chargeback',
  chargeback_risk: 'chargeback',
  ae_assist: 'phone',
  no_payment: 'clock',
  paperwork: 'paper',
  broker_risk: 'ban',
};

/** Colour says what it is: red = money lost or at risk, amber = going late, blue = someone must call, grey = paperwork. */
const KIND_COLOR: Record<FindingKind, string> = {
  claim: 'text-red',
  chargeback: 'text-red',
  chargeback_risk: 'text-amber',
  broker_risk: 'text-red',
  ae_assist: 'text-accent',
  no_payment: 'text-amber',
  paperwork: 'text-muted2',
};
const LEVEL_COLOR: Record<Severity, string> = { high: 'text-red', medium: 'text-amber', low: 'text-muted' };

const money = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

/** $1.64M, $212k, $9,800: short enough for a card. */
const compact = (n: number) => {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e5) return `${sign}$${Math.round(a / 1e3)}k`;
  return money(n);
};

/** Ways to look at the findings from a tile: claims, what may close, paperwork, calls to make. */
type Focus = 'claims' | 'risk' | 'paperwork' | 'ae';
const FOCUS: Record<Focus, { label: string; icon: SummaryIconName; tone: string; test: (f: FindingRow) => boolean }> = {
  claims: { label: 'Claims', icon: 'claim', tone: 'text-red', test: (f) => f.kind === 'claim' || f.kind === 'chargeback' },
  risk: { label: 'May close', icon: 'chargeback', tone: 'text-red', test: (f) => f.kind === 'chargeback_risk' || f.kind === 'broker_risk' || (f.kind === 'no_payment' && f.days >= 80) },
  paperwork: { label: 'Paperwork', icon: 'paper', tone: 'text-muted2', test: (f) => f.kind === 'paperwork' },
  ae: { label: 'A/E', icon: 'phone', tone: 'text-accent', test: (f) => f.kind === 'ae_assist' },
};

/** True when the search words are in the client, broker, invoice number or the notes. */
const matches = (q: string, client: string, f?: FindingRow) =>
  !q || client.toLowerCase().includes(q) || (!!f && `${f.broker} ${f.invoice_no} ${f.text} ${f.quote}`.toLowerCase().includes(q));
const short = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : '—');

/** Black-and-white priority mark: filled = high, half = medium, empty = low. */
function Dot({ level }: { level: Severity }) {
  return (
    <svg viewBox="0 0 16 16" className={`h-3.5 w-3.5 shrink-0 ${LEVEL_COLOR[level]}`} aria-label={`${level} priority`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {level === 'high' && <circle cx="8" cy="8" r="6" fill="currentColor" />}
      {level === 'medium' && <path d="M8 2a6 6 0 0 0 0 12Z" fill="currentColor" />}
    </svg>
  );
}

function Tile({ icon, value, sub, label, tone, active, onClick }: { icon: SummaryIconName; value: string; sub?: string; label: string; tone: string; active?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">{label}</span>
        <SummaryIcon name={icon} className={`h-4 w-4 ${tone}`} />
      </div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-ink">{value}</div>
      <div className="h-4 truncate text-xs text-muted">{sub ?? ''}</div>
    </>
  );
  const cls = `panel-surface block w-full px-3 py-2 text-left ${active ? 'ring-1 ring-ink' : ''}`;
  return onClick ? (
    <button type="button" onClick={onClick} className={`${cls} hover:bg-surface`}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// Solid colours: the theme colours cannot take a transparency suffix, which made the first two segments invisible.
const SEGMENT = ['bg-green opacity-60', 'bg-accent opacity-70', 'bg-amber', 'bg-red'];

function AgingBar({ day, tall }: { day: DayRow; tall?: boolean }) {
  const parts = [day.amt_0_30, day.amt_31_60, day.amt_61_79, day.amt_80_plus];
  const total = parts.reduce((s, n) => s + n, 0);
  const title = BUCKETS.map((b, i) => `${b.label}: ${money(parts[i])}`).join('   ');
  return (
    <div className={`flex w-full overflow-hidden bg-ink/5 ${tall ? 'h-3' : 'h-1.5'}`} title={title} aria-hidden="true">
      {total > 0 && parts.map((n, i) => <div key={i} className={SEGMENT[i]} style={{ width: `${(n / total) * 100}%` }} />)}
    </div>
  );
}

/** Icon + count, e.g. a document and 3. */
function Chip({ kind, count }: { kind: FindingKind; count: number }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs tabular-nums text-ink" title={KIND_LABEL[kind]}>
      <SummaryIcon name={KIND_ICON[kind]} className="h-3.5 w-3.5 text-muted2" />
      {count}
    </span>
  );
}

const CHIP_ORDER: FindingKind[] = ['claim', 'chargeback', 'chargeback_risk', 'broker_risk', 'ae_assist', 'no_payment', 'paperwork'];
const MONEY_KINDS: FindingKind[] = ['claim', 'chargeback', 'chargeback_risk', 'broker_risk'];

type Status = 'red' | 'amber' | 'green';
const STATUS_ICON: Record<Status, { icon: SummaryIconName; tone: string; label: string }> = {
  red: { icon: 'alert', tone: 'text-red', label: 'At risk' },
  amber: { icon: 'clock', tone: 'text-amber', label: 'Follow up' },
  green: { icon: 'check', tone: 'text-green', label: 'Clear' },
};

/** Red: money is at risk. Amber: something to follow up. Green: nothing open. */
function statusOf(day: DayRow, findings: FindingRow[]): Status {
  // Red is for money that is lost or about to be: a claim, a chargeback, a broker that may not pay, 80+ days, a negative reserve.
  const lost = findings.some((f) => ['claim', 'chargeback', 'broker_risk'].includes(f.kind) || (f.kind === 'no_payment' && f.days >= 80));
  if (day.negative_risk || lost) return 'red';
  return findings.length > 0 ? 'amber' : 'green';
}

const countKinds = (findings: FindingRow[]) => {
  const out: Partial<Record<FindingKind, number>> = {};
  for (const f of findings) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
};

/** At stake: claims, chargebacks and what may be closed (80+ days with no payment info). */
const stakeOf = (findings: FindingRow[]) =>
  groupFindings(findings.filter((f) => MONEY_KINDS.includes(f.kind) || (f.kind === 'no_payment' && f.days >= 80))).reduce((s, g) => s + (g.amount ?? 0), 0);

/** The notes written on one invoice in the portal, read when you open it (nothing is kept in the app). */
function InvoiceNotes({ accountId, invoiceKey }: { accountId: number; invoiceKey: number }) {
  const [state, setState] = useState<{ notes: PortalNote[] | null; error: string | null }>({ notes: null, error: null });
  useEffect(() => {
    let live = true;
    loadInvoiceNotes(accountId, invoiceKey)
      .then((notes) => live && setState({ notes, error: null }))
      .catch((err) => live && setState({ notes: null, error: err instanceof Error ? err.message : 'Could not read the notes.' }));
    return () => {
      live = false;
    };
  }, [accountId, invoiceKey]);
  if (state.error) return <p className="px-4 py-2 text-xs text-red">{state.error}</p>;
  if (!state.notes) return <p className="px-4 py-2 text-xs text-muted">Loading…</p>;
  if (state.notes.length === 0) return <p className="px-4 py-2 text-xs text-muted">No notes.</p>;
  return (
    <ul className="space-y-2 px-4 py-3">
      {state.notes.map((n, i) => {
        // "@/Name <email>" at the end is who it was sent to: shown smaller, apart from what was said.
        const at = n.note.search(/\s@\S/);
        const said = at > 0 ? n.note.slice(0, at).trim() : n.note;
        const to = at > 0 ? n.note.slice(at).trim() : '';
        return (
          <li key={i} className="grid grid-cols-[3.25rem_1fr] gap-3 border border-divider bg-surface/60 px-3 py-2.5">
            <span className="pt-0.5 text-xs font-medium tabular-nums text-muted">{short(n.date)}</span>
            <div className="min-w-0 space-y-1.5">
              <p className="text-sm leading-relaxed text-ink">{said}</p>
              {to && <p className="break-words text-xs text-muted">{to}</p>}
              {n.response && (
                <p className="border-l-2 border-accent pl-2.5 text-sm leading-relaxed text-ink">
                  <span className="mr-1.5 text-xs font-medium text-accent">Reply</span>
                  {n.response}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** One kind at one broker: click for its invoices, click an invoice for the notes written on it. */
function GroupLine({ g }: { g: FindingGroup<FindingRow> }) {
  const [open, setOpen] = useState(false);
  const [invoice, setInvoice] = useState<number | null>(null);
  const numbers = g.items.map((i) => i.invoice_no).filter(Boolean);
  // Only notes that tell you something: what a claim or problem is. Overdue and age lines are already shown as numbers.
  const showQuote = ['claim', 'chargeback', 'chargeback_risk', 'broker_risk', 'paperwork'].includes(g.kind);
  const said = showQuote || g.kind === 'ae_assist' ? [...new Map(g.items.filter((i) => i.quote || i.text).map((i) => [(i.quote || i.text).toLowerCase(), i])).values()].slice(0, 2) : [];
  const money2 = g.kind === 'claim' || g.kind === 'chargeback';
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-start gap-3 px-4 py-2 text-left hover:bg-surface">
        <span className="mt-0.5">
          <Dot level={g.severity} />
        </span>
        <SummaryIcon name={KIND_ICON[g.kind]} className={`mt-0.5 h-4 w-4 ${KIND_COLOR[g.kind]}`} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-ink">
            {g.broker || '—'}
            {g.items.length > 1 && <span className="ml-1.5 text-muted">×{g.items.length}</span>}
            <span className="ml-2 text-xs text-muted">
              {numbers.slice(0, 4).join(' · ')}
              {numbers.length > 4 ? ` +${numbers.length - 4}` : ''}
            </span>
          </div>
          {said.map((i) => (
            <p key={i.invoice_key} className="mt-0.5 text-xs leading-snug text-muted">
              {i.text}
              {showQuote && i.quote ? <span className="italic"> “{i.quote}”</span> : null}
            </p>
          ))}
        </div>
        {g.amount != null && (
          <span className="shrink-0 text-right">
            <span className={`block text-sm font-semibold tabular-nums ${KIND_COLOR[g.kind]}`}>{money(g.amount)}</span>
            {money2 && (
              <span className="block text-xs tabular-nums text-muted" title="What is still unpaid on these invoices">
                of {money(g.items.reduce((sum, i) => sum + i.balance, 0))} open
              </span>
            )}
          </span>
        )}
        <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{g.days}d</span>
        <SummaryIcon name="chevron" className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <ul className="divide-y divide-divider border-t border-divider bg-surface/40">
          {g.items.map((i) => {
            const isOpen = invoice === i.invoice_key;
            return (
              <li key={i.invoice_key}>
                <button type="button" onClick={() => setInvoice(isOpen ? null : i.invoice_key)} className="flex w-full items-center gap-3 py-2 pl-12 pr-4 text-left hover:bg-surface">
                  <SummaryIcon name="chevron" className={`h-3 w-3 shrink-0 text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">INV {i.invoice_no || i.invoice_key}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">{money(i.balance)} open</span>
                  {i.est_amount != null && money2 && <span className={`shrink-0 text-sm font-semibold tabular-nums ${KIND_COLOR[g.kind]}`}>{money(i.est_amount)}</span>}
                  <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{i.days}d</span>
                </button>
                {isOpen && (
                  <div className="border-t border-divider bg-page pl-9">
                    <InvoiceNotes accountId={i.account_id} invoiceKey={i.invoice_key} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** A client in the grid: status edge, aging bar, icon counts and the money. */
function StatusDot() {
  return (
    <svg viewBox="0 0 8 8" className="h-2 w-2 shrink-0" aria-hidden="true">
      <circle cx="4" cy="4" r="4" fill="currentColor" />
    </svg>
  );
}

/** One client on one line: status, open A/R, aging bar, what is at risk and the counts. */
function ClientRow({ day, findings, onOpen }: { day: DayRow; findings: FindingRow[]; onOpen: () => void }) {
  const status = statusOf(day, findings);
  const counts = countKinds(findings);
  const stake = stakeOf(findings);
  const s = STATUS_ICON[status];
  return (
    <tr onClick={onOpen} className="cursor-pointer border-b border-divider hover:bg-surface">
      <td className="w-6 py-1 pl-4 pr-1">
        <span className={`inline-flex ${s.tone}`} title={s.label}>
          <StatusDot />
          <span className="sr-only">{s.label}</span>
        </span>
      </td>
      <td className="max-w-[260px] truncate px-2 py-1 font-semibold text-ink">{day.account_label}</td>
      <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums text-ink">
        {compact(day.open_amount)} <span className="text-[11px] text-muted">· {day.open_invoices}</span>
      </td>
      <td className="w-28 px-2 py-1">
        <AgingBar day={day} />
      </td>
      <td className={`whitespace-nowrap px-2 py-1 text-right tabular-nums ${stake > 0 ? 'font-semibold text-red' : 'text-muted'}`}>{stake > 0 ? compact(stake) : '—'}</td>
      <td className="px-2 py-1 pr-4">
        <div className="flex flex-wrap items-center gap-x-3">
          {CHIP_ORDER.filter((x) => counts[x]).map((x) => (
            <Chip key={x} kind={x} count={counts[x] as number} />
          ))}
          {day.negative_risk && (
            <span className="inline-flex items-center text-xs text-red" title="Reserve could go negative">
              <SummaryIcon name="down" className="h-3.5 w-3.5" />
            </span>
          )}
        </div>
      </td>
    </tr>
  );
}

const k = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Claims, what may close, paperwork and calls: how many invoices, the dollars, and what is still unpaid on those invoices. */
function figuresOf(findings: FindingRow[], focus: Focus) {
  const rows = findings.filter(FOCUS[focus].test);
  const invoices = new Map(rows.map((r) => [r.invoice_key, r.balance]));
  const amount = groupFindings(rows).reduce((s, g) => s + (g.amount ?? 0), 0);
  return { invoices: invoices.size, amount, open: [...invoices.values()].reduce((s, n) => s + n, 0) };
}

/** Everything about one client: the AI's lines, the numbers, aging, a trend, and every finding with its notes. */
function ClientDetail({ day, findings, history, facts, onBack }: { day: DayRow; findings: FindingRow[]; history: DayRow[]; facts: { who: string; text: string }[]; onBack: () => void }) {
  const [only, setOnly] = useState<Focus | null>(null);
  const status = statusOf(day, findings);
  const s = STATUS_ICON[status];
  const bullets = day.ai_summary?.bullets ?? [];
  const trend = history.filter((h) => h.account_id === day.account_id).slice(0, 10).reverse();
  const top = Math.max(1, ...trend.map((h) => h.open_amount));
  const parts = [
    { label: BUCKETS[0].label, n: day.n_0_30, amount: day.amt_0_30 },
    { label: BUCKETS[1].label, n: day.n_31_60, amount: day.amt_31_60 },
    { label: BUCKETS[2].label, n: day.n_61_79, amount: day.amt_61_79 },
    { label: BUCKETS[3].label, n: day.n_80_plus, amount: day.amt_80_plus },
  ];
  const shownFindings = only ? findings.filter(FOCUS[only].test) : findings;
  const groups = groupFindings(shownFindings);
  const claims = figuresOf(findings, 'claims');
  const risk = figuresOf(findings, 'risk');
  const paper = figuresOf(findings, 'paperwork');
  const calls = figuresOf(findings, 'ae');
  const cells: { icon: SummaryIconName; tone: string; value: string; label: string; focus?: Focus }[] = [
    { icon: 'wallet', tone: 'text-ink', value: money(day.open_amount), label: `${day.open_invoices} open invoices` },
    { icon: 'claim', tone: 'text-red', value: money(claims.amount), label: `Claims · ${claims.invoices} open · of ${money(claims.open)}`, focus: 'claims' },
    { icon: 'chargeback', tone: 'text-red', value: money(risk.open), label: `May close · ${risk.invoices}`, focus: 'risk' },
    { icon: 'paper', tone: paper.invoices ? 'text-muted2' : 'text-green', value: String(paper.invoices), label: 'Paperwork issues', focus: 'paperwork' },
    { icon: 'phone', tone: calls.invoices ? 'text-accent' : 'text-green', value: String(calls.invoices), label: 'A/E needed', focus: 'ae' },
    { icon: 'down', tone: day.negative_risk ? 'text-red' : 'text-green', value: day.reserve == null ? '—' : money(day.projected_reserve ?? day.reserve), label: day.reserve == null ? 'Reserve' : `Reserve ${money(day.reserve)}` },
  ];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1.5 border border-border px-2.5 py-1.5 text-sm text-ink hover:bg-surface">
          <SummaryIcon name="chevron" className="h-3.5 w-3.5 rotate-180" /> All
        </button>
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">{day.account_label}</h2>
        <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-muted" title={`${day.ai_model ?? 'AI'} · ${day.ai_calls} calls · ${day.ai_read} invoices read · ${day.notes_read} notes checked · ${day.ai_input} tokens in, ${day.ai_output} out · estimated at list price`}>
          <SummaryIcon name="spark" className="h-3.5 w-3.5 text-accent" />
          {day.ai_calls} · {k(day.ai_input)}/{k(day.ai_output)}
          {day.ai_cost != null && <span className="font-medium text-ink">{formatCost(day.ai_cost)}</span>}
        </span>
        <span className={`inline-flex items-center gap-1.5 text-sm font-medium ${s.tone}`}>
          <SummaryIcon name={s.icon} className="h-4 w-4" /> {s.label}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="panel-surface lg:col-span-2">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
            <SummaryIcon name="spark" className="h-4 w-4 text-accent" /> Today
            {day.ai_summary && !day.ai_summary.ai && <span className="text-xs font-normal text-muted">· from the numbers</span>}
          </div>
          {bullets.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">Run the summary again to get today’s lines.</p>
          ) : (
            <ul className="divide-y divide-divider">
              {bullets.map((b) => (
                <li key={b.text} className="flex items-center gap-3 px-4 py-2.5 text-sm text-ink">
                  <SummaryIcon name={b.kind ? KIND_ICON[b.kind] : 'alert'} className={`h-4 w-4 ${b.kind ? KIND_COLOR[b.kind] : 'text-amber'}`} />
                  {b.text}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel-surface grid grid-cols-2 divide-x divide-y divide-divider">
          {cells.map((t) => {
            const body = (
              <>
                <SummaryIcon name={t.icon} className={`h-5 w-5 ${t.tone === 'text-red' ? 'text-red' : 'text-muted2'}`} />
                <div className="min-w-0">
                  <div className={`text-base font-semibold tabular-nums ${t.tone === 'text-red' ? 'text-red' : 'text-ink'}`}>{t.value}</div>
                  <div className="truncate text-xs text-muted">{t.label}</div>
                </div>
              </>
            );
            const cls = `flex items-center gap-2.5 px-4 py-3 text-left ${t.focus && only === t.focus ? 'bg-surface' : ''}`;
            return t.focus ? (
              <button key={t.label} type="button" onClick={() => setOnly(only === t.focus ? null : (t.focus as Focus))} className={`${cls} hover:bg-surface`} title="Show only these invoices">
                {body}
              </button>
            ) : (
              <div key={t.label} className={cls}>
                {body}
              </div>
            );
          })}
        </section>
      </div>

      <section className="panel-surface">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
          <SummaryIcon name="clock" className="h-4 w-4" /> Aging
        </div>
        <div className="space-y-3 px-4 py-3">
          <AgingBar day={day} tall />
          <div className="grid grid-cols-4 gap-2">
            {parts.map((p, i) => (
              <div key={p.label}>
                <div className="flex items-center gap-1.5 text-xs text-muted">
                  <span className={`inline-block h-2.5 w-2.5 ${SEGMENT[i]}`} /> {p.label}
                </div>
                <div className="text-sm font-semibold tabular-nums text-ink">{money(p.amount)}</div>
                <div className="text-xs tabular-nums text-muted">{p.n}</div>
              </div>
            ))}
          </div>
          {trend.length > 1 && (
            <div className="flex h-16 items-end gap-1.5 border-t border-divider pt-3" title="Open balance by day; red is 80+ days">
              {trend.map((h) => (
                <div key={h.day} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${short(h.day)}  ${money(h.open_amount)}  80+: ${money(h.amt_80_plus)}`}>
                  <div className="relative w-full bg-accent opacity-40" style={{ height: `${Math.max(4, (h.open_amount / top) * 100)}%` }} />
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {facts.length > 0 && (
        <section className="panel-surface">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
            <SummaryIcon name="broker" className="h-4 w-4 text-accent" /> Watch
          </div>
          <ul className="divide-y divide-divider">
            {facts.map((f) => (
              <li key={`${f.who}${f.text}`} className="flex items-center gap-3 px-4 py-2 text-sm text-ink">
                <SummaryIcon name={f.who === 'Client' ? 'user' : 'broker'} className="h-4 w-4" />
                <span className="min-w-0 flex-1 truncate">
                  {f.who === 'Client' ? '' : <span className="font-medium">{f.who} · </span>}
                  {f.text}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="panel-surface">
        <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
          <SummaryIcon name="alert" className="h-4 w-4 text-amber" /> Invoices
          {only && (
            <button type="button" onClick={() => setOnly(null)} className={`ml-2 inline-flex items-center gap-1.5 border border-border px-2 py-0.5 text-xs font-medium ${FOCUS[only].tone}`}>
              <SummaryIcon name={FOCUS[only].icon} className="h-3.5 w-3.5" /> {FOCUS[only].label} ✕
            </button>
          )}
        </div>
        {groups.length === 0 ? (
          <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted">
            <SummaryIcon name="check" className="h-4 w-4 text-green" /> Clear
          </p>
        ) : (
          <ul className="divide-y divide-divider">
            {groups.map((g) => (
              <GroupLine key={`${g.kind}|${g.broker}`} g={g} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

type Filter = 'all' | Status;
const FILTERS: { id: Filter; label: string; tone: string }[] = [
  { id: 'all', label: 'All', tone: 'text-ink' },
  { id: 'red', label: 'At risk', tone: 'text-red' },
  { id: 'amber', label: 'Follow up', tone: 'text-amber' },
  { id: 'green', label: 'Clear', tone: 'text-green' },
];

/** The page's body for already-loaded data (split out so it can be rendered in tests). */
export function DailySummaryView({ data, opened = null, startFocus = null }: { data: DailySummaryData; opened?: number | null; startFocus?: Focus | 'negative' | null }) {
  const [selected, setSelected] = useState<number | null>(opened);
  const [filter, setFilter] = useState<Filter>('all');
  const [focus, setFocus] = useState<Focus | 'negative' | null>(startFocus);
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();

  const byClient = useMemo(() => {
    const map = new Map<number, FindingRow[]>();
    for (const f of data.findings) map.set(f.account_id, [...(map.get(f.account_id) ?? []), f]);
    return map;
  }, [data]);

  const cards = useMemo(() => {
    const rank: Record<Status, number> = { red: 0, amber: 1, green: 2 };
    return data.latest
      .map((day) => {
        const findings = byClient.get(day.account_id) ?? [];
        return { day, findings, status: statusOf(day, findings), stake: stakeOf(findings) };
      })
      .sort((a, b) => rank[a.status] - rank[b.status] || b.stake - a.stake || a.day.account_label.localeCompare(b.day.account_label));
  }, [data, byClient]);

  const counts = { all: cards.length, red: 0, amber: 0, green: 0 };
  for (const c of cards) counts[c.status] += 1;

  const totals = useMemo(() => {
    const all = data.findings;
    const claims = figuresOf(all, 'claims');
    const risk = figuresOf(all, 'risk');
    return {
      claims,
      risk,
      paperwork: figuresOf(all, 'paperwork'),
      negative: data.latest.filter((d) => d.negative_risk).length,
    };
  }, [data]);

  const picked = cards.find((c) => c.day.account_id === selected);
  if (picked) {
    const facts: { who: string; text: string }[] = [];
    for (const c of data.clients) if (c.account_id === picked.day.account_id) for (const f of c.flags) facts.push({ who: 'Client', text: f.text });
    for (const b of data.brokers) if (b.account_id === picked.day.account_id) for (const f of b.flags) facts.push({ who: b.broker, text: f.text });
    return <ClientDetail day={picked.day} findings={picked.findings} history={data.history} facts={facts} onBack={() => setSelected(null)} />;
  }

  if (cards.length === 0) return <p className="panel-surface px-4 py-6 text-sm text-muted">Nothing yet. Press Run now.</p>;

  const toggle = (f: Focus | 'negative') => setFocus(focus === f ? null : f);
  const flat = focus && focus !== 'negative';

  // A tile was clicked: every matching invoice of every client, grouped under its client, narrowed by the search.
  const lists = flat
    ? cards
        .map((c) => ({ ...c, rows: c.findings.filter((f) => FOCUS[focus].test(f) && matches(q, c.day.account_label, f)) }))
        .filter((c) => c.rows.length > 0)
        .sort((a, b) => stakeOf(b.rows) - stakeOf(a.rows) || b.rows.length - a.rows.length)
    : [];

  const shownCards = cards.filter(
    (c) => (filter === 'all' || c.status === filter) && (focus !== 'negative' || c.day.negative_risk) && (!q || matches(q, c.day.account_label) || c.findings.some((f) => matches(q, c.day.account_label, f)))
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile icon="claim" value={money(totals.claims.amount)} sub={`${totals.claims.invoices} open · of ${money(totals.claims.open)}`} label="Claims" tone="text-red" active={focus === 'claims'} onClick={() => toggle('claims')} />
        <Tile icon="chargeback" value={money(totals.risk.open)} sub={`${totals.risk.invoices} invoices`} label="May close" tone="text-red" active={focus === 'risk'} onClick={() => toggle('risk')} />
        <Tile icon="paper" value={String(totals.paperwork.invoices)} sub="invoices" label="Paperwork" tone="text-muted2" active={focus === 'paperwork'} onClick={() => toggle('paperwork')} />
        <Tile icon="down" value={String(totals.negative)} sub="clients" label="Negative reserve" tone={totals.negative > 0 ? 'text-red' : 'text-green'} active={focus === 'negative'} onClick={() => toggle('negative')} />
        <Tile
          icon="spark"
          value={formatCost(data.aiToday.cost)}
          sub={`${data.aiToday.calls} calls · ${k(data.aiToday.input + data.aiToday.output)} tokens · month ${formatCost(data.aiMonth.cost)}`}
          label="AI cost today"
          tone="text-accent"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex border border-border">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`inline-flex items-center gap-2 px-3 py-1.5 text-sm tabular-nums ${filter === f.id ? 'bg-surface font-semibold text-ink' : 'text-muted hover:text-ink'}`}
            >
              {f.id !== 'all' && (
                <span className={f.tone}>
                  <StatusDot />
                </span>
              )}
              {f.label}
              <span className="text-muted">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        {focus && (
          <button type="button" onClick={() => setFocus(null)} className="inline-flex items-center gap-1.5 border border-ink px-3 py-1.5 text-sm font-medium text-ink">
            <SummaryIcon name={focus === 'negative' ? 'down' : FOCUS[focus].icon} className="h-4 w-4" /> {focus === 'negative' ? 'Negative' : FOCUS[focus].label} ✕
          </button>
        )}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search client, broker, invoice, note"
          className="ml-auto w-full min-w-0 border border-border bg-transparent px-3 py-1.5 text-sm text-ink placeholder:text-muted sm:w-72"
        />
      </div>

      {flat ? (
        lists.length === 0 ? (
          <p className="panel-surface px-4 py-4 text-sm text-muted">Nothing found.</p>
        ) : (
          <div className="space-y-3">
            {lists.map((c) => {
              const g = groupFindings(c.rows);
              return (
                <section key={c.day.account_id} className="panel-surface">
                  <button type="button" onClick={() => setSelected(c.day.account_id)} className="flex w-full items-center gap-3 border-b border-border px-4 py-2.5 text-left hover:bg-surface">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{c.day.account_label}</span>
                    <SummaryIcon name={FOCUS[focus].icon} className={`h-4 w-4 ${FOCUS[focus].tone}`} />
                    <span className="text-sm tabular-nums text-ink">{c.rows.length}</span>
                    <SummaryIcon name="chevron" className="h-3.5 w-3.5 text-muted" />
                  </button>
                  <ul className="divide-y divide-divider">
                    {g.map((x) => (
                      <GroupLine key={`${x.kind}|${x.broker}`} g={x} />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )
      ) : (
        <section className="panel-surface overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-divider text-left text-[11px] text-muted">
                <th className="py-1 pl-4 pr-1 font-normal"></th>
                <th className="px-2 py-1 font-normal">Client</th>
                <th className="px-2 py-1 text-right font-normal">Open</th>
                <th className="px-2 py-1 font-normal">Aging</th>
                <th className="px-2 py-1 text-right font-normal">At risk</th>
                <th className="px-2 py-1 pr-4 font-normal">Findings</th>
              </tr>
            </thead>
            <tbody>
              {shownCards.map((c) => (
                <ClientRow key={c.day.account_id} day={c.day} findings={c.findings} onOpen={() => setSelected(c.day.account_id)} />
              ))}
            </tbody>
          </table>
          {shownCards.length === 0 && <p className="px-4 py-4 text-sm text-muted">Nothing found.</p>}
        </section>
      )}
    </div>
  );
}

export function DailySummaryPage() {
  const [data, setData] = useState<DailySummaryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const { isPlatformAdmin } = useAuth();
  const [daily, setDaily] = useState<boolean | null>(null);
  useEffect(() => {
    void loadDailyEnabled().then(setDaily).catch(() => setDaily(null));
  }, []);
  const flipDaily = async () => {
    if (daily == null) return;
    try {
      await setDailyEnabled(!daily);
      setDaily(!daily);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the switch.');
    }
  };

  const load = useCallback(async () => {
    try {
      setData(await loadDailySummary());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the summary.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const [skipped, setSkipped] = useState(0);
  const [picking, setPicking] = useState(false);
  const [choices, setChoices] = useState<{ id: number; label: string }[] | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const togglePicker = async () => {
    const next = !picking;
    setPicking(next);
    if (next && !choices) {
      try {
        setChoices((await listAnalysisAccounts()).accounts);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not list the clients.');
      }
    }
  };

  /** Runs the clients given (or every client with a saved login), one after another. */
  const run = async (only?: Set<number>) => {
    setProblems([]);
    setPicking(false);
    try {
      const { accounts: every } = await listAnalysisAccounts();
      const accounts = only ? every.filter((a) => only.has(a.id)) : every;
      const found: string[] = [];
      let skipped = 0;
      for (let i = 0; i < accounts.length; i += 1) {
        setProgress({ done: i, total: accounts.length, label: accounts[i].label });
        try {
          // Run now skips a client that already ran today; clients you picked are run again.
          const result = await runDailySummary(accounts[i].id, !only);
          if (result.skipped) skipped += 1;
        } catch (err) {
          found.push(`${accounts[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
        }
      }
      setProblems(found);
      setSkipped(skipped);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the run.');
    } finally {
      setProgress(null);
      await load();
    }
  };

  const newest = (data?.latest ?? []).reduce((m, d) => (d.day > m ? d.day : m), '');
  // Clients the morning run did not reach, or could not read.
  const missed = (data?.clients ?? []).filter((c) => c.last_status === 'error' || (newest && c.last_day !== newest));

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Daily summary</h1>
          <p className="text-xs text-muted">{newest ? `As of ${short(newest)}` : 'Not run yet'}{daily === false ? ' · morning run off' : ''}</p>
        </div>
        <div className="flex items-center gap-2">
          {isPlatformAdmin && daily != null && (
            <button type="button" role="switch" aria-checked={daily} onClick={() => void flipDaily()} className="flex items-center gap-2 border border-border px-3 py-1.5 text-sm text-ink hover:bg-surface" title="Run every client automatically each morning">
              <span className={`inline-block h-2.5 w-2.5 ${daily ? 'bg-green' : 'bg-muted'}`} />
              Morning run {daily ? 'on' : 'off'}
            </button>
          )}
          <button type="button" disabled={progress != null} onClick={() => void togglePicker()} className="flex items-center gap-2 border border-border px-3 py-1.5 text-sm text-ink hover:bg-surface disabled:opacity-60">
            <SummaryIcon name="user" className="h-4 w-4" />
            Choose clients
          </button>
          <button type="button" disabled={progress != null} onClick={() => void run()} className="btn-primary flex items-center gap-2 px-3 py-1.5 text-sm disabled:opacity-60">
            <SummaryIcon name="refresh" className={`h-4 w-4 ${progress ? 'animate-spin' : ''}`} />
            {progress ? `${progress.done + 1}/${progress.total} · ${progress.label}` : 'Run now'}
          </button>
        </div>
      </div>

      {picking && (
        <section className="panel-surface">
          {!choices ? (
            <p className="px-4 py-3 text-sm text-muted">Loading clients…</p>
          ) : (
            <>
              <ul className="grid max-h-64 grid-cols-1 gap-x-4 overflow-y-auto px-4 py-2 sm:grid-cols-2 lg:grid-cols-3">
                {choices.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-2 py-1 text-sm text-ink">
                      <input
                        type="checkbox"
                        checked={picked.has(c.id)}
                        onChange={() => setPicked((prev) => (prev.has(c.id) ? new Set([...prev].filter((x) => x !== c.id)) : new Set([...prev, c.id])))}
                      />
                      <span className="truncate">{c.label}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-border px-4 py-2">
                <button type="button" onClick={() => setPicked(new Set())} className="text-xs text-muted hover:text-ink">
                  Clear
                </button>
                <button type="button" disabled={picked.size === 0} onClick={() => void run(picked)} className="btn-primary px-3 py-1.5 text-sm disabled:opacity-60">
                  Run {picked.size || ''} selected
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {error && <p className="border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>}
      {problems.length > 0 && (
        <ul className="space-y-0.5 text-xs text-red">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {skipped > 0 && (
        <p className="flex items-center gap-2 text-xs text-muted">
          <SummaryIcon name="check" className="h-3.5 w-3.5 text-green" />
          {skipped} already ran today, skipped
        </p>
      )}
      {missed.length > 0 && (
        <p className="flex items-center gap-2 text-xs text-muted">
          <SummaryIcon name="alert" className="h-3.5 w-3.5" />
          Not read today: {missed.map((c) => c.account_label).join(', ')}
        </p>
      )}

      {data && <DailySummaryView data={data} />}
    </div>
  );
}
