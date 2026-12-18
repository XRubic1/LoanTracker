import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ClientDollars } from '@/components/BatchDays';
import { ClientBrokerLimits } from '@/components/ClientBrokerLimits';
import { HoverLineChart } from '@/components/HoverLineChart';
import { Modal } from '@/components/Modal';
import { Icon } from '@/components/modalParts';
import { useMotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { clientPattern, dayDollars, WEEKDAYS, type BatchRow } from '@/lib/batchPattern';
import { CONCENTRATION_WARNING_PERCENT } from '@/lib/brokerConcentration';
import { brokerOpen, buildAging } from '@/lib/arAging';
import { costOf } from '@/lib/rateConAi';
import { copyPaperworkEmail, mailtoAddresses, paperworkRows, PAPERWORK_SUBJECT } from '@/lib/paperworkClientEmail';
import { assess, concentration } from '@/lib/clientAnalysis';
import { overLimit } from '@/lib/clientPortfolio';
import {
  getAnalysisOwner,
  listAnalysisAccounts,
  loadAnalysis,
  loadBatches,
  loadOpenInvoices,
  refreshAnalysis,
  reviewOldInvoices,
  type AgingReview,
  type AnalysisAccount,
  type OpenInvoice,
  type AnalysisData,
} from '@/lib/clientAnalysisApi';
import { matchAccount, profileFacts, reserveLeft } from '@/lib/clientProfile';
import { buildTrendModel, compact, PRINT_COLORS, SCREEN_COLORS, trendCharts } from '@/lib/clientTrend';
import { printClientProfile } from '@/lib/clientProfileReport';
import { getDaysUntilCancellation, isInsuranceCancellationStatus } from '@/lib/clientInsuranceUtils';
import { formatExpenseFee } from '@/lib/clientUtils';
import { fetchCancellationAuditByClientId } from '@/lib/supabase-db';
import { fatalClients } from '@/lib/motusAutoCheck';
import { nameKey, salesChange } from '@/lib/watchList';
import {
  fmt,
  fmtDate,
  getLoanProviderDisplay,
  getLoanRemaining,
  getNextDueDate,
  getReserveNextDueDate,
  isLoanPastDue,
} from '@/lib/utils';
import { aaaDueRemaining } from '@/lib/aaaDues';
import type { AaaDue, Client, ClientInsurance, ClientInsuranceCancellationAudit, Loan, Reserve } from '@/types';

/** Today in New York, where the portal's business day runs. */
const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const money = (n: number) => `${Math.round(n) < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
/** The pop-up window that lists a client's loans or fuel / AAA payments. */
const POPUP = 'panel-surface rounded-2xl p-5 w-[720px] max-w-[95vw] max-h-[85vh] overflow-y-auto scrollable';
/** "Nov 29, 2026": a date with its year. */
const longDate = (iso: string) => new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const weekdayOf = (iso: string) => new Date(iso.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const WEEKDAY_COLUMNS = WEEKDAYS.slice(0, 5);

/** The portal logins are the same for everyone opening a profile, so they are read once. */
const accountsCache = new Map<string, Promise<AnalysisAccount[]>>();
const loadAccounts = () => {
  const key = getAnalysisOwner() ?? '';
  let hit = accountsCache.get(key);
  if (!hit) {
    hit = listAnalysisAccounts().then((r) => r.accounts).catch((err) => {
      accountsCache.delete(key);
      throw err;
    });
    accountsCache.set(key, hit);
  }
  return hit;
};

function Card({ title, right, children, className = '', icon }: { title: string; right?: ReactNode; children: ReactNode; className?: string; icon?: ReactNode }) {
  return (
    <section className={`rounded-2xl bg-surface/40 shadow-[inset_0_0_0_1px_var(--v2-line,var(--color-border))] ${className}`}>
      <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
        <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-label">
          {icon && <span className="text-muted">{icon}</span>}
          {title}
        </h3>
        {right}
      </div>
      <div className="px-4 pb-4 pt-2">{children}</div>
    </section>
  );
}

function Kpi({ label, value, sub, tone = 'ink', icon, onClick, open }: { label: string; value: string; sub?: ReactNode; tone?: 'ink' | 'red' | 'green' | 'muted'; icon?: ReactNode; /** Makes the tile a button that shows the detail behind it. */ onClick?: () => void; open?: boolean }) {
  const color = tone === 'red' ? 'text-red' : tone === 'green' ? 'text-green' : tone === 'muted' ? 'text-muted' : 'text-ink';
  return (
    <div
      {...(onClick ? { role: 'button', tabIndex: 0, 'aria-expanded': !!open, onClick, onKeyDown: (e: React.KeyboardEvent) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onClick()) } : {})}
      className={`rounded-2xl bg-surface/60 px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--v2-line,var(--color-border))] ${onClick ? `cursor-pointer transition-colors hover:bg-surface ${open ? 'shadow-[inset_0_0_0_1px_var(--color-accent)]' : ''}` : ''}`}
    >
      <div className="flex items-center gap-1.5 text-label">
        {icon && <span className="text-muted">{icon}</span>}
        <span className="text-[10px] font-medium uppercase tracking-widest">{label}</span>
        {onClick && <span className={`ml-auto text-[9px] transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>}
      </div>
      <div className={`mt-1 text-[22px] font-bold leading-tight tabular-nums ${color}`}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

/** One change in the A/R balance: an arrow, the dollars and the percent, in a colour that says which way it went. */
function Change({ label, hint, amount, percent }: { label: string; hint: string; amount: number; percent: number | null }) {
  const up = amount >= 0;
  return (
    <div className="rounded-lg bg-surface px-3 py-2" title={hint}>
      <div className="text-[10px] font-medium uppercase tracking-widest text-label">{label}</div>
      <div className={`mt-0.5 flex items-baseline gap-1 text-[15px] font-bold tabular-nums ${up ? 'text-green' : 'text-red'}`}>
        <span className="text-[10px]" aria-hidden>
          {up ? '▲' : '▼'}
        </span>
        {money(Math.abs(amount))}
      </div>
      <div className="text-[11px] tabular-nums text-muted">{percent != null ? `${up ? '+' : '−'}${Math.abs(percent).toFixed(1)}%` : ' '}</div>
    </div>
  );
}

/** The high and the low of the balance, each with its day. */
function Extreme({ label, value, day, tone }: { label: string; value: number; day: string; tone: 'green' | 'red' }) {
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-lg bg-surface px-3 py-2">
      <div className="min-w-0">
        <div className="text-[10px] font-medium uppercase tracking-widest text-label">{label}</div>
        <div className="text-[11px] text-muted">{day}</div>
      </div>
      <div className={`text-[15px] font-bold tabular-nums ${tone === 'green' ? 'text-green' : 'text-red'}`}>{money(value)}</div>
    </div>
  );
}

