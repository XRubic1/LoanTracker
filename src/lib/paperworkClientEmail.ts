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

const DOCS: [RegExp, string][] = [
  [/\b(pod|proof of delivery)\b/i, 'POD'],
  [/\b(bol|bill of lading)\b/i, 'BOL'],
  [/\brate ?con(firmation)?\b/i, 'rate confirmation'],
  [/\blumper\b/i, 'lumper receipt'],
  [/\bscale (ticket|weight)\b/i, 'scale ticket'],
  [/\b(delivery receipt|receipt)\b/i, 'delivery receipt'],
];
/** Sentences that say what people are doing about it, not what is wrong. */
const CHATTER = /\b(follow(ed)?[- ]?ups?|has been informed|have been informed|is expected to|will (send|provide)|reached out|contacted|notified)\b/i;

/**
 * What is actually wrong, in a few words for the client: "Missing POD", "Receiver's signature missing on POD",
 * "Revised invoice needed ($1500)". The AI's notes also say who was told and who follows up: that is left out.
 */
export function noteFor(summary: string, next: string): string {
  const text = clean(`${summary}. ${next}`);
  if (!text || text === '.') return '';
  const docs = DOCS.filter(([re]) => re.test(text)).map(([, name]) => name);
  const doc = docs[0];
  const issues: string[] = [];
  if (/\b(receiver|consignee)'?s?\b[^.]*\bsignature\b|\bsignature\b[^.]*\b(receiver|consignee)\b/i.test(text) || (/\b(unsigned|not signed|no signature|missing signature)\b/i.test(text) && doc)) {
    issues.push(`Receiver's signature missing on ${doc ?? 'the delivery paper'}`);
  } else if (/\b(illegible|unreadable|blurry|cut ?off)\b/i.test(text)) {
    issues.push(`Illegible ${doc ?? 'document'}`);
  } else if (docs.length) {
    issues.push(`Missing ${docs.join(' and ')}`);
  }
  if (/\b(revised|corrected) invoice\b|\binvoice (needs|must) be (revised|corrected)\b|\brate change\b/i.test(text)) {
    const amount = text.match(/\$\s?[\d,]+(\.\d\d)?/);
    issues.push(`Revised invoice needed${amount ? ` (${amount[0].replace(/\s/g, '')})` : ''}`);
  }
  if (issues.length === 0 && /\b(paperwork|documents?|docs)\b/i.test(text)) issues.push('Complete paperwork needed');
  if (issues.length) {
    const ref = text.match(/\b(?:ref(?:erence)?|po|pro|bol|pickup|delivery|load)\s*(?:#|no\.?|number)\s*:?\s*([A-Z0-9][A-Z0-9-]{4,})/i);
    return issues.join('; ') + (ref && !issues.join(';').includes(ref[1]) ? ` (ref #${ref[1]})` : '');
  }
  // Nothing recognised: the first sentence that says what is wrong, without the follow-up talk.
  const first = text.split(/(?<=[.!?])\s+/).find((x) => x.length > 3 && !CHATTER.test(x));
  return sentence(first ?? summary);
}

/** The invoices the AI marked as a paperwork problem. */
export function paperworkRows(invoices: { invoiceNo: string; broker: string; balance: number; days: number; category: string; summary: string; next: string; missing?: string }[]): PaperworkRow[] {
  return invoices
    .filter((i) => i.category === 'paperwork')
    .map((i) => ({ invoiceNo: i.invoiceNo, broker: i.broker, balance: i.balance, days: i.days, note: clean(i.missing ?? '') || noteFor(i.summary, i.next) }));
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
