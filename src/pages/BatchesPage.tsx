import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { BrokerNote, DomainList } from '@/components/BrokerDomains';
import { AutoLearnPanel } from '@/components/AutoLearnPanel';
import { BatchMonitorPanel } from '@/components/BatchMonitorPanel';
import { BatchReviewPanel } from '@/components/BatchReviewPanel';
import { PoliciesPanel } from '@/components/PoliciesPanel';
import { BrokerLearnPanel } from '@/components/BrokerLearnPanel';
import { BrokerReviewPanel } from '@/components/BrokerReviewPanel';
import { BrokerRecordPanel } from '@/components/BrokerRecordPanel';
import { LoadNumbersPanel } from '@/components/LoadNumbersPanel';
import { IgnoredDomainsPanel } from '@/components/IgnoredDomainsPanel';
import { RateConProfilePanel } from '@/components/RateConProfilePanel';
import { Section } from '@/components/Section';
import { openPopup } from '@/components/PopupWindow';
import { StatCard } from '@/components/StatCard';
import { ExtraDocumentsNote, PageMarks, PaperworkNote, StopList } from '@/components/StopList';
import { checkPaperwork } from '@/lib/paperwork';
import { HistoryPanel } from '@/components/HistoryPanel';
import { TeachModal } from '@/components/TeachModal';
import {
  checkBilling,
  describePages,
  readBatchInvoice,
  withLogos,
  doubtfulStops,
  type BillingCheck,
  type ReadPage,
  type Reading,
  type RuleBook,
} from '@/lib/batchReading';
import { useBrokerKnowledge } from '@/hooks/useBrokerKnowledge';
import { recordExtractions } from '@/lib/extractionDb';
import { extractionOf } from '@/lib/extractionRate';
import { checkBroker, SUSPECT, withBrokerCheck, withoutDomainCheck, type BrokerCheck } from '@/lib/brokerKnowledge';
import { SystemEmailsPanel } from '@/components/SystemEmailsPanel';
import { loadBrokerEmails, loadSystemDomains, portalLookup, pullSystemDomains, saveSystemDomains, type SystemDomains } from '@/lib/systemDomains';
import { brokersFromNames, loadBrokerList, mergeBrokers, recordBrokers, type KnownBroker } from '@/lib/brokerList';
import { loadLogos } from '@/lib/brokerLogosDb';
import { matchLogos, type BrokerLogo } from '@/lib/logoMatch';
import { companyMentioned, isDeliveryPaper, valuePages } from '@/lib/rateCon';
import { askAi, askVerify, checkAnswer, checkVerified, costOf, reviewStops, withStopsReview, type StopsReview, disputedFields, withVerified, type BilledFacts, type Verified, wantedFields, withAi, type AiFound } from '@/lib/rateConAi';
import {
  carrierKey,
  loadInvoiceLengths,
  markInvoicePages,
  MOST_INVOICE_PAGES,
  saveInvoiceLength,
} from '@/lib/invoiceLength';
import { brokerKey } from '@/lib/rateConRules';
import { loadRules } from '@/lib/rateConRulesDb';
import { MERGED_NOTE, MERGED_SHORT } from '@/lib/portalDocuments';
import {
  fetchInvoiceDocuments,
  fetchPortalUploads,
  findPortalBatch,
  type PortalAccount,
  type PortalBatchInvoiceRow,
} from '@/lib/portalUpload';
import { memoFor, type ItemMemo } from '@/lib/perItemMemo';
import { readScansSetting, setReadScansSetting, stopOcr } from '@/lib/ocr';
import type { LabelExample } from '@/lib/pageLabels';
import { loadLabelExamples } from '@/lib/pageLabelsDb';
import { bytesOf, drawLogoPages, readPortalInvoice, type InvoiceRead } from '@/lib/readInvoiceDocs';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const AT_ONCE = 3;
type LogoFound = Awaited<ReturnType<typeof matchLogos>>;

const TABS = [
  ['check', 'Check a batch'],
  ['learn', 'Learn from batches'],
  ['history', 'Historical check'],
  ['auto', 'Auto-learn'],
  ['profile', 'Rate con profile'],
  ['daily', 'Daily check'],
  ['review', 'Review batches'],
  ['policies', 'AI policies'],
  ['brokers', 'Brokers'],
  ['loads', 'Load numbers'],
] as const;
type Tab = (typeof TABS)[number][0];

/** Marks a value that came from a taught rule. */
function Taught() {
  return <span className="ml-1.5 border border-border px-1 text-[9px] normal-case tracking-normal text-accent">taught</span>;
}

