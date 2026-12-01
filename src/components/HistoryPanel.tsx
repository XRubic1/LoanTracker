/** Compare a broker's open invoices for a client with the ones already paid. */
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { Section } from '@/components/Section';
import { StatCard } from '@/components/StatCard';
import { readBatchInvoice, type RuleBook } from '@/lib/batchReading';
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
import { recordBrokers, type KnownBroker } from '@/lib/brokerList';
import { compare, SEARCH_LIMIT, splitInvoices, summarise, type Evidence, type Finding, type History } from '@/lib/history';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { matchLogos, type BrokerLogo } from '@/lib/logoMatch';
import { searchPortalInvoices, type PortalAccount, type PortalInvoice } from '@/lib/portalUpload';
import { valuePages } from '@/lib/rateCon';
import { brokerKey, ruleDomains } from '@/lib/rateConRules';
import { readInvoiceFiles } from '@/lib/readInvoiceDocs';

const inputClass = 'w-full border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const HOW_MANY = [10, 25, 50, 100];
/** Open invoices checked in one go. */
const MOST_OPEN = 50;
const AT_ONCE = 3;

interface Looked {
  invoice: PortalInvoice;
  evidence: Evidence;
  sightings: Sighting[];
}

interface Result {
  broker: string;
  paid: Looked[];
  open: Looked[];
  /** How many there are, which can be more than were read. */
  totals: { paid: number; open: number };
  /** The search was cut off, so some invoices are missing. */
  limited: boolean;
  /** Stopped by the person before everything was read. */
  stopped: boolean;
}

