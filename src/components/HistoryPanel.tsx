/** Compare a broker's open invoices for a client with the ones already paid, and teach where to look. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { openPopup } from '@/components/PopupWindow';
import { Section } from '@/components/Section';
import { StatCard } from '@/components/StatCard';
import { TeachModal } from '@/components/TeachModal';
import { readBatchInvoice, withLogos, type Reading, type RuleBook } from '@/lib/batchReading';
import { findPageDomains } from '@/lib/brokerDomains';
import {
  describeShape,
  isCarriersDomain,
  sightingsFrom,
  trustedDomains,
  type BrokerFact,
  type Sighting,
} from '@/lib/brokerKnowledge';
import { recordSightings } from '@/lib/brokerKnowledgeDb';
import { recordBrokers } from '@/lib/brokerList';
import {
  compare,
  mergeCarrierBrokers,
  PAID_MONTHS,
  SEARCH_LIMIT,
  splitInvoices,
  summarise,
  type Evidence,
  type Finding,
} from '@/lib/history';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { matchLogos, type BrokerLogo } from '@/lib/logoMatch';
import {
  fetchCarrierBrokers,
  fetchInvoiceDocuments,
  searchPortalInvoices,
  type CarrierBroker,
  type PortalAccount,
  type PortalInvoice,
} from '@/lib/portalUpload';
import { valuePages } from '@/lib/rateCon';
import { brokerKey, ruleDomains } from '@/lib/rateConRules';
import type { LabelExample } from '@/lib/pageLabels';
import { bytesOf, drawLogoPages, readInvoiceFiles, type InvoiceRead } from '@/lib/readInvoiceDocs';

const inputClass = 'w-full border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const th = 'px-3 py-1.5 text-left text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const HOW_MANY = [10, 25, 50, 100];
/** Open invoices checked in one go. */
const MOST_OPEN = 50;
const AT_ONCE = 3;

/** An invoice's documents are kept, so what is taught applies at once without fetching them again. */
interface Looked {
  invoice: PortalInvoice;
  documents: InvoiceRead;
}

interface Result {
  broker: string;
  accountId: number;
  carrier: string;
  paid: Looked[];
  open: Looked[];
  /** How many there are, which can be more than were read. */
  totals: { paid: number; open: number; older: number };
  /** The search was cut off, so some invoices are missing. */
  limited: boolean;
  /** Stopped by the person before everything was read. */
  stopped: boolean;
}

type LogosFound = Awaited<ReturnType<typeof matchLogos>>;

/** What one invoice's text shows with the rules and invoice length as they stand. */
function examine(
  looked: Looked,
  context: { broker: string; carrier: string; rules: RuleBook; invoicePages: number }
): { evidence: Evidence; reading: Reading | null; sightings: Sighting[] } {
  const { invoice, documents } = looked;
  const { broker, carrier, rules, invoicePages } = context;
  const pages = documents.kind === 'doc' ? markInvoicePages(documents.pages, invoicePages) : [];
  const rateCon = valuePages(pages);
  const reading = documents.kind === 'doc' ? readBatchInvoice(pages, broker, carrier, rules, invoice.poId, invoice.amount) : null;
  return {
    reading,
    sightings:
      documents.kind === 'doc'
        ? sightingsFrom({ pages, brokerName: broker, carrierName: carrier, portalLoad: invoice.poId, reading })
        : [],
    evidence: {
      invoiceKey: invoice.invoiceKey,
      invoiceNo: invoice.invoiceNo,
      load: invoice.poId,
      why: rateCon.length > 0 ? undefined : documents.kind === 'failed' ? 'download' : pages.length > 1 ? 'scan' : 'none',
      read: rateCon.length > 0,
      domains: findPageDomains(rateCon).filter((d) => !isCarriersDomain(d.domain, broker, carrier)),
      logo: null,
      amount: rateCon.length > 0 ? { billed: invoice.amount, read: reading?.rateCon.amount ?? null } : undefined,
    },
  };
}

