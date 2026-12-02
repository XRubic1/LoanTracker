/**
 * The hands-off learning run for one client: go through the brokers it billed, busiest first, read the next few
 * paid invoices of each, save what was read, and let the automatic approval look after every broker. The engine
 * is pure and has its work injected (like `learnBatches`), so it is tested with fakes.
 */
import type { ReadPage } from '@/lib/batchReading';
import { findPageDomains, isFreeMail } from '@/lib/brokerDomains';
import { isCarriersDomain } from '@/lib/brokerKnowledge';
import type { AutoApproval, InvoiceRead } from '@/lib/learningTypes';
import { rateConPages, valuePages } from '@/lib/rateCon';
import { brokerKey } from '@/lib/rateConRules';

/** How many paid invoices are read per broker in one pass. */
export const PER_BROKER_CHOICES = [10, 25, 50] as const;
export const DEFAULT_PER_BROKER = 10;

export interface CrawlBroker {
  name: string;
  /** Invoices the client billed this broker in the last year. */
  invoices: number;
}

/** One invoice read: the ledger row, and whatever else the caller keeps until `save`. */
export interface Learned<Kept> {
  read: InvoiceRead;
  /** True when the documents came through Supabase instead of the file relay: the run stops. */
  viaSupabase: boolean;
  kept: Kept;
}

export interface CrawlSteps<Invoice extends { invoiceKey: number }, Kept> {
  /** The brokers the client billed in the last year (merged by name). The engine puts them busiest first. */
  brokers(): Promise<CrawlBroker[]>;
  /** Everything already read for this client. */
  ledger(): Promise<InvoiceRead[]>;
  /** The broker's paid invoices, newest first. */
  invoices(broker: CrawlBroker): Promise<Invoice[]>;
  /** Read one invoice. A thrown error is a failure of that invoice only. */
  learn(broker: CrawlBroker, invoice: Invoice): Promise<Learned<Kept>>;
  /** Save what was learned: the facts and the ledger rows. A thrown error ends the run, since nothing would be remembered. */
  save(broker: CrawlBroker, learned: Learned<Kept>[]): Promise<void>;
  /** The automatic approval, given every read of the client so far. Resolves to what was approved. */
  approve(reads: InvoiceRead[], broker: CrawlBroker): Promise<AutoApproval[]>;
}

export interface CrawlFailure {
  broker: string;
  /** The invoice number; absent when the whole broker failed. */
  invoiceNo?: string;
  reason: string;
}

export interface BrokerOutcome {
  broker: CrawlBroker;
  /** `partly`: the run stopped, or some invoices failed. `failed`: nothing could be done for this broker. */
  status: 'done' | 'partly' | 'failed';
  /** Paid invoices found for the broker, and how many were already in the ledger. */
  paid: number;
  alreadyRead: number;
  /** Read and saved in this run. */
  read: number;
  readable: number;
  failed: number;
  /** Registrable domains seen on this run's rate cons. */
  domains: string[];
  approved: AutoApproval[];
  message: string;
}

export type CrawlEnd = 'finished' | 'stopped' | 'supabase' | 'save';

export interface CrawlOptions {
  /** Paid invoices to read per broker in this pass. */
  perBroker: number;
  /** Invoices read at once; every one costs a portal login, so this is also the throttle. */
  atOnce?: number;
  /** The ledger is saved after this many invoices (and at the end of each broker). */
  saveEvery?: number;
  stopped: () => boolean;
  onBrokers?: (brokers: CrawlBroker[]) => void;
  onProgress?: (progress: { brokerIndex: number; brokers: number; broker: CrawlBroker; done: number; total: number }) => void;
  onFailure?: (failure: CrawlFailure) => void;
  onBroker: (outcome: BrokerOutcome) => void;
}

export interface CrawlResult {
  ended: CrawlEnd;
  message: string;
}

const reason = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong');

/** Thrown by a `learn` step that failed after its documents had come through Supabase: the run still stops. */
export class ViaSupabaseError extends Error {
  readonly viaSupabase = true;
}

export const SUPABASE_STOP =
  'Stopped: the documents are coming through Supabase instead of the file relay, which uses its data allowance. Set up the file relay and start again.';

/** Busiest first; the same count falls back to the name, so the order never wavers. */
export const busiestFirst = (list: CrawlBroker[]): CrawlBroker[] =>
  [...list].sort((a, b) => b.invoices - a.invoices || a.name.localeCompare(b.name));

