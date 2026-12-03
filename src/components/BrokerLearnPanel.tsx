/** Learn about brokers from a long list of batches. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Section } from '@/components/Section';
import { readBatchInvoice, type RuleBook } from '@/lib/batchReading';
import { sightingsFrom } from '@/lib/brokerKnowledge';
import { jobKey, learnBatches, parseBatchList, type BatchOutcome } from '@/lib/brokerLearn';
import { loadLearnedBatches, markBatchLearned, recordSightings } from '@/lib/brokerKnowledgeDb';
import { findPortalBatch, type PortalAccount, type PortalBatchInvoiceRow } from '@/lib/portalUpload';
import { recordBrokers } from '@/lib/brokerList';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { readScansSetting } from '@/lib/ocr';
import { readPortalInvoice } from '@/lib/readInvoiceDocs';
import { loadReads } from '@/lib/autoLearnDb';
import { recordExtractions } from '@/lib/extractionDb';
import { extractionOf } from '@/lib/extractionRate';
import { recordSamples, samplesFrom } from '@/lib/rateConProfile';
import { brokerKey } from '@/lib/rateConRules';
import { AutoTaughtList } from '@/components/AutoTaughtList';
import { useAutoTeaching } from '@/hooks/useAutoTeaching';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';

export function BrokerLearnPanel({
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
  const [text, setText] = useState('');
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [outcomes, setOutcomes] = useState<BatchOutcome[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [viaSupabase, setViaSupabase] = useState(false);
  /** Invoices read from the portal's merged PDF in this run. */
  const [fromMerged, setFromMerged] = useState(0);
  const stop = useRef(false);
  /** The latest rules, so one taught during a long run is used by the rest of it. */
  const latestRules = useRef(rules);
  latestRules.current = rules;
  const auto = useAutoTeaching(() => latestRules.current, onRulesTaught);
  /** The invoices auto learn has read, per client, loaded once per run. */
  const readByAuto = useRef(new Map<number, Promise<Set<number>>>());
  const readBefore = (accountId: number): Promise<Set<number>> => {
    let known = readByAuto.current.get(accountId);
    if (!known) {
      known = loadReads(accountId).then(
        (reads) => new Set(reads.map((r) => r.invoiceKey)),
        () => new Set<number>()
      );
      readByAuto.current.set(accountId, known);
    }
    return known;
  };
  useEffect(
    () => () => {
      stop.current = true;
    },
    []
  );

  const list = useMemo(() => parseBatchList(text, accounts, accountId === '' ? null : accountId), [text, accounts, accountId]);
  const running = now != null;

  const start = async () => {
    setError(null);
    setOutcomes([]);
    setSkipped(0);
    setFromMerged(0);
    stop.current = false;
    readByAuto.current.clear();
    auto.reset();
    setNow('Starting…');
    try {
      const done = await loadLearnedBatches();
      const jobs = again ? list.jobs : list.jobs.filter((job) => !done.has(jobKey(job)));
      setSkipped(list.jobs.length - jobs.length);
      setTotal(jobs.length);
      await learnBatches<PortalBatchInvoiceRow>(
        jobs,
        {
          invoices: async (job) => {
            const { invoices } = await findPortalBatch({ accountId: job.accountId, batchNo: String(job.batchNo) });
            // Every broker billed is listed on the Brokers tab, whether or not anything is learned about it.
            void recordBrokers(invoices.map((i) => i.customer)).catch(() => {});
            return invoices;
          },
          learn: async (job, row) => {
            const { result, portalLoad, loadFailed, viaSupabase } = await readPortalInvoice(job.accountId, row, { ocr: readScansSetting() });
            if (viaSupabase) setViaSupabase(true);
            if (result.portalMerged) setFromMerged((count) => count + 1);
            const invoiceKey = row.invoice_key;
            if (result.kind === 'failed') return { invoiceKey, sightings: [], failed: result.reason };
            const alreadyCounted = done.has(jobKey(job));
            if (result.kind === 'skipped') {
              const who = { accountId: job.accountId, invoiceKey, brokerKey: brokerKey(row.customer), brokerName: row.customer, invoiceNo: row.invoice_no, clientName: job.label };
              return { invoiceKey, sightings: [], empty: true, extraction: extractionOf(who, null) };
            }
            const pages = markInvoicePages(result.pages, invoiceLengths[carrierKey(job.label)] ?? 1);
            const reading = readBatchInvoice(pages, row.customer, job.label, latestRules.current, portalLoad, row.amount);
            auto.consider({ brokerName: row.customer, invoiceKey, pages, reading, portalLoad, billed: row.amount });
            const sightings = sightingsFrom({ pages, brokerName: row.customer, carrierName: job.label, portalLoad, reading });
            // The same figures auto learn keeps, so the rate con profile and the extraction rate fill from batches too.
            // Page samples are counted once per invoice: not again when the batch is learned again, and not for an
            // invoice auto learn has already read.
            const counted = alreadyCounted || (await readBefore(job.accountId)).has(invoiceKey);
            const samples = counted
              ? []
              : samplesFrom({
                  pages,
                  brokerKey: brokerKey(row.customer),
                  invoicePages: invoiceLengths[carrierKey(job.label)] ?? 1,
                  billedAmount: row.amount,
                  portalLoad,
                  names: [row.customer, job.label],
                });
            return {
              invoiceKey,
              sightings,
              samples,
              extraction: extractionOf(
                { accountId: job.accountId, invoiceKey, brokerKey: brokerKey(row.customer), brokerName: row.customer, invoiceNo: row.invoice_no, clientName: job.label },
                reading
              ),
              empty: !reading && sightings.length === 0,
              failed: loadFailed ? 'The load number could not be looked up' : undefined,
            };
          },
          save: async (job, invoices) => {
            await recordSightings(job, invoices);
            // Where the portal's own load numbers and amounts sat: saved as rules once enough invoices agree.
            await auto.flush();
            // Extras: if they cannot be saved the facts still are.
            for (const i of invoices) if (i.samples?.length) await recordSamples(i.samples).catch(() => {});
            await recordExtractions(invoices.flatMap((i) => (i.extraction ? [i.extraction] : []))).catch(() => {});
          },
          finished: markBatchLearned,
        },
        {
          stopped: () => stop.current,
          onProgress: (index, read, count) =>
            setNow(`Batch ${index + 1} of ${jobs.length}: #${jobs[index].batchNo} (${jobs[index].label}) · invoice ${read} of ${count}`),
          onBatch: (outcome) => setOutcomes((current) => [outcome, ...current]),
        }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not learn from the batches');
    }
    setNow(null);
    await onLearned();
  };

  const count = (status: BatchOutcome['status']) => outcomes.filter((o) => o.status === status).length;
  const invoicesRead = outcomes.reduce((sum, o) => sum + o.read, 0);

  return (
    <div className="space-y-4">
      <Section title="Learn from batches">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Reads each batch&rsquo;s rate cons and notes every broker&rsquo;s domains and load-number formats. Nothing is trusted until you
            confirm it on the Brokers tab.
          </p>
          <div className="max-w-[360px]">
            <label className={labelClass} htmlFor="learn-client">Client</label>
            <select
              id="learn-client"
              value={accountId}
              disabled={running}
              onChange={(e) => setAccountId(Number(e.target.value))}
              className={inputClass}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="learn-batches">Batch numbers</label>
            <textarea
              id="learn-batches"
              rows={6}
              value={text}
              disabled={running}
              onChange={(e) => setText(e.target.value)}
              placeholder={'123456, 123457, 123458\nAnother Client Name: 223001 223002'}
              className={`${inputClass} font-mono`}
            />
          </div>
          {list.problems.map((p) => (
            <p key={p} className="text-xs text-red">
              {p}
            </p>
          ))}
          <label className="flex items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={again} disabled={running} onChange={(e) => setAgain(e.target.checked)} />
            Read batches again even if already learned
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={running || list.jobs.length === 0 || list.problems.length > 0}
              onClick={() => void start()}
              className="btn-primary px-5 py-2 text-sm"
            >
              Learn from {list.jobs.length} batch{list.jobs.length === 1 ? '' : 'es'}
            </button>
            {running && (
              <button
                type="button"
                onClick={() => {
                  stop.current = true;
                  setNow('Stopping after the invoices being read…');
                }}
                className="border border-border px-3 py-2 text-xs text-muted2 hover:border-red hover:text-red"
              >
                Stop
              </button>
            )}
            <span className="text-xs text-muted">Keep this page open while it runs.</span>
          </div>
          {viaSupabase && (
            <p className="text-xs text-yellow">
              ! Documents are coming through Supabase and using its data allowance. For a long list, stop and set up the file relay
              first.
            </p>
          )}
          {fromMerged > 0 && (
            <p className="text-xs text-yellow">
              ! {fromMerged} invoice{fromMerged === 1 ? ' was' : 's were'} read from the portal&rsquo;s merged PDF, because it could not send
              the separate files (404).
            </p>
          )}
          {error && <p className="text-sm text-red">{error}</p>}
          {now && <p className="text-xs tabular-nums text-ink">{now}</p>}
        </div>
      </Section>

      {(outcomes.length > 0 || skipped > 0) && (
        <Section title="Progress" count={`${outcomes.length} of ${total}`} noPadding>
          <p className="border-b border-border px-4 py-2 text-xs text-muted">
            {count('learned')} learned · {count('partly')} partly · {count('failed')} failed · {skipped} already learned · {invoicesRead}{' '}
            invoices read
          </p>
          <ul className="max-h-[320px] overflow-y-auto">
            {outcomes.map((o) => (
              <li key={jobKey(o.job)} className="flex flex-wrap items-baseline gap-x-3 border-b border-border px-4 py-1.5 text-xs last:border-b-0">
                <span className={o.status === 'learned' ? 'text-green' : o.status === 'partly' ? 'text-yellow' : 'text-red'}>
                  {o.status === 'learned' ? '✓' : o.status === 'partly' ? '!' : '✗'}
                </span>
                <span className="font-semibold tabular-nums text-ink">#{o.job.batchNo}</span>
                <span className="text-muted">{o.job.label}</span>
                <span className="tabular-nums text-muted">
                  {o.read} of {o.invoices} read
                </span>
                {o.message && <span className="text-red">{o.message}</span>}
              </li>
            ))}
          </ul>
          <AutoTaughtList items={auto.taught} />
        </Section>
      )}
    </div>
  );
}
