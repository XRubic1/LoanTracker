import { useCallback, useEffect, useMemo, useState } from 'react';
import { listAnalysisAccounts } from '@/lib/clientAnalysisApi';
import { loadDailySummary, runDailySummary, type DailySummaryData, type DayRow, type FindingRow } from '@/lib/clientDailyApi';
import { BUCKETS, groupFindings, KIND_LABEL, type FindingGroup, type FindingKind, type Severity } from '@/lib/clientDaily';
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

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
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

function Tile({ icon, value, label, tone }: { icon: SummaryIconName; value: string; label: string; tone: string }) {
  return (
    <div className="panel-surface flex items-center gap-3 px-4 py-3" title={label}>
      <SummaryIcon name={icon} className={`h-6 w-6 ${tone}`} />
      <div className={`text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
  );
}

const SEGMENT = ['bg-green/70', 'bg-accent/70', 'bg-amber', 'bg-red'];

function AgingBar({ day, tall }: { day: DayRow; tall?: boolean }) {
  const parts = [day.amt_0_30, day.amt_31_60, day.amt_61_79, day.amt_80_plus];
  const total = parts.reduce((s, n) => s + n, 0);
  const title = BUCKETS.map((b, i) => `${b.label}: ${money(parts[i])}`).join('   ');
  return (
    <div className={`flex w-full overflow-hidden bg-ink/5 ${tall ? 'h-5' : 'h-3'}`} title={title} aria-hidden="true">
      {total > 0 && parts.map((n, i) => <div key={i} className={SEGMENT[i]} style={{ width: `${(n / total) * 100}%` }} />)}
    </div>
  );
}

/** Icon + count, e.g. a document and 3. */
function Chip({ kind, count }: { kind: FindingKind; count: number }) {
  return (
    <span className={`inline-flex items-center gap-1 text-sm font-medium tabular-nums ${KIND_COLOR[kind]}`} title={KIND_LABEL[kind]}>
      <SummaryIcon name={KIND_ICON[kind]} className="h-4 w-4" />
      {count}
    </span>
  );
}

const CHIP_ORDER: FindingKind[] = ['claim', 'chargeback', 'chargeback_risk', 'broker_risk', 'ae_assist', 'no_payment', 'paperwork'];
const MONEY_KINDS: FindingKind[] = ['claim', 'chargeback', 'chargeback_risk', 'broker_risk'];

type Status = 'red' | 'amber' | 'green';
const STATUS_EDGE: Record<Status, string> = { red: 'border-l-red', amber: 'border-l-amber', green: 'border-l-green' };
const STATUS_ICON: Record<Status, { icon: SummaryIconName; tone: string; label: string }> = {
  red: { icon: 'alert', tone: 'text-red', label: 'Needs action' },
  amber: { icon: 'clock', tone: 'text-amber', label: 'Watch' },
  green: { icon: 'check', tone: 'text-green', label: 'Clear' },
};

/** Red: something urgent or the reserve could go negative. Amber: something to follow up. Green: nothing open. */
function statusOf(day: DayRow, findings: FindingRow[]): Status {
  if (day.negative_risk || findings.some((f) => f.severity === 'high')) return 'red';
  return findings.some((f) => f.severity === 'medium' || f.kind === 'ae_assist') ? 'amber' : 'green';
}

const countKinds = (findings: FindingRow[]) => {
  const out: Partial<Record<FindingKind, number>> = {};
  for (const f of findings) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
};

/** At stake: claims, chargebacks and what may be closed (80+ days with no payment info). */
const stakeOf = (findings: FindingRow[]) =>
  groupFindings(findings.filter((f) => MONEY_KINDS.includes(f.kind) || (f.kind === 'no_payment' && f.days >= 80))).reduce((s, g) => s + (g.amount ?? 0), 0);

/** One kind at one broker: icon, broker, how many invoices, dollars, age, and what the notes say. */
function GroupLine({ g }: { g: FindingGroup<FindingRow> }) {
  const numbers = g.items.map((i) => i.invoice_no).filter(Boolean);
  const said = [...new Map(g.items.filter((i) => i.quote || i.text).map((i) => [(i.quote || i.text).toLowerCase(), i])).values()].slice(0, 2);
  return (
    <li className="flex items-start gap-3 px-4 py-2">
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
            {i.quote ? <span className="italic"> “{i.quote}”</span> : null}
          </p>
        ))}
      </div>
      {g.amount != null && <span className={`shrink-0 text-sm font-semibold tabular-nums ${KIND_COLOR[g.kind]}`}>{money(g.amount)}</span>}
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{g.days}d</span>
    </li>
  );
}

/** A client in the grid: status edge, aging bar, icon counts and the money. */
function ClientCard({ day, findings, onOpen }: { day: DayRow; findings: FindingRow[]; onOpen: () => void }) {
  const status = statusOf(day, findings);
  const counts = countKinds(findings);
  const stake = stakeOf(findings);
  const s = STATUS_ICON[status];
  return (
    <button type="button" onClick={onOpen} className={`panel-surface flex flex-col gap-3 border-l-4 px-4 py-3 text-left transition-colors hover:bg-surface ${STATUS_EDGE[status]}`}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{day.account_label}</span>
        {day.negative_risk && <SummaryIcon name="down" className="h-4 w-4 text-red" />}
        <SummaryIcon name={s.icon} className={`h-4 w-4 ${s.tone}`} />
      </div>
      <AgingBar day={day} />
      <div className="flex min-h-[1.25rem] flex-wrap items-center gap-x-3 gap-y-1">
        {CHIP_ORDER.filter((k) => counts[k]).map((k) => (
          <Chip key={k} kind={k} count={counts[k] as number} />
        ))}
      </div>
      <div className="flex items-end justify-between">
        <span className="text-sm tabular-nums text-muted" title="Open">
          {money(day.open_amount)}
        </span>
        {stake > 0 && <span className="text-sm font-semibold tabular-nums text-red">{money(stake)}</span>}
      </div>
    </button>
  );
}

const k = (n: number) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Everything about one client: the AI's lines, the numbers, aging, a trend, the AI used, and every finding with its notes. */
function ClientDetail({ day, findings, history, facts, onBack }: { day: DayRow; findings: FindingRow[]; history: DayRow[]; facts: { who: string; text: string }[]; onBack: () => void }) {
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
  const groups = groupFindings(findings);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <button type="button" onClick={onBack} className="flex items-center gap-1.5 border border-border px-2.5 py-1.5 text-sm text-ink hover:bg-surface">
          <SummaryIcon name="chevron" className="h-3.5 w-3.5 rotate-180" /> All
        </button>
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">{day.account_label}</h2>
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
          {[
            { icon: 'wallet' as const, tone: 'text-ink', value: money(day.open_amount), label: `${day.open_invoices} open` },
            { icon: 'claim' as const, tone: 'text-red', value: money(day.claims_amount), label: 'Claims' },
            { icon: 'chargeback' as const, tone: 'text-red', value: money(day.risk_amount), label: 'May close' },
            { icon: 'down' as const, tone: day.negative_risk ? 'text-red' : 'text-green', value: day.reserve == null ? '—' : money(day.projected_reserve ?? day.reserve), label: day.reserve == null ? 'Reserve' : `Reserve ${money(day.reserve)}` },
          ].map((t) => (
            <div key={t.label} className="flex items-center gap-2.5 px-4 py-3">
              <SummaryIcon name={t.icon} className={`h-5 w-5 ${t.tone}`} />
              <div className="min-w-0">
                <div className={`text-base font-semibold tabular-nums ${t.tone}`}>{t.value}</div>
                <div className="truncate text-xs text-muted">{t.label}</div>
              </div>
            </div>
          ))}
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="panel-surface lg:col-span-2">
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
                    <div className="relative w-full bg-accent/40" style={{ height: `${Math.max(4, (h.open_amount / top) * 100)}%` }}>
                      <div className="absolute bottom-0 w-full bg-red" style={{ height: `${h.open_amount > 0 ? (h.amt_80_plus / h.open_amount) * 100 : 0}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="panel-surface">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
            <SummaryIcon name="spark" className="h-4 w-4 text-accent" /> AI used
          </div>
          <div className="grid grid-cols-2 gap-3 px-4 py-3">
            <div>
              <div className="text-base font-semibold tabular-nums text-ink">{day.ai_read}</div>
              <div className="text-xs text-muted">Invoices read</div>
            </div>
            <div>
              <div className="text-base font-semibold tabular-nums text-ink">{day.notes_read}</div>
              <div className="text-xs text-muted">Notes checked</div>
            </div>
            <div>
              <div className="text-base font-semibold tabular-nums text-ink">{k(day.ai_input)}</div>
              <div className="text-xs text-muted">Tokens in</div>
            </div>
            <div>
              <div className="text-base font-semibold tabular-nums text-ink">{k(day.ai_output)}</div>
              <div className="text-xs text-muted">Tokens out</div>
            </div>
          </div>
          {day.ai_model && <p className="border-t border-divider px-4 py-2 text-xs text-muted">{day.ai_model} · {short(day.day)}</p>}
        </section>
      </div>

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
const FILTERS: { id: Filter; icon: SummaryIconName; tone: string }[] = [
  { id: 'all', icon: 'user', tone: 'text-ink' },
  { id: 'red', icon: 'alert', tone: 'text-red' },
  { id: 'amber', icon: 'clock', tone: 'text-amber' },
  { id: 'green', icon: 'check', tone: 'text-green' },
];

/** The page's body for already-loaded data (split out so it can be rendered in tests). */
export function DailySummaryView({ data, opened = null }: { data: DailySummaryData; opened?: number | null }) {
  const [selected, setSelected] = useState<number | null>(opened);
  const [filter, setFilter] = useState<Filter>('all');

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
    const claims = groupFindings(data.findings.filter((f) => f.kind === 'claim' || f.kind === 'chargeback'));
    return {
      claims: claims.reduce((s, g) => s + (g.amount ?? 0), 0),
      risk: data.latest.reduce((s, d) => s + d.risk_amount, 0),
      negative: data.latest.filter((d) => d.negative_risk).length,
      aiRead: data.latest.reduce((s, d) => s + d.ai_read, 0),
      tokens: data.latest.reduce((s, d) => s + d.ai_input + d.ai_output, 0),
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

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon="claim" value={money(totals.claims)} label="Claims" tone="text-red" />
        <Tile icon="chargeback" value={money(totals.risk)} label="May close or charge back" tone="text-red" />
        <Tile icon="down" value={String(totals.negative)} label="Could go negative" tone={totals.negative > 0 ? 'text-red' : 'text-green'} />
        <Tile icon="spark" value={`${totals.aiRead} · ${k(totals.tokens)}`} label="AI today: invoices read · tokens" tone="text-accent" />
      </div>

      <div className="flex items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-sm font-medium tabular-nums ${f.tone} ${filter === f.id ? 'border-ink bg-surface' : 'border-border hover:bg-surface'}`}
            title={f.id === 'all' ? 'All clients' : STATUS_ICON[f.id].label}
          >
            <SummaryIcon name={f.icon} className="h-4 w-4" />
            {counts[f.id]}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards
          .filter((c) => filter === 'all' || c.status === filter)
          .map((c) => (
            <ClientCard key={c.day.account_id} day={c.day} findings={c.findings} onOpen={() => setSelected(c.day.account_id)} />
          ))}
      </div>
    </div>
  );
}

export function DailySummaryPage() {
  const [data, setData] = useState<DailySummaryData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);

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
      for (let i = 0; i < accounts.length; i += 1) {
        setProgress({ done: i, total: accounts.length, label: accounts[i].label });
        try {
          await runDailySummary(accounts[i].id);
        } catch (err) {
          found.push(`${accounts[i].label}: ${err instanceof Error ? err.message : 'failed'}`);
        }
      }
      setProblems(found);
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
          <p className="text-xs text-muted">{newest ? `As of ${short(newest)}` : 'Runs every morning'}</p>
        </div>
        <div className="flex items-center gap-2">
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
