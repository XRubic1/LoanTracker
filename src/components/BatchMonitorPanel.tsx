/**
 * Daily check: every carrier's PROCESSED batches of the day, their rate confirmations' email domains compared
 * with the broker domains in the system (the same check as "Check a batch"), and an error for a batch that does
 * not match. It runs by itself every 30 minutes inside a window in Macedonia time while this page is open, and
 * can be run by hand for any past date to test it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hasBody } from '@/lib/pdfText';
import { Badge } from '@/components/Badge';
import { Section } from '@/components/Section';
import type { ReadPage, RuleBook } from '@/lib/batchReading';
import {
  businessDay,
  DEFAULT_WINDOW,
  inWindow,
  judgeBatch,
  judgeInvoice,
  MONITOR_ZONE,
  nextRun,
  runDay,
  shuffled,
  slotStart,
  type BatchResult,
  type CheckWindow,
  type DayBatch,
  type InvoiceOutcome,
  type MonitorAccount,
  withReread,
} from '@/lib/batchMonitor';
import { loadPairRows, loadVerdicts, proposeSample, saveVerdict } from '@/lib/batchMonitorDb';
import { fetchClients } from '@/lib/supabase-db';
import { domainsOfEmails } from '@/lib/ownDomains';
import { applyPair, buildPairs, pairSignature, type Pairs } from '@/lib/pairs';
import { takeSample, verdictStats, type Verdict, type VerdictRow } from '@/lib/verdicts';
import { BATCH_MONITOR_CLEAR_SQL_FILE, BATCH_MONITOR_SQL_FILE, claimSlot, clearResults, loadResults, saveResult } from '@/lib/batchMonitorDb';
import { checkBroker, sightingsFrom, type BrokerFact, type Sighting } from '@/lib/brokerKnowledge';
import { searchPortalInvoices } from '@/lib/portalUpload';
import { candidateLoads, findLoadOnPages, judgeLoad, loadApprovals, loadShapes } from '@/lib/loadNumbers';
import { deepCheck, newHistoryCache, setupLook, sharedDomainLook } from '@/lib/deepCheckRun';
import { bolCheck } from '@/lib/bolRun';
import { withBol } from '@/lib/bolCheck';
import { basicAudit } from '@/lib/deepCheck';
import type { BrokerLogo } from '@/lib/logoMatch';
import { applyIdentity, askIdentify, askIdentifyImages, checkIdentity, identityFromImage } from '@/lib/brokerAi';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { fetchDayBatches, type PortalAccount } from '@/lib/portalUpload';
import { rateConFirst, rateConPages, type RateCon } from '@/lib/rateCon';
import { InvoiceChecks } from '@/components/InvoiceChecks';
import type { InvoiceFacts } from '@/lib/invoiceChecklist';
import { brokerKey } from '@/lib/rateConRules';
import { readBatchInvoice, type Reading } from '@/lib/batchReading';
import { autoConfirmLoadFormats, loadFacts, recordSightings, reviewFact } from '@/lib/brokerKnowledgeDb';
import { recordBrokers } from '@/lib/brokerList';
import { recordExtractions } from '@/lib/extractionDb';
import { extractionOf, type ExtractionRow } from '@/lib/extractionRate';
import { readScansSetting, setReadScansSetting, stopOcr } from '@/lib/ocr';
import { recordSamples, samplesFrom } from '@/lib/rateConProfile';
import { readInvoiceFiles } from '@/lib/readInvoiceDocs';
import { loadBrokerEmails, portalLookup, pullSystemDomains, saveSystemDomains, type SystemDomains } from '@/lib/systemDomains';

const inputClass = 'border border-border bg-surface px-2 py-1.5 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const WINDOW_KEY = 'batchMonitorWindow';
/** Invoices of one batch read at once: each costs a portal login. */
const AT_ONCE = 2;
/** How often the page looks at the clock. */
const TICK_MS = 15_000;
/** How often results other computers saved are looked up. */
const REFRESH_MS = 120_000;

const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const clock = (at: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: MONITOR_ZONE, hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }).format(at);

/** Adds what is saved about this batch’s brokers: each batch asks for its own, never the whole tables. */
async function addKnown(known: Record<string, SystemDomains>, invoices: { customer: string }[]): Promise<void> {
  try {
    Object.assign(known, await loadBrokerEmails(invoices.map((i) => i.customer)));
  } catch {
    // Without the saved portal domains only the confirmed ones are used.
  }
}

function savedWindow(): CheckWindow {
  try {
    const raw = JSON.parse(localStorage.getItem(WINDOW_KEY) ?? 'null') as Partial<CheckWindow> | null;
    if (raw && /^\d\d:\d\d$/.test(raw.start ?? '') && /^\d\d:\d\d$/.test(raw.end ?? '')) return raw as CheckWindow;
  } catch {
    // An unreadable setting is replaced by the default.
  }
  return DEFAULT_WINDOW;
}

interface Waiting {
  accountLabel: string;
  batchNo: number;
  status: string;
  amount: number;
}

interface Failure {
  carrier: string;
  batchNo?: number;
  message: string;
}

const tone = (level: BatchResult['status']) => (level === 'error' ? 'text-red' : level === 'warning' ? 'text-yellow' : 'text-green');

