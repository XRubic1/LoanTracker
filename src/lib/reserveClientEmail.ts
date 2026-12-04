/** The message sent to a client whose reserve is negative: a short letter with a table of what caused it. */
import { formatMoney } from './reserveAnalysis';

export interface EmailCause {
  invNo: string;
  invoiceKey: number;
  loadNo: string;
  broker: string;
  total: number;
  entries: { activity: string; description: string }[];
  notes: unknown[];
  summary: string;
  reason?: string;
  aiRead: boolean;
}

export interface EmailRow {
  inv: string;
  load: string;
  broker: string;
  note: string;
}

const KIND: Record<string, string> = { 'C/B': 'Charge back', 'S/P': 'Short paid', 'O/P': 'Overpaid', 'N/F': 'Not paid' };

/** One table row per cause: kind and amount first, then what the invoice notes say when they explain it. */
export function emailRows(causes: EmailCause[]): EmailRow[] {
  return causes.map((c) => {
    const entry = c.entries[0];
    const kind = KIND[entry?.activity ?? ''] ?? (entry?.description || entry?.activity || 'Adjustment');
    const money = formatMoney(Math.abs(c.total));
    // The reason the notes give comes first; the general summary is only a fallback.
    const said = c.reason || (c.aiRead ? c.summary : '');
    const explained = c.invoiceKey > 0 && c.notes.length > 0 ? said.replace(/\s+/g, ' ').trim() : '';
    return {
      inv: c.invNo,
      load: c.loadNo,
      broker: c.broker,
      note: explained ? `${kind} ${money}. ${explained}` : `${kind} ${money}`,
    };
  });
}

const INTRO = (balance: number) =>
  `After reviewing your account, it appears that your reserves are in negative balance (${formatMoney(balance)}). Explanation is provided below:`;
const PLAN =
  'Since the reserve account needs to be in positive balance, we are proposing a payment plan for you so that you can organize your funds accordingly. Please let us know if this can be taken off from your next schedule in 1 installment.';
const CLOSING = 'As always, we value your business.';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML to paste into an email: the table keeps its borders. */
export function clientEmailHtml(balance: number, rows: EmailRow[]): string {
  const cell = 'border:1px solid #000;padding:2px 6px;vertical-align:top;';
  const head = ['Inv#', 'Load#', 'Broker', 'Note'].map((h) => `<td style="${cell}">${h}</td>`).join('');
  const body = rows
    .map(
      (r) =>
        `<tr>${[r.inv, r.load, r.broker, r.note].map((v) => `<td style="${cell}">${esc(v)}</td>`).join('')}</tr>`
    )
    .join('');
  return (
    `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">` +
    `<p>Dear client,</p><p>${esc(INTRO(balance))}</p>` +
    `<table style="border-collapse:collapse;font-size:11pt"><tr>${head}</tr>${body}</table>` +
    `<p>${esc(PLAN)}</p><p>${esc(CLOSING)}</p></div>`
  );
}

/** Plain-text version for places that do not take HTML. */
export function clientEmailText(balance: number, rows: EmailRow[]): string {
  const lines = rows.map((r) => `${r.inv} | ${r.load} | ${r.broker} | ${r.note}`);
  return ['Dear client,', '', INTRO(balance), '', 'Inv# | Load# | Broker | Note', ...lines, '', PLAN, '', CLOSING].join('\n');
}

/** Put the email on the clipboard as a rich table, with plain text as the fallback. */
export async function copyClientEmail(balance: number, causes: EmailCause[]): Promise<void> {
  const rows = emailRows(causes);
  const html = clientEmailHtml(balance, rows);
  const text = clientEmailText(balance, rows);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(text);
}
