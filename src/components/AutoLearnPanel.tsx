/** Learn about every broker a client billed, hands-off: broker after broker, the next invoices of each. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Section } from '@/components/Section';
import { readBatchInvoice, type RuleBook } from '@/lib/batchReading';
import {
  crawlCarrier,
  DEFAULT_PER_BROKER,
  ledgerRow,
  PER_BROKER_CHOICES,
  ViaSupabaseError,
  type BrokerOutcome,
  type CrawlBroker,
  type CrawlFailure,
  type CrawlSteps,
} from '@/lib/autoLearn';
import { loadReads, saveReads } from '@/lib/autoLearnDb';
import { applyApprovals, approvalsFor } from '@/lib/autoConfirm';
import { sightingsFrom, type Sighting } from '@/lib/brokerKnowledge';
import { loadFacts, recordSightings } from '@/lib/brokerKnowledgeDb';
import { recordBrokers } from '@/lib/brokerList';
import { AutoTaughtList } from '@/components/AutoTaughtList';
import { useAutoTeaching } from '@/hooks/useAutoTeaching';
import { mergeCarrierBrokers, splitInvoices } from '@/lib/history';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import type { AutoApproval, PageSample } from '@/lib/learningTypes';
import { fetchCarrierBrokers, searchPortalInvoices, type PortalAccount, type PortalInvoice } from '@/lib/portalUpload';
import { recordExtractions } from '@/lib/extractionDb';
import { extractionOf, type ExtractionRow } from '@/lib/extractionRate';
import { recordSamples, samplesFrom } from '@/lib/rateConProfile';
import { brokerKey } from '@/lib/rateConRules';
import { ReadScansToggle } from '@/components/ReadScansToggle';
import { readScansSetting } from '@/lib/ocr';
import { readInvoiceFiles } from '@/lib/readInvoiceDocs';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
/** The most failures listed; the count goes on past it. */
const MOST_FAILURES = 200;

/** What is kept for each invoice until its batch of invoices is saved. */
interface Kept {
  batchNo: number;
  sightings: Sighting[];
  samples: PageSample[];
  /** What the reader got out of the rate con, for the extraction rate. */
  extraction: ExtractionRow;
}

const mark = (status: BrokerOutcome['status']) => (status === 'done' ? '✓' : status === 'partly' ? '!' : '✗');
const tone = (status: BrokerOutcome['status']) => (status === 'done' ? 'text-green' : status === 'partly' ? 'text-yellow' : 'text-red');

