/**
 * STUB. The owner of this file is the rate-confirmation-profile agent, who replaces it. The crawl calls exactly
 * these two functions, so keep their names and shapes (more may be added).
 */
import type { ReadPage } from '@/lib/batchReading';
import type { PageSample } from '@/lib/learningTypes';

/** What the pages of one invoice showed, as samples for learning. No page text leaves this function. */
export function samplesFrom(_input: {
  pages: ReadPage[];
  brokerKey: string;
  /** Pages in the carrier's own invoice, from the Batches page's invoice length. */
  invoicePages: number;
  /** What the portal billed. */
  billedAmount: number;
  /** The portal's load number, or empty. */
  portalLoad: string;
}): PageSample[] {
  return [];
}

/** Add the samples to what has been learned. */
export async function recordSamples(_samples: PageSample[]): Promise<void> {}
