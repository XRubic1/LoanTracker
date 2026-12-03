/** Learning from many batches at once: the list typed in, and the run through it. */
import type { Sighting } from '@/lib/brokerKnowledge';
import type { ExtractionRow } from '@/lib/extractionRate';
import type { PageSample } from '@/lib/learningTypes';

export interface BatchJob {
  accountId: number;
  label: string;
  batchNo: number;
}

export const jobKey = (job: { accountId: number; batchNo: number }) => `${job.accountId}:${job.batchNo}`;

interface Account {
  id: number;
  label: string;
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Batch numbers, in any layout. A line may start with a client name and a colon ("Blue Road: 101, 102");
 * numbers without one belong to the selected client, and a name alone on its line applies to what follows.
 */
export function parseBatchList(text: string, accounts: Account[], selectedId: number | null): { jobs: BatchJob[]; problems: string[] } {
  const jobs = new Map<string, BatchJob>();
  const problems: string[] = [];
  const selected = accounts.find((a) => a.id === selectedId);
  let heading: Account | undefined | null = null;
  for (const line of text.split(/\r?\n/)) {
    const named = /^(.*[a-z].*?):(.*)$/i.exec(line);
    let account: Account | undefined = heading === null ? selected : heading;
    let numbers = line;
    if (named) {
      const wanted = plain(named[1]);
      const exact = accounts.filter((a) => plain(a.label) === wanted);
      const matches = exact.length ? exact : accounts.filter((a) => plain(a.label).includes(wanted));
      account = matches.length === 1 ? matches[0] : undefined;
      if (!account) problems.push(`${matches.length ? 'More than one client matches' : 'No client matches'} “${named[1].trim()}”`);
      numbers = named[2];
      // A name on its own line applies to the lines under it, even when it was not recognised.
      if (!numbers.trim()) {
        heading = account;
        continue;
      }
    } else if (/[a-z]/i.test(line)) {
      problems.push(`Not read: “${line.trim()}”`);
      continue;
    }
    for (const number of numbers.match(/\d+/g) ?? []) {
      if (!account) {
        if (!named && heading === null) problems.push('Choose a client, or put its name and a colon before the numbers');
        break;
      }
      const job = { accountId: account.id, label: account.label, batchNo: Number(number) };
      if (job.batchNo > 0) jobs.set(jobKey(job), job);
    }
  }
  return { jobs: [...jobs.values()], problems: [...new Set(problems)] };
}

export interface LearnedInvoice {
  invoiceKey: number;
  sightings: Sighting[];
  /** Why the invoice could not be fully read, so its batch is tried again next time. */
  failed?: string;
  /** Read, but there was no text to learn from (scanned pages, or no rate confirmation). */
  empty?: boolean;
  /** What the pages showed, for the rate con profile; left out when this invoice was already counted there. */
  samples?: PageSample[];
  /** How well the reader did on this invoice, for the extraction rate. */
  extraction?: ExtractionRow;
}

export interface LearnSteps<Invoice> {
  invoices(job: BatchJob): Promise<Invoice[]>;
  learn(job: BatchJob, invoice: Invoice): Promise<LearnedInvoice>;
  save(job: BatchJob, invoices: LearnedInvoice[]): Promise<void>;
  /** Called only for a batch whose every invoice was read. */
  finished(job: BatchJob, totals: { invoices: number; read: number }): Promise<void>;
}

export interface BatchOutcome {
  job: BatchJob;
  status: 'learned' | 'partly' | 'failed';
  invoices: number;
  read: number;
  message: string;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

/** Read the batches one after another, saving each before the next so stopping loses nothing. */
export async function learnBatches<Invoice>(
  jobs: BatchJob[],
  steps: LearnSteps<Invoice>,
  options: {
    atOnce?: number;
    stopped: () => boolean;
    onProgress?: (batch: number, done: number, total: number) => void;
    onBatch: (outcome: BatchOutcome) => void;
  }
): Promise<void> {
  for (const [index, job] of jobs.entries()) {
    if (options.stopped()) return;
    try {
      const rows = await steps.invoices(job);
      const learned: LearnedInvoice[] = [];
      let cursor = 0;
      options.onProgress?.(index, 0, rows.length);
      const worker = async () => {
        while (!options.stopped() && cursor < rows.length) {
          const row = rows[cursor++];
          learned.push(await steps.learn(job, row));
          options.onProgress?.(index, learned.length, rows.length);
        }
      };
      await Promise.all(Array.from({ length: options.atOnce ?? 2 }, worker));
      await steps.save(job, learned);
      const failed = learned.filter((i) => i.failed);
      const read = learned.filter((i) => !i.failed && !i.empty).length;
      const complete = learned.length === rows.length && failed.length === 0 && rows.length > 0;
      if (complete) await steps.finished(job, { invoices: rows.length, read });
      options.onBatch({
        job,
        status: complete ? 'learned' : 'partly',
        invoices: rows.length,
        read,
        message: failed.length
          ? `${failed.length} failed: ${failed[0].failed}`
          : learned.length < rows.length
            ? 'Stopped part way'
            : rows.length === 0
              ? 'No invoices in this batch'
              : '',
      });
    } catch (err) {
      options.onBatch({ job, status: 'failed', invoices: 0, read: 0, message: reason(err) });
    }
  }
}