export function AutoLearnPanel({
  accounts,
  rules,
  invoiceLengths,
  onLearned,
  onRulesTaught,
}: {
  accounts: PortalAccount[];
  rules: RuleBook;
  /** Pages in each carrier's own invoice, by carrier key. */
  invoiceLengths: Record<string, number>;
  /** Called when a run ends, so the new findings can be loaded. */
  onLearned: () => Promise<void>;
  /** Called when rules were taught by the run, so they are loaded. */
  onRulesTaught?: () => Promise<void>;
}) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [perBroker, setPerBroker] = useState<number>(DEFAULT_PER_BROKER);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState<{ ended: string; message: string } | null>(null);
  const [brokerTotal, setBrokerTotal] = useState(0);
  const [now, setNow] = useState<{ index: number; broker: string; done: number; total: number } | null>(null);
  const [outcomes, setOutcomes] = useState<BrokerOutcome[]>([]);
  const [failures, setFailures] = useState<CrawlFailure[]>([]);
  const [failureCount, setFailureCount] = useState(0);
  const [passes, setPasses] = useState(0);
  const stop = useRef(false);
  /** The latest of what the run reads, so a rule taught during a long run is used. */
  const latest = useRef({ rules, invoiceLengths });
  latest.current = { rules, invoiceLengths };
  const auto = useAutoTeaching(() => latest.current.rules, onRulesTaught);
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );

  const account = accounts.find((a) => a.id === accountId);
  const invoicesRead = useMemo(() => outcomes.reduce((sum, o) => sum + o.read, 0), [outcomes]);
  const readable = useMemo(() => outcomes.reduce((sum, o) => sum + o.readable, 0), [outcomes]);
  /** What the automatic approval made a broker's own at the end of the last run. */
  const [approved, setApproved] = useState<AutoApproval[]>([]);
  const approvals = approved;

  const start = async () => {
    if (!account) return;
    setError(null);
    setEnded(null);
    setOutcomes([]);
    setApproved([]);
    setFailures([]);
    setFailureCount(0);
    setNow(null);
    setBrokerTotal(0);
    setStopping(false);
    stop.current = false;
    setRunning(true);
    auto.reset();
    const carrier = account.label;
    const steps: CrawlSteps<PortalInvoice, Kept> = {
      brokers: async () => {
        const brokers = mergeCarrierBrokers(await fetchCarrierBrokers(account.id)).map(({ name, invoices }) => ({ name, invoices }));
        // Every broker billed is listed on the Brokers tab, whether or not anything is learned about it.
        void recordBrokers(brokers.map((b) => b.name)).catch(() => {});
        return brokers;
      },
      ledger: () => loadReads(account.id),
      invoices: async (broker) => {
        const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: broker.name, lastYear: true });
        return splitInvoices(invoices, broker.name).paid;
      },
      learn: async (broker, invoice) => {
        // The broker search already returned the portal's load number, so only the documents are fetched.
        const { result, viaSupabase } = await readInvoiceFiles(account.id, { invoiceKey: invoice.invoiceKey, invoiceNo: invoice.invoiceNo }, { ocr: readScansSetting() });
        if (result.kind === 'failed') {
          // The documents went through Supabase even though they failed: still reported, so the run can stop.
          if (viaSupabase) throw new ViaSupabaseError(result.reason);
          throw new Error(result.reason);
        }
        const batchNo = Number(invoice.batchNo) || 0;
        const who = { accountId: account.id, invoiceKey: invoice.invoiceKey, brokerKey: brokerKey(broker.name), brokerName: broker.name, invoiceNo: invoice.invoiceNo, clientName: carrier };
        const length = latest.current.invoiceLengths[carrierKey(carrier)] ?? 1;
        if (result.kind === 'skipped') {
          return {
            viaSupabase,
            kept: { batchNo, sightings: [], samples: [], extraction: extractionOf(who, null) },
            read: ledgerRow({ accountId: account.id, invoice, brokerName: broker.name, carrierName: carrier, pages: null }),
          };
        }
        const pages = markInvoicePages(result.pages, length);
        const load = invoice.poId;
        const reading = readBatchInvoice(pages, broker.name, carrier, latest.current.rules, load, invoice.amount);
        auto.consider({ brokerName: broker.name, invoiceKey: invoice.invoiceKey, pages, reading, portalLoad: load, billed: invoice.amount });
        return {
          viaSupabase,
          kept: {
            batchNo,
            sightings: sightingsFrom({ pages, brokerName: broker.name, carrierName: carrier, portalLoad: load, reading }),
            samples: samplesFrom({ pages, brokerKey: brokerKey(broker.name), invoicePages: length, billedAmount: invoice.amount, portalLoad: load, names: [broker.name, carrier] }),
            extraction: extractionOf(who, reading),
          },
          read: ledgerRow({ accountId: account.id, invoice, brokerName: broker.name, carrierName: carrier, pages }),
        };
      },
      save: async (broker, learned) => {
        // What the facts need first: if they cannot be saved, the invoices stay unread and are tried again.
        const byBatch = new Map<number, { invoiceKey: number; sightings: Sighting[] }[]>();
        for (const { read, kept } of learned) {
          byBatch.set(kept.batchNo, [...(byBatch.get(kept.batchNo) ?? []), { invoiceKey: read.invoiceKey, sightings: kept.sightings }]);
        }
        for (const [batchNo, invoices] of byBatch) {
          await recordSightings({ accountId: account.id, label: carrier, batchNo }, invoices);
        }
        // Page samples and the broker list are extras: their failure does not hold the run back.
        // One call per invoice: the profile counts the invoices a phrase or layout was seen on.
        for (const l of learned) await recordSamples(l.kept.samples).catch(() => {});
        await recordExtractions(learned.map((l) => l.kept.extraction)).catch(() => {});
        await recordBrokers([broker.name]).catch(() => {});
        await saveReads(learned.map((l) => ({ ...l.read, batchNo: l.kept.batchNo })));
        // Where the portal's own figures sat on this broker's rate cons: saved as rules once enough invoices agree.
        await auto.flush();
      },
      // Nothing is approved while brokers are still being read: a domain that looks like one broker's own may turn
      // out to be on every broker's rate cons (a shared service), which only the later brokers show.
      approve: async () => [],
    };
    try {
      const result = await crawlCarrier(steps, {
        perBroker,
        atOnce: 2,
        stopped: () => stop.current,
        onBrokers: (brokers: CrawlBroker[]) => setBrokerTotal(brokers.length),
        onProgress: ({ brokerIndex, broker, done, total }) => setNow({ index: brokerIndex, broker: broker.name, done, total }),
        onFailure: (failure) => {
          setFailureCount((n) => n + 1);
          setFailures((list) => (list.length < MOST_FAILURES ? [...list, failure] : list));
        },
        onBroker: (outcome) => setOutcomes((list) => [outcome, ...list]),
      });
      setEnded(result);
      setPasses((n) => n + 1);
      if (result.ended === 'finished') {
        // Every broker has been read: now the domains that are on nearly all of a broker's paid invoices, and
        // on no other broker's, are approved. Fresh facts, in case a person rejected one meanwhile.
        try {
          setApproved(await applyApprovals(approvalsFor(await loadReads(account.id), await loadFacts(), carrier)));
        } catch (err) {
          setError(`Every broker was read, but the automatic approval could not run: ${err instanceof Error ? err.message : 'unknown error'}`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not learn from this client');
    }
    setNow(null);
    setRunning(false);
    setStopping(false);
    await onLearned().catch(() => {});
  };

  const again = passes > 0;
  const failed = failureCount;

  return (
    <div className="space-y-4">
      <Section title="Auto-learn from a client">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Pick a client. It goes through every broker the client billed in the last year, busiest first, reads the next paid invoices of
            each one, learns the brokers&rsquo; domains and rate con layouts, and moves on by itself. When every broker has been read, a domain
            that is on at least 8 and 80% of one broker&rsquo;s paid invoices, and on no other broker&rsquo;s, is approved automatically
            (marked &ldquo;auto&rdquo; on the Brokers tab, where you can reject it). If you stop the run early nothing is approved yet.
            Everything else waits on the Brokers tab.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[240px] max-w-[360px] flex-1">
              <label className={labelClass} htmlFor="auto-client">Client</label>
              <select
                id="auto-client"
                value={accountId}
                disabled={running}
                onChange={(e) => {
                  setAccountId(Number(e.target.value));
                  setPasses(0);
                  setOutcomes([]);
                  setEnded(null);
                }}
                className={inputClass}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-[200px]">
              <label className={labelClass} htmlFor="auto-per">Paid invoices per broker</label>
              <select
                id="auto-per"
                value={perBroker}
                disabled={running}
                onChange={(e) => setPerBroker(Number(e.target.value))}
                className={inputClass}
              >
                {PER_BROKER_CHOICES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ReadScansToggle disabled={running} />
            <button type="button" disabled={running || !account} onClick={() => void start()} className="btn-primary px-5 py-2 text-sm">
              {again ? `Read the next ${perBroker} per broker` : 'Start'}
            </button>
            {running && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => {
                  stop.current = true;
                  setStopping(true);
                }}
                className="border border-border px-3 py-2 text-xs text-muted2 hover:border-red hover:text-red"
              >
                {stopping ? 'Stopping after the invoices being read…' : 'Stop'}
              </button>
            )}
          </div>
          <p className="text-xs text-yellow">
            The run only goes on while this page stays open. Leaving the page or closing the tab ends it; what was read is already saved,
            and the next run carries on from there. Other tabs of this page are fine.
          </p>
          {error && <p className="text-sm text-red">{error}</p>}
          {ended && (
            <p className={`text-sm ${ended.ended === 'supabase' || ended.ended === 'save' ? 'text-red' : 'text-ink'}`}>{ended.message}</p>
          )}
          {running && (
            <p className="text-xs tabular-nums text-ink">
              {now
                ? `Broker ${now.index + 1} of ${brokerTotal}: ${now.broker}${now.total ? ` · invoice ${Math.min(now.done + 1, now.total)} of ${now.total}` : ' · looking for its paid invoices'}`
                : 'Listing the brokers this client billed…'}
            </p>
          )}
        </div>
      </Section>

      {(outcomes.length > 0 || running) && (
        <Section title="This run" count={`${outcomes.length} of ${brokerTotal || '…'} brokers`} noPadding>
          <p className="border-b border-border px-4 py-2 text-xs text-muted">
            {outcomes.length} of {brokerTotal || '…'} brokers done · {invoicesRead} invoices read · {readable} with a rate con that could be read
            · {approvals.length} domain{approvals.length === 1 ? '' : 's'} approved automatically · {failed} failed
          </p>
          <ul className="max-h-[360px] overflow-y-auto">
            {outcomes.map((o) => (
              <li key={o.broker.name} className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className={tone(o.status)}>{mark(o.status)}</span>
                <span className="font-semibold text-ink">{o.broker.name}</span>
                <span className="tabular-nums text-muted">
                  {o.read} read · {o.readable} readable
                  {o.alreadyRead > 0 ? ` · ${o.alreadyRead} read before` : ''}
                </span>
                <span className="text-muted">
                  {o.domains.length ? `domains: ${o.domains.join(', ')}` : o.read > 0 ? 'no domains seen' : ''}
                </span>
                {o.approved.length > 0 && (
                  <span className="text-green">approved: {o.approved.map((a) => `${a.domain} (${a.invoices} of ${a.of})`).join(', ')}</span>
                )}
                {o.message && <span className={o.status === 'done' ? 'text-muted' : 'text-red'}>{o.message}</span>}
              </li>
            ))}
          </ul>
          <AutoTaughtList items={auto.taught} />
        </Section>
      )}

      {approvals.length > 0 && (
        <Section title="Approved automatically" count={String(approvals.length)} noPadding>
          <ul>
            {approvals.map((a) => (
              <li key={`${a.brokerKey}:${a.domain}`} className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className="font-semibold text-ink">{a.brokerName}</span>
                <span className="text-green">{a.domain}</span>
                <span className="tabular-nums text-muted">
                  on {a.invoices} of {a.of} paid invoices
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {failureCount > 0 && (
        <Section title="Failures" count={String(failureCount)} noPadding>
          <ul className="max-h-[240px] overflow-y-auto">
            {failures.map((f, index) => (
              <li key={index} className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className="font-semibold text-ink">{f.broker}</span>
                {f.invoiceNo && <span className="tabular-nums text-muted">invoice {f.invoiceNo}</span>}
                <span className="text-red">{f.reason}</span>
              </li>
            ))}
            {failureCount > failures.length && (
              <li className="px-4 py-1.5 text-xs text-muted">…and {failureCount - failures.length} more</li>
            )}
          </ul>
          <p className="border-t border-border px-4 py-2 text-xs text-muted">A failed invoice is not marked as read, so the next run tries it again.</p>
        </Section>
      )}
    </div>
  );
}
