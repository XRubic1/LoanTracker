/** The email to a client about invoices the broker is holding for paperwork: a short letter with one row per invoice. */
export interface PaperworkRow {
  invoiceNo: string;
  broker: string;
  balance: number;
  days: number;
  /** What the notes say is needed. */
  note: string;
}

export const PAPERWORK_SUBJECT = 'Paperwork needed for open invoices';
const INTRO = 'The brokers below are holding payment on these invoices because of a paperwork issue. Please send us the missing or corrected documents so we can resubmit them:';
const CLOSING = 'Once we have them we will resubmit right away. As always, we value your business.';

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

const sentence = (s: string) => {
  const t = clean(s);
  return t && !/[.!?]$/.test(t) ? t + '.' : t;
};

/** Why the broker holds the invoice, then what to do about it: both, unless the second only repeats the first. */
export function noteFor(summary: string, next: string): string {
  const why = sentence(summary);
  const todo = sentence(next);
  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);
  const seen = words(why);
  const fresh = [...words(todo)].filter((w) => !seen.has(w)).length;
  if (!todo || (why && fresh < 2)) return why || todo;
  return [why, todo].filter(Boolean).join(' ');
}

/** The invoices the AI marked as a paperwork problem. */
export function paperworkRows(invoices: { invoiceNo: string; broker: string; balance: number; days: number; category: string; summary: string; next: string }[]): PaperworkRow[] {
  return invoices
    .filter((i) => i.category === 'paperwork')
    .map((i) => ({ invoiceNo: i.invoiceNo, broker: i.broker, balance: i.balance, days: i.days, note: noteFor(i.summary, i.next) }));
}

export function paperworkEmailHtml(rows: PaperworkRow[]): string {
  const cell = 'border:1px solid #000;padding:2px 6px;vertical-align:top;';
  const head = ['Inv#', 'Broker', 'Open', 'Age', 'What is needed'].map((h) => `<td style="${cell}">${h}</td>`).join('');
  const body = rows
    .map((r) => `<tr>${[r.invoiceNo, r.broker, usd(r.balance), `${r.days} days`, r.note].map((v) => `<td style="${cell}">${esc(v)}</td>`).join('')}</tr>`)
    .join('');
  return (
    `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt"><p>Dear client,</p><p>${esc(INTRO)}</p>` +
    `<table style="border-collapse:collapse;font-size:11pt"><tr>${head}</tr>${body}</table><p>${esc(CLOSING)}</p></div>`
  );
}

export function paperworkEmailText(rows: PaperworkRow[]): string {
  const lines = rows.map((r) => `${r.invoiceNo} | ${r.broker} | ${usd(r.balance)} | ${r.days} days | ${r.note}`);
  return ['Dear client,', '', INTRO, '', 'Inv# | Broker | Open | Age | What is needed', ...lines, '', CLOSING].join('\n');
}

/** Addresses of a client record ("a@x.com; b@y.com") as a mailto list. */
export function mailtoAddresses(raw: string | null | undefined): string {
  return (raw ?? '').split(/[;,\s]+/).filter((a) => /^[^@\s]+@[^@\s]+$/.test(a)).join(',');
}

/** Put the letter on the clipboard as a rich table (text as the fallback). */
export async function copyPaperworkEmail(rows: PaperworkRow[]): Promise<void> {
  const html = paperworkEmailHtml(rows);
  const text = paperworkEmailText(rows);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    return;
  }
  await navigator.clipboard.writeText(text);
}
