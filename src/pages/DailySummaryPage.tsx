import { useCallback, useEffect, useMemo, useState } from 'react';
import { listAnalysisAccounts } from '@/lib/clientAnalysisApi';
import { loadDailySummary, runDailySummary, type DailySummaryData, type DayRow, type FindingRow } from '@/lib/clientDailyApi';
import { BUCKETS, KIND_LABEL, needsAction, sortByUrgency, type FindingKind, type Severity } from '@/lib/clientDaily';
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

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const short = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : '—');
const FIRST_SHOWN = 10;

/** Black-and-white priority mark: filled = high, half = medium, empty = low. */
function Dot({ level }: { level: Severity }) {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-ink" aria-label={`${level} priority`}>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {level === 'high' && <circle cx="8" cy="8" r="6" fill="currentColor" />}
      {level === 'medium' && <path d="M8 2a6 6 0 0 0 0 12Z" fill="currentColor" />}
    </svg>
  );
}

function Tile({ icon, value, label, sub }: { icon: SummaryIconName; value: string; label: string; sub?: string }) {
  return (
    <div className="panel-surface flex items-center gap-3 px-4 py-3">
      <SummaryIcon name={icon} className="h-5 w-5 text-ink" />
      <div className="min-w-0">
        <div className="text-xl font-semibold tabular-nums text-ink">{value}</div>
        <div className="truncate text-xs text-muted">
          {label}
          {sub ? ` · ${sub}` : ''}
        </div>
      </div>
    </div>
  );
}

const SEGMENT = ['bg-ink/15', 'bg-ink/35', 'bg-ink/65', 'bg-ink'];

function AgingBar({ day }: { day: DayRow }) {
  const parts = [day.amt_0_30, day.amt_31_60, day.amt_61_79, day.amt_80_plus];
  const total = parts.reduce((s, n) => s + n, 0);
  return (
    <div className="flex h-1.5 w-full overflow-hidden bg-ink/5" aria-hidden="true">
      {total > 0 && parts.map((n, i) => <div key={i} className={SEGMENT[i]} style={{ width: `${(n / total) * 100}%` }} />)}
    </div>
  );
}

function FindingLine({ f, client }: { f: FindingRow; client?: string }) {
  const amount = f.est_amount ?? null;
  return (
    <li className="flex items-start gap-3 px-4 py-2.5">
      <Dot level={f.severity} />
      <SummaryIcon name={KIND_ICON[f.kind]} className="mt-0.5 h-4 w-4 text-ink" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm text-ink">
          {client ? <span className="font-medium">{client} · </span> : null}
          {f.invoice_no ? `INV ${f.invoice_no}` : 'Invoice'}
          <span className="text-muted"> · {f.broker || 'No broker'}</span>
        </div>
        <div className="text-xs text-muted" title={f.quote ? `“${f.quote}”` : undefined}>
          {KIND_LABEL[f.kind]} · {f.text}
          {f.quote ? <span className="italic"> “{f.quote.length > 90 ? `${f.quote.slice(0, 90)}…` : f.quote}”</span> : null}
        </div>
      </div>
      <div className="shrink-0 text-right">
        {amount != null && (
          <div className="text-sm font-semibold tabular-nums text-ink">
            {f.amount_basis === 'balance' && f.kind !== 'no_payment' ? 'up to ' : ''}
            {money(amount)}
          </div>
        )}
        <div className="text-xs tabular-nums text-muted">{f.days}d</div>
      </div>
    </li>
  );
}