function AgeBox({ label, part, tone }: { label: string; part: { amount: number; count: number; percent: number }; tone: 'ink' | 'amber' | 'red' }) {
  const color = tone === 'red' ? 'text-red' : tone === 'amber' ? 'text-yellow' : 'text-ink';
  return (
    <div className="rounded-xl bg-surface px-3.5 py-2.5">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-widest text-label">
        <span className={`h-2 w-2 rounded-full ${tone === 'red' ? 'bg-red' : tone === 'amber' ? 'bg-yellow' : 'bg-accent'}`} />
        {label}
      </div>
      <div className={`text-lg font-bold tabular-nums ${color}`}>{money(part.amount)}</div>
      <div className="text-xs text-muted">
        {part.count} invoice{part.count === 1 ? '' : 's'} · {part.percent.toFixed(0)}%
      </div>
    </div>
  );
}

/** The AI's findings on the old invoices: three totals, then one tidy row per invoice. */
function ReviewResults({ review, openInvoices, clientEmail }: { review: AgingReview; openInvoices: OpenInvoice[]; clientEmail?: string | null }) {
  const withBroker = brokerOpen(openInvoices);
  const paperwork = paperworkRows(review.invoices);
  const [copied, setCopied] = useState(false);
  /** Copies the letter with its table, then opens a blank email to the client to paste it into. */
  const emailClient = async () => {
    try {
      await copyPaperworkEmail(paperwork);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 4000);
      const to = mailtoAddresses(clientEmail);
      window.location.href = `mailto:${to}?subject=${encodeURIComponent(PAPERWORK_SUBJECT)}`;
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
    }
  };
  const problems = review.invoices.filter((i) => i.problem);
  const openOnProblems = problems.reduce((s, i) => s + i.balance, 0);
  const named = problems.reduce((s, i) => s + (i.amount ?? 0), 0);
  const usage = review.usage;
  const cost = usage ? costOf(usage) : null;
  return (
    <div className="border-t border-border">
      <p className="px-4 py-3 text-sm text-ink">
        <span className="font-semibold">
          {problems.length} of {review.invoices.length}
        </span>{' '}
        have a problem
        {problems.length > 0 && (
          <>
            {' '}
            · <span className="font-semibold text-red">{money(openOnProblems)}</span> open on them
          </>
        )}
        {named > 0 && (
          <>
            {' '}
            · <span className="font-semibold text-red">{money(named)}</span> claimed or deducted
          </>
        )}
        {paperwork.length > 0 && (
          <button
            type="button"
            onClick={emailClient}
            className="ml-3 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface"
            title={`Copies an email listing the ${paperwork.length} paperwork invoice${paperwork.length === 1 ? '' : 's'} and opens a new email to the client: paste it in`}
          >
            {copied ? '✓ Copied · paste in the email' : `✉ Email client · ${paperwork.length} paperwork`}
          </button>
        )}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-[11px] text-muted">
              <th className="px-4 py-1.5 text-left font-medium">Invoice</th>
              <th className="px-2 py-1.5 text-left font-medium">Broker</th>
              <th className="px-2 py-1.5 text-left font-medium">Issue</th>
              <th className="px-2 py-1.5 text-left font-medium" title="The date the broker said it will pay, from the notes">Pay date</th>
              <th className="px-2 py-1.5 text-right font-medium">At issue</th>
              <th className="px-2 py-1.5 text-right font-medium" title="Everything this client has open with that broker, shown when there is a claim">Broker open</th>
              <th className="px-2 py-1.5 text-right font-medium">Open</th>
              <th className="px-2 py-1.5 text-right font-medium">Age</th>
              <th className="px-4 py-1.5 text-left font-medium">What the notes say</th>
            </tr>
          </thead>
          <tbody>
            {review.invoices.map((i) => (
              <tr key={i.invoiceKey} className="border-t border-border">
                <td className="px-4 py-1 font-semibold text-ink">{i.invoiceNo}</td>
                <td className="max-w-[170px] truncate px-2 py-1 text-muted" title={i.broker}>{i.broker}</td>
                <td className="whitespace-nowrap px-2 py-1">
                  <span className={`rounded px-1.5 py-px text-[11px] font-medium ${i.problem ? 'bg-red/15 text-red' : 'bg-border text-muted'}`}>{i.label}</span>
                </td>
                <td className="whitespace-nowrap px-2 py-1 text-xs">
                  {i.payDate ? (
                    <span className={i.payDate < review.asOf ? 'font-medium text-red' : 'font-medium text-ink'} title={i.payDate < review.asOf ? 'The promised date has passed' : 'The broker said it will pay on this date'}>
                      {i.payDate.slice(5, 7)}/{i.payDate.slice(8, 10)}
                      {i.payDate < review.asOf ? ' (passed)' : ''}
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-1 text-right font-medium text-red">{i.amount != null ? money(i.amount) : ''}</td>
                <td className="px-2 py-1 text-right text-ink" title={i.category === 'claim' ? `${withBroker.get(i.broker.trim().toUpperCase())?.count ?? 0} open invoices with this broker` : undefined}>
                  {i.category === 'claim' && withBroker.has(i.broker.trim().toUpperCase()) ? money(withBroker.get(i.broker.trim().toUpperCase())!.amount) : ''}
                </td>
                <td className="px-2 py-1 text-right text-ink">{money(i.balance)}</td>
                <td className={`px-2 py-1 text-right font-medium ${i.days > 60 ? 'text-red' : 'text-yellow'}`}>{i.days} days</td>
                <td className="max-w-[320px] truncate px-4 py-1 text-xs text-muted" title={i.summary + (i.next ? ` Next: ${i.next}` : '')}>
                  {i.summary}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface/50 px-4 py-1.5 text-[11px] text-muted">
        <span>
          {review.notReviewed > 0 ? `${review.notReviewed} older invoices were not read. ` : ''}
          {review.aiUnavailable ? 'The AI was not available, so the latest notes are shown as written.' : ''}
        </span>
        <span title={usage ? `${usage.model}: ${usage.input.toLocaleString('en-US')} tokens in, ${usage.output.toLocaleString('en-US')} out` : undefined}>
          {usage
            ? `AI used: ${(usage.input + usage.output).toLocaleString('en-US')} tokens${cost != null ? ` · about ${cost < 0.01 ? '<0.01' : cost.toFixed(2)}` : ''}`
            : 'AI not used'}
        </span>
      </div>
    </div>
  );
}

/** One line on what the AI found: how many problems and how much money they are about. */
function reviewSentence(r: AgingReview): string {
  const problems = r.invoices.filter((i) => i.problem);
  const amount = problems.reduce((s, i) => s + (i.amount ?? 0), 0);
  const base = problems.length
    ? `${problems.length} of ${r.invoices.length} old invoices have a problem${amount > 0 ? `, ${money(amount)} in claims, deductions or disputes named in the notes` : ''}.`
    : `No problems found in the notes of ${r.invoices.length} old invoices.`;
  return base + (r.notReviewed > 0 ? ` ${r.notReviewed} older invoices were not read.` : '') + (r.aiUnavailable ? ' The AI was not available, so the latest notes are shown as written.' : '');
}

/** The aging figures as plain lines for the printed report. */
function agingLines(a: ReturnType<typeof buildAging>, review: AgingReview | null, openInvoices: OpenInvoice[]) {
  const brokers = brokerOpen(openInvoices);
  const row = (label: string, p: { amount: number; count: number; percent: number }) => ({ label, amount: money(p.amount), count: p.count, percent: `${p.percent.toFixed(0)}%` });
  return {
    parts: [row('Up to 45 days', a.current), row('Over 45 days', a.over45), row('Over 60 days', a.over60)],
    oldest: a.oldest.map((i) => ({ invoice: i.invoiceNo, broker: i.broker, open: money(i.balance), age: `${i.days} days` })),
    review: review
      ? {
          note: reviewSentence(review),
          items: review.invoices.map((i) => ({
            invoice: i.invoiceNo,
            broker: i.broker,
            open: money(i.balance),
            age: `${i.days} days`,
            issue: i.label,
            amount: i.amount != null ? money(i.amount) : '—',
            payDate: i.payDate ? `${i.payDate.slice(5, 7)}/${i.payDate.slice(8, 10)}${i.payDate < review.asOf ? ' (passed)' : ''}` : '',
            brokerOpen: i.category === 'claim' && brokers.has(i.broker.trim().toUpperCase()) ? money(brokers.get(i.broker.trim().toUpperCase())!.amount) : '',
            summary: i.summary,
          })),
        }
      : undefined,
  };
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

interface Props {
  /** The client's name as written in loans / insurance / the clients list. */
  name: string;
  clients: Client[];
  loans: Loan[];
  reserves: Reserve[];
  aaaDues: AaaDue[];
  clientInsurance: ClientInsurance[];
  onClose: () => void;
  onEdit?: (clientId: number) => void;
  /** Opens the client details (expenses and the new-client review). */
  onDetails?: (clientId: number) => void;
  /** Extra buttons in the header (Super Admin adds the broker-risk recalculation). */
  extraActions?: ReactNode;
  /** Fills the whole screen (the Client Portfolio uses this) instead of sliding in from the right. */
  windowed?: boolean;
}

/** One client on one page: money, A/R trend, batches, brokers, loans, reserves, fuel, insurance and accidents. */
export function ClientProfile({ name, clients, loans, reserves, aaaDues, clientInsurance, onClose, onEdit, onDetails, extraActions, windowed }: Props) {
  const client = useMemo(() => clients.find((c) => nameKey(c.name) === nameKey(name)) ?? null, [clients, name]);
  const facts = useMemo(() => profileFacts(name, { loans, reserves, aaaDues, clientInsurance }), [name, loans, reserves, aaaDues, clientInsurance]);
  const motus = useMotusAutoCheckContext();
  const today = todayEt();

  const [status, setStatus] = useState<'loading' | 'ready' | 'none' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AnalysisData | null>(null);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  /** Open invoices, read live and a little later than the rest; null until they arrive. */
  const [openInvoices, setOpenInvoices] = useState<OpenInvoice[] | null>(null);
  const [agingError, setAgingError] = useState(false);
  const [accountId, setAccountId] = useState<number | null>(null);
  /** The AI's reading of the notes on invoices over 45 days; run on demand because it takes a few seconds. */
  const [review, setReview] = useState<AgingReview | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  /** Pulling the latest figures from the portal; `tick` re-reads everything afterwards. */
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** Which owed tile is open: its loans or fuel / AAA payments are listed under the tiles. */
  const [owed, setOwed] = useState<'loans' | 'fuel' | null>(null);
  /** The insurance history pop-up: every cancellation ever posted for this client, per insurance record. */
  const [insOpen, setInsOpen] = useState(false);
  /** The pop-up with every broker of this client and a limit to set for each. */
  const [brokersOpen, setBrokersOpen] = useState(false);
  const [cancellations, setCancellations] = useState<Record<number, ClientInsuranceCancellationAudit[]> | 'loading' | 'error'>('loading');
  const refresh = async () => {
    if (accountId == null || refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    try {
      await refreshAnalysis(accountId);
      setTick((n) => n + 1);
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : 'Could not pull the latest data');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    let live = true;
    setStatus('loading');
    setData(null);
    setBatches([]);
    setOpenInvoices(null);
    setAgingError(false);
    setAccountId(null);
    setReview(null);
    setReviewError(null);
    (async () => {
      const account = matchAccount(await loadAccounts(), client, name);
      if (!account) {
        if (live) setStatus('none');
        return;
      }
      const [analysis, b] = await Promise.all([loadAnalysis(account.id), loadBatches(account.id).catch(() => ({ batches: [] as BatchRow[] }))]);
      if (!live) return;
      setData(analysis);
      setBatches(b.batches);
      setStatus('ready');
      setAccountId(account.id);
      loadOpenInvoices(account.id)
        .then((list) => live && setOpenInvoices(list))
        .catch(() => live && setAgingError(true));
    })().catch((err) => {
      if (!live) return;
      setError(err instanceof Error ? err.message : 'Could not load the portal figures');
      setStatus('error');
    });
    return () => {
      live = false;
    };
  }, [name, client, tick]);

  useEffect(() => {
    if (!insOpen) return;
    let live = true;
    setCancellations('loading');
    Promise.all(facts.insurance.map(async (c) => [c.id, await fetchCancellationAuditByClientId(c.id)] as const)).then(
      (pairs) => live && setCancellations(Object.fromEntries(pairs)),
      () => live && setCancellations('error')
    );
    return () => {
      live = false;
    };
  }, [insOpen, facts.insurance]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (brokersOpen ? setBrokersOpen(false) : insOpen ? setInsOpen(false) : owed ? setOwed(null) : onClose());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, owed, insOpen, brokersOpen]);

  const latest = data?.latest ?? data?.daily[data.daily.length - 1] ?? null;
  /** When the balance was last read from the portal: "3h ago" for today, the date for older. */
  const asOf = (() => {
    const at = latest && 'collected_at' in latest ? Date.parse(String(latest.collected_at)) : NaN;
    if (!Number.isFinite(at)) return '';
    const hours = Math.floor((Date.now() - at) / 3_600_000);
    return hours < 1 ? 'read just now' : hours < 48 ? `read ${hours}h ago` : `read ${Math.floor(hours / 24)}d ago`;
  })();
  const health = useMemo(() => (data ? assess(data.daily, data.months, today) : null), [data, today]);
  const trend = useMemo(() => (data ? buildTrendModel(name, data, today) : null), [data, name, today]);
  /** The A/R balance in three changes (7 days, 30 days, about 6 weeks) and its highest and lowest day of the last 90. */
  const arSummary = useMemo(() => {
    if (!trend || !health) return null;
    const changes: { label: string; hint: string; amount: number; percent: number | null }[] = [];
    if (health.change7) changes.push({ label: '7 days', hint: 'Change in the A/R balance over the last 7 days', amount: health.change7.amount, percent: health.change7.percent ?? null });
    if (health.change30) changes.push({ label: '30 days', hint: 'Change in the A/R balance over the last 30 days', amount: health.change30.amount, percent: health.change30.percent ?? null });
    const weekly = trend.weekly;
    if (weekly.length >= 2 && weekly[0].value > 0) {
      const amount = weekly[weekly.length - 1].value - weekly[0].value;
      changes.push({ label: '6 weeks', hint: 'Change since the first of the last six weekly balances', amount, percent: (amount / weekly[0].value) * 100 });
    }
    const days = trend.daily;
    const high = days.length > 1 ? days.reduce((a, b) => (b.value > a.value ? b : a)) : null;
    const low = days.length > 1 ? days.reduce((a, b) => (b.value < a.value ? b : a)) : null;
    return changes.length || high ? { changes, high, low } : null;
  }, [trend, health]);
  /** When the client went over its credit limit, if it is over today. */
  const over = useMemo(() => overLimit((data?.daily ?? []).map((d) => ({ account_id: 0, day: d.day, ar_balance: d.ar_balance, total_loan: d.total_loan, credit_limit: d.credit_limit }))), [data]);
  const charts = useMemo(() => (trend ? trendCharts(trend, SCREEN_COLORS, latest?.credit_limit, over ? { label: over.since.slice(5).replace('-', '/'), days: over.days } : null) : []), [trend, latest?.credit_limit, over]);
  const arChart = charts.find((c) => c.title.startsWith('A/R balance, last'));
  const salesChart = charts.find((c) => c.title === 'Sales by month');
  const pattern = useMemo(() => clientPattern(batches, today), [batches, today]);
  const brokers = useMemo(() => {
    const top = data?.latest?.top_debtors;
    if (!top || !data?.latest) return [];
    return concentration([...top].sort((a, b) => b.balance - a.balance).slice(0, 5), data.latest.ar_balance);
  }, [data]);
  /** Every broker this client has open invoices with (or sits in its debtor snapshot), with what it has open with each. */
  const clientBrokers = useMemo(() => {
    const open = new Map<string, number>();
    for (const inv of openInvoices ?? []) open.set(inv.broker, (open.get(inv.broker) ?? 0) + inv.balance);
    const list = [...open].map(([name, balance]) => ({ name, balance }));
    for (const d of data?.latest?.top_debtors ?? []) if (!open.has(d.name)) list.push({ name: d.name, balance: d.balance });
    return list.filter((b) => b.name.trim());
  }, [openInvoices, data]);
  const months = useMemo(() => [...(data?.months ?? [])].sort((a, b) => b.month.localeCompare(a.month)).slice(0, 4), [data]);

  const checkOld = async () => {
    if (accountId == null) return;
    setReviewing(true);
    setReviewError(null);
    try {
      setReview(await reviewOldInvoices(accountId));
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : 'Could not check the old invoices.');
    } finally {
      setReviewing(false);
    }
  };

  const aging = useMemo(() => (openInvoices ? buildAging(openInvoices, today) : null), [openInvoices, today]);

  /** Sales = the dollars in the client's batches; A/R also drops when invoices are paid. */
  const sales = useMemo(() => salesChange(batches, today), [batches, today]);
  const salesSub = sales.percent != null ? `${sales.percent < 0 ? '▼' : '▲'} ${Math.abs(sales.percent).toFixed(0)}% vs usual ${money(sales.usual)}` : undefined;

  const fatal = motus ? fatalClients(motus.data, facts.insurance).map((f) => f.finding) : [];
  const accidentsChecked = (motus?.data.accidents.checked ?? 0) > 0;

  /** Every loan of this client, paid off ones too, newest first. */
  const allLoans = useMemo(() => loans.filter((l) => !l.hidden && nameKey(l.client) === nameKey(name)).sort((a, b) => Number(a.paidCount >= a.totalInstallments) - Number(b.paidCount >= b.totalInstallments) || b.id - a.id), [loans, name]);
  const allDues = useMemo(() => aaaDues.filter((d) => nameKey(d.client) === nameKey(name)).sort((a, b) => Number(a.closedAt != null) - Number(b.closedAt != null) || b.weekStart.localeCompare(a.weekStart)), [aaaDues, name]);
  const change30 = health?.change30 ?? null;
  const creditUsed = latest && latest.credit_limit > 0 ? (latest.ar_balance / latest.credit_limit) * 100 : null;
  const lastBatch = pattern.last;
  const daysSinceBatch = lastBatch ? Math.round((Date.parse(today) - Date.parse(lastBatch)) / 86400000) : null;

  /** Everything worth a warning, in one place. */
  const alerts: string[] = [];
  for (const f of fatal) alerts.push(`Fatal accident: ${f.fatalities} ${f.fatalities === 1 ? 'death' : 'deaths'} in the last 6 months${f.isNew ? ' (new)' : ''}.`);
  for (const c of facts.insurance) {
    if (!isInsuranceCancellationStatus(c.status)) continue;
    const d = getDaysUntilCancellation(c);
    alerts.push(d == null ? 'Insurance cancellation pending.' : d < 0 ? `Insurance cancelled ${Math.abs(d)} days ago.` : `Insurance cancels in ${d} days.`);
  }
  for (const r of health?.review ?? []) alerts.push(r);
  if (aging && aging.over60.count > 0) alerts.push(`${money(aging.over60.amount)} of open A/R is over 60 days old (${aging.over60.count} invoice${aging.over60.count === 1 ? '' : 's'}).`);
  if (facts.loansPastDue > 0) alerts.push(`${facts.loansPastDue} loan payment${facts.loansPastDue === 1 ? ' is' : 's are'} past due.`);
  if (client?.warning_note?.trim()) alerts.push(client.warning_note.trim());
  const brokerRisks = brokers.filter((b) => b.percent > CONCENTRATION_WARNING_PERCENT).map((b) => `${b.name} is ${b.percent.toFixed(0)}% of A/R (limit ${CONCENTRATION_WARNING_PERCENT}%).`);
  const overLine = over ? `${money(over.overBy)} over the credit limit since ${over.since.slice(5).replace('-', '/')} (${over.days} day${over.days === 1 ? '' : 's'}).` : null;
  const risks = [...(overLine ? [overLine] : []), ...alerts.filter((a) => !(overLine && a.startsWith('Over the credit limit'))), ...brokerRisks];

  /** The same figures as the screen, laid out for paper. */
  const print = () => {
    const insuranceLines = facts.insurance.map((c) => {
      const d = isInsuranceCancellationStatus(c.status) ? getDaysUntilCancellation(c) : null;
      return [
        `Status: ${c.status || '—'}${d != null ? (d < 0 ? ` (${Math.abs(d)} days ago)` : ` (in ${d} days)`) : ''}`,
        c.dot ? `DOT ${c.dot}` : 'No DOT',
        c.mc ? `MC ${c.mc}` : '',
        c.expiration_date ? `Date ${fmtDate(c.expiration_date)}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
    });
    if (fatal.length) insuranceLines.push(`Fatal accident: ${fatal.reduce((sum, f) => sum + f.fatalities, 0)} in the last 6 months`);
    else if (accidentsChecked) insuranceLines.push('No fatal accident in the last 6 months.');
    const printCharts = trend ? trendCharts(trend, PRINT_COLORS, latest?.credit_limit, over ? { label: over.since.slice(5).replace('-', '/'), days: over.days } : null) : [];
    printClientProfile({
      name,
      subtitle: [
        client?.email?.trim() ? client.email.trim() : '',
        client?.expenses ? `Pays by ${client.expenses} (${formatExpenseFee(client.expenses === 'ACH' ? client.ach_expense : client.wire_expense)})` : '',
        client?.started_date ? `Client since ${fmtDate(client.started_date)}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      asOf: fmtDate(today),
      alerts,
      kpis: [
        { label: 'A/R now', value: latest ? money(latest.ar_balance) : '—', sub: change30 ? `${change30.amount < 0 ? '▼' : '▲'} ${money(Math.abs(change30.amount))} in 30 days` : undefined },
        { label: 'Sales, last 30 days', value: batches.length > 0 ? money(sales.last30) : '—', sub: salesSub, tone: sales.percent != null && sales.percent < 0 ? 'red' : undefined },
        { label: 'Cash reserve', value: latest ? money(latest.cash_reserves) : '—', sub: latest && latest.escrow_reserves ? `Escrow ${money(latest.escrow_reserves)}` : undefined, tone: latest && latest.cash_reserves < 0 ? 'red' : undefined },
        { label: 'Credit used', value: creditUsed != null ? `${creditUsed.toFixed(0)}%` : '—', sub: latest && latest.credit_limit > 0 ? `A/R ${money(latest.ar_balance)} of ${money(latest.credit_limit)}` : undefined, tone: creditUsed != null && creditUsed >= 95 ? 'red' : undefined },
        { label: 'Loans owed', value: money(facts.loanOwed), sub: `${facts.loans.length} active` },
        { label: 'Fuel / AAA owed', value: money(facts.fuelOwed), sub: `${facts.dues.length} open` },
        { label: 'Last batch', value: daysSinceBatch == null ? '—' : daysSinceBatch <= 0 ? 'Today' : daysSinceBatch === 1 ? 'Yesterday' : `${daysSinceBatch} days ago`, sub: pattern.total ? pattern.daysLabel : undefined, tone: daysSinceBatch != null && daysSinceBatch >= 7 ? 'red' : undefined },
      ],
      charts: printCharts.filter((c) => c.title.startsWith('A/R balance, last') || c.title === 'Sales by month'),
      salesMonths: months.map((m) => ({
        month: new Date(m.month + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
        sales: m.sales != null ? money(m.sales) : '—',
        invoices: m.invoice_count != null ? `${m.invoice_count} invoices` : '',
      })),
      brokers: brokers.map((b) => ({ name: b.name, percent: b.percent, balance: b.balance, over: b.percent > CONCENTRATION_WARNING_PERCENT })),
      insurance: insuranceLines,
      loans: facts.loans.map((l) => {
        const next = getNextDueDate(l);
        return {
          loan: l.ref || `#${l.id}`,
          provider: getLoanProviderDisplay(l),
          left: fmt(getLoanRemaining(l)),
          installment: fmt(l.installment),
          paid: `${l.paidCount}/${l.totalInstallments}`,
          next: next ? `${fmtDate(next)}${isLoanPastDue(l) ? ' (past due)' : ''}` : '—',
        };
      }),
      reserves: facts.reserves.map((r) => {
        const next = getReserveNextDueDate(r);
        return { amount: fmt(r.amount), deducted: `${r.paidCount}/${r.installments}`, left: money(reserveLeft(r)), next: next ? fmtDate(next) : '—' };
      }),
      fuel: facts.dues.map((d) => ({ payee: d.payee, week: `week of ${fmtDate(d.weekStart)}`, left: fmt(aaaDueRemaining(d)) })),
      aging: aging && aging.total.count > 0 ? agingLines(aging, review, openInvoices ?? []) : null,
      batches: batches.length > 0 ? { sentence: pattern.sentence, days: dayDollars(batches, today, 12) } : null,
    });
  };

  const content = (
    <>
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-xl font-bold tracking-tight text-ink">{name}</h2>
              {client?.is_new_client && <span className="rounded bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent">New client</span>}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              {client?.email?.trim() ? (
                <span className="inline-flex items-center gap-1.5" title="Contact email">
                  <Icon.mail className="h-3.5 w-3.5" />
                  {client.email.trim()}
                </span>
              ) : null}
              {client?.expenses ? (
                <span className="inline-flex items-center gap-1.5" title="How the client pays its expenses">
                  <Icon.wallet className="h-3.5 w-3.5" />
                  {client.expenses} · {formatExpenseFee(client.expenses === 'ACH' ? client.ach_expense : client.wire_expense)}
                </span>
              ) : null}
              {client?.started_date ? (
                <span className="inline-flex items-center gap-1.5" title="Client since">
                  <Icon.calendar className="h-3.5 w-3.5" />
                  {fmtDate(client.started_date)}
                </span>
              ) : null}
              {!client ? 'Not in the Clients list' : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {refreshError && <span className="max-w-[16rem] truncate text-xs text-red" title={refreshError}>{refreshError}</span>}
            {extraActions}
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={accountId == null || refreshing}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted2 transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
              title={refreshing ? 'Pulling the latest…' : "Refresh data: reads this client's latest balances, sales and invoices from the portal"}
              aria-label="Refresh data"
            >
              <Icon.refresh className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={print}
              disabled={status === 'loading'}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted2 transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
              title="Print: opens the print window, choose Save as PDF"
              aria-label="Print"
            >
              <Icon.print className="h-4 w-4" />
            </button>
            {client && onDetails && (
              <button type="button" onClick={() => onDetails(client.id)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted2 transition-colors hover:border-accent hover:text-accent" title="Details" aria-label="Details">
                <Icon.list className="h-4 w-4" />
              </button>
            )}
            {client && onEdit && (
              <button type="button" onClick={() => onEdit(client.id)} className="flex h-9 w-9 items-center justify-center rounded-lg border border-border text-muted2 transition-colors hover:border-accent hover:text-accent" title="Edit" aria-label="Edit">
                <Icon.edit className="h-4 w-4" />
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close" title="Close" className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-[var(--color-row-hover)] hover:text-ink">
              <Icon.x className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!windowed && alerts.length > 0 && (
            <div className="flex gap-3 rounded-2xl border border-red/30 bg-red/10 px-4 py-3" role="alert">
              <span className="mt-0.5 shrink-0 text-red" title="Needs attention">
                <Icon.alert className="h-5 w-5" />
              </span>
              <ul className="min-w-0 flex-1 space-y-1 text-sm text-ink">
                {alerts.map((a) => (
                  <li key={a} className="flex items-start gap-2">
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-red" />
                    <span>{a}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Key figures */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi
              icon={<Icon.chart className="h-3.5 w-3.5" />}
              label="A/R now"
              value={latest ? money(latest.ar_balance) : '—'}
              sub={
                <>
                  {change30 ? (
                    <span className={change30.amount < 0 ? 'text-red' : 'text-green'}>
                      {change30.amount < 0 ? '▼' : '▲'} {money(Math.abs(change30.amount))} in 30 days
                    </span>
                  ) : status === 'loading' ? (
                    'Loading…'
                  ) : (
                    'No portal data'
                  )}
                  {asOf && (
                    <span className="mt-0.5 flex items-center gap-1 text-[11px] text-label" title="When this balance was last read from the portal. Refresh data reads it again.">
                      <Icon.clock className="h-3 w-3" />
                      {asOf}
                    </span>
                  )}
                </>
              }
            />
            <Kpi
              icon={<Icon.trend className="h-3.5 w-3.5" />}
              label="Sales, 30 days"
              value={batches.length > 0 ? money(sales.last30) : '—'}
              sub={
                salesSub ? (
                  <span className={sales.percent != null && sales.percent < 0 ? 'text-red' : 'text-green'}>{salesSub}</span>
                ) : status === 'loading' ? (
                  'Loading…'
                ) : (
                  'From batches'
                )
              }
            />
            <Kpi
              icon={<Icon.wallet className="h-3.5 w-3.5" />}
              label="Cash reserve"
              value={latest ? money(latest.cash_reserves) : '—'}
              tone={latest && latest.cash_reserves < 0 ? 'red' : 'ink'}
              sub={latest && latest.escrow_reserves ? `Escrow ${money(latest.escrow_reserves)}` : undefined}
            />
            <Kpi
              icon={<Icon.gauge className="h-3.5 w-3.5" />}
              label="Credit used"
              value={creditUsed != null ? `${creditUsed.toFixed(0)}%` : '—'}
              tone={creditUsed != null && creditUsed >= 95 ? 'red' : 'ink'}
              sub={latest && latest.credit_limit > 0 ? `A/R ${money(latest.ar_balance)} of ${money(latest.credit_limit)}` : undefined}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Kpi icon={<Icon.coins className="h-3.5 w-3.5" />} label="Loans owed" onClick={() => setOwed((o) => (o === 'loans' ? null : 'loans'))} open={owed === 'loans'} value={money(facts.loanOwed)} sub={`${facts.loans.length} active${facts.closedLoans ? ` · ${facts.closedLoans} closed` : ''}`} tone={facts.loansPastDue ? 'red' : 'ink'} />
            <Kpi icon={<Icon.fuel className="h-3.5 w-3.5" />} label="Fuel / AAA owed" onClick={() => setOwed((o) => (o === 'fuel' ? null : 'fuel'))} open={owed === 'fuel'} value={money(facts.fuelOwed)} sub={`${facts.dues.length} open${allDues.length > facts.dues.length ? ` · ${allDues.length - facts.dues.length} closed` : ''}`} />
            <Kpi
              icon={<Icon.box className="h-3.5 w-3.5" />}
              label="Last batch"
              value={daysSinceBatch == null ? '—' : daysSinceBatch <= 0 ? 'Today' : daysSinceBatch === 1 ? 'Yesterday' : `${daysSinceBatch} days ago`}
              tone={daysSinceBatch != null && daysSinceBatch >= 7 ? 'red' : 'ink'}
              sub={pattern.total ? pattern.daysLabel : undefined}
            />
          </div>

          <Modal open={owed === 'loans'} onClose={() => setOwed(null)} title={`Loans · ${name}`} subtitle={`${allLoans.length} in total · ${money(facts.loanOwed)} owed`} panelClassName={POPUP}>
              {allLoans.length === 0 ? (
                <Empty>This client has never had a loan.</Empty>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-sm tabular-nums">
                    <thead>
                      <tr className="text-xs text-muted">
                        <th className="py-1 text-left font-medium">Loan</th>
                        <th className="py-1 text-left font-medium">Provider</th>
                        <th className="py-1 text-right font-medium">Left</th>
                        <th className="py-1 text-right font-medium">Installment</th>
                        <th className="py-1 text-right font-medium">Paid</th>
                        <th className="py-1 pl-4 text-left font-medium">Next due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allLoans.map((l) => {
                        const done = l.paidCount >= l.totalInstallments;
                        const next = done ? null : getNextDueDate(l);
                        const late = !done && isLoanPastDue(l);
                        return (
                          <tr key={l.id} className={`border-t border-border ${done ? 'text-muted' : ''}`}>
                            <td className={`py-1 ${done ? '' : 'text-ink'}`}>{l.ref || `#${l.id}`}</td>
                            <td className="py-1 text-muted">{getLoanProviderDisplay(l)}</td>
                            <td className={`py-1 text-right ${done ? '' : 'font-medium text-ink'}`}>{done ? '—' : fmt(getLoanRemaining(l))}</td>
                            <td className="py-1 text-right">{fmt(l.installment)}</td>
                            <td className="py-1 text-right text-muted">{l.paidCount}/{l.totalInstallments}</td>
                            <td className={`py-1 pl-4 ${late ? 'font-medium text-red' : ''}`}>{done ? 'Paid off' : next ? `${fmtDate(next)}${late ? ' · past due' : ''}` : '—'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
          </Modal>
          <Modal open={owed === 'fuel'} onClose={() => setOwed(null)} title={`Fuel / AAA · ${name}`} subtitle={`${allDues.length} in total · ${money(facts.fuelOwed)} owed`} panelClassName={POPUP}>
              {allDues.length === 0 ? (
                <Empty>No fuel or AAA payments for this client.</Empty>
              ) : (
                <table className="w-full text-sm tabular-nums">
                  <tbody>
                    {allDues.map((d) => (
                      <tr key={d.id} className={`border-t border-border first:border-t-0 ${d.closedAt ? 'text-muted' : ''}`}>
                        <td className={`py-1 ${d.closedAt ? '' : 'text-ink'}`}>{d.payee}</td>
                        <td className="py-1 text-muted">week of {fmtDate(d.weekStart)}</td>
                        <td className={`py-1 text-right ${d.closedAt ? '' : 'font-medium text-ink'}`}>{d.closedAt ? 'Paid' : fmt(aaaDueRemaining(d))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
          </Modal>

          <ClientBrokerLimits open={brokersOpen} onClose={() => setBrokersOpen(false)} clientName={name} accountId={accountId} brokers={clientBrokers} />
          <Modal
            open={insOpen}
            onClose={() => setInsOpen(false)}
            title={`Insurance · ${name}`}
            subtitle={typeof cancellations === 'object' ? `${Object.values(cancellations).reduce((n, rows) => n + rows.length, 0)} cancellation${Object.values(cancellations).reduce((n, rows) => n + rows.length, 0) === 1 ? '' : 's'} on record` : undefined}
            panelClassName={POPUP}
          >
            {facts.insurance.length === 0 ? (
              <Empty>No insurance record for this client.</Empty>
            ) : cancellations === 'loading' ? (
              <Empty>Loading…</Empty>
            ) : cancellations === 'error' ? (
              <p className="text-sm text-red">Could not load the cancellation history.</p>
            ) : (
              <div className="space-y-4">
                {facts.insurance.map((c) => {
                  const rows = [...(cancellations[c.id] ?? [])].sort((a, b) => b.cancellation_date.localeCompare(a.cancellation_date));
                  return (
                    <div key={c.id}>
                      <div className="mb-1 flex flex-wrap items-center gap-2 text-sm">
                        <span className={`rounded px-2 py-0.5 text-xs font-medium ${isInsuranceCancellationStatus(c.status) ? 'bg-red/15 text-red' : 'bg-green/15 text-green'}`}>{c.status || '—'}</span>
                        <span className="text-xs text-muted">{[c.dot ? `DOT ${c.dot}` : null, c.mc ? `MC ${c.mc}` : null].filter(Boolean).join(' · ') || 'No DOT'}</span>
                      </div>
                      {rows.length === 0 ? (
                        <p className="text-sm text-muted">No cancellations on record.</p>
                      ) : (
                        <div className="space-y-3">
                          {[...new Set(rows.map((r) => r.cancellation_date.slice(0, 4)))].map((year) => (
                            <div key={year}>
                              <div className="mb-1 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-label">
                                <span>{year}</span>
                                <span className="h-px flex-1 bg-[rgba(128,128,128,0.16)]" />
                                <span className="font-medium normal-case tracking-normal text-muted">{rows.filter((r) => r.cancellation_date.startsWith(year)).length}</span>
                              </div>
                              <ul className="space-y-1">
                                {rows
                                  .filter((r) => r.cancellation_date.startsWith(year))
                                  .map((r) => (
                                    <li key={r.id} className="flex items-baseline gap-3 rounded-lg bg-surface/50 px-3 py-1.5 text-sm tabular-nums">
                                      <span className="font-medium text-ink">{longDate(r.cancellation_date)}</span>
                                      <span className="text-xs text-muted">{weekdayOf(r.cancellation_date)}</span>
                                      {r.created_at && <span className="ml-auto text-xs text-muted">posted {longDate(r.created_at.slice(0, 10))}</span>}
                                    </li>
                                  ))}
                              </ul>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Modal>

          {windowed && status !== 'none' && (
            <Card title="Risk" icon={<Icon.gauge className="h-3.5 w-3.5" />} right={<span className="text-xs text-muted">{risks.length === 0 ? 'None' : `${risks.length} active`}</span>}>
              {risks.length === 0 ? (
                <p className="text-sm text-muted">{status === 'loading' ? 'Loading…' : 'No active risks.'}</p>
              ) : (
                <ul className="space-y-1.5 text-sm text-ink">
                  {risks.map((r) => (
                    <li key={r} className="flex items-start gap-2">
                      <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-red" />
                      <span>{r}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {status === 'none' && <Empty>This client has no portal login yet, so A/R, reserves and batches are not available. Set one up on the Clients tab.</Empty>}
          {status === 'error' && <p className="text-sm text-red">{error}</p>}

          {status !== 'none' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="A/R, last 90 days" icon={<Icon.chart className="h-3.5 w-3.5" />}>
                {arChart && trend ? <HoverLineChart svg={arChart.svg} points={trend.daily} limit={latest?.credit_limit} /> : <Empty>{status === 'loading' ? 'Loading…' : 'No balances yet.'}</Empty>}
                {trend && arSummary && (
                  <div className="mt-3 space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      {arSummary.changes.map((c) => (
                        <Change key={c.label} {...c} />
                      ))}
                    </div>
                    {arSummary.high && arSummary.low && (
                      <div className="grid grid-cols-2 gap-2">
                        <Extreme label="Highest" value={arSummary.high.value} day={arSummary.high.label} tone="green" />
                        <Extreme label="Lowest" value={arSummary.low.value} day={arSummary.low.label} tone="red" />
                      </div>
                    )}
                  </div>
                )}
              </Card>
              <Card title="Sales by month" icon={<Icon.trend className="h-3.5 w-3.5" />}>
                {salesChart ? <div className="text-ink" dangerouslySetInnerHTML={{ __html: salesChart.svg }} /> : <Empty>{status === 'loading' ? 'Loading…' : 'No sales yet.'}</Empty>}
                {months.length > 0 && (
                  <table className="mt-2 w-full text-sm tabular-nums">
                    <tbody>
                      {months.map((m) => (
                        <tr key={m.month} className="border-t border-border">
                          <td className="py-1 text-muted">
                            {new Date(m.month + 'T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
                            {m.month.slice(0, 7) === today.slice(0, 7) && <span className="ml-1.5 text-[11px] text-label">so far</span>}
                          </td>
                          <td className="py-1 text-right text-ink">{m.sales != null ? money(m.sales) : '—'}</td>
                          <td className="py-1 text-right text-xs text-muted">{m.invoice_count != null ? `${m.invoice_count} invoices` : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
            </div>
          )}

          {status === 'ready' && (
            <Card title="Open A/R by age" icon={<Icon.clock className="h-3.5 w-3.5" />} right={aging ? <span className="text-xs tabular-nums text-muted" title="Read live from this client's portal when the profile opened. Counted from the invoice date.">{money(aging.total.amount)} open · read just now</span> : undefined}>
              {agingError ? (
                <Empty>Could not read the open invoices from the portal.</Empty>
              ) : !aging ? (
                <Empty>Reading open invoices from the portal…</Empty>
              ) : aging.total.count === 0 ? (
                <Empty>No open invoices.</Empty>
              ) : (
                <div className="space-y-3">
                  <div className="flex h-2 overflow-hidden rounded-full bg-border" title="Share of the open amount by age">
                    <div className="bg-accent" style={{ width: `${aging.current.percent}%` }} />
                    <div className="bg-yellow" style={{ width: `${Math.max(0, aging.over45.percent - aging.over60.percent)}%` }} />
                    <div className="bg-red" style={{ width: `${aging.over60.percent}%` }} />
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <AgeBox label="Up to 45 days" part={aging.current} tone="ink" />
                    <AgeBox label="Over 45 days" part={aging.over45} tone={aging.over45.count > 0 ? 'amber' : 'ink'} />
                    <AgeBox label="Over 60 days" part={aging.over60} tone={aging.over60.count > 0 ? 'red' : 'ink'} />
                  </div>
                  {aging.over45.count > 0 && (
                    <div className="overflow-hidden rounded-xl border border-border">
                      <div className="flex flex-wrap items-center justify-between gap-3 bg-surface/50 px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-ink">Invoices over 45 days</p>
                          <p className="text-xs text-muted">
                            {review ? 'The AI read the notes on each one.' : `${aging.over45.count} open · check them for claims, deductions and disputes.`}
                          </p>
                        </div>
                        <button type="button" onClick={checkOld} disabled={reviewing || accountId == null} className="rounded-lg btn-primary px-3 py-1.5 text-xs disabled:opacity-60">
                          {reviewing ? 'Reading notes…' : review ? 'Check again' : '✨ Check with AI'}
                        </button>
                      </div>
                      {reviewError && <p className="border-t border-border px-4 py-2 text-xs text-red">{reviewError}</p>}
                      {review && <ReviewResults review={review} openInvoices={openInvoices ?? []} clientEmail={client?.email} />}
                    </div>
                  )}
                  {aging.oldest.length > 0 && !review && (
                    <table className="w-full text-sm tabular-nums">
                      <thead>
                        <tr className="text-[11px] text-muted">
                          <th className="py-1 text-left font-medium">Oldest open invoices</th>
                          <th className="py-1 text-left font-medium">Broker</th>
                          <th className="py-1 text-right font-medium">Open</th>
                          <th className="py-1 text-right font-medium">Age</th>
                        </tr>
                      </thead>
                      <tbody>
                        {aging.oldest.map((i) => (
                          <tr key={i.invoiceNo + i.date} className="border-t border-border">
                            <td className="py-1 text-ink">{i.invoiceNo}</td>
                            <td className="max-w-[260px] truncate py-1 text-muted">{i.broker}</td>
                            <td className="py-1 text-right text-ink">{money(i.balance)}</td>
                            <td className={`py-1 text-right font-medium ${i.days > 60 ? 'text-red' : 'text-yellow'}`}>{i.days} days</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </Card>
          )}

          {status === 'ready' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div role="button" tabIndex={0} aria-label="Show all brokers and set limits" onClick={() => setBrokersOpen(true)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setBrokersOpen(true))} className="cursor-pointer rounded-2xl transition-colors hover:bg-surface/60">
              <Card title="Biggest brokers" icon={<Icon.users className="h-3.5 w-3.5" />} right={<span className="text-[11px] text-accent">All brokers & limits ›</span>}>
                {brokers.length === 0 ? (
                  <Empty>No broker list yet.</Empty>
                ) : (
                  <ul className="space-y-1.5">
                    {brokers.map((b) => {
                      const over = b.percent > CONCENTRATION_WARNING_PERCENT;
                      return (
                        <li key={b.name} className="text-sm">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-ink">{b.name}</span>
                            <span className={`shrink-0 tabular-nums ${over ? 'font-semibold text-red' : 'text-muted'}`}>
                              {b.percent.toFixed(0)}% · ${compact(b.balance)}
                            </span>
                          </div>
                          <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-border">
                            <div className={`h-full rounded-full ${over ? 'bg-red' : 'bg-accent'}`} style={{ width: `${Math.min(100, b.percent)}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
              </div>
              <div role="button" tabIndex={0} aria-label="Show the insurance cancellation history" onClick={() => setInsOpen(true)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setInsOpen(true))} className="cursor-pointer rounded-2xl transition-colors hover:bg-surface/60">
                <Card title="Insurance & accidents" icon={<Icon.shield className="h-3.5 w-3.5" />} right={<span className="text-[11px] text-accent">History ›</span>}>
                  {facts.insurance.length === 0 ? (
                    <Empty>No insurance record for this client.</Empty>
                  ) : (
                    <div className="space-y-2">
                      {facts.insurance.map((c) => {
                        const d = isInsuranceCancellationStatus(c.status) ? getDaysUntilCancellation(c) : null;
                        return (
                          <div key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
                            <span className={`rounded px-2 py-0.5 text-xs font-medium ${isInsuranceCancellationStatus(c.status) ? 'bg-red/15 text-red' : 'bg-green/15 text-green'}`}>{c.status || '—'}</span>
                            {d != null && <span className="text-xs text-muted">{d < 0 ? `${Math.abs(d)} days ago` : `in ${d} days`}</span>}
                            <span className="text-xs text-muted">{[c.dot ? `DOT ${c.dot}` : null, c.mc ? `MC ${c.mc}` : null].filter(Boolean).join(' · ')}</span>
                          </div>
                        );
                      })}
                      <p className={`text-sm ${fatal.length ? 'font-medium text-red' : 'text-muted'}`}>
                        {fatal.length ? `⚠ ${fatal.reduce((n, f) => n + f.fatalities, 0)} fatal in the last 6 months` : accidentsChecked ? 'No accidents.' : 'Accidents not checked yet.'}
                      </p>
                    </div>
                  )}
                </Card>
              </div>
            </div>
          )}

          {status !== 'none' && (
            <Card title="Batches" icon={<Icon.box className="h-3.5 w-3.5" />} right={pattern.total ? <span className="text-xs text-muted">{pattern.sentence}</span> : undefined}>
              {status === 'loading' ? (
                <Empty>Loading…</Empty>
              ) : batches.length === 0 ? (
                <Empty>No batches saved yet. Press “Read batches from portal” in Client Analysis.</Empty>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted">Sends on</span>
                    {WEEKDAY_COLUMNS.map((w, i) => (
                      <span
                        key={w}
                        className={`inline-flex h-7 w-10 items-center justify-center rounded-lg text-xs font-semibold ${pattern.sendDays.includes(i) ? 'bg-accent/20 text-accent' : 'bg-surface text-muted/50'}`}
                      >
                        {w}
                      </span>
                    ))}
                  </div>
                  <ClientDollars label={name} rows={batches} today={today} />
                </div>
              )}
            </Card>
          )}
        </div>
    </>
  );

  if (windowed) {
    return (
      <div className="popup panel-surface fixed inset-0 z-[100] flex flex-col !rounded-none" role="dialog" aria-modal="true" aria-label={`${name} profile`}>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{content}</div>
      </div>
    );
  }
  return (
    <div className="popup fixed inset-0 z-[100] flex bg-black/60 backdrop-blur-sm" onClick={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={`${name} profile`}>
      <div className="panel-surface ml-auto flex h-full w-full max-w-[1150px] flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        {content}
      </div>
    </div>
  );
}