/** A load number's format and the number itself, or null when it is not a plain load number. */
function loadShapeOf(load: string | undefined): { shapes: string[]; example: string } | null {
  const shapes = load ? loadShapes(load) : [];
  return shapes.length && load ? { shapes, example: load.trim().toUpperCase().replace(/^#\s*/, '') } : null;
}

export function BatchMonitorPanel({
  accounts,
  rules,
  facts,
  invoiceLengths,
  logos = [],
  visible,
  preview,
  onFactsChanged,
}: {
  /** Called after a domain was approved here, so the page reloads what has been learned. */
  onFactsChanged?: () => void;
  /** The brokers' saved logos, for the deeper look. */
  logos?: BrokerLogo[];
  /** The Daily check tab is the one showing. */
  visible: boolean;
  /** Results to start with, for looking at the layout without the portal. */
  preview?: { results: BatchResult[]; waiting?: Waiting[] };
  accounts: PortalAccount[];
  rules: RuleBook;
  facts: BrokerFact[];
  /** Pages in each carrier's own invoice, by carrier key. */
  invoiceLengths: Record<string, number>;
}) {
  const [window_, setWindow] = useState<CheckWindow>(savedWindow);
  const [now, setNow] = useState(() => new Date());
  const [viewDay, setViewDay] = useState(() => businessDay(new Date(), savedWindow()));
  const [testDay, setTestDay] = useState(viewDay);
  const [auto, setAuto] = useState(true);
  const [results, setResults] = useState<BatchResult[]>(preview?.results ?? []);
  const [waiting, setWaiting] = useState<Waiting[]>(preview?.waiting ?? []);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [running, setRunning] = useState<{ mode: 'auto' | 'manual'; day: string; carrier: string; index: number; total: number; reading?: { batchNo: number; invoices: number } } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  /** Carriers picked for a test run by hand; none picked means all of them. */
  /** Read scanned rate cons by text recognition: slower, so it is a choice, remembered in this browser like on Check a batch. */
  const [ocr, setOcr] = useState(() => readScansSetting(true));
  /** The AI's second look at domain mismatches, for rate cons that text recognition may have garbled. */
  /** The AI looks at the page pictures of scans the text recognition could not read. Off until chosen: it costs a little per invoice. */
  const [aiImages, setAiImages] = useState(() => localStorage.getItem('batchMonitorAiImages') !== 'off');
  // Reading bills of lading costs a stronger model's price per invoice: it runs only when switched on, and only in the daily check.
  const [aiBol, setAiBol] = useState(() => localStorage.getItem('batchMonitorAiBol') === 'on');
  const [imagesRead, setImagesRead] = useState(0);
  const [aiCheck, setAiCheck] = useState(() => localStorage.getItem('batchMonitorAi') !== 'off');
  const [picked, setPicked] = useState<number[]>([]);
  /** A test run takes the clients in a random order. */
  const [randomOrder, setRandomOrder] = useState(false);
  const [pickFilter, setPickFilter] = useState('');
  const stop = useRef(false);
  /** Page pictures the AI may still be shown in this run. */
  const imageBudget = useRef(60);
  /** Invoices whose BOL may be read in one run. */
  const bolBudget = useRef(30);
  /** Suspected wrong brokers the deeper look may still be made on in this run. */
  const deepBudget = useRef(40);
  /** What each broker's paid rate cons showed, kept for a run. */
  const paidCache = useRef(newHistoryCache());
  /** Each client's own email domains (from the Clients tab), left out when reading its rate cons. */
  const [ownByAccount, setOwnByAccount] = useState<Map<number, string[]>>(new Map());
  useEffect(() => {
    let alive = true;
    void fetchClients()
      .then((clients) => {
        if (!alive) return;
        const byId = new Map(clients.map((c) => [c.id, domainsOfEmails(c.email)]));
        const byName = new Map(clients.map((c) => [c.name.trim().toLowerCase(), domainsOfEmails(c.email)]));
        setOwnByAccount(new Map(accounts.map((a) => [a.id, (a.client_id != null ? byId.get(a.client_id) : undefined) ?? byName.get(a.label.trim().toLowerCase()) ?? []])));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [accounts]);
  /** What people's clicks taught: pairs settled as fine, and pairs known to be mix-ups. Loaded when a run starts. */
  const pairs = useRef<Pairs>(new Map());
  /** Changes when the decisions behind the pairs were read again, so the checklists redraw. */
  const [pairsTick, setPairsTick] = useState(0);
  const reloadPairs = useCallback(async () => {
    pairs.current = await loadPairRows().then(buildPairs).catch(() => pairs.current);
    setPairsTick((n) => n + 1);
  }, []);
  useEffect(() => {
    void reloadPairs();
  }, [reloadPairs]);
  /** What is being read right now, so the screen can say which batch, which invoice and which step. */
  interface Activity {
    carrier: string;
    batchNo: number;
    total: number;
    done: number;
    phase: string;
    active: Record<string, string>;
  }
  /** Every batch being read right now (several, when clients are checked at the same time), and the latest finished invoices. */
  const [activities, setActivities] = useState<Activity[]>([]);
  const [recentLog, setRecentLog] = useState<string[]>([]);
  const live = useRef(new Map<string, Activity>());
  const recent = useRef<string[]>([]);
  const publish = () => {
    setActivities([...live.current.values()].map((a) => ({ ...a, active: { ...a.active } })));
    setRecentLog([...recent.current]);
  };
  /** How many clients are checked at the same time. */
  const [atOnce, setAtOnce] = useState(() => {
    const saved = Number(localStorage.getItem('batchMonitorClientsAtOnce'));
    return saved >= 1 && saved <= 4 ? saved : 2;
  });
  const busy = useRef(false);
  const lastSlot = useRef('');
  /** The latest of what a run reads, so a rule taught during a long run is used. */
  const latest = useRef({ rules, facts, invoiceLengths, auto, window: window_, viewDay, ocr, results, aiCheck, aiImages, aiBol, logos, randomOrder, atOnce, ownByAccount });
  latest.current = { rules, facts, invoiceLengths, auto, window: window_, viewDay, ocr, results, aiCheck, aiImages, aiBol, logos, randomOrder, atOnce, ownByAccount };

  const refresh = useCallback(async (day: string) => {
    try {
      const loaded = await loadResults(day);
      if (latest.current.viewDay === day) setResults(loaded);
      setError(null);
      return loaded;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the results');
      return [];
    }
  }, []);

  /**
   * Hand what a batch's rate cons showed to the learning: the domains and formats seen for each broker, how well the
   * reader did, and the wording of the pages. A failure here never touches the check itself.
   */
  const teach = useCallback(
    async (
      account: MonitorAccount,
      batchNo: number,
      learned: { invoiceKey: number; sightings: Sighting[]; extraction: ExtractionRow | null; wording: ReturnType<typeof samplesFrom> }[],
      brokers: string[]
    ) => {
      await recordBrokers(brokers).catch(() => {});
      await recordSightings(
        { accountId: account.id, label: account.label, batchNo },
        learned.map((l) => ({ invoiceKey: l.invoiceKey, sightings: l.sightings }))
      ).catch(() => {});
      await recordExtractions(learned.flatMap((l) => (l.extraction ? [l.extraction] : []))).catch(() => {});
      // One call per invoice: the profile counts the invoices a phrase was seen on.
      for (const l of learned) if (l.wording.length) await recordSamples(l.wording).catch(() => {});
    },
    []
  );

  /** Check one processed batch: every invoice's rate con domains against the system's. */
  const checkBatch = useCallback(
    async (
      account: MonitorAccount,
      batch: Pick<DayBatch, 'invoices' | 'batch_no'>,
      known: Record<string, SystemDomains>,
      /** Read scans whatever the checkbox says. */
      forceOcr?: boolean,
      /** Add the pages' wording to the rate con profile. Off when the same invoices are read again, so they are not counted twice. */
      learnWording = true,
      /** Read the BOLs too (the daily check only, never a re-read). */
      readBols = false
    ): Promise<InvoiceOutcome[]> => {
      const mine: Activity = { carrier: account.label, batchNo: batch.batch_no, total: batch.invoices.length, done: 0, phase: 'Looking up the brokers in the portal', active: {} };
      const slot = `${account.id}:${batch.batch_no}`;
      live.current.set(slot, mine);
      const show = (change: (a: Activity) => void) => {
        change(mine);
        publish();
      };
      show(() => {});
      try {
      await pullSystemDomains(batch.invoices, known, {
        lookup: portalLookup(account.id),
        save: saveSystemDomains,
        found: (row) => {
          known[row.brokerKey] = row;
        },
        stopped: () => stop.current,
      });
      show((a) => (a.phase = 'Reading the invoices'));
      const outcomes: InvoiceOutcome[] = new Array(batch.invoices.length);
      /** Whether the batch listing carries the system's load number: when it does not, it is looked up per invoice. */
      const listingHasPo = batch.invoices.some((i) => Boolean(i.po?.trim()));
      /** The load number each rate con showed, by invoice. */
      const rateLoad: string[] = [];
      /** What each invoice's reading taught, kept until the batch is done. Not shown anywhere. */
      const learned: { invoiceKey: number; sightings: Sighting[]; extraction: ExtractionRow | null; wording: ReturnType<typeof samplesFrom> }[] = [];
      let next = 0;
      const worker = async () => {
        while (next < batch.invoices.length && !stop.current) {
          const index = next++;
          const row = batch.invoices[index];
          const reading = forceOcr ?? latest.current.ocr;
          show((a) => (a.active[row.invoice_no] = `${row.customer} · downloading the documents`));
          const { result, viaSupabase } = await readInvoiceFiles(
            account.id,
            { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no },
            { keepScans: true, ocr: reading, ocrPages: 8, images: latest.current.aiImages && latest.current.aiCheck ? 2 : 0 }
          );
          show((a) => (a.active[row.invoice_no] = `${row.customer} · comparing the rate con's domains`));
          if (viaSupabase) {
            // Every invoice would cost Supabase egress: end the run rather than carry on.
            stop.current = true;
            throw new Error('Stopped: the documents are coming through Supabase instead of the file relay.');
          }
          /** What was read from the RC, kept for the BOL check that follows. */
          let rcRead: { rateCon: Pick<RateCon, 'stops' | 'load'>; pages: ReadPage[]; load: string } | null = null;
          /** For the invoice's checklist: how the documents were read, and the pages when they were. */
          let rcState: InvoiceFacts['rc']['state'] = 'failed';
          let docPages: ReadPage[] | null = null;
          const base = { invoiceNo: row.invoice_no, brokerName: row.customer };
          const who = { accountId: account.id, invoiceKey: row.invoice_key, brokerKey: brokerKey(row.customer), brokerName: row.customer };
          /** Shows the AI the page pictures of a scan text recognition could not read; says why when it does not. */
          const byPicture = async (images: string[] | undefined, current: InvoiceOutcome): Promise<InvoiceOutcome> => {
            if (!latest.current.aiImages || !latest.current.aiCheck) return { ...current, aiSkipped: 'the “AI reads scan pictures” setting is off.' };
            if (!images?.length) return { ...current, aiSkipped: 'no page picture could be drawn from the documents.' };
            if (imageBudget.current <= 0) return { ...current, aiSkipped: 'the limit of 60 page pictures for this run was reached.' };
            imageBudget.current -= 1;
            show((a) => (a.active[row.invoice_no] = `${row.customer} · AI looks at the page picture`));
            try {
              const { fields } = await askIdentifyImages(images, account.label);
              setImagesRead((n) => n + 1);
              const system = [...(known[who.brokerKey]?.domains ?? []), ...latest.current.facts.filter((f) => f.kind === 'domain' && f.status === 'confirmed' && f.brokerKey === who.brokerKey).map((f) => f.value)];
              const seen = applyIdentity(current, identityFromImage(fields), system, account.label, latest.current.facts, who.brokerKey);
              if (seen === current || !seen.aiChecked || seen.message.endsWith('could not tell who the broker is.)')) return { ...current, aiChecked: true, aiNote: 'The AI looked at the page picture and could not tell who the broker is.' };
              return { ...seen, compared: seen.level === 'ok' ? true : seen.compared, aiNote: `from the page picture: ${seen.aiNote ?? ''}` };
            } catch {
              return { ...current, aiSkipped: 'the AI could not be reached.' };
            }
          };
          if (result.kind === 'failed') outcomes[index] = judgeInvoice({ ...base, documents: 'failed', check: null, reason: result.reason });
          else if (result.kind === 'skipped') {
            rcState = 'scan';
            outcomes[index] = await byPicture(result.images, judgeInvoice({ ...base, documents: 'scan', check: null, reason: reading ? 'text recognition could not read it' : 'Read scans is off' }));
            learned.push({ invoiceKey: row.invoice_key, sightings: [], extraction: extractionOf(who, null), wording: [] });
          } else {
            const invoicePages = latest.current.invoiceLengths[carrierKey(account.label)] ?? 1;
            const pages = markInvoicePages(result.pages, invoicePages);
            docPages = pages;
            rcState = 'read';
            // Everything the reader can get out of the rate con is worked out as on Check a batch, but only learned from.
            const read: Reading | null = readBatchInvoice(pages, row.customer, account.label, latest.current.rules, '');
            learned.push({
              invoiceKey: row.invoice_key,
              sightings: sightingsFrom({ pages, brokerName: row.customer, carrierName: account.label, portalLoad: '', reading: read, ownDomains: latest.current.ownByAccount.get(account.id) }),
              extraction: extractionOf(who, read),
              wording: learnWording ? samplesFrom({ pages, brokerKey: who.brokerKey, invoicePages, billedAmount: row.amount, portalLoad: '' }) : [],
            });
            if (rateConPages(pages).filter((p) => hasBody(p.lines)).length === 0) {
              // Pages with no text are pictures: a scanned rate con, not a missing one.
              const pictures = pages.some((p) => !hasBody(p.lines));
              rcState = pictures ? 'scan' : 'no_rate_con';
              outcomes[index] = pictures
                ? judgeInvoice({ ...base, documents: 'scan', check: null, reason: reading ? 'text recognition could not read it' : 'Read scans is off' })
                : judgeInvoice({ ...base, documents: 'no_rate_con', check: null });
              // Text recognition could not read it: the AI is shown the page pictures (a capped number a run).
              if (pictures) outcomes[index] = await byPicture(result.images, outcomes[index]);
            } else {
              const check = checkBroker({
                pages,
                brokerName: row.customer,
                carrierName: account.label,
                portalLoad: '',
                rateConLoad: null,
                facts: latest.current.facts,
                rules: latest.current.rules,
                system: known[brokerKey(row.customer)]?.domains,
                ownDomains: latest.current.ownByAccount.get(account.id),
              });
              const loadNo = read?.rateCon.load ?? '';
              rateLoad[index] = loadNo;
              if (read) rcRead = { rateCon: read.rateCon, pages, load: loadNo };
              let load = loadNo ? judgeLoad(loadNo, who.brokerKey, latest.current.facts, candidateLoads(rateConPages(pages).flatMap((p) => p.lines))) : undefined;
              // The reader may have taken a BOL's or a PO's reference: look for the number the broker was billed on the documents.
              if (load?.status === 'other') {
                show((a) => (a.active[row.invoice_no] = `${row.customer} · looking for the billed load number in the documents`));
                try {
                  const { invoices } = await searchPortalInvoices({ accountId: account.id, invoice: row.invoice_no });
                  const billed = invoices.find((i) => i.invoiceKey === row.invoice_key)?.poId?.trim() ?? '';
                  if (billed) {
                    const where = findLoadOnPages(billed, rateConPages(pages));
                    load = { ...load, billed, billedOnDocs: Boolean(where), billedAt: where ? `page ${where.page} of ${where.file}` : undefined };
                  }
                } catch {
                  // Without the portal's number the reader's pick stands.
                }
              }
              const first = judgeInvoice({ ...base, documents: 'read', check, load });
              const pairSig = pairSignature(first);
              outcomes[index] = { ...applyPair(first, pairs.current), ...(pairSig ? { pairSig } : {}) };
              if (load?.billedOnDocs && load.billed) rateLoad[index] = load.billed;
              const kind = outcomes[index].kind;
              // Everything the plain comparison could not settle goes to the AI, which reads who the broker is without being told.
              const unsettled = outcomes[index].level !== 'ok' && (kind === 'not_on_rc' || kind === 'not_set_up' || kind === 'lookalike' || kind === 'wrong_broker');
              if (latest.current.aiCheck && unsettled) {
                show((a) => (a.active[row.invoice_no] = `${row.customer} · AI reads who the broker is`));
                try {
                  const text = rateConFirst(rateConPages(pages)).filter((p) => hasBody(p.lines)).map((p) => p.lines.join(' | '));
                  const { fields } = await askIdentify(text, account.label);
                  outcomes[index] = applyIdentity(outcomes[index], checkIdentity(fields, text.join(' '), latest.current.ownByAccount.get(account.id)), outcomes[index].expected ?? [], account.label, latest.current.facts, who.brokerKey);
                  // The right company on a domain the system lacks, and a load number in this broker's own distinctive format: settled.
                  // Divisions of one company (Cardinal, Ryder) share a domain, so the load number is what tells them apart.
                  if (outcomes[index].kind === 'new_domain' && load?.status === 'fits' && (load.specific || !/^[0-9]+$/.test(load.number.replace(/^#\s*/, '')))) {
                    outcomes[index] = { ...outcomes[index], level: 'ok', kind: 'matches', label: 'Matches (load format)', message: '', compared: true, aiNote: `load ${load.number} fits ${outcomes[index].broker}'s format (${load.expected.join(', ')}); ${outcomes[index].aiNote ?? ''}` };
                  }
                } catch {
                  outcomes[index] = { ...outcomes[index], aiChecked: true, message: `${outcomes[index].message} (The AI could not be reached.)` };
                }
              }
              // A broker the system holds no domain for: what its paid rate cons usually show, and a domain to approve.
              if (latest.current.aiCheck && outcomes[index].kind === 'not_set_up' && outcomes[index].level === 'warning' && !outcomes[index].otherName) {
                show((a) => (a.active[row.invoice_no] = `${row.customer} · looking at the broker's paid rate cons`));
                try {
                  outcomes[index] = await setupLook({ account, row: { invoice_key: row.invoice_key, invoice_no: row.invoice_no, customer: row.customer, amount: row.amount }, outcome: outcomes[index], invoicePages, ownDomains: latest.current.ownByAccount.get(account.id), accounts: accounts.map((a) => ({ id: a.id, label: a.label })), history: paidCache.current });
                } catch {
                  // Extra: without it the row stays as it was.
                }
              }
              // A suspected wrong broker is looked at again, several ways, each written down (a capped number a run).
              if (latest.current.aiCheck && (outcomes[index].level === 'error' || outcomes[index].otherName || outcomes[index].nameMatches) && outcomes[index].kind !== 'known_mixup' && deepBudget.current > 0) {
                deepBudget.current -= 1;
                show((a) => (a.active[row.invoice_no] = `${row.customer} · checking again, several ways`));
                try {
                  outcomes[index] = await deepCheck({
                    account,
                    row: { invoice_key: row.invoice_key, invoice_no: row.invoice_no, customer: row.customer, amount: row.amount },
                    outcome: outcomes[index],
                    pages,
                    rateConText: rateConFirst(rateConPages(pages)).filter((p) => hasBody(p.lines)).map((p) => p.lines.join(' | ')),
                    system: outcomes[index].expected ?? [],
                    loadNo: read?.rateCon.load ?? '',
                    logos: latest.current.logos,
                    invoicePages,
                    ownDomains: latest.current.ownByAccount.get(account.id),
                    facts: latest.current.facts,
                    accounts: accounts.map((a) => ({ id: a.id, label: a.label })),
                    history: paidCache.current,
                  });
                } catch {
                  // The deeper look is extra: without it the first verdict stands.
                }
              }
            }
          }
          // The domain matched, but another broker uses it too (RXO Freight Forwarding and RXO Capacity Solutions): has this client ever billed the broker on the invoice?
          if (outcomes[index]?.level === 'ok' && outcomes[index].kind === 'matches' && result.kind === 'doc') {
            show((a) => (a.active[row.invoice_no] = `${row.customer} · checking brokers that share the domain`));
            try {
              outcomes[index] = await sharedDomainLook({ account, row: { invoice_key: row.invoice_key, invoice_no: row.invoice_no, customer: row.customer, amount: row.amount }, outcome: outcomes[index], pages: markInvoicePages(result.pages, latest.current.invoiceLengths[carrierKey(account.label)] ?? 1), facts: latest.current.facts, accounts: accounts.map((a) => ({ id: a.id, label: a.label })), history: paidCache.current });
            } catch {
              // Extra: without it the row stays as it was.
            }
          }
          // The BOL check (daily check only, when switched on): the RC is double-checked by the AI first, then the BOL pages are read and compared.
          if (readBols && latest.current.aiBol && rcRead && outcomes[index]?.compared && result.kind === 'doc' && bolBudget.current > 0) {
            show((a) => (a.active[row.invoice_no] = `${row.customer} · checking the BOL against the RC`));
            try {
              const rcPages = rateConFirst(rateConPages(rcRead.pages)).filter((p) => hasBody(p.lines)).map((p) => p.lines.join(' | '));
              const report = await bolCheck({ account, row, pages: rcRead.pages, rateCon: rcRead.rateCon, billedLoad: rcRead.load, rcText: rcPages });
              if (report.status !== 'no_bol' || report.pictures.length > 0 || report.rc.length > 0) bolBudget.current -= 1;
              outcomes[index] = { ...withBol(outcomes[index], report), bolReport: report };
            } catch {
              // Extra: without it the row stays as it was.
            }
          }
          // The checklist of this invoice: the system's broker, carrier, amount and load number against the rate con's.
          if (outcomes[index]) {
            let systemLoad = row.po?.trim() ?? '';
            if (!systemLoad && rcState === 'read' && !listingHasPo) {
              try {
                const { invoices } = await searchPortalInvoices({ accountId: account.id, invoice: row.invoice_no });
                systemLoad = invoices.find((i) => i.invoiceKey === row.invoice_key)?.poId?.trim() ?? '';
              } catch {
                // Without the system's load number that line of the checklist shows no data.
              }
            }
            // Read again with the system's load and amount, only to compare them: nothing is learned from this reading.
            const compared = rcState === 'read' && docPages ? readBatchInvoice(docPages, row.customer, account.label, latest.current.rules, systemLoad, row.amount) : null;
            const o = outcomes[index];
            outcomes[index] = {
              ...o,
              facts: {
                invoiceNo: row.invoice_no,
                broker: row.customer,
                carrier: account.label,
                billed: { amount: row.amount, load: systemLoad },
                rc: {
                  state: rcState,
                  amount: compared?.rateCon.amount ?? null,
                  load: compared?.rateCon.load ?? null,
                  carrier: compared?.rateCon.carrier ?? null,
                  broker: compared?.rateCon.broker ?? null,
                  loadOk: compared?.loadOk ?? null,
                  amountOk: compared?.amountOk ?? null,
                  carrierOk: compared ? compared.carrierOk : null,
                },
                verdict: {
                  level: o.level,
                  label: o.label,
                  message: o.message,
                  compared: o.compared,
                  expected: o.expected,
                  found: o.found,
                  aiNote: o.aiNote,
                  kind: o.kind,
                  otherName: o.otherName,
                  ...(o.level !== 'ok' ? { audit: o.audit ?? basicAudit(o) } : {}),
                },
              },
            };
          }
          // An invoice whose broker domain was verified shows what that broker's load numbers look like.
          const passed = outcomes[index];
          const shown = latest.current.facts && passed?.level === 'ok' && passed.kind === 'matches' ? loadShapeOf(rateLoad[index]) : null;
          if (shown) for (const value of shown.shapes) learned.find((l) => l.invoiceKey === row.invoice_key)?.sightings.push({ brokerKey: brokerKey(row.customer), brokerName: row.customer.trim().slice(0, 200), kind: 'load_format', value, example: shown.example });
          const o = outcomes[index];
          show((a) => {
            delete a.active[row.invoice_no];
            a.done += 1;
            recent.current = [`${account.label} #${row.invoice_no} ${row.customer} · ${o ? (o.label ?? (o.level === 'ok' ? 'Matches' : 'To look at')) : 'not read'}`, ...recent.current].slice(0, 6);
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, batch.invoices.length) }, worker));
      // A batch is only saved when every invoice was read: one stopped part way would otherwise count as checked.
      if (outcomes.filter(Boolean).length < batch.invoices.length) throw new Error('Stopped before every invoice was read');
      await teach(account, batch.batch_no, learned, batch.invoices.map((i) => i.customer));
      // Load formats seen often enough on invoices that passed are confirmed by themselves; a person's decisions stand.
      try {
        await autoConfirmLoadFormats(loadApprovals(await loadFacts(), new Set(batch.invoices.map((i) => brokerKey(i.customer)))));
      } catch {
        // Learning never touches the check itself.
      }
      return outcomes;
      } finally {
        live.current.delete(slot);
        publish();
      }
    },
    []
  );

  const execute = useCallback(
    async (day: string, mode: 'auto' | 'manual', recheck: boolean, only: number[] = []) => {
      if (busy.current) return;
      busy.current = true;
      stop.current = false;
      imageBudget.current = 60;
      bolBudget.current = 30;
      deepBudget.current = 40;
      paidCache.current = newHistoryCache();
      pairs.current = await loadPairRows().then(buildPairs).catch(() => new Map());
      // A run by hand can be limited to a few carriers; an automatic run always covers all of them.
      const chosen = accounts.filter((a) => only.length === 0 || only.includes(a.id));
      // For testing, the clients can be taken in a random order: the first ones are then a different sample each time.
      const carriers = mode === 'manual' && latest.current.randomOrder ? shuffled(chosen) : chosen;
      setError(null);
      setFailures([]);
      setWaiting([]);
      setRunning({ mode, day, carrier: '', index: 0, total: carriers.length });
      try {
        const done = await refresh(day);
        const checked = new Set(done.map((r) => `${r.accountId}:${r.batchNo}`));
        let known: Record<string, SystemDomains> = {};
        const summary = await runDay(
          carriers.map((a) => ({ id: a.id, label: a.label })),
          day,
          {
            batches: (account, date, skip) => fetchDayBatches(account.id, date, skip),
            // A batch checked before is read again only to be judged again: its wording was already counted.
            checkBatch: async (account, batch) => {
              await addKnown(known, batch.invoices);
              const outcomes = await checkBatch(account, batch, known, undefined, !checked.has(`${account.id}:${batch.batch_no}`), true);
              // Now and then one invoice that passed is put up for a spot check: how the misses are found.
              const passed = outcomes.filter((o) => o.level === 'ok' && o.compared);
              if (passed.length > 0 && takeSample()) {
                const o = passed[Math.floor(Math.random() * passed.length)];
                void proposeSample({ accountId: account.id, batchNo: batch.batch_no, invoiceNo: o.invoiceNo, day, accountLabel: account.label, broker: o.broker, kind: o.kind ?? null, level: 'ok', aiChecked: Boolean(o.aiChecked), note: `${(o.expected ?? []).join(', ') || '–'} → ${(o.found ?? []).join(', ') || '–'}` }).catch(() => {});
              }
              return outcomes;
            },
            save: saveResult,
          },
          {
            checked,
            recheck,
            stopped: () => stop.current,
            concurrency: latest.current.atOnce,
            onAccount: (account, index, total) => setRunning({ mode, day, carrier: account.label, index, total }),
            onReading: (account, batch) => setRunning({ mode, day, carrier: account.label, index: accounts.findIndex((a) => a.id === account.id), total: carriers.length, reading: { batchNo: batch.batch_no, invoices: batch.invoices.length } }),
            onWaiting: (account, batch) =>
              setWaiting((list) => [...list, { accountLabel: account.label, batchNo: batch.batch_no, status: batch.status, amount: batch.check_amount }]),
            onChecked: (result) =>
              setResults((list) =>
                latest.current.viewDay === day
                  ? [...list.filter((r) => !(r.accountId === result.accountId && r.batchNo === result.batchNo)), result]
                  : list
              ),
            onFailure: (account, message, batchNo) => setFailures((list) => [...list, { carrier: account.label, batchNo, message }]),
          }
        );
        setLast(
          `${clock(new Date())} · ${day}: ${summary.checked} batch${summary.checked === 1 ? '' : 'es'} checked, ${summary.waiting} not processed yet, ${summary.alreadyChecked} already checked${summary.failed ? `, ${summary.failed} failed` : ''}`
        );
        await refresh(day);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'The check failed');
      } finally {
        if (latest.current.ocr) void stopOcr();
        busy.current = false;
        setRunning(null);
      }
    },
    [accounts, checkBatch, refresh]
  );

  /**
   * Read again only the invoices of these batches that were flagged "to look at" (a scan, no rate con found, a broker
   * not set up yet), with scans read. Everything else in the batch keeps its result.
   */
  const reread = useCallback(
    async (targets: BatchResult[]) => {
      if (busy.current || targets.length === 0) return;
      busy.current = true;
      stop.current = false;
      const day = latest.current.viewDay;
      setError(null);
      setFailures([]);
      setRunning({ mode: 'manual', day, carrier: '', index: 0, total: targets.length });
      try {
        let known: Record<string, SystemDomains> = {};
        for (const [index, target] of targets.entries()) {
          if (stop.current) break;
          setRunning({ mode: 'manual', day, carrier: target.accountLabel, index, total: targets.length });
          const flagged = new Set(target.problems.filter((p) => p.level === 'warning' && !p.markedOk).map((p) => p.invoiceNo));
          if (flagged.size === 0) continue;
          try {
            // Only this batch's invoices are listed: the carrier's other batches are named so they are skipped.
            const others = latest.current.results.filter((r) => r.accountId === target.accountId && r.batchNo !== target.batchNo).map((r) => r.batchNo);
            const batch = (await fetchDayBatches(target.accountId, day, others)).find((b) => b.batch_no === target.batchNo);
            if (!batch) throw new Error('The batch is no longer in the portal list');
            const rows = batch.invoices.filter((i) => flagged.has(i.invoice_no));
            await addKnown(known, rows);
            const fresh = await checkBatch({ id: target.accountId, label: target.accountLabel }, { invoices: rows, batch_no: target.batchNo }, known, true, false);
            const updated = withReread(target, flagged, fresh);
            await saveResult(updated);
            setResults((list) => list.map((r) => (r.accountId === updated.accountId && r.batchNo === updated.batchNo ? updated : r)));
          } catch (err) {
            setFailures((list) => [...list, { carrier: target.accountLabel, batchNo: target.batchNo, message: err instanceof Error ? err.message : 'Something went wrong' }]);
          }
        }
        await refresh(day);
      } finally {
        void stopOcr();
        busy.current = false;
        setRunning(null);
      }
    },
    [checkBatch, refresh]
  );

  // The clock: every few seconds, and inside the window a run is started once per 30-minute slot.
  useEffect(() => {
    const tick = async () => {
      const at = new Date();
      setNow(at);
      const { auto: on, window: win } = latest.current;
      if (!on || busy.current || accounts.length === 0 || !inWindow(at, win)) return;
      const slot = slotStart(at);
      if (slot === lastSlot.current) return;
      lastSlot.current = slot;
      const day = businessDay(at, win);
      try {
        // Only one computer runs each slot, however many have this page open.
        if (!(await claimSlot(slot, day))) {
          void refresh(latest.current.viewDay);
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not start the check');
        return;
      }
      setViewDay(day);
      latest.current.viewDay = day;
      await execute(day, 'auto', false);
    };
    void tick();
    const timer = window.setInterval(() => void tick(), TICK_MS);
    return () => window.clearInterval(timer);
  }, [accounts.length, execute, refresh]);

  // Leaving the page ends a run that is still going. Only that: a change of the carrier list must not.
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );

  // What other computers checked, looked up only while this tab is being looked at: nobody needs it otherwise.
  useEffect(() => {
    if (!visible) return;
    void refresh(viewDay);
    const timer = window.setInterval(() => void refresh(viewDay), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [visible, viewDay, refresh]);

  const changeWindow = (next: CheckWindow) => {
    setWindow(next);
    try {
      localStorage.setItem(WINDOW_KEY, JSON.stringify(next));
    } catch {
      // The setting just is not remembered.
    }
  };

  const counts = useMemo(
    () => ({
      error: results.filter((r) => r.status === 'error').length,
      warning: results.filter((r) => r.status === 'warning').length,
      ok: results.filter((r) => r.status === 'ok').length,
    }),
    [results]
  );
  const byCarrier = useMemo(() => {
    const order = { error: 0, warning: 1, ok: 2 };
    const groups = new Map<string, BatchResult[]>();
    for (const r of [...results].sort((a, b) => order[a.status] - order[b.status] || a.batchNo - b.batchNo)) {
      groups.set(r.accountLabel, [...(groups.get(r.accountLabel) ?? []), r]);
    }
    return [...groups].sort(([a], [b]) => a.localeCompare(b));
  }, [results]);
  /** Batches with an invoice marked to look at. */
  const toLookAt = useMemo(() => results.filter((r) => r.problems.some((p) => p.level === 'warning' && !p.markedOk)), [results]);
  const clearDay = async () => {
    const day = viewDay;
    if (!window.confirm(`Delete everything saved for ${day}? Its batches will be checked again from scratch on the next run.`)) return;
    try {
      await clearResults(day);
      setError(null);
      await refresh(day);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear the results');
    }
  };

  /** A client with anything to look at starts open, one that all matches starts closed; a click turns that round. */
  const carrierOpen = (carrier: string, batches: BatchResult[]) => batches.some((x) => x.status !== 'ok') !== open.has(`carrier:${carrier}`);

  const [verdicts, setVerdicts] = useState<VerdictRow[]>([]);
  const refreshVerdicts = useCallback(async () => {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    try {
      setVerdicts(await loadVerdicts(since));
    } catch {
      // Until the SQL file has been run there are no decisions to show.
    }
  }, []);
  useEffect(() => {
    void refreshVerdicts();
  }, [refreshVerdicts]);

  const stats = useMemo(() => verdictStats(verdicts), [verdicts]);
  const waitingSamples = useMemo(() => verdicts.filter((v) => v.source === 'sample' && v.verdict === null), [verdicts]);
  const decideSample = async (v: VerdictRow, verdict: Verdict) => {
    try {
      await saveVerdict({ ...v, verdict });
      void refreshVerdicts();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the decision');
    }
  };

  /** Record what a person decided about an invoice: it is how the check is measured. */
  const decide = async (batch: BatchResult, p: InvoiceOutcome, verdict: Verdict, source: 'flagged' | 'sample' = 'flagged') => {
    try {
      await saveVerdict({ accountId: batch.accountId, batchNo: batch.batchNo, invoiceNo: p.invoiceNo, day: batch.day, accountLabel: batch.accountLabel, broker: p.broker, source, kind: p.kind ?? null, level: p.level, aiChecked: Boolean(p.aiChecked), note: p.aiNote ?? p.message ?? null, verdict, brokerKey: brokerKey(p.broker), signature: p.pairSig ?? null });
      void refreshVerdicts();
      void reloadPairs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the decision');
    }
  };

  /** A person confirms this really was billed to the wrong broker. */
  const markWrong = async (batch: BatchResult, p: InvoiceOutcome) => {
    const problems = batch.problems.map((x) => (x.invoiceNo === p.invoiceNo ? { ...x, confirmedWrong: true, markedOk: undefined } : x));
    const updated: BatchResult = { ...batch, problems, status: judgeBatch(problems) };
    try {
      await saveResult(updated);
      setResults((list) => list.map((r) => (r.accountId === updated.accountId && r.batchNo === updated.batchNo ? updated : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      return;
    }
    await decide(batch, p, 'wrong');
  };

  /** A person's word that these invoices are fine (or, undone, not): saved with the batch, which is judged again. */
  const markOk = async (batch: BatchResult, invoiceNos: string[], ok: boolean) => {
    const chosen = new Set(invoiceNos);
    const problems = batch.problems.map((p) => (chosen.has(p.invoiceNo) ? { ...p, markedOk: ok || undefined, confirmedWrong: ok ? undefined : p.confirmedWrong } : p));
    const updated: BatchResult = { ...batch, problems, status: judgeBatch(problems) };
    try {
      await saveResult(updated);
      setResults((list) => list.map((r) => (r.accountId === updated.accountId && r.batchNo === updated.batchNo ? updated : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      return;
    }
    // A false alarm is recorded too: it is what the share of real flags is worked out from.
    if (ok) for (const p of batch.problems) if (chosen.has(p.invoiceNo)) await decide(batch, p, 'ok');
  };

  /** The AI found the right broker writing a domain the system lacks: a person approves it, and the invoice is settled. */
  const approveDomain = async (batch: BatchResult, p: InvoiceOutcome) => {
    const domain = p.found?.[0];
    if (!domain) return;
    try {
      await reviewFact({ brokerKey: brokerKey(p.broker), brokerName: p.broker, kind: 'domain', value: domain }, 'confirmed');
      await markOk(batch, [p.invoiceNo], true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not approve the domain');
    }
  };

  /** One click on the checklist: this domain is the broker's own. The invoice is settled too when it was flagged. */
  const approveFromChecklist = async (batch: BatchResult, facts: InvoiceFacts, domain: string) => {
    try {
      await reviewFact({ brokerKey: brokerKey(facts.broker), brokerName: facts.broker, kind: 'domain', value: domain }, 'confirmed');
      onFactsChanged?.();
      if (batch.problems.some((p) => p.invoiceNo === facts.invoiceNo && !p.markedOk)) await markOk(batch, [facts.invoiceNo], true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not approve the domain');
    }
  };

  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const upcoming = nextRun(now, window_);
  const inside = inWindow(now, window_);
  const flaggedCount = toLookAt.reduce((n, b) => n + b.problems.filter((p) => p.level === 'warning' && !p.markedOk).length, 0);
  const errorBatches = results.filter((r) => r.status === 'error');
  useEffect(() => {
    if (!running) {
      live.current.clear();
      recent.current = [];
      setActivities([]);
      setRecentLog([]);
    }
  }, [running]);

  const nextText = running
    ? running.mode === 'auto'
      ? 'Checking now'
      : 'Running by hand'
    : !auto
      ? 'Automatic checking is off'
      : `${inside ? 'Inside the check hours' : 'Outside the check hours'} · next run ${upcoming ? clock(upcoming) : '–'}`;
  const today = businessDay(now, window_);

  return (
    <div className="space-y-4">
      <Section title="Daily check">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Check every 30 minutes
            </label>
            <label
              className="flex items-center gap-2"
              title="Reads scanned rate cons by text recognition, but only on invoices whose rate con could not be read from the PDF text. Slower: a few seconds per scanned page."
            >
              <input
                type="checkbox"
                checked={ocr}
                onChange={(e) => {
                  setOcr(e.target.checked);
                  setReadScansSetting(e.target.checked);
                }}
              />
              Read scans automatically (slower)
            </label>
            <label className="flex items-center gap-2" title="When a rate con's domain does not match, the AI looks at the text once more, in case text recognition misread it.">
              <input
                type="checkbox"
                checked={aiCheck}
                onChange={(e) => {
                  setAiCheck(e.target.checked);
                  localStorage.setItem('batchMonitorAi', e.target.checked ? 'on' : 'off');
                }}
              />
              AI double-check
            </label>
            <label className="flex items-center gap-2" title="When text recognition cannot read a scanned rate con, the AI looks at the page picture and says who the broker is. About a quarter of a cent per invoice, at most 60 a run.">
              <input
                type="checkbox"
                checked={aiImages}
                onChange={(e) => {
                  setAiImages(e.target.checked);
                  localStorage.setItem('batchMonitorAiImages', e.target.checked ? 'on' : 'off');
                }}
              />
              AI reads scan pictures{imagesRead ? ` (${imagesRead} so far)` : ''}
            </label>
            <label className="flex items-center gap-2" title="Reads each invoice's BOL page pictures with a stronger AI model and compares them with the rate con (places, dates, numbers, weight, pieces). The AI double-checks the rate con first. Daily check only, at most 30 invoices a run, about 2 cents per invoice.">
              <input
                type="checkbox"
                checked={aiBol}
                onChange={(e) => {
                  setAiBol(e.target.checked);
                  localStorage.setItem('batchMonitorAiBol', e.target.checked ? 'on' : 'off');
                }}
              />
              Check BOLs
            </label>
            <label className="flex items-center gap-2 text-xs text-muted" title="How many clients are checked at the same time. They mostly wait on the portal and the AI, so more at once is faster. Reading scans is still one page at a time.">
              Clients at once
              <select
                value={atOnce}
                disabled={Boolean(running)}
                onChange={(e) => {
                  setAtOnce(Number(e.target.value));
                  localStorage.setItem('batchMonitorClientsAtOnce', e.target.value);
                }}
                className={`${inputClass} py-1`}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <span className="flex items-center gap-2 text-xs text-muted">
              Hours (Macedonia)
              <input aria-label="From" type="time" value={window_.start} onChange={(e) => e.target.value && changeWindow({ ...window_, start: e.target.value })} className={`${inputClass} py-1`} />
              to
              <input aria-label="Until the next day if earlier" type="time" value={window_.end} onChange={(e) => e.target.value && changeWindow({ ...window_, end: e.target.value })} className={`${inputClass} py-1`} />
            </span>
          </div>
          <p className="text-xs text-muted">
            <span className="tabular-nums text-ink">{clock(now)}</span> in Macedonia · {nextText}
            {last ? <span> · last run {last}</span> : null}
          </p>
          <p className="text-xs text-muted">
            Checks each carrier&rsquo;s PROCESSED batches, and batches still Ready to purchase, Approval required, In-use or Verification required when their amount is above 0: the rate con&rsquo;s email domain against the broker&rsquo;s domain in the system. Everything
            else the reader finds is kept for learning and not shown. It runs only while this page is open; if several people have it open, one
            of them runs each 30 minutes.
          </p>

          <details className="rounded-lg border border-border">
            <summary className="cursor-pointer select-none px-3 py-2 text-sm text-ink">Test a past date</summary>
            <div className="space-y-3 border-t border-border px-3 py-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className={labelClass} htmlFor="monitor-day">Date</label>
                  <input id="monitor-day" type="date" value={testDay} max={today} onChange={(e) => setTestDay(e.target.value)} className={inputClass} />
                </div>
                <button
                  type="button"
                  disabled={Boolean(running) || !testDay || accounts.length === 0}
                  onClick={() => {
                    setViewDay(testDay);
                    latest.current.viewDay = testDay;
                    setResults([]);
                    void execute(testDay, 'manual', true, picked);
                  }}
                  className="btn-primary px-4 py-2 text-sm"
                >
                  {picked.length ? `Run for ${picked.length} carrier${picked.length === 1 ? '' : 's'}` : 'Run for all carriers'}
                </button>
                <button
                  type="button"
                  aria-pressed={randomOrder}
                  disabled={Boolean(running)}
                  onClick={() => setRandomOrder((on) => !on)}
                  title="Takes the clients in a random order, so stopping early gives a different sample each time"
                  className={`rounded-lg border px-3 py-2 text-xs ${randomOrder ? 'border-accent text-accent' : 'border-border text-muted2 hover:border-accent'}`}
                >
                  🔀 Random order: {randomOrder ? 'on' : 'off'}
                </button>
                {running && (
                  <button type="button" onClick={() => (stop.current = true)} className="border border-border px-3 py-2 text-xs text-muted2 hover:border-red hover:text-red">
                    Stop
                  </button>
                )}
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    aria-label="Search a carrier"
                    value={pickFilter}
                    onChange={(e) => setPickFilter(e.target.value)}
                    placeholder="Search a carrier to pick"
                    className={`${inputClass} w-[220px]`}
                  />
                  <span className="text-xs text-muted">{picked.length ? `${picked.length} picked` : 'none picked: all carriers'}</span>
                  {picked.length > 0 && (
                    <button type="button" className="text-xs text-accent underline" onClick={() => setPicked([])}>
                      Clear
                    </button>
                  )}
                </div>
                <ul className="max-h-[140px] overflow-y-auto rounded-lg border border-border text-xs">
                  {accounts
                    .filter((a) => picked.includes(a.id) || a.label.toLowerCase().includes(pickFilter.trim().toLowerCase()))
                    .map((a) => (
                      <li key={a.id}>
                        <label className="flex cursor-pointer items-center gap-2 px-2 py-1 hover:bg-surface">
                          <input
                            type="checkbox"
                            checked={picked.includes(a.id)}
                            onChange={(e) => setPicked((list) => (e.target.checked ? [...list, a.id] : list.filter((id) => id !== a.id)))}
                          />
                          <span className="text-ink">{a.label}</span>
                        </label>
                      </li>
                    ))}
                </ul>
              </div>
              <p className="text-xs text-muted">A test run checks every processed batch of that day again, even ones already checked.</p>
            </div>
          </details>

          {running && activities.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs">
              {activities.map((activity) => (
                <div key={`${activity.carrier}:${activity.batchNo}`} className="space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {activity.carrier} · batch #{activity.batchNo}
                    </span>
                    <span className="tabular-nums text-muted">
                      {activity.phase}: {activity.done} of {activity.total} invoices
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded bg-border">
                    <div className="h-full bg-accent transition-all" style={{ width: `${activity.total ? (activity.done / activity.total) * 100 : 0}%` }} />
                  </div>
                  {Object.entries(activity.active).slice(0, 4).map(([no, what]) => (
                    <div key={no} className="truncate text-ink">
                      <span className="mr-2 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />#{no} · {what}
                    </div>
                  ))}
                </div>
              ))}
              {recentLog.length > 0 && (
                <div className="border-t border-border pt-1 text-muted">
                  {recentLog.map((line, i) => (
                    <div key={`${i}:${line}`} className="truncate">
                      ✓ {line}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {running && (
            <p className="text-xs tabular-nums text-ink">
              {running.reading
                ? `Reading invoices for ${running.carrier} · batch #${running.reading.batchNo}, ${running.reading.invoices} invoices`
                : `${running.day}: looking for purchased batches · carrier ${Math.min(running.index + 1, running.total)} of ${running.total}${running.carrier ? ` · ${running.carrier}` : ''}`}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-red">
              {error}
              {(error.includes(BATCH_MONITOR_SQL_FILE) || error.includes(BATCH_MONITOR_CLEAR_SQL_FILE)) && ' Then try again.'}
            </p>
          )}
        </div>
      </Section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">
          Batches purchased {viewDay}
          {viewDay !== today && (
            <button type="button" className="ml-3 text-xs font-normal text-accent underline" onClick={() => setViewDay(today)}>
              show today
            </button>
          )}
        </h3>
        {results.length > 0 && (
          <button
            type="button"
            disabled={Boolean(running)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted hover:border-red hover:text-red disabled:opacity-50"
            title="Deletes this day's saved results so they can be checked afresh"
            onClick={() => void clearDay()}
          >
            Clear this day's results
          </button>
        )}
        {flaggedCount > 0 && (
          <button
            type="button"
            disabled={Boolean(running)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-accent hover:border-accent disabled:opacity-50"
            title="Reads only the invoices marked to look at, with scans read, and leaves every other invoice as it is"
            onClick={() => void reread(toLookAt)}
          >
            Read the {flaggedCount} flagged invoices again, with scans
          </button>
        )}
      </div>

      <details className="rounded-xl border border-border">
        <summary className="cursor-pointer select-none px-4 py-2 text-sm text-ink">
          How well is it working?
          <span className="ml-2 text-xs text-muted">
            {stats.redDecided + stats.amberDecided + stats.sampled === 0
              ? 'no decisions yet'
              : `${stats.redDecided ? `${Math.round((stats.redReal / stats.redDecided) * 100)}% of red flags were real` : 'no red flags decided'}${stats.sampled ? ` · ${stats.sampledWrong} wrong broker${stats.sampledWrong === 1 ? '' : 's'} missed in ${stats.sampled} spot checks` : ''}`}
          </span>
        </summary>
        <div className="space-y-3 border-t border-border px-4 py-3 text-xs">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Red decided" value={String(stats.redDecided)} sub={`${stats.redReal} real · ${stats.redDecided - stats.redReal} false alarms`} />
            <Kpi label="Amber decided" value={String(stats.amberDecided)} sub={`${stats.amberReal} real · ${stats.amberDecided - stats.amberReal} fine`} />
            <Kpi label="Spot checks done" value={String(stats.sampled)} tone={stats.sampledWrong ? 'red' : 'muted'} sub={`${stats.sampledWrong} wrong brokers missed`} />
            <Kpi label="Spot checks waiting" value={String(stats.sampleWaiting)} tone="muted" sub="passed invoices to glance at" />
          </div>
          <p className="text-muted">Last 30 days. Press “wrong broker” or “mark OK” on a flagged row, and decide the spot checks below, and this fills in. A wrong broker found in a spot check is one the check missed.</p>
          {waitingSamples.length > 0 && (
            <div>
              <p className="mb-1 font-semibold text-ink">Spot check: invoices it passed. Is the broker right?</p>
              {waitingSamples.slice(0, 12).map((v) => (
                <div key={`${v.accountId}:${v.batchNo}:${v.invoiceNo}`} className="flex items-center gap-2 border-b border-border py-0.5 text-[11px] last:border-b-0">
                  <span className="w-40 shrink-0 truncate text-muted">{v.accountLabel}</span>
                  <span className="w-14 shrink-0 font-semibold tabular-nums text-ink">#{v.invoiceNo}</span>
                  <span className="w-48 shrink-0 truncate text-ink">{v.broker}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted">{v.note}</span>
                  <button type="button" className="shrink-0 text-accent underline" onClick={() => void decideSample(v, 'ok')}>broker is right</button>
                  <button type="button" className="shrink-0 text-red underline" onClick={() => void decideSample(v, 'wrong')}>wrong broker</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Kpi label="Checked" value={String(results.length)} sub="batches" />
        <Kpi label="Broker mismatch" value={String(counts.error)} tone={counts.error ? 'red' : 'muted'} sub={counts.error ? 'needs a decision' : 'none'} />
        <Kpi label="To look at" value={String(counts.warning)} tone={counts.warning ? 'amber' : 'muted'} sub={counts.warning ? 'scan, no rate con, not set up' : 'none'} />
        <Kpi label="All match" value={String(counts.ok)} tone={counts.ok ? 'green' : 'muted'} sub="batches" />
        <Kpi label="Not processed yet" value={String(waiting.length)} tone="muted" sub="checked again next run" />
      </div>

      {errorBatches.length > 0 && (
        <div className="rounded-xl border border-red/40 bg-red/5 px-4 py-3" role="alert">
          <p className="text-sm font-semibold text-red">⚠ Needs attention</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-ink">
            {errorBatches.map((b) => (
              <li key={`${b.accountId}:${b.batchNo}`}>
                {b.accountLabel} · batch #{b.batchNo}: {b.problems.filter((p) => p.level === 'error' && !p.markedOk).length} invoice
                {b.problems.filter((p) => p.level === 'error' && !p.markedOk).length === 1 ? '' : 's'} with a broker mismatch
              </li>
            ))}
          </ul>
        </div>
      )}

      {byCarrier.length === 0 ? (
        <p className="rounded-xl border border-border px-4 py-6 text-center text-sm text-muted">
          {running ? 'Checking…' : 'Nothing has been checked for this day yet.'}
        </p>
      ) : (
        <div className="space-y-3">
          {byCarrier.map(([carrier, batches]) => (
            <div key={carrier} className="overflow-hidden rounded-xl border border-border">
              <button
                type="button"
                aria-expanded={carrierOpen(carrier, batches)}
                onClick={() => toggle(`carrier:${carrier}`)}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface px-4 py-1.5 text-left last:border-b-0"
              >
                <span className="w-3 text-xs text-muted">{carrierOpen(carrier, batches) ? '▾' : '▸'}</span>
                <span className="text-[11px] font-semibold uppercase tracking-widest text-label">{carrier}</span>
                <span className="text-xs tabular-nums text-muted">
                  {batches.length} batch{batches.length === 1 ? '' : 'es'} · {batches.reduce((n, x) => n + x.invoices, 0)} invoices · {money(batches.reduce((n, x) => n + x.checkAmount, 0))}
                </span>
                <span className="ml-auto flex items-center gap-2">
                  {batches.some((x) => x.status === 'error') && <Badge variant="overdue">{batches.filter((x) => x.status === 'error').length} mismatch</Badge>}
                  {batches.some((x) => x.status === 'warning') && <Badge variant="due">{batches.filter((x) => x.status === 'warning').length} to look at</Badge>}
                  {batches.some((x) => x.status === 'ok') && <Badge variant="ok">{batches.filter((x) => x.status === 'ok').length} match</Badge>}
                </span>
              </button>
              {carrierOpen(carrier, batches) && batches.map((b) => {
                const key = `${b.accountId}:${b.batchNo}`;
                const shown = open.has(key) ? b.problems : b.problems.slice(0, 5);
                const hasWarning = b.problems.some((p) => p.level === 'warning' && !p.markedOk);
                const open_ = b.problems.filter((p) => !p.markedOk);
                return (
                  <div key={key} className="border-b border-border last:border-b-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs">
                      <span className={`w-3 text-center text-sm font-bold ${tone(b.status)}`}>{b.status === 'ok' ? '✓' : b.status === 'warning' ? '!' : '✗'}</span>
                      <span className="text-sm font-semibold text-ink">Batch #{b.batchNo}</span>
                      <span className="tabular-nums text-muted">
                        {money(b.checkAmount)} · {b.invoices} invoice{b.invoices === 1 ? '' : 's'} · {b.compared} compared
                      </span>
                      {b.status === 'error' && <Badge variant="overdue">Broker mismatch</Badge>}
                      {b.status === 'warning' && <Badge variant="due">To look at</Badge>}
                      {b.status === 'ok' && <Badge variant="ok">Matches</Badge>}
                      <span className="ml-auto flex items-center gap-3">
                        {b.checkedAt && <span className="text-muted">checked {clock(new Date(b.checkedAt))}</span>}
                        {hasWarning && (
                          <button type="button" disabled={Boolean(running)} className="text-accent underline disabled:opacity-50" onClick={() => void reread([b])}>
                            Read flagged again, with scans
                          </button>
                        )}
                      </span>
                    </div>
                    {shown.length > 0 && (
                      <div className="border-t border-border">
                        {shown.map((p, i) => (
                          <div key={`${p.invoiceNo}:${i}`} className="border-b border-border last:border-b-0">
                          <div
                            title={p.message}
                            className={`flex items-center gap-2 px-4 py-0.5 text-[11px] leading-5 ${p.markedOk ? 'opacity-50' : p.level === 'error' ? 'bg-red/5' : ''}`}
                          >
                            <span className="w-14 shrink-0 font-semibold tabular-nums text-ink">#{p.invoiceNo}</span>
                            <span className="w-44 shrink-0 truncate text-ink">{p.broker}</span>
                            <span className="w-28 shrink-0">
                              {p.confirmedWrong ? <Badge variant="overdue">Wrong broker</Badge> : p.markedOk ? <Badge variant="ok">Marked OK</Badge> : <Badge variant={p.level === 'error' ? 'overdue' : 'due'}>{p.label ?? (p.level === 'error' ? 'Mismatch' : 'To look at')}</Badge>}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-mono text-muted">
                              {p.aiNote && !p.markedOk ? `AI: ${p.aiNote}` : p.compared && (p.expected?.length || p.found?.length) ? `${p.expected?.length ? p.expected.join(', ') : '–'} → ${p.found?.length ? p.found.join(', ') : '–'}` : p.message}
                            </span>
                            {p.kind === 'new_domain' && !p.markedOk && p.found?.[0] && (
                              <button type="button" className="shrink-0 text-accent underline" title={`Approve ${p.found[0]} as ${p.broker}'s domain`} onClick={() => void approveDomain(b, p)}>
                                approve {p.found[0]}
                              </button>
                            )}
                            {!p.markedOk && !p.confirmedWrong && (
                              <button type="button" className="shrink-0 text-red underline" title="Confirm this invoice really was billed to the wrong broker" onClick={() => void markWrong(b, p)}>
                                wrong broker
                              </button>
                            )}
                            <button type="button" className="shrink-0 text-accent underline" onClick={() => void markOk(b, [p.invoiceNo], !p.markedOk)}>
                              {p.markedOk ? 'undo' : 'mark OK'}
                            </button>
                            <button type="button" className="shrink-0 text-muted underline" onClick={() => toggle(`audit:${key}:${p.invoiceNo}`)}>
                              {open.has(`audit:${key}:${p.invoiceNo}`) ? 'hide steps' : `why (${basicAudit(p).filter((a) => a.status !== 'skipped').length} checks)`}
                            </button>
                          </div>
                          {open.has(`audit:${key}:${p.invoiceNo}`) && (
                            <ol className="space-y-1 border-t border-border bg-surface px-6 py-2 text-[11px] leading-5">
                              {basicAudit(p).map((a) => (
                                <li key={a.title} className="flex gap-2">
                                  <span className={`w-4 shrink-0 text-center font-bold ${a.status === 'pass' ? 'text-green' : a.status === 'fail' ? 'text-red' : 'text-muted'}`}>
                                    {a.status === 'pass' ? '✓' : a.status === 'fail' ? '✗' : '–'}
                                  </span>
                                  <span>
                                    <span className="font-semibold text-ink">{a.title}</span>
                                    <span className="block text-muted">{a.detail}</span>
                                  </span>
                                </li>
                              ))}
                              <li className="border-t border-border pt-1 text-ink">{p.message}</li>
                            </ol>
                          )}
                          </div>
                        ))}
                        {open_.length > 1 && (
                          <button type="button" className="w-full border-t border-border px-4 py-1.5 text-left text-xs text-accent underline" onClick={() => void markOk(b, open_.map((p) => p.invoiceNo), true)}>
                            Mark all {open_.length} OK
                          </button>
                        )}
                        {b.problems.length > 5 && (
                          <button type="button" className="w-full border-t border-border px-4 py-1.5 text-left text-xs text-accent underline" onClick={() => toggle(key)}>
                            {open.has(key) ? 'show fewer' : `show all ${b.problems.length}`}
                          </button>
                        )}
                      </div>
                    )}
                    <InvoiceChecks checks={b.checks ?? []} reports={b.bolReports ?? []} knowledge={{ facts, pairs: pairs.current }} version={pairsTick} onApprove={(f, domain) => approveFromChecklist(b, f, domain)} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {waiting.length > 0 && (
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer select-none px-4 py-2 text-sm text-ink">
            {waiting.length} batch{waiting.length === 1 ? '' : 'es'} not processed yet
          </summary>
          <ul className="border-t border-border">
            {waiting.map((w) => (
              <li key={`${w.accountLabel}:${w.batchNo}`} className="flex flex-wrap gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className="font-semibold text-ink">{w.accountLabel}</span>
                <span className="text-ink">Batch #{w.batchNo}</span>
                <span className="text-muted">{w.status || 'no status'} · {money(w.amount)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {failures.length > 0 && (
        <details open className="rounded-xl border border-red/40">
          <summary className="cursor-pointer select-none px-4 py-2 text-sm text-red">{failures.length} could not be checked</summary>
          <ul className="max-h-[240px] overflow-y-auto border-t border-border">
            {failures.map((f, i) => (
              <li key={i} className="border-b border-border px-4 py-1.5 text-xs text-red last:border-b-0">
                {f.carrier}
                {f.batchNo ? ` · batch #${f.batchNo}` : ''}: {f.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Kpi({ label, value, sub, tone: color = 'ink' }: { label: string; value: string; sub?: string; tone?: 'ink' | 'red' | 'green' | 'amber' | 'muted' }) {
  const text = color === 'red' ? 'text-red' : color === 'green' ? 'text-green' : color === 'amber' ? 'text-yellow' : color === 'muted' ? 'text-muted' : 'text-ink';
  return (
    <div className="rounded-xl border border-border px-3 py-2.5">
      <div className="text-[10px] font-medium uppercase tracking-widest text-label">{label}</div>
      <div className={`mt-0.5 text-xl font-bold tabular-nums ${text}`}>{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </div>
  );
}