/** The page's body for already-loaded data (split out so it can be rendered in tests). */
export function DailySummaryView({ data }: { data: DailySummaryData }) {
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const label = useMemo(() => {
    const map = new Map<number, string>();
    for (const c of data?.clients ?? []) map.set(c.account_id, c.account_label);
    for (const d of data?.latest ?? []) if (d.account_label) map.set(d.account_id, d.account_label);
    return map;
  }, [data]);

  const actions = useMemo(() => sortByUrgency(needsAction(data?.findings ?? [])), [data]);
  const totals = useMemo(() => {
    const days = data?.latest ?? [];
    const count = (kind: FindingKind[]) => (data?.findings ?? []).filter((f) => kind.includes(f.kind));
    return {
      claims: days.reduce((s, d) => s + d.claims_amount, 0),
      claimCount: count(['claim', 'chargeback']).length,
      risk: days.reduce((s, d) => s + d.risk_amount, 0),
      riskCount: count(['chargeback_risk', 'broker_risk']).length + count(['no_payment']).filter((f) => f.days >= 80).length,
      negative: days.filter((d) => d.negative_risk).length,
    };
  }, [data]);

  const rows = useMemo(
    () => [...(data?.latest ?? [])].sort((a, b) => Number(!!b.negative_risk) - Number(!!a.negative_risk) || b.findings_high - a.findings_high || b.amt_80_plus - a.amt_80_plus),
    [data]
  );
  const previous = useMemo(() => new Map((data?.previous ?? []).map((d) => [d.account_id, d])), [data]);

  const remembered = useMemo(() => {
    const out: { key: string; client: string; who: string; text: string; since: string | null }[] = [];
    for (const c of data?.clients ?? []) for (const f of c.flags) out.push({ key: `c${c.account_id}${f.code}`, client: c.account_label, who: 'Client', text: f.text, since: f.since });
    for (const b of data?.brokers ?? []) for (const f of b.flags) out.push({ key: `b${b.account_id}${b.broker_key}${f.code}`, client: label.get(b.account_id) ?? '', who: b.broker, text: f.text, since: f.since });
    return out;
  }, [data, label]);

  const shown = showAll ? actions : actions.slice(0, FIRST_SHOWN);

  return (
    <div className="space-y-4">
      {rows.length === 0 && <p className="panel-surface px-4 py-6 text-sm text-muted">Nothing yet. Press Run now, or wait for tomorrow morning’s run.</p>}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile icon="alert" value={String(actions.length)} label="Need action" />
            <Tile icon="claim" value={money(totals.claims)} label="Claims" sub={String(totals.claimCount)} />
            <Tile icon="chargeback" value={money(totals.risk)} label="May close or charge back" sub={String(totals.riskCount)} />
            <Tile icon="down" value={String(totals.negative)} label="Could go negative" />
          </div>

          <section className="panel-surface">
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">
              <SummaryIcon name="alert" /> Needs your action
            </div>
            {actions.length === 0 ? (
              <p className="flex items-center gap-2 px-4 py-4 text-sm text-muted">
                <SummaryIcon name="check" /> Nothing needs action.
              </p>
            ) : (
              <ul className="divide-y divide-divider">
                {shown.map((f) => (
                  <FindingLine key={`${f.account_id}:${f.invoice_key}:${f.kind}`} f={f} client={label.get(f.account_id)} />
                ))}
              </ul>
            )}
            {actions.length > FIRST_SHOWN && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="w-full border-t border-border px-4 py-2 text-xs text-muted hover:text-ink">
                {showAll ? 'Show less' : `Show all ${actions.length}`}
              </button>
            )}
          </section>

          <section className="panel-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <SummaryIcon name="clock" /> Aging
              </div>
              <div className="hidden items-center gap-3 text-xs text-muted sm:flex">
                {BUCKETS.map((b, i) => (
                  <span key={b.key} className="flex items-center gap-1">
                    <span className={`inline-block h-2 w-2 ${SEGMENT[i]}`} />
                    {b.label}
                  </span>
                ))}
              </div>
            </div>
            <ul className="divide-y divide-divider">
              {rows.map((d) => {
                const isOpen = open === d.account_id;
                const own = sortByUrgency((data?.findings ?? []).filter((f) => f.account_id === d.account_id));
                const before = previous.get(d.account_id);
                const move = before ? d.amt_80_plus - before.amt_80_plus : 0;
                const facts = remembered.filter((r) => r.client === d.account_label);
                return (
                  <li key={d.account_id}>
                    <button type="button" onClick={() => setOpen(isOpen ? null : d.account_id)} className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2.5 text-left hover:bg-surface sm:grid-cols-[minmax(0,14rem)_1fr_auto]">
                      <div className="flex min-w-0 items-center gap-2">
                        <SummaryIcon name="chevron" className={`h-3.5 w-3.5 text-muted transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                        <span className="truncate text-sm font-medium text-ink">{d.account_label}</span>
                        {d.negative_risk && <SummaryIcon name="down" className="h-4 w-4 text-ink" />}
                      </div>
                      <div className="col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto">
                        <AgingBar day={d} />
                        <div className="mt-1 grid grid-cols-4 text-xs tabular-nums text-muted">
                          <span>{money(d.amt_0_30)}</span>
                          <span>{money(d.amt_31_60)}</span>
                          <span>{money(d.amt_61_79)}</span>
                          <span className={d.amt_80_plus > 0 ? 'font-semibold text-ink' : ''}>
                            {money(d.amt_80_plus)}
                            {move !== 0 ? ` ${move > 0 ? '+' : '−'}${money(Math.abs(move))}` : ''}
                          </span>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-semibold tabular-nums text-ink">{money(d.open_amount)}</div>
                        <div className="text-xs text-muted">{d.findings_high > 0 ? `${d.findings_high} urgent` : `${d.open_invoices} open`}</div>
                      </div>
                    </button>
                    {isOpen && (
                      <div className="border-t border-divider bg-surface/40">
                        {d.negative_risk && d.reserve != null && d.projected_reserve != null && (
                          <p className="flex items-center gap-2 px-4 pt-3 text-xs text-ink">
                            <SummaryIcon name="down" className="h-4 w-4" />
                            Reserve {money(d.reserve)} − at risk {money(d.exposure)} = {money(d.projected_reserve)}
                          </p>
                        )}
                        {facts.length > 0 && (
                          <ul className="space-y-1 px-4 pt-3 text-xs text-ink">
                            {facts.map((r) => (
                              <li key={r.key} className="flex items-center gap-2">
                                <SummaryIcon name={r.who === 'Client' ? 'user' : 'broker'} className="h-3.5 w-3.5" />
                                {r.who === 'Client' ? '' : <span className="font-medium">{r.who} · </span>}
                                {r.text}
                                {r.since ? <span className="text-muted"> · since {short(r.since)}</span> : null}
                              </li>
                            ))}
                          </ul>
                        )}
                        {own.length === 0 ? (
                          <p className="px-4 py-3 text-xs text-muted">No open findings.</p>
                        ) : (
                          <ul className="divide-y divide-divider">
                            {own.map((f) => (
                              <FindingLine key={`${f.invoice_key}:${f.kind}`} f={f} />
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
                <SummaryIcon name="broker" /> Brokers and clients to watch
              </div>
              <ul className="divide-y divide-divider">
                {remembered.slice(0, 40).map((r) => (
                  <li key={r.key} className="flex items-center gap-3 px-4 py-2 text-sm">
                    <SummaryIcon name={r.who === 'Client' ? 'user' : 'broker'} className="h-4 w-4" />
                    <span className="min-w-0 flex-1 truncate text-ink">
                      <span className="font-medium">{r.who === 'Client' ? r.client : `${r.who} · ${r.client}`}</span>
                      <span className="text-muted"> · {r.text}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted">{r.since ? `since ${short(r.since)}` : ''}</span>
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