export function HistoryPanel({
  accounts,
  brokers,
  rules,
  facts,
  logos,
  invoiceLengths,
  onFound,
  onManage,
}: {
  accounts: PortalAccount[];
  /** Brokers to suggest while typing. */
  brokers: KnownBroker[];
  rules: RuleBook;
  facts: BrokerFact[];
  logos: BrokerLogo[];
  invoiceLengths: Record<string, number>;
  /** Called after domains were sent to the Brokers tab. */
  onFound: () => Promise<void>;
  /** Open the Brokers tab on this broker. */
  onManage: (broker: string) => void;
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

  const check = async (name: string) => {
    const account = accounts.find((a) => a.id === accountId);
    if (!account || !name.trim()) return;
    const mine = ++run.current;
    stop.current = false;
    setBroker(name);
    setError(null);
    setNotice(null);
    setResult(null);
    setOthers([]);
    setProgress(null);
    setSearching(true);
    try {
      const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: name.trim() });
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
      const key = brokerKey(brokerName);
      const invoicePages = invoiceLengths[carrierKey(account.label)] ?? 1;
      const saved = logos.filter((l) => l.brokerKey === key);
      const paid = split.paid.slice(0, howMany);
      const open = split.open.slice(0, MOST_OPEN);

      const look = async (invoice: PortalInvoice): Promise<Looked> => {
        const { result: documents } = await readInvoiceFiles(
          account.id,
          { invoiceKey: invoice.invoiceKey, invoiceNo: invoice.invoiceNo },
          { logos: saved.length > 0 }
        );
        const evidence: Evidence = {
          failed: documents.kind === 'failed',
          invoiceKey: invoice.invoiceKey,
          invoiceNo: invoice.invoiceNo,
          load: invoice.poId,
          read: false,
          domains: [],
          logo: null,
        };
        let sightings: Sighting[] = [];
        const pages = documents.kind === 'doc' ? markInvoicePages(documents.pages, invoicePages) : [];
        if (documents.kind === 'doc') {
          const rateCon = valuePages(pages);
          evidence.read = rateCon.length > 0;
          evidence.domains = findPageDomains(rateCon).filter((d) => !isCarriersDomain(d.domain, brokerName, account.label));
          const reading = readBatchInvoice(pages, brokerName, account.label, rules, invoice.poId);
          sightings = sightingsFrom({ pages, brokerName: brokerName, carrierName: account.label, portalLoad: invoice.poId, reading });
        }
        if (saved.length > 0 && documents.kind !== 'failed' && documents.looks?.length) {
          // The carrier's own invoice pages are not searched, as its logo may be on them.
          const searched = documents.looks
            .filter((l) => !pages.some((p) => p.invoice && p.file === l.file && p.page === l.page))
            .slice(0, 4);
          evidence.logo = (await matchLogos(searched, saved, { key, namedInText: true })).length > 0;
        }
        return { invoice, evidence, sightings };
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
        paid: inOrder(paid),
        open: inOrder(open),
        totals: { paid: split.paid.length, open: split.open.length },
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
        for (const [batchNo, list] of batches) {
          await recordSightings(
            { accountId: account.id, batchNo, label: account.label },
            list.map((l) => ({ invoiceKey: l.invoice.invoiceKey, sightings: l.sightings }))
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

  const key = result ? brokerKey(result.broker) : '';
  const history: History | null = result
    ? summarise(
        result.paid.map((p) => p.evidence),
        result.paid.map((p) => p.invoice.poId)
      )
    : null;
  const approved = result ? trustedDomains(result.broker, facts, ruleDomains(rules[key]?.domain)) : [];
  const rejected = facts.filter((f) => f.kind === 'domain' && f.brokerKey === key && f.status === 'rejected').map((f) => f.value);
  const weight = (findings: Finding[]) => (findings.some((f) => f.tone === 'bad') ? 2 : findings.length ? 1 : 0);
  const compared =
    result && history
      ? result.open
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
  const paidFailed = result?.paid.filter((p) => p.evidence.failed).length ?? 0;
  const stateOf = (domain: string) =>
    approved.includes(domain)
      ? { text: '✓ Approved', tone: 'text-green' }
      : rejected.includes(domain)
        ? { text: '✗ Rejected', tone: 'text-red' }
        : { text: 'Not approved', tone: 'text-yellow' };
  const th = 'px-3 py-1.5 text-left text-[10px] font-medium uppercase tracking-widest text-label';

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
              {brokers.map((b) => (
                <option key={b.key} value={b.name} />
              ))}
            </datalist>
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

      {result && history && (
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
              sub={`${history.read} rate cons read${paidFailed ? ` · ${paidFailed} failed` : ''}`}
            />
            <StatCard label="Open invoices" value={result.totals.open} sub={`${compared.length} compared`} />
            <StatCard label="Differ from paid" value={flagged} sub="open invoices to look at" valueClassName={flagged ? 'text-red' : 'text-green'} />
          </div>
          <p className="text-xs text-muted">Paid means nothing is left owing in the portal.</p>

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
                    {history.logo.checked
                      ? `Found on ${history.logo.seen} of ${history.logo.checked} paid`
                      : 'No logo saved for this broker, so none was looked for.'}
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
                <table className="w-full min-w-[680px] text-xs" data-no-sort>
                  <thead>
                    <tr className="border-b border-border bg-surface">
                      {['Invoice', 'Date', 'Load #', 'Amount', 'Compared with paid'].map((h) => (
                        <th key={h} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {compared.map(({ invoice, findings }) => (
                      <tr key={invoice.invoiceKey} className="row-hover border-b border-border align-top last:border-b-0">
                        <td className="px-3 py-1.5 font-semibold text-ink">#{invoice.invoiceNo}</td>
                        <td className="px-3 py-1.5 tabular-nums text-muted">{invoice.invoiceDate ?? ''}</td>
                        <td className="px-3 py-1.5 tabular-nums text-ink">{invoice.poId}</td>
                        <td className="px-3 py-1.5 tabular-nums text-ink">{money(invoice.amount)}</td>
                        <td className="px-3 py-1.5">
                          {findings.length === 0 ? (
                            <Badge variant="ok">✓ Like paid invoices</Badge>
                          ) : (
                            findings.map((f) => (
                              <div key={f.text} className={`break-words ${f.tone === 'bad' ? 'font-semibold text-red' : 'text-yellow'}`}>
                                {f.tone === 'bad' ? '✗' : '!'} {f.text}
                              </div>
                            ))
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