export function HistoryPanel({
  accounts,
  rules,
  facts,
  logos,
  invoiceLengths,
  onFound,
  onManage,
  onRulesChanged,
  onLogosChanged,
  labelExamples,
  onLabelsChanged,
  onInvoicePages,
}: {
  accounts: PortalAccount[];
  rules: RuleBook;
  facts: BrokerFact[];
  logos: BrokerLogo[];
  invoiceLengths: Record<string, number>;
  /** Called after domains were sent to the Brokers tab. */
  onFound: () => Promise<void>;
  /** Open the Brokers tab on this broker. */
  onManage: (broker: string) => void;
  onRulesChanged: () => Promise<void>;
  onLogosChanged: () => Promise<void>;
  labelExamples: LabelExample[];
  onLabelsChanged: () => Promise<void>;
  onInvoicePages: (carrier: string, pages: number) => Promise<void>;
}) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [broker, setBroker] = useState('');
  const [howMany, setHowMany] = useState(25);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  /** Other broker names a search turned up, to pick from. */
  const [others, setOthers] = useState<string[]>([]);
  /** The invoice open for teaching, and the browser window it is in (null when blocked). */
  const [teaching, setTeaching] = useState<{ key: number; popup: Window | null } | null>(null);
  /** The saved logos seen on each invoice. */
  const [logosOn, setLogosOn] = useState<Record<number, LogosFound>>({});
  /** Goes up whenever a run is replaced, so late answers are dropped. */
  const run = useRef(0);
  /** Set by Stop: no more invoices are started, and what was read is shown. */
  const stop = useRef(false);
  useEffect(
    () => () => {
      run.current += 1;
    },
    []
  );
  const running = searching || progress != null;

  // The brokers this client billed in the last year: the only ones suggested, as it has not worked with the rest.
  const [worked, setWorked] = useState<{ accountId: number; brokers: CarrierBroker[] | null; error: string | null } | null>(null);
  useEffect(() => {
    if (accountId === '') return;
    let replaced = false;
    setWorked({ accountId, brokers: null, error: null });
    fetchCarrierBrokers(accountId)
      .then((list) => !replaced && setWorked({ accountId, brokers: mergeCarrierBrokers(list), error: null }))
      .catch((err) => !replaced && setWorked({ accountId, brokers: [], error: err instanceof Error ? err.message : 'Search failed' }));
    return () => {
      replaced = true;
    };
  }, [accountId]);
  const suggested = worked?.accountId === accountId ? worked : null;

  const key = result ? brokerKey(result.broker) : '';
  const invoicePages = result ? (invoiceLengths[carrierKey(result.carrier)] ?? 1) : 1;

  // Drawing and comparing pictures takes a moment, so logos are looked for after the results are up, one invoice
  // at a time, and only for a broker with a saved logo. Each drawing is let go once compared.
  useEffect(() => {
    setLogosOn({});
    const saved = logos.filter((l) => l.brokerKey === key);
    if (!result || saved.length === 0) return;
    let replaced = false;
    void (async () => {
      for (const { invoice, documents } of [...result.open, ...result.paid]) {
        if (documents.kind !== 'doc') continue;
        const pages = markInvoicePages(documents.pages, invoicePages);
        let found: LogosFound;
        try {
          const drawn = await drawLogoPages(
            result.accountId,
            { invoiceKey: invoice.invoiceKey, invoiceNo: invoice.invoiceNo },
            documents.pages
          );
          // The carrier's own invoice pages are not searched, as its logo may be on them.
          const searched = drawn.filter((l) => !pages.some((p) => p.invoice && p.file === l.file && p.page === l.page)).slice(0, 4);
          if (searched.length === 0) continue;
          found = await matchLogos(searched, saved, { key, namedInText: true });
        } catch {
          // Without the pages this invoice's logo stays unchecked.
          continue;
        }
        if (replaced) return;
        setLogosOn((current) => ({ ...current, [invoice.invoiceKey]: found }));
      }
    })();
    return () => {
      replaced = true;
    };
  }, [result, logos, key, invoicePages]);

  const check = async (name: string) => {
    const account = accounts.find((a) => a.id === accountId);
    if (!account || !name.trim()) return;
    const mine = ++run.current;
    stop.current = false;
    setBroker(name);
    setError(null);
    setNotice(null);
    setResult(null);
    setTeaching(null);
    setOthers([]);
    setProgress(null);
    setSearching(true);
    try {
      const { invoices } = await searchPortalInvoices({
        accountId: account.id,
        debtorName: name.trim(),
        lastYear: true,
      });
      if (mine !== run.current) return;
      setSearching(false);
      const split = splitInvoices(invoices, name);
      setOthers(split.others);
      if (split.paid.length + split.open.length === 0) {
        setNotice(
          split.others.length
            ? 'No invoice is billed to exactly that name. Pick one of the brokers found:'
            : `The portal has no invoice for ${account.label} billed to that name.`
        );
        return;
      }
      const brokerName = (split.paid[0] ?? split.open[0]).debtorName;
      const paid = split.paid.slice(0, howMany);
      const open = split.open.slice(0, MOST_OPEN);

      const look = async (invoice: PortalInvoice): Promise<Looked> => {
        const { result: documents } = await readInvoiceFiles(
          account.id,
          { invoiceKey: invoice.invoiceKey, invoiceNo: invoice.invoiceNo },
          { keepScans: true }
        );
        return { invoice, documents };
      };

      // Open invoices first: they are what is being checked, so stopping early keeps them.
      const queue = [...open, ...paid];
      const done: Looked[] = [];
      let cursor = 0;
      setProgress({ done: 0, total: queue.length });
      const worker = async () => {
        while (mine === run.current && !stop.current && cursor < queue.length) {
          const looked = await look(queue[cursor++]);
          if (mine !== run.current) return;
          done.push(looked);
          setProgress({ done: done.length, total: queue.length });
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      if (mine !== run.current) return;
      const inOrder = (list: PortalInvoice[]) =>
        list.flatMap((invoice) => done.find((d) => d.invoice.invoiceKey === invoice.invoiceKey) ?? []);
      const next: Result = {
        broker: brokerName,
        accountId: account.id,
        carrier: account.label,
        paid: inOrder(paid),
        open: inOrder(open),
        totals: { paid: split.paid.length, open: split.open.length, older: split.older },
        limited: invoices.length >= SEARCH_LIMIT,
        stopped: done.length < queue.length,
      };
      setResult(next);
      setProgress(null);

      // What paid invoices showed goes to the Brokers tab, still waiting for a person to approve it.
      try {
        const batches = new Map<number, Looked[]>();
        for (const looked of next.paid) {
          const batchNo = Number(looked.invoice.batchNo) || 0;
          batches.set(batchNo, [...(batches.get(batchNo) ?? []), looked]);
        }
        const context = {
          broker: brokerName,
          carrier: account.label,
          rules,
          invoicePages: invoiceLengths[carrierKey(account.label)] ?? 1,
        };
        for (const [batchNo, list] of batches) {
          await recordSightings(
            { accountId: account.id, batchNo, label: account.label },
            list.map((l) => ({ invoiceKey: l.invoice.invoiceKey, sightings: examine(l, context).sightings }))
          );
        }
        await recordBrokers([brokerName]).catch(() => {});
        await onFound();
      } catch (err) {
        if (mine === run.current) {
          setNotice(`The findings were not saved to Brokers: ${err instanceof Error ? err.message : 'could not save'}`);
        }
      }
    } catch (err) {
      if (mine === run.current) {
        setError(err instanceof Error ? err.message : 'The check failed');
        setProgress(null);
      }
    } finally {
      if (mine === run.current) setSearching(false);
    }
  };

  // Reading text is the costly part, so it is not repeated as each logo answer arrives.
  const textRead = useMemo(() => {
    if (!result) return null;
    const one = (looked: Looked) => ({
      ...looked,
      ...examine(looked, { broker: result.broker, carrier: result.carrier, rules, invoicePages }),
    });
    return { paid: result.paid.map(one), open: result.open.map(one) };
  }, [result, rules, invoicePages]);
  const examined = useMemo(() => {
    if (!result || !textRead) return null;
    const withLogo = (looked: (typeof textRead.paid)[number]) => {
      const found = logosOn[looked.invoice.invoiceKey];
      if (!found) return looked;
      return {
        ...looked,
        reading: looked.reading && withLogos(looked.reading, found, result.broker),
        evidence: { ...looked.evidence, logo: found.length > 0 },
      };
    };
    return { paid: textRead.paid.map(withLogo), open: textRead.open.map(withLogo) };
  }, [result, textRead, logosOn]);

  const history = examined
    ? summarise(
        examined.paid.map((p) => p.evidence),
        examined.paid.map((p) => p.invoice.poId)
      )
    : null;
  const approved = result ? trustedDomains(result.broker, facts, ruleDomains(rules[key]?.domain)) : [];
  const rejected = facts.filter((f) => f.kind === 'domain' && f.brokerKey === key && f.status === 'rejected').map((f) => f.value);
  const weight = (findings: Finding[]) => (findings.some((f) => f.tone === 'bad') ? 2 : findings.length ? 1 : 0);
  const compared =
    examined && history
      ? examined.open
          .map((looked) => ({
            ...looked,
            findings: [
              ...looked.evidence.domains
                .filter((d) => rejected.includes(d.domain))
                .map((d): Finding => ({ tone: 'bad', text: `${d.domain} was rejected in Brokers` })),
              ...compare(looked.evidence, history, approved),
            ],
          }))
          .sort((a, b) => weight(b.findings) - weight(a.findings))
      : [];
  const flagged = compared.filter((c) => c.findings.length > 0).length;
  /** How the paid invoices that gave no rate con text divide by cause, to show what is wrong. */
  const paidUnread = (why: 'download' | 'scan' | 'none') => examined?.paid.filter((p) => p.evidence.why === why).length ?? 0;
  const stateOf = (domain: string) =>
    approved.includes(domain)
      ? { text: '✓ Approved', tone: 'text-green' }
      : rejected.includes(domain)
        ? { text: '✗ Rejected', tone: 'text-red' }
        : { text: 'Not approved', tone: 'text-yellow' };
  const taught =
    teaching && examined ? [...examined.open, ...examined.paid].find((l) => l.invoice.invoiceKey === teaching.key) : undefined;

  const taughtDocuments = taught?.documents;
  const taughtPages = useMemo(
    () => (taughtDocuments?.kind === 'doc' ? markInvoicePages(taughtDocuments.pages, invoicePages) : []),
    [taughtDocuments, invoicePages]
  );

  /** Opens the teach window on an invoice that has pages after its first. */
  const teachButton = ({ invoice, documents }: Looked) =>
    documents.kind === 'doc' && documents.pages.length > 1 ? (
      <button
        type="button"
        aria-label={`Teach with invoice ${invoice.invoiceNo}`}
        // The window is opened in the click itself, or the browser may block it.
        onClick={() => setTeaching({ key: invoice.invoiceKey, popup: openPopup() })}
        className="border border-border px-2 py-0.5 text-xs text-accent hover:border-accent"
      >
        Teach
      </button>
    ) : null;

  const logoMark = (logo: boolean | null) =>
    logo == null ? <span className="text-muted">—</span> : logo ? <span className="text-green">✓</span> : <span className="text-yellow">✗</span>;

  return (
    <div className="space-y-4">
      <div className="panel-surface">
        <form
          className="flex flex-wrap items-end gap-3 px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void check(broker);
          }}
        >
          <div className="min-w-[200px] flex-1 sm:max-w-[300px]">
            <label className={labelClass} htmlFor="history-client">Client</label>
            <select id="history-client" value={accountId} disabled={running} onChange={(e) => setAccountId(Number(e.target.value))} className={inputClass}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[200px] flex-1 sm:max-w-[320px]">
            <label className={labelClass} htmlFor="history-broker">Broker</label>
            <input
              id="history-broker"
              list="history-brokers"
              value={broker}
              disabled={running}
              onChange={(e) => setBroker(e.target.value)}
              placeholder="Name as in the portal"
              className={inputClass}
            />
            <datalist id="history-brokers">
              {suggested?.brokers?.map((b) => (
                <option key={b.name} value={b.name} label={`${b.invoices} invoice${b.invoices === 1 ? '' : 's'}`} />
              ))}
            </datalist>
            <p className="mt-1 text-[11px] text-muted" aria-live="polite">
              {!suggested || suggested.brokers === null
                ? 'Looking up the brokers this client billed in the last year…'
                : suggested.error
                  ? `Could not list this client's brokers (${suggested.error}). You can still type a name.`
                  : suggested.brokers.length === 0
                    ? 'This client has no invoices in the last year.'
                    : `${suggested.brokers.length} broker${suggested.brokers.length === 1 ? '' : 's'} billed in the last year. Pick one or type a name.`}
            </p>
          </div>
          <div className="w-[150px]">
            <label className={labelClass} htmlFor="history-count">Paid to read</label>
            <select id="history-count" value={howMany} disabled={running} onChange={(e) => setHowMany(Number(e.target.value))} className={inputClass}>
              {HOW_MANY.map((n) => (
                <option key={n} value={n}>
                  Latest {n}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" disabled={running || accountId === '' || !broker.trim()} className="btn-primary px-5 py-2 text-sm">
            {searching ? 'Searching…' : 'Check history'}
          </button>
        </form>
        {progress && (
          <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-xs text-muted">
            <span className="tabular-nums">
              Reading {progress.done} of {progress.total}…
            </span>
            <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} aria-label="Invoices read">
              <div className="progress-fill progress-fill--default" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </div>
            <button
              type="button"
              onClick={() => {
                stop.current = true;
              }}
              title="Finish the invoices being read, then show the results so far"
              className="border border-border px-3 py-1 text-xs text-muted2 hover:border-red hover:text-red"
            >
              Stop
            </button>
          </div>
        )}
      </div>

      {error && <p className="bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>}
      {notice && <p className="border border-border px-3 py-2 text-sm text-yellow">{notice}</p>}
      {!result && others.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {others.map((name) => (
            <button key={name} type="button" disabled={running} onClick={() => void check(name)} className="border border-border px-3 py-1 text-xs text-accent hover:border-accent">
              {name}
            </button>
          ))}
        </div>
      )}

      {result && examined && history && (
        <>
          {result.limited && (
            <p role="alert" className="bg-tag-overdue px-4 py-3 text-sm text-tag-overdue-fg">
              ⚠ This broker has more invoices than one search returns ({SEARCH_LIMIT}). Some are missing here, possibly
              open ones. Check the counts against the portal.
            </p>
          )}
          {result.stopped && (
            <p className="border border-border px-3 py-2 text-sm text-yellow">Stopped early: only part of the invoices were read.</p>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <StatCard
              label="Paid invoices"
              value={result.totals.paid}
              sub={[
                `${history.read} rate cons read`,
                paidUnread('download') ? `${paidUnread('download')} failed to download` : '',
                paidUnread('scan') ? `${paidUnread('scan')} scans` : '',
                paidUnread('none') ? `${paidUnread('none')} with no rate con` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            />
            <StatCard label="Open invoices" value={result.totals.open} sub={`${compared.length} compared`} />
            <StatCard label="Differ from paid" value={flagged} sub="open invoices to look at" valueClassName={flagged ? 'text-red' : 'text-green'} />
          </div>
          <p className="text-xs text-muted">
            Paid means no balance is left in the portal, and only the last {PAID_MONTHS} months count
            {result.totals.older > 0 && ` (${result.totals.older} older paid invoice${result.totals.older === 1 ? ' is' : 's are'} left out)`}. Press Teach on any invoice to show where the amount, load #,
            stops or logo are; every invoice here is read again at once.
          </p>

          <Section title={`Usual on paid invoices · ${result.broker}`}>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-2">
                <div className={labelClass}>Email domains</div>
                {history.domains.length === 0 && <p className="text-xs text-muted">None found on the paid rate cons.</p>}
                <ul className="divide-y divide-border">
                  {history.domains.map((d) => (
                    <li key={d.value} className="flex flex-wrap items-baseline gap-x-3 py-1 text-xs">
                      <span className="break-all font-mono text-ink">{d.value}</span>
                      <span className="tabular-nums text-muted" title={`For example invoice ${d.example}`}>
                        {d.invoices} of {history.read}
                      </span>
                      <span className={stateOf(d.value).tone}>{stateOf(d.value).text}</span>
                    </li>
                  ))}
                </ul>
                <button type="button" onClick={() => onManage(result.broker)} className="mt-1 text-xs text-accent underline">
                  Approve domains in Brokers
                </button>
              </div>
              <div className="space-y-3">
                <div>
                  <div className={labelClass}>Amount</div>
                  <p className="text-xs text-ink">
                    Read on {history.amounts.read} of {history.read} paid
                    <span className="text-muted"> · {history.amounts.matching} equal to the billing</span>
                  </p>
                </div>
                <div>
                  <div className={labelClass}>Load # format</div>
                  {history.formats.length === 0 && <p className="text-xs text-muted">No load numbers.</p>}
                  {history.formats.slice(0, 4).map((f) => (
                    <div key={f.value} className="text-xs text-ink">
                      {describeShape(f.value)} <span className="text-muted">· {f.invoices} paid, e.g. {f.example}</span>
                    </div>
                  ))}
                </div>
                <div>
                  <div className={labelClass}>Logo</div>
                  <p className="text-xs text-ink">
                    {!logos.some((l) => l.brokerKey === key)
                      ? 'None saved yet. Press Teach and mark it under Broker.'
                      : history.logo.checked
                        ? `Found on ${history.logo.seen} of ${history.logo.checked} paid`
                        : 'Looking…'}
                  </p>
                </div>
              </div>
            </div>
          </Section>

          <Section title="Open invoices compared" count={compared.length} noPadding>
            {compared.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted">
                {result.totals.open ? 'Stopped before an open invoice was read.' : 'Nothing is open for this broker.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                {history.read === 0 && (
                  <p className="px-4 py-2 text-xs text-yellow">No paid rate con could be read, so domains cannot be compared.</p>
                )}
                <table className="w-full min-w-[720px] text-xs" data-no-sort>
                  <thead>
                    <tr className="border-b border-border bg-surface">
                      {['Invoice', 'Date', 'Load #', 'Billed', 'Compared with paid', ''].map((h, i) => (
                        <th key={i} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {compared.map((looked) => (
                      <tr key={looked.invoice.invoiceKey} className="row-hover border-b border-border align-top last:border-b-0">
                        <td className="px-3 py-1.5 font-semibold text-ink">#{looked.invoice.invoiceNo}</td>
                        <td className="px-3 py-1.5 tabular-nums text-muted">{looked.invoice.invoiceDate ?? ''}</td>
                        <td className="px-3 py-1.5 tabular-nums text-ink">{looked.invoice.poId}</td>
                        <td className="px-3 py-1.5 tabular-nums text-ink">{money(looked.invoice.amount)}</td>
                        <td className="px-3 py-1.5">
                          {looked.findings.length === 0 ? (
                            <Badge variant="ok">✓ Like paid invoices</Badge>
                          ) : (
                            looked.findings.map((f) => (
                              <div key={f.text} className={`break-words ${f.tone === 'bad' ? 'font-semibold text-red' : 'text-yellow'}`}>
                                {f.tone === 'bad' ? '✗' : '!'} {f.text}
                              </div>
                            ))
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-right">{teachButton(looked)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          {examined.paid.length > 0 && (
            <Section title="Paid invoices read" count={examined.paid.length} noPadding>
              <div className="max-h-[420px] overflow-auto">
                <table className="w-full min-w-[720px] text-xs" data-no-sort>
                  <thead>
                    <tr className="border-b border-border bg-surface">
                      {['Invoice', 'Load #', 'Billed', 'Amount on RC', 'Email domains', 'Logo', ''].map((h, i) => (
                        <th key={i} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {examined.paid.map((looked) => {
                      const { evidence } = looked;
                      const amount = evidence.amount;
                      return (
                        <tr key={looked.invoice.invoiceKey} className="row-hover border-b border-border align-top last:border-b-0">
                          <td className="px-3 py-1.5 font-semibold text-ink">#{looked.invoice.invoiceNo}</td>
                          <td className="px-3 py-1.5 tabular-nums text-ink">{looked.invoice.poId}</td>
                          <td className="px-3 py-1.5 tabular-nums text-ink">{money(looked.invoice.amount)}</td>
                          <td className="px-3 py-1.5 tabular-nums">
                            {!amount ? (
                              <span className="text-muted">
                                {evidence.why === 'download' ? 'Download failed' : evidence.why === 'scan' ? 'Scan' : 'No rate con'}
                              </span>
                            ) : amount.read == null ? (
                              <span className="text-yellow">Not found</span>
                            ) : Math.round(amount.read * 100) === Math.round(amount.billed * 100) ? (
                              <span className="text-green">✓ {money(amount.read)}</span>
                            ) : (
                              <span className="text-yellow">≠ {money(amount.read)}</span>
                            )}
                          </td>
                          <td className="break-all px-3 py-1.5 font-mono text-ink">{evidence.domains.map((d) => d.domain).join(', ')}</td>
                          <td className="px-3 py-1.5">{logoMark(evidence.logo)}</td>
                          <td className="px-3 py-1.5 text-right">{teachButton(looked)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
        </>
      )}

      {result && teaching && taught?.documents.kind === 'doc' && (
        <TeachModal
          key={teaching.key}
          broker={result.broker}
          carrier={result.carrier}
          invoicePages={invoicePages}
          onInvoicePages={(pages) => onInvoicePages(result.carrier, pages)}
          portalLoad={taught.invoice.poId}
          billedAmount={taught.invoice.amount}
          invoiceNo={taught.invoice.invoiceNo}
          pages={taughtPages}
          reading={taught.reading ?? undefined}
          rules={rules}
          loadFile={async (name) => {
            const files = await fetchInvoiceDocuments({
              accountId: result.accountId,
              invoice: { invoiceKey: taught.invoice.invoiceKey, invoiceNo: taught.invoice.invoiceNo },
              want: (f) => f.file_name === name,
              reuse: true,
            });
            const blob = files.find((f) => f.file_name === name)?.blob;
            if (!blob) throw new Error('That file is no longer on the invoice.');
            return bytesOf(blob);
          }}
          onChanged={onRulesChanged}
          logos={logos.filter((l) => l.brokerKey === key)}
          onLogosChanged={onLogosChanged}
          labelExamples={labelExamples}
          onLabelsChanged={onLabelsChanged}
          popup={teaching.popup}
          onClose={() => setTeaching(null)}
        />
      )}
    </div>
  );
}
