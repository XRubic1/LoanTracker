/** Reading chosen rate cons again with the current reader, a few at a time, and saving what comes out. */
import { rowId, type ExtractionRecord, type ExtractionRow } from '@/lib/extractionRate';

/** How many invoices are read at once. */
export const RERUN_AT_ONCE = 3;

export interface RerunProgress {
  /** Invoices finished, read or failed. */
  done: number;
  total: number;
  failed: number;
}

export interface RerunResult extends RerunProgress {
  /** The new readings, by `rowId`. */
  fresh: Map<string, ExtractionRow>;
  stopped: boolean;
  /** Why the run ended early, when saving failed. */
  error: string | null;
}

/**
 * Read each of `rows` once, `atOnce` at a time, never more than the rows given. `read` returns the new
 * extraction, or null when the documents could not be had (the old record stays). After `stopped()` turns true no
 * new invoice is started; the ones under way finish.
 */
export async function rerunExtractions(
  rows: ExtractionRecord[],
  io: {
    read: (row: ExtractionRecord) => Promise<ExtractionRow | null>;
    save: (row: ExtractionRow) => Promise<void>;
    stopped: () => boolean;
    onProgress?: (progress: RerunProgress) => void;
  },
  atOnce = RERUN_AT_ONCE
): Promise<RerunResult> {
  const unique = [...new Map(rows.map((r) => [rowId(r), r])).values()];
  const result: RerunResult = { done: 0, total: unique.length, failed: 0, fresh: new Map(), stopped: false, error: null };
  let next = 0;
  const worker = async () => {
    while (next < unique.length && !io.stopped() && !result.error) {
      const row = unique[next++]!;
      let read: ExtractionRow | null = null;
      try {
        read = await io.read(row);
      } catch {
        // Only this invoice failed.
      }
      if (read) {
        try {
          await io.save(read);
          result.fresh.set(rowId(row), read);
        } catch (err) {
          // A failure to save would repeat for every invoice, so the run ends.
          result.failed += 1;
          result.error = err instanceof Error ? err.message : 'Could not save the readings';
        }
      } else {
        result.failed += 1;
      }
      result.done += 1;
      io.onProgress?.({ done: result.done, total: result.total, failed: result.failed });
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, unique.length) }, worker));
  result.stopped = result.done < result.total;
  return result;
}
