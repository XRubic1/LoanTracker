/**
 * Review batches: what a person decided about each invoice (good, or on hold with a note), and the email that
 * lists the held invoices' issues to the client.
 */
export type ReviewStatus = 'good' | 'hold';

export interface InvoiceReview {
  invoiceKey: number;
  transKey: number;
  status: ReviewStatus;
  note: string;
  /** Who saved it last (their email), and when. */
  by: string;
  at: string;
}

export interface IssueRow {
  invoiceNo: string;
  broker: string;
  amount: number;
  load: string;
  note: string;
}

/** A claim on a batch counts as someone working on it for this long after their last sign of life. */
export const CLAIM_MINUTES = 5;

export const claimIsActive = (updatedAt: string, now = Date.now()) => now - Date.parse(updatedAt) < CLAIM_MINUTES * 60000;

export const ISSUES_INTRO = 'While reviewing the paperwork for this batch we found the following issues. Please send what is needed so we can move these invoices forward.';
export const ISSUES_CLOSING = 'Thank you!';

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');

export const issuesSubject = (batchNo: number) => `Issues with batch #${batchNo}`;

/** The held invoices of a batch with their notes, in invoice order. */
export function issueRows(
  invoices: { invoice_key: number; invoice_no: string; customer: string; amount: number; po?: string }[],
  reviews: Map<number, InvoiceReview>
): IssueRow[] {
  return invoices
    .filter((i) => reviews.get(i.invoice_key)?.status === 'hold')
    .map((i) => ({ invoiceNo: i.invoice_no, broker: i.customer, amount: i.amount, load: i.po?.trim() ?? '', note: reviews.get(i.invoice_key)!.note.trim() || 'On hold' }));
}

/** How far the review of a batch is: what was approved, what is on hold, and whether anything is left. */
export function reviewProgress(invoices: { invoice_key: number }[], reviews: Map<number, InvoiceReview>) {
  let approved = 0;
  let held = 0;
  for (const i of invoices) {
    const status = reviews.get(i.invoice_key)?.status;
    if (status === 'good') approved += 1;
    else if (status === 'hold') held += 1;
  }
  const reviewed = approved + held;
  const state = reviewed === 0 ? 'Not started' : reviewed < invoices.length ? 'In progress' : 'Reviewed';
  return { approved, held, state } as const;
}

/** Everyone who has worked on a batch: whoever decided an invoice, and whoever opened it last. The one on it now comes first. */
export function reviewersOf(invoices: { invoice_key: number }[], reviews: Map<number, InvoiceReview> | undefined, claim: { email: string } | undefined, claimActive: boolean) {
  const found = new Map<string, boolean>();
  for (const i of invoices) {
    const by = reviews?.get(i.invoice_key)?.by;
    if (by) found.set(by.toLowerCase(), false);
  }
  if (claim?.email) found.set(claim.email.toLowerCase(), claimActive);
  return [...found].map(([email, active]) => ({ email, name: email.split('@')[0], active })).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

export function issuesEmailHtml(rows: IssueRow[]): string {
  const cell = 'border:1px solid #000;padding:2px 6px;vertical-align:top;';
  const head = ['Inv#', 'Load#', 'Broker', 'Amount', 'Issue'].map((h) => `<td style="${cell}">${h}</td>`).join('');
  const body = rows.map((r) => `<tr>${[r.invoiceNo, r.load, r.broker, usd(r.amount), r.note].map((v) => `<td style="${cell}">${esc(v)}</td>`).join('')}</tr>`).join('');
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt"><p>Dear client,</p><p>${esc(ISSUES_INTRO)}</p><table style="border-collapse:collapse;font-size:11pt"><tr>${head}</tr>${body}</table><p>${esc(ISSUES_CLOSING)}</p></div>`;
}

export function issuesEmailText(rows: IssueRow[]): string {
  const lines = rows.map((r) => `${r.invoiceNo} | ${r.load || '-'} | ${r.broker} | ${usd(r.amount)} | ${r.note}`);
  return ['Dear client,', '', ISSUES_INTRO, '', 'Inv# | Load# | Broker | Amount | Issue', ...lines, '', ISSUES_CLOSING].join('\n');
}

/** Put the letter on the clipboard as a rich table (text as the fallback). */
export async function copyIssuesEmail(rows: IssueRow[]): Promise<void> {
  const html = issuesEmailHtml(rows);
  const text = issuesEmailText(rows);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    return;
  }
  await navigator.clipboard.writeText(text);
}
