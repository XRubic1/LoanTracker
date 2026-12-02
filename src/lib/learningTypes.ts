/**
 * The shared shapes of the hands-off learning: the crawl (src/lib/autoLearn.ts), the automatic domain approval
 * (src/lib/autoConfirm.ts) and the rate confirmation profile (src/lib/rateConProfile.ts) meet here.
 * Each of those files has one owner; change a shape here only after agreeing it with the others.
 */

/**
 * What the crawl keeps about each invoice it reads (table `broker_invoice_reads`). It is how "the next 10
 * invoices" and resuming work, and the denominator of the automatic approval rule.
 */
export interface InvoiceRead {
  accountId: number;
  invoiceKey: number;
  invoiceNo: string;
  brokerKey: string;
  brokerName: string;
  /** Nothing was owed when it was read. Only paid invoices count toward automatic approval. */
  paid: boolean;
  /** A rate confirmation with text was found and read. An unreadable invoice counts for nothing and against nothing. */
  readable: boolean;
  /** Registrable domains on the rate confirmation, leaving out the carrier's own and free mail. */
  domains: string[];
}

/** A domain the automatic rule would make a broker's own. */
export interface AutoApproval {
  brokerKey: string;
  brokerName: string;
  domain: string;
  /** Paid, readable invoices that show the domain... */
  invoices: number;
  /** ...out of every paid, readable invoice read for the broker. */
  of: number;
}

/** What a page is. A page the learner could not tell is `other`: it is never guessed. */
export type PageKind = 'rate_con' | 'invoice' | 'delivery_paper' | 'other';

/**
 * Why a page got its kind. A label must rest on signals that do not come from the guess being learned: the
 * billed amount or load number found on the page, a taught page, a heading, the carrier's invoice length.
 */
export type PageSignal = 'amount' | 'load' | 'title' | 'taught' | 'invoice_pages' | 'delivery_heading' | 'file_name';

/**
 * One page reduced to what is worth learning. Phrases and counts only: nothing of the page's own text is kept.
 */
export interface PageSample {
  brokerKey: string;
  kind: PageKind;
  signals: PageSignal[];
  /** Normalised short phrases (headings, field labels) the page showed. Never whole lines or values. */
  phrases: string[];
  /** The page's place among the invoice's pages in reading order, 1 for the first. */
  position: number;
  /** Pages in its document. */
  documentPages: number;
  /** False for a page that is only a picture. */
  hasText: boolean;
}
