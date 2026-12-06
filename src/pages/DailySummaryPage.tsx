import { useCallback, useEffect, useMemo, useState } from 'react';
import { listAnalysisAccounts } from '@/lib/clientAnalysisApi';
import { loadDailySummary, runDailySummary, type DailySummaryData, type DayRow, type FindingRow } from '@/lib/clientDailyApi';
import { BUCKETS, groupFindings, KIND_LABEL, needsAction, type FindingGroup, type FindingKind, type Severity } from '@/lib/clientDaily';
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
const FIRST_SHOWN = 10;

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

function AgingBar({ day }: { day: DayRow }) {
  const parts = [day.amt_0_30, day.amt_31_60, day.amt_61_79, day.amt_80_plus];
  const total = parts.reduce((s, n) => s + n, 0);
  const title = BUCKETS.map((b, i) => `${b.label}: ${money(parts[i])}`).join('   ');
  return (
    <div className="flex h-3 w-full overflow-hidden bg-ink/5" title={title} aria-hidden="true">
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

/** One kind at one broker: icon, broker, how many invoices, dollars, age. The invoice numbers and the notes' words are on hover. */
function GroupLine({ g }: { g: FindingGroup<FindingRow> }) {
  const numbers = g.items.map((i) => i.invoice_no).filter(Boolean);
  // What the notes say: the distinct sentences and quotes of the invoices in this line, a couple of them.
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

/** The page's body for already-loaded data (split out so it can be rendered in tests). */
export function DailySummaryView({ data }: { data: DailySummaryData }) {
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const label = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of data.clients) map.set(c.account_id, c.account_label);
    for (const d of data.latest) if (d.account_label) map.set(d.account_id, d.account_label);
    return map;
  }, [data]);

  const byClient = useMemo(() => {
    const map = new Map<number, FindingRow[]>();
    for (const f of data.findings) map.set(f.account_id, [...(map.get(f.account_id) ?? []), f]);
    return map;
  }, [data]);

  /** Clients with something to act on, most money and most urgent first. */
  const actionClients = useMemo(() => {
    const out: { id: number; name: string; level: Severity; counts: Partial<Record<FindingKind, number>>; stake: number }[] = [];
    for (const [id, all] of byClient) {
      const need = needsAction(all);
      if (need.length === 0) continue;
      const counts: Partial<Record<FindingKind, number>> = {};
      for (const f of need) counts[f.kind] = (counts[f.kind] ?? 0) + 1;
      const stake = groupFindings(need.filter((f) => MONEY_KINDS.includes(f.kind) || (f.kind === 'no_payment' && f.days >= 80))).reduce((s, g) => s + (g.amount ?? 0), 0);
      out.push({ id, name: label.get(id) ?? `Client ${id}`, level: need.some((f) => f.severity === 'high') ? 'high' : 'medium', counts, stake });
    }
    return out.sort((a, b) => Number(b.level === 'high') - Number(a.level === 'high') || b.stake - a.stake);
  }, [byClient, label]);
  const maxStake = Math.max(1, ...actionClients.map((c) => c.stake));

  const totals = useMemo(() => {
    const claims = groupFindings(data.findings.filter((f) => f.kind === 'claim' || f.kind === 'chargeback'));
    return {
      actions: actionClients.length,
      claims: claims.reduce((s, g) => s + (g.amount ?? 0), 0),
      risk: data.latest.reduce((s, d) => s + d.risk_amount, 0),
      negative: data.latest.filter((d) => d.negative_risk).length,
    };
  }, [data, actionClients]);

  const rows = useMemo(
    () => [...data.latest].sort((a, b) => Number(!!b.negative_risk) - Number(!!a.negative_risk) || b.amt_80_plus - a.amt_80_plus || b.findings_high - a.findings_high),
    [data]
  );
  const maxOpen = Math.max(1, ...rows.map((d) => d.open_amount));

  const remembered = useMemo(() => {
    const out: { key: string; client: string; who: string; text: string }[] = [];
    for (const c of data.clients) for (const f of c.flags) out.push({ key: `c${c.account_id}${f.code}`, client: c.account_label, who: 'Client', text: f.text });
    for (const b of data.brokers) for (const f of b.flags) out.push({ key: `b${b.account_id}${b.broker_key}${f.code}`, client: label.get(b.account_id) ?? '', who: b.broker, text: f.text });
    return out;
  }, [data, label]);

  const shown = showAll ? actionClients : actionClients.slice(0, FIRST_SHOWN);

  return (
    <div className="space-y-4">
      {rows.length === 0 && <p className="panel-surface px-4 py-6 text-sm text-muted">Nothing yet. Press Run now.</p>}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile icon="alert" value={String(totals.actions)} label="Clients needing action" tone="text-amber" />
            <Tile icon="claim" value={money(totals.claims)} label="Claims" tone="text-red" />
            <Tile icon="chargeback" value={money(totals.risk)} label="May close or charge back" tone="text-red" />
            <Tile icon="down" value={String(totals.negative)} label="Could go negative" tone={totals.negative > 0 ? 'text-red' : 'text-green'} />
          </div>

          <section className="panel-surface">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
              <SummaryIcon name="alert" className="h-4 w-4 text-amber" /> Action
            </div>
            {actionClients.length === 0 ? (
              <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted">
                <SummaryIcon name="check" className="h-4 w-4 text-green" /> All clear
              </p>
            ) : (
              <ul className="divide-y divide-divider">
                {shown.map((c) => {
                  const isOpen = open === `a${c.id}`;
                  return (
                    <li key={c.id}>
                      <button type="button" onClick={() => setOpen(isOpen ? null : `a${c.id}`)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface">
                        <Dot level={c.level} />
                        <span className="w-44 shrink-0 truncate text-sm font-medium text-ink sm:w-56">{c.name}</span>
                        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                          {CHIP_ORDER.filter((k) => c.counts[k]).map((k) => (
                            <Chip key={k} kind={k} count={c.counts[k] as number} />
                          ))}
                        </span>
                        <span className="hidden h-2 w-28 shrink-0 bg-ink/5 sm:block" aria-hidden="true">
                          <span className="block h-full bg-red" style={{ width: `${(c.stake / maxStake) * 100}%` }} />
                        </span>
                        <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums text-red">{c.stake > 0 ? money(c.stake) : ''}</span>
                        <SummaryIcon name="chevron" className={`h-3.5 w-3.5 text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                      </button>
                      {isOpen && (
                        <ul className="divide-y divide-divider border-t border-divider bg-surface/40">
                          {groupFindings(byClient.get(c.id) ?? []).map((g) => (
                            <GroupLine key={`${g.kind}|${g.broker}`} g={g} />
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {actionClients.length > FIRST_SHOWN && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="w-full border-t border-border px-4 py-2 text-xs text-muted hover:text-ink">
                {showAll ? 'Less' : `All ${actionClients.length}`}
              </button>
            )}
          </section>

          <section className="panel-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <SummaryIcon name="clock" /> Aging
              </div>
              <div className="flex items-center gap-3 text-xs text-muted">
                {BUCKETS.map((b, i) => (
                  <span key={b.key} className="flex items-center gap-1">
                    <span className={`inline-block h-2.5 w-2.5 ${SEGMENT[i]}`} />
                    {b.label}
                  </span>
                ))}
              </div>
            </div>
            <ul className="divide-y divide-divider">
              {rows.map((d) => {
                const isOpen = open === `g${d.account_id}`;
                const facts = remembered.filter((r) => r.client === d.account_label);
                return (
                  <li key={d.account_id}>
                    <button type="button" onClick={() => setOpen(isOpen ? null : `g${d.account_id}`)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface">
                      <span className="flex w-44 shrink-0 items-center gap-1.5 sm:w-56">
                        <span className="truncate text-sm font-medium text-ink">{d.account_label}</span>
                        {d.negative_risk && <SummaryIcon name="down" className="h-4 w-4 text-red" />}
                      </span>
                      <span className="min-w-0 flex-1" style={{ maxWidth: `${Math.max(8, (d.open_amount / maxOpen) * 100)}%` }}>
                        <AgingBar day={d} />
                      </span>
                      <span className="ml-auto flex shrink-0 items-center gap-3">
                        {d.amt_80_plus > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold tabular-nums text-red" title="80+ days">
                            <SummaryIcon name="alert" className="h-3.5 w-3.5" />
                            {money(d.amt_80_plus)}
                          </span>
                        )}
                        <span className="w-20 text-right text-sm tabular-nums text-ink">{money(d.open_amount)}</span>
                      </span>
                      <SummaryIcon name="chevron" className={`h-3.5 w-3.5 text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                    </button>
                    {isOpen && (
                      <div className="border-t border-divider bg-surface/40">
                        {d.negative_risk && d.reserve != null && d.projected_reserve != null && (
                          <p className="flex items-center gap-2 px-4 pt-3 text-sm font-medium tabular-nums text-red">
                            <SummaryIcon name="down" className="h-4 w-4" />
                            {money(d.reserve)} − {money(d.exposure)} = {money(d.projected_reserve)}
                          </p>
                        )}
                        {facts.length > 0 && (
                          <ul className="space-y-1 px-4 pt-3 text-xs text-ink">
                            {facts.map((r) => (
                              <li key={r.key} className="flex items-center gap-2">
                                <SummaryIcon name={r.who === 'Client' ? 'user' : 'broker'} className="h-3.5 w-3.5" />
                                {r.who === 'Client' ? '' : <span className="font-medium">{r.who} · </span>}
                                {r.text}
                              </li>
                            ))}
                          </ul>
                        )}
                        {(byClient.get(d.account_id) ?? []).length === 0 ? (
                          <p className="flex items-center gap-2 px-4 py-3 text-xs text-muted">
                            <SummaryIcon name="check" className="h-3.5 w-3.5 text-green" /> Clear
                          </p>
                        ) : (
                          <ul className="divide-y divide-divider">
                            {groupFindings(byClient.get(d.account_id) ?? []).map((g) => (
                              <GroupLine key={`${g.kind}|${g.broker}`} g={g} />
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {remembered.length > 0 && (
            <section className="panel-surface">
              <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
                <SummaryIcon name="broker" className="h-4 w-4 text-accent" /> Watch
              </div>
              <ul className="divide-y divide-divider">
                {remembered.slice(0, 30).map((r) => (
                  <li key={r.key} className="flex items-center gap-3 px-4 py-2 text-sm">
                    <SummaryIcon name={r.who === 'Client' ? 'user' : 'broker'} className="h-4 w-4" />
                    <span className="min-w-0 flex-1 truncate text-ink">
                      <span className="font-medium">{r.who === 'Client' ? r.client : `${r.who} · ${r.client}`}</span>
                      <span className="text-muted"> · {r.text}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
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