export async function crawlCarrier<Invoice extends { invoiceKey: number }, Kept>(
  steps: CrawlSteps<Invoice, Kept>,
  options: CrawlOptions
): Promise<CrawlResult> {
  const atOnce = Math.max(1, options.atOnce ?? 2);
  const saveEvery = Math.max(1, options.saveEvery ?? 3);
  const brokers = busiestFirst(await steps.brokers());
  options.onBrokers?.(brokers);
  /** Every invoice read for this client so far, by invoice key. */
  const all = new Map<number, InvoiceRead>((await steps.ledger()).map((r) => [r.invoiceKey, r]));
  /** Set when the run has to end whatever is left. */
  const state: { halt: CrawlResult | null } = { halt: null };
  /** Read through a function: the workers set it while this code is waiting on them. */
  const halted = (): CrawlResult | null => state.halt;

  for (const [brokerIndex, broker] of brokers.entries()) {
    if (options.stopped() || state.halt) break;
    const outcome: BrokerOutcome = {
      broker,
      status: 'done',
      paid: 0,
      alreadyRead: 0,
      read: 0,
      readable: 0,
      failed: 0,
      domains: [],
      approved: [],
      message: '',
    };
    const notes: string[] = [];
    const progress = (done: number, total: number) =>
      options.onProgress?.({ brokerIndex, brokers: brokers.length, broker, done, total });
    progress(0, 0);
    try {
      const found = await steps.invoices(broker);
      outcome.paid = found.length;
      const fresh = found.filter((i) => !all.has(i.invoiceKey));
      outcome.alreadyRead = found.length - fresh.length;
      const picked = fresh.slice(0, options.perBroker);
      let cursor = 0;
      let finished = 0;
      progress(0, picked.length);

      const pending: Learned<Kept>[] = [];
      const domains = new Set<string>();
      let tail: Promise<void> = Promise.resolve();
      /** Saves run one at a time; a failed save stays failed for every later wait on it. */
      const flush = () => {
        const batch = pending.splice(0);
        if (batch.length === 0) return tail;
        tail = tail.then(async () => {
          await steps.save(broker, batch);
          for (const { read } of batch) {
            all.set(read.invoiceKey, read);
            outcome.read += 1;
            if (read.readable) outcome.readable += 1;
            read.domains.forEach((d) => domains.add(d));
          }
        });
        return tail;
      };
      const saveFailed = (err: unknown) => {
        state.halt ??= { ended: 'save', message: `Stopped: nothing more could be saved. ${reason(err)}` };
      };

      const worker = async () => {
        while (!options.stopped() && !state.halt && cursor < picked.length) {
          const invoice = picked[cursor++];
          try {
            const learned = await steps.learn(broker, invoice);
            if (learned.viaSupabase) state.halt ??= { ended: 'supabase', message: SUPABASE_STOP };
            pending.push(learned);
          } catch (err) {
            if ((err as { viaSupabase?: boolean } | null)?.viaSupabase) state.halt ??= { ended: 'supabase', message: SUPABASE_STOP };
            outcome.failed += 1;
            notes.push(reason(err));
            options.onFailure?.({ broker: broker.name, invoiceNo: (invoice as { invoiceNo?: string }).invoiceNo, reason: reason(err) });
          }
          finished += 1;
          progress(finished, picked.length);
          if (pending.length >= saveEvery) await flush().catch(saveFailed);
        }
      };
      await Promise.all(Array.from({ length: atOnce }, worker));
      await flush().catch(saveFailed);
      outcome.domains = [...domains].sort();

      // Approval looks at every read of the client, so a domain several brokers share is noticed.
      if (halted()?.ended !== 'save') {
        try {
          outcome.approved = await steps.approve([...all.values()], broker);
        } catch (err) {
          notes.push(`Automatic approval failed: ${reason(err)}`);
        }
      }
      const left = outcome.read + outcome.failed < picked.length;
      outcome.status = left || outcome.failed > 0 || notes.length > 0 ? 'partly' : 'done';
      outcome.message = [
        notes[0],
        left ? 'Stopped part way' : '',
        found.length === 0 ? 'No paid invoices in the last six months' : picked.length === 0 ? 'Nothing new to read' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    } catch (err) {
      outcome.status = 'failed';
      outcome.message = reason(err);
      options.onFailure?.({ broker: broker.name, reason: outcome.message });
    }
    options.onBroker(outcome);
  }
  if (halted()) return halted() as CrawlResult;
  return options.stopped()
    ? { ended: 'stopped', message: 'Stopped. Everything read so far is saved.' }
    : { ended: 'finished', message: 'Finished every broker.' };
}

/** The registrable domains on a rate confirmation, leaving out the carrier's own and free mail. */
export function rateConDomains(pages: ReadPage[], brokerName: string, carrierName: string): string[] {
  return [
    ...new Set(
      findPageDomains(valuePages(pages))
        .filter(({ domain }) => !isFreeMail(domain) && domain.length <= 200 && !isCarriersDomain(domain, brokerName, carrierName))
        .map(({ domain }) => domain)
    ),
  ].sort();
}

/**
 * The ledger row for one invoice. `pages` are null when the documents gave nothing to read (no PDF, only
 * pictures): the invoice then counts as read but unreadable, so it is not fetched again.
 */
export function ledgerRow(input: {
  accountId: number;
  invoice: { invoiceKey: number; invoiceNo: string; balance: number };
  brokerName: string;
  carrierName: string;
  pages: ReadPage[] | null;
}): InvoiceRead {
  const { invoice, brokerName, carrierName, pages } = input;
  const readable = pages != null && rateConPages(pages).length > 0;
  return {
    accountId: input.accountId,
    invoiceKey: invoice.invoiceKey,
    invoiceNo: invoice.invoiceNo,
    brokerKey: brokerKey(brokerName),
    brokerName: brokerName.trim().slice(0, 200),
    paid: invoice.balance < 0.005,
    readable,
    domains: readable && pages ? rateConDomains(pages, brokerName, carrierName) : [],
  };
}