/** A value read from the rate confirmation, with how it compares to what the portal says. */
function Field({
  label,
  value,
  ok,
  expected,
  taught,
  note,
  large,
  namedBy = 'Named on the rate con',
  extra,
}: {
  label: string;
  value: string | null;
  /** Null when there is nothing to compare with. */
  ok: boolean | null;
  expected: string;
  taught: boolean;
  /** What else to say about a value that does not match. */
  note?: string;
  large?: boolean;
  /** How a value that no labelled field holds was confirmed. */
  namedBy?: string;
  extra?: string;
}) {
  // A name can be confirmed from the text even when its labelled field was not read.
  const named = ok === true && !value;
  const mark =
    ok == null
      ? null
      : ok
        ? { sign: '✓', tone: 'text-green', says: 'Matches billing' }
        : value
          ? { sign: '✗', tone: 'text-red', says: 'Does not match billing' }
          : { sign: '?', tone: 'text-yellow', says: 'Not confirmed' };
  return (
    <div className="grid grid-cols-[14px_minmax(0,1fr)] gap-x-1">
      <span className={`pt-[13px] text-sm font-semibold ${mark?.tone ?? ''}`} title={mark?.says} aria-label={mark?.says}>
        {mark?.sign}
      </span>
      <div className="min-w-0">
        <div className="text-[9px] uppercase tracking-widest text-label">
          {label}
          {taught && <Taught />}
        </div>
        <div
          className={`break-words tabular-nums ${large ? 'text-base font-semibold' : ''} ${
            ok === false && value ? 'text-red' : value || named ? 'text-ink' : 'text-muted'
          }`}
        >
          {value ?? (named ? expected : 'Not found')}
        </div>
        {named && <div className="text-xs text-muted">{namedBy}</div>}
        {extra && <div className="break-words text-xs text-muted">{extra}</div>}
        {ok === false && (
          <div className="break-words text-xs text-muted">
            Billed {expected}
            {note ? ` · ${note}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}

/** The verdict on one invoice's billing. The figures behind it are shown beside each field. */
function Verdict({ check }: { check: BillingCheck }) {
  if (check.status === 'match') return <Badge variant="ok">✓ Billed correctly</Badge>;
  // Each problem starts with its field's name.
  const differ = [...new Set(check.problems.map((p) => p.slice(0, p.indexOf(':'))))];
  return (
    <div className="space-y-1" title={check.problems.join('\n') || undefined}>
      <Badge variant={check.status === 'mismatch' ? 'overdue' : 'due'}>
        {check.status === 'mismatch' ? "✗ Doesn't match RC" : '? Verify by hand'}
      </Badge>
      {differ.length > 0 && <div className="text-xs text-red">Check: {differ.join(', ')}</div>}
      {check.unverified.length > 0 && <div className="text-xs text-muted">Not read: {check.unverified.join(', ')}</div>}
    </div>
  );
}

/** Which pages are what, on one line: "Invoice 1 · Rate con 2, 3". */
function pageSummary(pages: ReadPage[]): { text: string; full: string } {
  const notes = describePages(pages);
  const names = { invoice: 'Invoice', 'rate con': 'Rate con', picture: 'Picture' } as const;
  const text = (['invoice', 'rate con', 'picture'] as const)
    .map((kind) => {
      const numbers = notes.filter((n) => n.kind === kind).map((n) => n.number);
      return numbers.length ? `${names[kind]} ${numbers.join(', ')}${kind === 'picture' ? ' (not read)' : ''}` : '';
    })
    .filter(Boolean)
    .join(' · ');
  return { text: `Pages: ${text}`, full: notes.map((n) => `Page ${n.number}: ${names[n.kind]} — ${n.file}`).join('\n') };
}

/** The coloured edge that shows a row's verdict while scanning down the list. */
const STRIPE: Record<BillingCheck['status'], string> = {
  match: 'shadow-[inset_3px_0_0_var(--color-green)]',
  mismatch: 'shadow-[inset_3px_0_0_var(--color-red)]',
  unverified: 'shadow-[inset_3px_0_0_var(--color-yellow)]',
};

const check_stripe = (check: BillingCheck | undefined) => (check ? STRIPE[check.status] : '');

/** Test page: read the rate confirmations of a client's batch and compare them with the portal. */
export function BatchesPage() {
  const [accounts, setAccounts] = useState<PortalAccount[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<number | ''>('');
  const [batchNo, setBatchNo] = useState('');
  /** Read scanned pages by text recognition; slower, so it is the user's choice, remembered in this browser. */
  const [ocr, setOcr] = useState(readScansSetting);
  const changeOcr = (on: boolean) => {
    setOcr(on);
    setReadScansSetting(on);
  };
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<PortalBatchInvoiceRow[] | null>(null);
  const [fetched, setResults] = useState<Record<number, InvoiceRead>>({});
  /** Pages in each carrier's own invoice; one unless set. */
  const [invoiceLengths, setInvoiceLengths] = useState<Record<string, number>>({});
  const [lengthError, setLengthError] = useState<string | null>(null);
  /** Each invoice's load number as the portal has it. */
  const [loads, setLoads] = useState<Record<number, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Goes up whenever a run is stopped or replaced, so late answers are dropped. */
  const run = useRef(0);
  const running = finding || progress != null;
  const [batch, setBatch] = useState<{ accountId: number } | null>(null);
  const [rules, setRules] = useState<RuleBook>({});
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [logos, setLogos] = useState<BrokerLogo[]>([]);
  const [logosError, setLogosError] = useState<string | null>(null);
  /** Pages people labelled, so later pages like them get the same label. */
  const [labelExamples, setLabelExamples] = useState<LabelExample[]>([]);
  const [directory, setDirectory] = useState<KnownBroker[]>([]);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  /** The domains the portal's broker search holds for each broker, by broker key. */
  const [systemDomains, setSystemDomains] = useState<Record<string, SystemDomains>>({});
  const [systemError, setSystemError] = useState<string | null>(null);
  /** The invoice open in the teach popup. */
  const [teaching, setTeaching] = useState<PortalBatchInvoiceRow | null>(null);
  /** The separate window it is shown in; null when the browser blocked it. */
  const [teachWindow, setTeachWindow] = useState<Window | null>(null);
  const [tab, setTab] = useState<Tab>('check');
  /** How the invoice list is ordered and narrowed, and which rows are open to show their details. */
  const [sortKey, setSortKey] = useState<'status' | 'invoice' | 'amount' | 'broker'>('status');
  const [sortDesc, setSortDesc] = useState(false);
  const [filter, setFilter] = useState<'all' | 'problems' | 'verify' | 'stops' | 'correct'>('all');
  const [search, setSearch] = useState('');
  /** What the AI filled in per invoice (after checking), and how its run is going. */
  const [aiFound, setAiFound] = useState<Record<number, AiFound>>({});
  const [aiChecked, setAiChecked] = useState<Record<number, Verified>>({});
  const [aiStops, setAiStops] = useState<Record<number, StopsReview>>({});
  /** Where the last invoice's time went, shown while reading. */
  const [readTime, setReadTime] = useState('');
  const [aiBusy,setAiBusy] = useState<{ done: number; total: number } | null>(null);
  /** Invoices the AI has been asked about this visit, and what they cost. */
  const [aiSpend, setAiSpend] = useState({ invoices: 0, dollars: 0, unpriced: 0 });
  const [aiError, setAiError] = useState<string | null>(null);
  const [openRows, setOpenRows] = useState<Set<number>>(new Set());
  /** The learn tab stays in place once opened, so a long run carries on behind the other tabs. */
  const [learnOpened, setLearnOpened] = useState(false);
  const [historyOpened, setHistoryOpened] = useState(false);
  const [autoOpened, setAutoOpened] = useState(false);
  /** The broker the Brokers tab opens on, when reached from an invoice. */
  const [brokerSearch, setBrokerSearch] = useState('');
  const { facts, error: factsError, saving, review, refresh: refreshFacts, ignored, changeIgnored } = useBrokerKnowledge();

  const refreshRules = useCallback(async () => {
    try {
      setRules(await loadRules());
      setRulesError(null);
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : 'Could not load the taught rules');
    }
  }, []);

  useEffect(() => {
    void refreshRules();
  }, [refreshRules]);

  const refreshLogos = useCallback(async () => {
    try {
      setLogos(await loadLogos());
      setLogosError(null);
    } catch (err) {
      setLogosError(err instanceof Error ? err.message : 'Could not load the broker logos');
    }
  }, []);

  useEffect(() => {
    void refreshLogos();
  }, [refreshLogos]);

  const refreshLabels = useCallback(async () => {
    try {
      setLabelExamples(await loadLabelExamples());
    } catch {
      // Without the table, pages are labelled by their wording alone.
    }
  }, []);

  useEffect(() => {
    void refreshLabels();
  }, [refreshLabels]);

  const refreshLengths = useCallback(async () => {
    try {
      setInvoiceLengths(await loadInvoiceLengths());
      setLengthError(null);
    } catch (err) {
      setLengthError(err instanceof Error ? err.message : 'Could not load the invoice lengths');
    }
  }, []);

  useEffect(() => {
    void refreshLengths();
  }, [refreshLengths]);

  const refreshDirectory = useCallback(async () => {
    try {
      setDirectory(await loadBrokerList());
      setDirectoryError(null);
    } catch (err) {
      setDirectoryError(err instanceof Error ? err.message : 'Could not load the broker list');
    }
  }, []);

  useEffect(() => {
    void refreshDirectory();
  }, [refreshDirectory]);

  const refreshSystemDomains = useCallback(async (names: string[]) => {
    try {
      const loaded = await loadBrokerEmails(names);
      setSystemDomains((current) => ({ ...current, ...loaded }));
      setSystemError(null);
      return loaded;
    } catch (err) {
      setSystemError(err instanceof Error ? err.message : 'Could not load the portal’s broker domains');
      return null;
    }
  }, []);

  // The Brokers tab lists every saved domain, so they are all read only when it is opened.
  useEffect(() => {
    if (tab !== 'brokers') return;
    void loadSystemDomains()
      .then((all) => setSystemDomains((current) => ({ ...current, ...all })))
      .catch((err) => setSystemError(err instanceof Error ? err.message : 'Could not load the portal’s broker domains'));
  }, [tab]);

  const load = useCallback(async () => {
    try {
      const overview = await fetchPortalUploads();
      setAccounts(overview.accounts);
      setAccountId((current) => (current === '' ? (overview.accounts[0]?.id ?? '') : current));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load the clients');
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      run.current += 1;
    };
  }, [load]);

  const reset = () => {
    run.current += 1;
    extractionSaved.current.clear();
    setInvoices(null);
    setResults({});
    setLoads({});
    setProgress(null);
    setError(null);
    setBatch(null);
    setTeaching(null);
  };

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    const account = accounts?.find((a) => a.id === accountId);
    if (!account) return;
    reset();
    const mine = run.current;
    setFinding(true);
    try {
      const found = await findPortalBatch({ accountId: account.id, batchNo });
      if (mine !== run.current) return;
      setInvoices(found.invoices);
      // A list that cannot be saved is reported on the Brokers tab; the check carries on.
      // Waited for, since which brokers are two companies (Trinity Logistics and Trinity Logistics INC) decides their keys.
      await recordBrokers(found.invoices.map((i) => i.customer))
        .then(refreshDirectory)
        .catch(() => {});
      if (mine !== run.current) return;
      setBatch({ accountId: account.id });
      setFinding(false);
      // Pick up rules a teammate taught, and brokers they reviewed, since the page was opened.
      void refreshRules();
      void refreshFacts();
      void refreshLogos();
      void refreshLengths();
      // What is already saved about these brokers, so invoices are checked against it as they are read.
      const savedDomains = refreshSystemDomains(found.invoices.map((i) => i.customer));
      let done = 0;
      let cursor = 0;
      setProgress({ done, total: found.invoices.length });
      const worker = async () => {
        while (mine === run.current && cursor < found.invoices.length) {
          const row = found.invoices[cursor++];
          const { result, portalLoad: load, times } = await readPortalInvoice(account.id, row, { keepScans: true, ocr });
          setReadTime(`Last invoice: files ${(times.files / 1000).toFixed(1)}s · text ${(times.text / 1000).toFixed(1)}s${ocr ? ` · scans ${(times.scans / 1000).toFixed(1)}s` : ''}`);
          if (mine !== run.current) return;
          setLoads((current) => ({ ...current, [row.invoice_key]: load }));
          setResults((current) => ({ ...current, [row.invoice_key]: result }));
          setProgress({ done: ++done, total: found.invoices.length });
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (mine === run.current) setProgress(null);
      // Brokers the portal's broker search has not been asked about yet: its domains are pulled once, after the
      // files are read (so the two do not compete for the portal), and the checks pick them up as they arrive.
      if (mine === run.current) void (async () => {
        const known = await savedDomains;
        if (!known) return;
        await pullSystemDomains(found.invoices, known, {
          lookup: portalLookup(account.id),
          save: saveSystemDomains,
          found: (row) => setSystemDomains((current) => ({ ...current, [row.brokerKey]: row })),
          stopped: () => mine !== run.current,
        });
      })();
      if (ocr) void stopOcr();
    } catch (err) {
      if (mine === run.current) setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setFinding(false);
    }
  };

  const carrierName = accounts?.find((a) => a.id === accountId)?.label ?? '';
  const invoicePages = invoiceLengths[carrierKey(carrierName)] ?? 1;

  /** The change applies at once; if it cannot be saved it still holds until the page is reloaded. */
  const setCarrierInvoicePages = async (carrier: string, pages: number) => {
    setInvoiceLengths((current) => ({ ...current, [carrierKey(carrier)]: pages }));
    try {
      await saveInvoiceLength(carrier, pages);
      setLengthError(null);
    } catch (err) {
      setLengthError(err instanceof Error ? err.message : 'Could not save the invoice length');
    }
  };
  const changeInvoicePages = (pages: number) => setCarrierInvoicePages(carrierName, pages);

  /** The documents, with this carrier's further invoice pages flagged; each invoice is flagged once. */
  const flagged = useRef(new WeakMap<InvoiceRead, { invoicePages: number; marked: InvoiceRead }>());
  const results = useMemo(() => {
    if (invoicePages <= 1) return fetched;
    return Object.fromEntries(
      Object.entries(fetched).map(([key, r]) => {
        if (r.kind !== 'doc') return [key, r];
        const known = flagged.current.get(r);
        if (known?.invoicePages === invoicePages) return [key, known.marked];
        const marked = { ...r, pages: markInvoicePages(r.pages, invoicePages) };
        flagged.current.set(r, { invoicePages, marked });
        return [key, marked];
      })
    ) as Record<number, InvoiceRead>;
  }, [fetched, invoicePages]);

  /**
   * Comparing pictures takes a moment, so it runs one invoice at a time outside drawing the page, and each
   * answer is kept until the logos change.
   */
  const logoMemory = useRef(new WeakMap<object, { logos: BrokerLogo[]; invoicePages: number; found: LogoFound }>());
  const logoQueue = useRef(Promise.resolve());
  const [logoRound, setLogoRound] = useState(0);
  const batchAccount = batch?.accountId;
  useEffect(() => {
    const mine = run.current;
    // Drawing waits until every invoice is read, and is skipped when no logo is saved.
    if (running || logos.length === 0 || batchAccount == null) return;
    for (const row of invoices ?? []) {
      const original = fetched[row.invoice_key];
      const result = results[row.invoice_key];
      if (original?.kind !== 'doc' || result?.kind !== 'doc') continue;
      const known = logoMemory.current.get(original);
      if (known?.logos === logos && known.invoicePages === invoicePages) continue;
      const entry = { logos, invoicePages, found: [] as LogoFound };
      logoMemory.current.set(original, entry);
      // A single page leaves nothing after the invoice to look at.
      if (result.pages.length < 2) continue;
      const namedInText = companyMentioned(row.customer, valuePages(result.pages), []);
      logoQueue.current = logoQueue.current
        .then(async () => {
          // Work for a batch that was left, or for logos since changed, is dropped.
          if (mine !== run.current || logoMemory.current.get(original) !== entry) return;
          const drawn = await drawLogoPages(batchAccount, { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no }, result.pages);
          // The carrier's own invoice pages are not searched, as its logo may be on them.
          const searched = drawn
            .filter((l) => !result.pages.some((p) => p.invoice && p.file === l.file && p.page === l.page))
            .slice(0, 4);
          if (searched.length === 0 || mine !== run.current || logoMemory.current.get(original) !== entry) return;
          entry.found = await matchLogos(searched, logos, { key: brokerKey(row.customer), namedInText });
          setLogoRound((round) => round + 1);
        })
        .catch(() => {});
    }
  }, [invoices, fetched, results, logos, invoicePages, running, batchAccount]);
  const logosSeen = useMemo(() => {
    const out: Record<number, LogoFound> = {};
    for (const row of invoices ?? []) {
      const original = fetched[row.invoice_key];
      const known = original && logoMemory.current.get(original);
      if (known && known.logos === logos && known.invoicePages === invoicePages) out[row.invoice_key] = known.found;
    }
    return out;
    // `logoRound` goes up as answers arrive in the memory.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoices, fetched, logos, invoicePages, logoRound]);

  /** Invoices whose extraction was saved for this batch, so a run is counted once. */
  const extractionSaved = useRef(new Set<number>());

  /** What each invoice reads as, with the rules as they stand. */
  // Each invoice is worked out again only when its own inputs change, not every time another one arrives.
  const readingMemo = useRef<ItemMemo<Reading | null>>(new Map());
  const paperworkMemo = useRef<ItemMemo<ReturnType<typeof checkPaperwork>>>(new Map());
  const brokerMemo = useRef<ItemMemo<BrokerCheck>>(new Map());
  const textReadings = useMemo(() => {
    const out: Record<number, Reading> = {};
    for (const row of invoices ?? []) {
      const result = results[row.invoice_key];
      if (result?.kind !== 'doc') continue;
      const load = loads[row.invoice_key];
      const reading = memoFor(readingMemo.current, row.invoice_key, [result, row.customer, carrierName, rules, load], () =>
        readBatchInvoice(result.pages, row.customer, carrierName, rules, load, row.amount)
      );
      if (reading) out[row.invoice_key] = reading;
    }
    return out;
  }, [invoices, results, rules, carrierName, loads]);
  /** The readings with what the logos add, so a logo answer does not read every invoice again. */
  const billedFor = (row: PortalBatchInvoiceRow): BilledFacts => ({ broker: row.customer, carrier: carrierName, load: loads[row.invoice_key] ?? '', amount: row.amount });
  const readings = useMemo(() => {
    const out: Record<number, Reading> = {};
    for (const row of invoices ?? []) {
      const reading = textReadings[row.invoice_key];
      if (reading) out[row.invoice_key] = withStopsReview(withVerified(withAi(withLogos(reading, logosSeen[row.invoice_key] ?? [], row.customer), aiFound[row.invoice_key]), aiChecked[row.invoice_key], billedFor(row)), aiStops[row.invoice_key]);
    }
    return out;
  }, [invoices, textReadings, logosSeen, aiFound, aiChecked, aiStops, loads, carrierName]);
  /** Each read invoice's broker, checked against what has been learned. */
  /** Each read invoice's rate con set against its bill of lading. */
  const paperwork = useMemo(() => {
    const out: Record<number, ReturnType<typeof checkPaperwork>> = {};
    for (const row of invoices ?? []) {
      const result = results[row.invoice_key];
      const reading = textReadings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading) continue;
      const taught = { examples: labelExamples, broker: row.customer };
      out[row.invoice_key] = memoFor(paperworkMemo.current, row.invoice_key, [result, reading, loads[row.invoice_key], labelExamples], () =>
        checkPaperwork(result.pages, reading.rateCon.stops, [reading.rateCon.load, loads[row.invoice_key]], taught)
      );
    }
    return out;
  }, [invoices, results, textReadings, loads, labelExamples]);
  // When a check has finished, how well the reader did on each invoice is saved, for the extraction rate.
  useEffect(() => {
    if (progress != null || finding || !invoices || accountId === '') return;
    const rows = invoices.flatMap((row) => {
      if (extractionSaved.current.has(row.invoice_key)) return [];
      const result = results[row.invoice_key];
      // Documents that could not be downloaded were not read, so they say nothing about the reader.
      if (!result || result.kind === 'failed') return [];
      const who = { accountId, invoiceKey: row.invoice_key, brokerKey: brokerKey(row.customer), brokerName: row.customer, invoiceNo: row.invoice_no, clientName: carrierName };
      return [extractionOf(who, textReadings[row.invoice_key] ?? null)];
    });
    if (rows.length === 0) return;
    for (const row of rows) extractionSaved.current.add(row.invoiceKey);
    void recordExtractions(rows).catch(() => {});
  }, [progress, finding, invoices, results, textReadings, accountId]);

  const brokers = useMemo(() => {
    const out: Record<number, BrokerCheck> = {};
    for (const row of invoices ?? []) {
      const result = results[row.invoice_key];
      const reading = textReadings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading) continue;
      const system = systemDomains[brokerKey(row.customer)]?.domains;
      out[row.invoice_key] = memoFor(brokerMemo.current, row.invoice_key, [result, reading, row.customer, carrierName, loads[row.invoice_key], facts, rules, system], () =>
        checkBroker({
          pages: result.pages,
          brokerName: row.customer,
          carrierName,
          portalLoad: loads[row.invoice_key] ?? '',
          rateConLoad: reading.rateCon.load,
          facts,
          rules,
          system,
        })
      );
    }
    return out;
  }, [invoices, results, textReadings, carrierName, loads, facts, rules, systemDomains]);
  /** Each read invoice's billing against its rate confirmation. */
  const checks: Record<number, BillingCheck> = {};
  for (const row of invoices ?? []) {
    const reading = readings[row.invoice_key];
    const broker = brokers[row.invoice_key];
    if (reading && broker) {
      const billing = checkBilling(withoutDomainCheck(reading), {
        load: loads[row.invoice_key] ?? '',
        amount: row.amount,
        broker: row.customer,
        carrier: carrierName,
      });
      checks[row.invoice_key] = withBrokerCheck(billing, broker);
    }
  }
  const needDocs = (invoices ?? []).filter((row) => readings[row.invoice_key]?.extraDocs.stops.length);
  const suspects = (invoices ?? []).filter((row) => brokers[row.invoice_key]?.status === 'suspect');
  const doubtful = (invoices ?? []).filter((row) => brokers[row.invoice_key]?.status === 'doubtful');
  const checked = (status: BillingCheck['status']) => Object.values(checks).filter((c) => c.status === status).length;
  const all = Object.values(results);
  const readCount = Object.keys(readings).length;
  const failedCount = all.filter((r) => r.kind === 'failed').length;
  const skippedCount = all.length - readCount - failedCount;
  const taughtDoc = teaching ? results[teaching.invoice_key] : null;
  /** One line saying how an invoice stands: what is wrong, what to check, or that it is right. */
  type Standing = { rank: number; tone: string; label: string; why: string };
  const stood = new Map<number, Standing>();
  const standing = (row: PortalBatchInvoiceRow): Standing => {
    let known = stood.get(row.invoice_key);
    if (!known) {
      known = computeStanding(row);
      stood.set(row.invoice_key, known);
    }
    return known;
  };
  const computeStanding = (row: PortalBatchInvoiceRow): Standing => {
    const check = checks[row.invoice_key];
    const result = results[row.invoice_key];
    const read = readings[row.invoice_key];
    if (!check || !read) {
      if (result?.kind === 'failed') return { rank: 2, tone: 'text-red', label: 'Failed', why: result.reason };
      if (result) return { rank: 3, tone: 'text-muted', label: 'Not read', why: 'No text to read after the invoice' };
      return { rank: 5, tone: 'text-muted', label: '…', why: progress ? 'Waiting' : 'Not read yet' };
    }
    const stops = [
      ...(read.rateCon.stops.some((s) => s.type === 'pickup') ? [] : ['pickup']),
      ...(read.rateCon.stops.some((s) => s.type === 'delivery') ? [] : ['delivery']),
    ];
    // Places the AI quoted from the pages have no facility details, which is not a doubt about them.
    const doubt = doubtfulStops(read.rateCon.stops).filter((d) => !(read.ai?.includes('stops corrected') && d.startsWith('no name')));
    if (check.status === 'mismatch') return { rank: 0, tone: 'text-red', label: 'Wrong', why: [...(read.aiChecked?.length ? [`AI confirmed: ${read.aiChecked.join(', ')}`] : []), ...check.problems, ...(doubt.length ? [`Stops look wrong: ${doubt.join(', ')}`] : [])].join(' · ') };
    const missing = [...check.unverified, ...stops];
    if (missing.length) return { rank: 1, tone: 'text-yellow', label: 'Check', why: [`Not found: ${missing.join(', ')}`, ...(doubt.length ? [`Stops look wrong: ${doubt.join(', ')}`] : [])].join(' · ') };
    if (doubt.length) return { rank: 1, tone: 'text-yellow', label: 'Check', why: `Stops look wrong: ${doubt.join(', ')}` };
    return { rank: 4, tone: 'text-green', label: 'Correct', why: [read.ai?.length ? `AI: ${read.ai.join(', ')}` : '', read.aiChecked?.length ? `AI confirmed: ${read.aiChecked.join(', ')}` : ''].filter(Boolean).join(' · ') };
  };
  const shownRows = (invoices ?? [])
    .filter((row) => {
      const rank = standing(row).rank;
      if (filter === 'problems' && rank !== 0 && rank !== 2) return false;
      if (filter === 'verify' && rank !== 1 && rank !== 3) return false;
      if (filter === 'correct' && rank !== 4) return false;
      if (filter === 'stops' && !standing(row).why.includes('Stops look wrong') && !standing(row).why.includes('pickup') && !standing(row).why.includes('delivery')) return false;
      const q = search.trim().toLowerCase();
      return !q || `${row.invoice_no} ${row.customer} ${row.amount}`.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const by =
        sortKey === 'amount'
          ? a.amount - b.amount
          : sortKey === 'broker'
            ? a.customer.localeCompare(b.customer)
            : sortKey === 'invoice'
              ? String(a.invoice_no).localeCompare(String(b.invoice_no), undefined, { numeric: true })
              : standing(a).rank - standing(b).rank;
      return (sortDesc ? -by : by) || String(a.invoice_no).localeCompare(String(b.invoice_no), undefined, { numeric: true });
    });
  /** Invoices the reader left gaps in, which the AI has not been asked about yet. */
  const aiTodo = (invoices ?? []).filter((row) => textReadings[row.invoice_key] && aiFound[row.invoice_key] === undefined && wantedFields(textReadings[row.invoice_key]).length > 0);
  const MOST_AI_PER_RUN = 100;
  const runAi = async () => {
    const todo = aiTodo.slice(0, MOST_AI_PER_RUN);
    setAiError(null);
    setAiBusy({ done: 0, total: todo.length });
    const stamp = run.current;
    for (const [index, row] of todo.entries()) {
      const result = results[row.invoice_key];
      const reading = textReadings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading || stamp !== run.current) continue;
      const want = wantedFields(reading);
      // Only the rate con's own pages: never a bill of lading or receipt.
      const pageText = valuePages(result.pages).filter((p) => !isDeliveryPaper(p.lines)).map((p) => p.lines.join('\n'));
      try {
        const { fields, usage } = await askAi(pageText, want);
        const cost = usage ? costOf(usage) : null;
        setAiSpend((c) => ({ invoices: c.invoices + 1, dollars: c.dollars + (cost ?? 0), unpriced: c.unpriced + (cost == null ? 1 : 0) }));
        const found = checkAnswer(fields, pageText.join('\n'), want);
        setAiFound((current) => ({ ...current, [row.invoice_key]: found }));
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'The AI fill-in failed.');
        break;
      }
      setAiBusy({ done: index + 1, total: todo.length });
    }
    setAiBusy(null);
  };
  /** Invoices called wrong over a field the AI can look at, not yet asked. */
  const verifyTodo = (invoices ?? []).filter(
    (row) => aiChecked[row.invoice_key] === undefined && checks[row.invoice_key]?.status === 'mismatch' && textReadings[row.invoice_key] && disputedFields(textReadings[row.invoice_key], billedFor(row)).length > 0
  );
  const runVerify = async () => {
    const todo = verifyTodo.slice(0, MOST_AI_PER_RUN);
    setAiError(null);
    setAiBusy({ done: 0, total: todo.length });
    const stamp = run.current;
    for (const [index, row] of todo.entries()) {
      const result = results[row.invoice_key];
      const reading = textReadings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading || stamp !== run.current) continue;
      const billed = billedFor(row);
      const want = disputedFields(reading, billed);
      const pageText = valuePages(result.pages).filter((p) => !isDeliveryPaper(p.lines)).map((p) => p.lines.join('\n'));
      try {
        const { fields, usage } = await askVerify(pageText, billed, want);
        const cost = usage ? costOf(usage) : null;
        setAiSpend((c) => ({ invoices: c.invoices + 1, dollars: c.dollars + (cost ?? 0), unpriced: c.unpriced + (cost == null ? 1 : 0) }));
        setAiChecked((current) => ({ ...current, [row.invoice_key]: checkVerified(fields, pageText.join('\n'), billed, want) }));
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'The AI check failed.');
        break;
      }
      setAiBusy({ done: index + 1, total: todo.length });
    }
    setAiBusy(null);
  };
  /** Invoices whose pickups and deliveries look doubtful, not yet checked by the AI. */
  const stopsTodo = (invoices ?? []).filter((row) => {
    const reading = textReadings[row.invoice_key];
    if (!reading || aiStops[row.invoice_key] !== undefined) return false;
    const { stops } = reading.rateCon;
    return doubtfulStops(stops).length > 0 || !stops.some((s) => s.type === 'pickup') || !stops.some((s) => s.type === 'delivery');
  });
  const runStops = async () => {
    const todo = stopsTodo.slice(0, MOST_AI_PER_RUN);
    setAiError(null);
    setAiBusy({ done: 0, total: todo.length });
    const stamp = run.current;
    for (const [index, row] of todo.entries()) {
      const result = results[row.invoice_key];
      const reading = textReadings[row.invoice_key];
      if (result?.kind !== 'doc' || !reading || stamp !== run.current) continue;
      const pageText = valuePages(result.pages).filter((p) => !isDeliveryPaper(p.lines)).map((p) => p.lines.join('\n'));
      try {
        const { fields, usage } = await askAi(pageText, ['pickup', 'delivery']);
        const cost = usage ? costOf(usage) : null;
        setAiSpend((c) => ({ invoices: c.invoices + 1, dollars: c.dollars + (cost ?? 0), unpriced: c.unpriced + (cost == null ? 1 : 0) }));
        const found = checkAnswer(fields, pageText.join('\n'), ['pickup', 'delivery']);
        setAiStops((current) => ({ ...current, [row.invoice_key]: reviewStops(reading.rateCon.stops, found) }));
      } catch (err) {
        setAiError(err instanceof Error ? err.message : 'The AI check failed.');
        break;
      }
      setAiBusy({ done: index + 1, total: todo.length });
    }
    setAiBusy(null);
  };
  const sortBy = (key: typeof sortKey) => {
    if (key === sortKey) setSortDesc(!sortDesc);
    else {
      setSortKey(key);
      setSortDesc(false);
    }
  };
  const toggleRow = (key: number) =>
    setOpenRows((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const th = 'px-4 py-2 text-left text-[10px] font-medium uppercase tracking-widest text-label';
  const td = 'px-4 py-3';

  return (
    <div className="space-y-4">
      <div>
        <h1 className="page-title">Batches</h1>
        <p className="mt-1 text-sm text-muted">
          Checks each invoice&rsquo;s rate con against what was billed. Nothing in the portal is changed or sent.
        </p>
      </div>
      <div className="flex border-b border-border" role="tablist">
        {TABS.map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => {
              setTab(id);
              if (id === 'learn') setLearnOpened(true);
              if (id === 'history') setHistoryOpened(true);
              if (id === 'auto') setAutoOpened(true);
              setBrokerSearch('');
              if (id === 'brokers') void refreshDirectory();
            }}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${
              tab === id ? 'border-accent font-semibold text-ink' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {name}
          </button>
        ))}
      </div>
      {loadError && <p className="bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{loadError}</p>}
      {rulesError && <p className="border border-border px-3 py-2 text-sm text-yellow">{rulesError}</p>}
      {factsError && <p className="border border-border px-3 py-2 text-sm text-yellow">{factsError}</p>}
      {logosError && <p className="border border-border px-3 py-2 text-sm text-yellow">{logosError}</p>}
      {lengthError && <p className="border border-border px-3 py-2 text-sm text-yellow">{lengthError}</p>}

      {learnOpened && (
        <div hidden={tab !== 'learn'}>
          {accounts?.length ? (
            <BrokerLearnPanel accounts={accounts} rules={rules} invoiceLengths={invoiceLengths} onLearned={refreshFacts} onRulesTaught={refreshRules} />
          ) : (
            <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
              {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
            </p>
          )}
        </div>
      )}
      {/* Kept once opened, so a run carries on while another tab is looked at. */}
      {historyOpened && (
        <div hidden={tab !== 'history'}>
          {accounts?.length ? (
            <HistoryPanel
              accounts={accounts}
              rules={rules}
              facts={facts}
              logos={logos}
              invoiceLengths={invoiceLengths}
              onFound={async () => {
                await Promise.all([refreshFacts(), refreshDirectory()]);
              }}
              onManage={(name) => {
                setBrokerSearch(name);
                setTab('brokers');
              }}
              onRulesChanged={refreshRules}
              onLogosChanged={refreshLogos}
              labelExamples={labelExamples}
              onLabelsChanged={refreshLabels}
              onInvoicePages={setCarrierInvoicePages}
            />
          ) : (
            <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
              {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
            </p>
          )}
        </div>
      )}
      {/* Kept once opened, so a long run carries on while another tab is looked at. */}
      {autoOpened && (
        <div hidden={tab !== 'auto'}>
          {accounts?.length ? (
            <AutoLearnPanel accounts={accounts} rules={rules} invoiceLengths={invoiceLengths} onLearned={refreshFacts} onRulesTaught={refreshRules} />
          ) : (
            <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
              {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
            </p>
          )}
        </div>
      )}
      {/* Always mounted, so the automatic check runs whenever this page is open, whichever tab is showing. */}
      <div hidden={tab !== 'daily'}>
        {accounts?.length ? (
          <BatchMonitorPanel accounts={accounts} rules={rules} facts={facts} invoiceLengths={invoiceLengths} logos={logos} visible={tab === 'daily'} onFactsChanged={() => void refreshFacts()} />
        ) : tab === 'daily' ? (
          <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
            {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
          </p>
        ) : null}
      </div>
      {tab === 'policies' && <PoliciesPanel />}
      {tab === 'review' &&
        (accounts?.length ? (
          <BatchReviewPanel accounts={accounts} rules={rules} facts={facts} invoiceLengths={invoiceLengths} />
        ) : (
          <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
            {accounts ? 'No client has a portal login yet. Set one up on the Clients tab.' : 'Loading the clients…'}
          </p>
        ))}
      {tab === 'profile' && (
        <RateConProfilePanel
          facts={facts}
          rules={rules}
          accounts={accounts ?? []}
          invoiceLengths={invoiceLengths}
          review={review}
          busy={saving}
          onIgnoreEverywhere={(domain) => changeIgnored(domain, true)}
        />
      )}
      {systemError && <p className="border border-border px-3 py-2 text-sm text-yellow">{systemError}</p>}
      {tab === 'brokers' && directoryError && (
        <p className="border border-border px-3 py-2 text-sm text-yellow">{directoryError}</p>
      )}
      {tab === 'loads' && <LoadNumbersPanel accounts={accounts ?? []} facts={facts} onLearned={refreshFacts} />}
      {tab === 'brokers' && <BrokerRecordPanel facts={facts} />}
      {tab === 'brokers' && <SystemEmailsPanel rows={systemDomains} />}
      {tab === 'brokers' && <IgnoredDomainsPanel ignored={ignored} busy={saving} onChange={changeIgnored} />}
      {tab === 'brokers' && (
        <BrokerReviewPanel
          facts={facts}
          // Saved brokers, those with logos, and those on the batch open now.
          known={mergeBrokers(
            directory,
            logos.map((l) => ({ key: l.brokerKey, name: l.brokerName })),
            brokersFromNames((invoices ?? []).map((i) => i.customer))
          )}
          logos={logos}
          rules={rules}
          review={review}
          busy={saving}
          initialSearch={brokerSearch}
          onIgnoreEverywhere={(domain) => changeIgnored(domain, true)}
        />
      )}

      <div hidden={tab !== 'check'} className="space-y-4">

      <div className="panel-surface">
        <div className="px-4 py-3">
          {accounts && accounts.length === 0 ? (
            <p className="text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</p>
          ) : (
            <form onSubmit={(e) => void start(e)} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1 sm:max-w-[360px]">
                <label className={labelClass} htmlFor="batch-client">Client</label>
                <select
                  id="batch-client"
                  value={accountId}
                  disabled={running}
                  onChange={(e) => {
                    setAccountId(Number(e.target.value));
                    reset();
                  }}
                  className={inputClass}
                >
                  {(accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-[160px]">
                <label className={labelClass} htmlFor="batch-number">Batch #</label>
                <input
                  id="batch-number"
                  value={batchNo}
                  onChange={(e) => setBatchNo(e.target.value)}
                  disabled={running}
                  placeholder="123456"
                  className={inputClass}
                />
              </div>
              <div className="w-[150px]">
                <label className={labelClass} htmlFor="invoice-pages" title="How many pages this client's own invoice is">
                  Invoice pages
                </label>
                <select
                  id="invoice-pages"
                  value={invoicePages}
                  disabled={accountId === ''}
                  onChange={(e) => void changeInvoicePages(Number(e.target.value))}
                  className={inputClass}
                >
                  {Array.from({ length: MOST_INVOICE_PAGES }, (_, i) => i + 1).map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? 'page' : 'pages'}
                    </option>
                  ))}
                </select>
              </div>
              <label
                className="flex items-center gap-1.5 pb-2 text-xs text-muted"
                title="Reads scanned pages by text recognition, but only on invoices whose rate con could not be read from the PDF text. Slower: a few seconds per scanned page, up to 4 per invoice."
              >
                <input type="checkbox" checked={ocr} disabled={running} onChange={(e) => changeOcr(e.target.checked)} />
                Read scans
              </label>
              <button type="submit" disabled={running || accountId === '' || !batchNo.trim()} className="btn-primary px-5 py-2 text-sm">
                {finding ? 'Searching…' : 'Read rate cons'}
              </button>
            </form>
          )}
          {error && <p className="mt-2 text-sm text-red">{error}</p>}
        </div>
        {progress && (
          <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-xs text-muted">
            <span className="tabular-nums">
              Reading {progress.done} of {progress.total}…
            </span>
            {readTime && <span className="text-xs text-muted">{readTime}</span>}
            <div
              className="progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              aria-label="Invoices read"
            >
              <div
                className="progress-fill progress-fill--default"
                style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                run.current += 1;
                setProgress(null);
              }}
              className="border border-border px-3 py-1 text-xs text-muted2 hover:border-red hover:text-red"
            >
              Stop
            </button>
          </div>
        )}
      </div>

      {invoices && (
        <>
          {suspects.length > 0 && (
            <div role="alert" className="bg-tag-overdue px-4 py-3 text-sm text-tag-overdue-fg">
              <div className="font-semibold">
                ⚠ Wrong broker or suspect domain on {suspects.length} invoice{suspects.length === 1 ? '' : 's'}
              </div>
              {suspects.map((row) => (
                <div key={row.invoice_key} className="break-words">
                  #{row.invoice_no} · {row.customer}:{' '}
                  {[
                    ...brokers[row.invoice_key].domains
                      .filter((d) => SUSPECT.includes(d.status))
                      .map((d) => `${d.domain} (${d.detail})`),
                    ...brokers[row.invoice_key].wrongBroker,
                  ].join('; ')}
                </div>
              ))}
            </div>
          )}
          {doubtful.length > 0 && (
            <div className="border border-border px-4 py-3 text-sm text-yellow">
              <div className="font-semibold">
                ! Possible misspelled domain on {doubtful.length} invoice{doubtful.length === 1 ? '' : 's'}
              </div>
              {doubtful.map((row) => (
                <div key={row.invoice_key} className="break-words">
                  #{row.invoice_no} · {row.customer}:{' '}
                  {brokers[row.invoice_key].domains
                    .filter((d) => d.status === 'doubtful')
                    .map((d) => `${d.domain} (${d.detail})`)
                    .join('; ')}
                </div>
              ))}
            </div>
          )}
          {needDocs.length > 0 && (
            <div role="alert" className="border border-[var(--color-yellow)] px-4 py-3 text-sm text-yellow">
              <div className="font-semibold">
                ⚠ Additional documents required on {needDocs.length} invoice{needDocs.length === 1 ? '' : 's'}
              </div>
              {needDocs.map((row) => (
                <div key={row.invoice_key} className="break-words">
                  #{row.invoice_no} · {row.customer}:{' '}
                  {[...new Set(readings[row.invoice_key].extraDocs.stops.map((s) => `${s.retailer} ${s.type}`))].join(', ')}
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <StatCard label="Invoices" value={invoices.length} sub={`${readCount} read`} />
            <StatCard label="Correct" value={checked('match')} sub="billed as on the RC" valueClassName="text-green" />
            <StatCard label="Don't match" value={checked('mismatch')} sub="check the billing" valueClassName="text-red" />
            <StatCard label="To verify" value={checked('unverified')} sub="check by hand" valueClassName="text-yellow" />
            <StatCard
              label="Not read"
              value={skippedCount + failedCount}
              sub={`${skippedCount} skipped · ${failedCount} failed`}
              valueClassName="text-muted"
            />
          </div>

          <Section title="Invoices" count={shownRows.length === invoices.length ? invoices.length : `${shownRows.length} of ${invoices.length}`} noPadding>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
              {(
                [
                  ['all', 'All'],
                  ['problems', 'Wrong'],
                  ['verify', 'Check'],
                  ['stops', 'Stops?'],
                  ['correct', 'Correct'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`border px-2.5 py-1 ${filter === key ? 'border-accent text-accent' : 'border-border text-muted hover:text-ink'}`}
                >
                  {label}
                </button>
              ))}
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search invoice, broker, amount"
                aria-label="Search invoices"
                className="ml-auto w-[220px] rounded-lg border border-border bg-surface px-3 py-1 text-xs text-ink outline-none focus:border-accent"
              />
              {(aiTodo.length > 0 || aiBusy) && (
                <button
                  type="button"
                  disabled={aiBusy != null}
                  onClick={() => void runAi()}
                  title="Sends the rate con text of invoices with gaps to the AI. Only answers that are quoted from the pages are kept."
                  className="border border-accent px-2.5 py-1 text-accent disabled:opacity-60"
                >
                  {aiBusy ? `AI ${aiBusy.done} of ${aiBusy.total}…` : `Fill ${Math.min(aiTodo.length, MOST_AI_PER_RUN)} gaps with AI`}
                </button>
              )}
              {(verifyTodo.length > 0 && !aiBusy) && (
                <button
                  type="button"
                  onClick={() => void runVerify()}
                  title="Asks the AI whether the billed broker, carrier, load # and amount are on the rate con for invoices marked Wrong. Only confirmations quoted from the pages are kept."
                  className="border border-accent px-2.5 py-1 text-accent"
                >
                  {`Check ${Math.min(verifyTodo.length, MOST_AI_PER_RUN)} Wrong with AI`}
                </button>
              )}
              {stopsTodo.length > 0 && !aiBusy && (
                <button
                  type="button"
                  onClick={() => void runStops()}
                  title="Asks the AI to read the pickups and deliveries on invoices whose stops look doubtful, and compares them with what the system read. Only places quoted from the pages are kept."
                  className="border border-accent px-2.5 py-1 text-accent"
                >
                  {`Check ${Math.min(stopsTodo.length, MOST_AI_PER_RUN)} stops with AI`}
                </button>
              )}
              {aiSpend.invoices > 0 && (
                <span className="text-muted" title="Estimated from token counts and list prices">
                  AI: {aiSpend.invoices} invoice{aiSpend.invoices === 1 ? '' : 's'} · ${aiSpend.dollars.toFixed(4)} total · ${(aiSpend.dollars / aiSpend.invoices).toFixed(4)} avg
                  {aiSpend.unpriced > 0 ? ` (${aiSpend.unpriced} unpriced)` : ''}
                </span>
              )}
              {aiError && <span className="text-red">{aiError}</span>}
              <button
                type="button"
                onClick={() => setOpenRows(openRows.size ? new Set() : new Set(shownRows.map((r) => r.invoice_key)))}
                className="border border-border px-2.5 py-1 text-muted hover:text-ink"
              >
                {openRows.size ? 'Hide all details' : 'Show all details'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] table-fixed text-sm" data-no-sort>
                <colgroup>
                  <col className="w-[16%]" />
                  <col className="w-[24%]" />
                  <col className="w-[14%]" />
                  <col />
                  <col className="w-[84px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-border bg-surface">
                    {(
                      [
                        ['invoice', 'Invoice #'],
                        ['broker', 'Broker'],
                        ['amount', 'Amount'],
                        ['status', 'Status'],
                      ] as const
                    ).map(([key, h]) => (
                      <th key={key} className={th} aria-sort={sortKey === key ? (sortDesc ? 'descending' : 'ascending') : 'none'}>
                        <button type="button" onClick={() => sortBy(key)} className="uppercase tracking-widest hover:text-ink">
                          {h}
                          {sortKey === key ? (sortDesc ? ' ↓' : ' ↑') : ''}
                        </button>
                      </th>
                    ))}
                    <th className={th} />
                  </tr>
                </thead>
                <tbody>
                  {shownRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-xs text-muted">
                        No invoice matches.
                      </td>
                    </tr>
                  )}
                  {shownRows.map((row) => {
                    const stand = standing(row);
                    const opened = openRows.has(row.invoice_key);
                    return (
                      <Fragment key={row.invoice_key}>
                        <tr
                          className={`row-hover cursor-pointer border-b border-border align-top ${check_stripe(checks[row.invoice_key])}`}
                          onClick={() => toggleRow(row.invoice_key)}
                        >
                          <td className="px-4 py-2 text-base font-semibold tabular-nums text-ink">#{row.invoice_no}</td>
                          <td className="break-words px-4 py-2 text-xs text-ink">{row.customer}</td>
                          <td className="px-4 py-2 text-xs tabular-nums text-ink">{money(row.amount)}</td>
                          <td className="px-4 py-2 text-xs">
                            <span className={`font-semibold ${stand.tone}`}>{stand.label}</span>
                            {stand.why && <span className="ml-2 break-words text-muted">{stand.why}</span>}
                          </td>
                          <td className="px-4 py-2 text-right text-xs text-accent">{opened ? 'Hide' : 'Details'}</td>
                        </tr>
                        {opened && (
                          <tr className="border-b border-border">
                            <td colSpan={5} className="p-0">
                              <table className="w-full min-w-[760px] table-fixed text-sm">
                                <tbody>
                  {[row].map((row) => {
                    const result = results[row.invoice_key];
                    const doc = result?.kind === 'doc' ? result : null;
                    const read = readings[row.invoice_key];
                    const check = checks[row.invoice_key];
                    const broker = brokers[row.invoice_key];
                    const pages = doc ? pageSummary(doc.pages) : null;
                    const amountOff = read?.rateCon.amount == null ? 0 : Math.round(row.amount * 100) - Math.round(read.rateCon.amount * 100);
                    return (
                      <tr key={row.invoice_key} className="row-hover border-b border-border align-top last:border-b-0">
                        <td className={`${td} ${check ? STRIPE[check.status] : ''}`}>
                          <div className="flex items-baseline gap-2">
                            <span className="text-base font-semibold text-ink">#{row.invoice_no}</span>
                            {doc && doc.pages.length > 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  // Opened in the click itself, or the browser may block it.
                                  setTeachWindow(openPopup());
                                  setTeaching(row);
                                }}
                                className="ml-auto border border-border px-2 py-0.5 text-xs text-accent hover:border-accent"
                              >
                                Teach
                              </button>
                            )}
                          </div>
                          <div className="break-words text-xs text-muted">{row.customer}</div>
                          {check && (
                            <div className="mt-2">
                              <Verdict check={check} />
                              {broker && <BrokerNote check={broker} />}
                            </div>
                          )}
                          {read && (read.extraDocs.stops.length > 0 || read.extraDocs.mentioned.length > 0) && (
                            <div className="mt-2">
                              <ExtraDocumentsNote docs={read.extraDocs} />
                            </div>
                          )}
                          {result?.kind === 'doc' && (
                            <div className="mt-2">
                              <PageMarks pages={result.pages} taught={{ examples: labelExamples, broker: row.customer }} />
                            </div>
                          )}
                          {paperwork[row.invoice_key] && (
                            <div className="mt-2">
                              <PaperworkNote work={paperwork[row.invoice_key]} />
                            </div>
                          )}
                          {pages && (
                            <div className="mt-2 text-xs text-muted" title={pages.full}>
                              {pages.text}
                            </div>
                          )}
                          {result?.portalMerged && (
                            <div className="mt-1 text-xs text-yellow" title={MERGED_NOTE}>
                              ! {MERGED_SHORT}
                            </div>
                          )}
                          {doc?.left.map((name) => (
                            <div key={name} className="truncate text-xs text-yellow" title={name}>
                              Left out: {name}
                            </div>
                          ))}
                        </td>
                        {!read ? (
                          <td colSpan={4} className={td}>
                            {!result ? (
                              <span className="text-muted">{progress ? 'Waiting…' : 'Not read'}</span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant={result.kind === 'failed' ? 'overdue' : 'closed'}>
                                  {result.kind === 'failed' ? 'Failed' : 'Skipped'}
                                </Badge>
                                <span className={result.kind === 'failed' ? 'text-red' : 'text-muted'}>
                                  {result.kind === 'doc' ? `No page after the invoice (${invoicePages === 1 ? 'page 1' : `${invoicePages} pages`}) has text to read.` : result.reason}
                                </span>
                                {logosSeen[row.invoice_key]?.[0] && (
                                  <span className="text-ink">Logo found: {logosSeen[row.invoice_key][0].brokerName}</span>
                                )}
                              </div>
                            )}
                          </td>
                        ) : (
                          <>
                            <td className={`${td} space-y-2`} title={read.rateCon.amountLine ?? undefined}>
                              <Field
                                large
                                label="Amount"
                                value={read.rateCon.amount == null ? (read.amountOk ? money(row.amount) : null) : money(read.rateCon.amount)}
                                ok={read.rateCon.amount == null ? read.amountOk === true : amountOff === 0}
                                expected={money(row.amount)}
                                note={
                                  read.rateCon.amount == null && read.amountOk
                                    ? 'Billed amount is written on the rate con'
                                    : amountOff
                                      ? `${money(Math.abs(amountOff) / 100)} ${amountOff > 0 ? 'more' : 'less'}`
                                      : undefined
                                }
                                taught={read.taught.includes('amount')}
                              />
                              <Field
                                label="Load #"
                                value={read.rateCon.load}
                                // Without the portal's number there is nothing to compare with.
                                ok={read.loadOk}
                                expected={loads[row.invoice_key]}
                                taught={read.taught.includes('load')}
                              />
                            </td>
                            <td className={`${td} space-y-2`}>
                              <Field
                                label="Broker"
                                value={read.rateCon.broker}
                                ok={read.brokerOk}
                                expected={row.customer}
                                namedBy={read.logo?.billed ? 'Logo on the rate con' : undefined}
                                extra={
                                  !read.logo
                                    ? undefined
                                    : !read.logo.billed
                                      ? `Logo on the rate con: ${read.logo.broker}`
                                      : read.rateCon.broker
                                        ? 'Logo matches'
                                        : undefined
                                }
                                taught={read.taught.includes('broker')}
                              />
                              <Field
                                label="Carrier"
                                value={read.rateCon.carrier}
                                ok={read.carrierOk}
                                expected={carrierName}
                                taught={read.taught.includes('carrier')}
                              />
                            </td>
                            <td className={`${td} text-xs`}>
                              {read.rateCon.stops.length === 0 && <span className="text-muted">Not found</span>}
                              <StopList stops={read.rateCon.stops} taught={read.taught} />
                            </td>
                            <td className={`${td} space-y-1 text-xs`}>
                              {broker && (
                                <DomainList
                                  check={broker}
                                  onManage={() => {
                                    setBrokerSearch(row.customer);
                                    void refreshDirectory();
                                    setTab('brokers');
                                  }}
                                />
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}
      </div>

      {teaching && taughtDoc?.kind === 'doc' && batch && (
        <TeachModal
          key={teaching.invoice_key}
          broker={teaching.customer}
          carrier={carrierName}
          invoicePages={invoicePages}
          onInvoicePages={changeInvoicePages}
          portalLoad={loads[teaching.invoice_key] ?? ''}
          billedAmount={teaching.amount}
          logos={logos.filter((l) => l.brokerKey === brokerKey(teaching.customer))}
          onLogosChanged={refreshLogos}
          labelExamples={labelExamples}
          onLabelsChanged={refreshLabels}
          invoiceNo={teaching.invoice_no}
          pages={taughtDoc.pages}
          reading={readings[teaching.invoice_key]}
          rules={rules}
          loadFile={async (name) => {
            const files = await fetchInvoiceDocuments({
              accountId: batch.accountId,
              invoice: { invoiceKey: teaching.invoice_key, invoiceNo: teaching.invoice_no },
              want: (f) => f.file_name === name,
              reuse: true,
            });
            const blob = files.find((f) => f.file_name === name)?.blob;
            if (!blob) throw new Error('That file is no longer on the invoice.');
            return bytesOf(blob);
          }}
          onChanged={refreshRules}
          popup={teachWindow}
          onClose={() => setTeaching(null)}
        />
      )}
    </div>
  );
}
