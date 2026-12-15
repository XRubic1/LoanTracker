/**
 * Rate verification emails to a broker. FactorSoft's broker record says how a broker wants them: a line such as
 * "***RV @ carrierpay@anlinc.com" names the address, and "1 load 1 email for RV" says each load goes in its own email.
 * Some brokers verify on a web page instead ("***RV TRIUMPH***", "RV link", "RV web", "epay"); those are marked
 * "Available on web" and get no email.
 * The email lists the loads of the batch for that broker in a table.
 */
import { brokerKey } from '@/lib/brokerSplit';

export interface RvRouting {
  /** The address rate verifications go to; null when the record names none. */
  email: string | null;
  /** The broker wants one load per email. */
  onePerLoad: boolean;
  /** The broker verifies on a web page: the name of the service when the record gives one ("Triumph"), else "web". Null when it does not. */
  web: string | null;
}

/** An address right after "RV" (spaces and tabs only, so the next line is never taken). */
const RV_EMAIL = /\b(?:RV|rate[ \t]*verif\w*)\b[ \t]*(?:@|at\b|:|-|=|to\b|email\b)?[ \t]*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i;
const ONE_PER_LOAD = /\b(?:1|one)[ \t]*load[ \t]*(?:per|=|-|\/)?[ \t]*(?:1|one)[ \t]*email\b/i;
/** Words on an RV line that say it is done on the web. */
const WEB_WORDS = /\b(triumph|epay|e-pay|e pay|link|web|website|portal|online|url)\b/i;

/** Reads the routing out of the free text FactorSoft keeps for a broker (address lines, phones, notes). */
export function rvRouting(texts: string[]): RvRouting {
  const text = texts.join('\n');
  const email = RV_EMAIL.exec(text)?.[1].toLowerCase() ?? null;
  // A line that mentions RV and a web word; an address on the same line wins (the broker takes email).
  const webLine = text.split(/\r?\n/).find((line) => /\bRV\b/.test(line) && WEB_WORDS.test(line));
  const word = webLine ? WEB_WORDS.exec(webLine)?.[1] : undefined;
  const web = email || !word ? null : /^(link|web|website|portal|online|url)$/i.test(word) ? 'web' : word[0].toUpperCase() + word.slice(1).toLowerCase();
  return { email, onePerLoad: ONE_PER_LOAD.test(text), web };
}

/** Our own archive address, which the broker's email field ends with. */
const ARCHIVE = 'archivetru.cadence@gmail.com';

/**
 * Where a rate verification goes when the record names no address for it: the addresses FactorSoft lists before the archive
 * address (the broker's own), or, when the archive is not among them, the first one. Free of the archive address itself.
 */
export function defaultRvEmails(emails: string[]): string[] {
  const list = emails.map((e) => e.trim().toLowerCase()).filter(Boolean);
  const at = list.indexOf(ARCHIVE);
  const before = at >= 0 ? list.slice(0, at) : list.slice(0, 1);
  return [...new Set(before.filter((e) => e !== ARCHIVE))];
}

export interface RvLoad {
  invoiceNo: string;
  load: string;
  amount: number;
  carrier: string;
  note: string;
}

/** The loads of one broker among a batch's invoices. */
export function rvLoads(
  invoices: { invoice_key: number; invoice_no: string; customer: string; amount: number; po?: string }[],
  broker: string,
  carrier: string,
  notes: (invoiceKey: number) => string
): RvLoad[] {
  const key = brokerKey(broker);
  return invoices
    .filter((i) => brokerKey(i.customer) === key)
    .map((i) => ({ invoiceNo: i.invoice_no, load: i.po?.trim() ?? '', amount: i.amount, carrier, note: notes(i.invoice_key).trim() }));
}

/** One email per load when the broker asks for that, else every load in one. */
export const rvGroups = (routing: RvRouting, loads: RvLoad[]): RvLoad[][] => (routing.onePerLoad ? loads.map((l) => [l]) : loads.length ? [loads] : []);

export function rvSubject(group: RvLoad[]): string {
  if (group.length === 1) return group[0].load ? `Load# ${group[0].load}` : `Inv# ${group[0].invoiceNo}`;
  return `Rate verification - ${group.length} loads`;
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const INTRO = 'We would like to verify the rates on the following load(s), please:';
const OUTRO = 'Kindly inform us if there are advances, fees, or issues of any kind with the load(s).';

/** The body (without the signature) as HTML: greeting, the table of loads, the closing line. */
export function rvBodyHtml(group: RvLoad[]): string {
  const cell = 'border:1px solid #999;padding:4px 10px;';
  const head = ['Inv#', 'Load#', 'Amount', 'Carrier', 'Note'].map((h) => `<th style="${cell}text-align:center"><u>${h}</u></th>`).join('');
  const rows = group
    .map((l) => `<tr>${[l.invoiceNo, l.load, money(l.amount), l.carrier, l.note].map((v) => `<td style="${cell}">${esc(v)}</td>`).join('')}</tr>`)
    .join('');
  return `<p>Hello,</p><p>${INTRO}</p><table style="border-collapse:collapse;font-size:11pt"><tr>${head}</tr>${rows}</table><p>${OUTRO}</p><p>Best regards,</p>`;
}

/** The same letter as plain text. */
export function rvBodyText(group: RvLoad[]): string {
  return ['Hello,', '', INTRO, '', ...group.map((l) => `Inv# ${l.invoiceNo} | Load# ${l.load || '-'} | ${money(l.amount)} | ${l.carrier}${l.note ? ` | ${l.note}` : ''}`), '', OUTRO, '', 'Best regards,'].join('\n');
}
