/**
 * The daily check of purchased batches: when it runs (every 30 minutes inside a window in Macedonia time),
 * which batches it looks at (the day's PROCESSED ones, and ones still on their way that have an amount, once each), and how a batch is judged from what the
 * rate confirmations' email domains say about their brokers.
 */
import type { BrokerCheck } from '@/lib/brokerKnowledge';
import type { LoadJudgement } from '@/lib/loadNumbers';
import { nameWords } from '@/lib/brokerAi';
import { isCheckableBatch } from '@/lib/batchStatus';
import type { BolReport } from '@/lib/bolCheck';
import type { InvoiceFacts } from '@/lib/invoiceChecklist';

export const MONITOR_ZONE = 'Europe/Skopje';
export const SLOT_MINUTES = 30;
const SLOT_MS = SLOT_MINUTES * 60_000;

/** Times as "HH:MM" in Macedonia time. An end before the start means the window runs past midnight. */
export interface CheckWindow {
  start: string;
  end: string;
}

/** Purchases happen from 5 PM to 12 PM (noon, the next day) Macedonia time. */
export const DEFAULT_WINDOW: CheckWindow = { start: '17:00', end: '12:00' };

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Macedonia's calendar date (YYYY-MM-DD) and minutes after midnight at an instant. */
export function skopje(at: Date): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MONITOR_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, minutes: Number(part('hour')) * 60 + Number(part('minute')) };
}

const dayBefore = (isoDate: string) => new Date(Date.parse(`${isoDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** Whether an automatic check may run at this moment. The end time itself still counts. */
export function inWindow(at: Date, window: CheckWindow = DEFAULT_WINDOW): boolean {
  const now = skopje(at).minutes;
  const start = minutesOf(window.start);
  const end = minutesOf(window.end);
  return start < end ? now >= start && now <= end : now >= start || now <= end;
}

/**
 * The day whose batches are being bought: the date the window began. A window from 17:00 to 12:00 that is
 * running at 08:00 belongs to the day before, because the portal dates a batch by the day it was purchased.
 */
export function businessDay(at: Date, window: CheckWindow = DEFAULT_WINDOW): string {
  const local = skopje(at);
  const start = minutesOf(window.start);
  const end = minutesOf(window.end);
  return start >= end && local.minutes <= end ? dayBefore(local.date) : local.date;
}

/** The start of the 30-minute slot an instant falls in. It is the same for every computer, so a slot can be claimed once. */
export const slotStart = (at: Date): string => new Date(Math.floor(at.getTime() / SLOT_MS) * SLOT_MS).toISOString();

/** The first slot after this moment that is inside the window, or null if there is none within two days. */
export function nextRun(at: Date, window: CheckWindow = DEFAULT_WINDOW): Date | null {
  for (let slot = Math.floor(at.getTime() / SLOT_MS) + 1, i = 0; i < 100; slot += 1, i += 1) {
    const candidate = new Date(slot * SLOT_MS);
    if (inWindow(candidate, window)) return candidate;
  }
  return null;
}

// ---- judging ----

export type Level = 'ok' | 'warning' | 'error';

/** What is wrong, in a word, for the list. */
export type OutcomeKind = 'matches' | 'wrong_broker' | 'lookalike' | 'not_on_rc' | 'not_set_up' | 'scan' | 'no_rate_con' | 'failed' | 'misread' | 'wrong_load' | 'other_company' | 'new_domain' | 'known_mixup' | 'shared_domain' | 'bol_mismatch';

export interface InvoiceOutcome {
  invoiceNo: string;
  broker: string;
  level: Level;
  kind?: OutcomeKind;
  /** The verdict in a few words, for a chip. */
  label?: string;
  /** The broker's domains in the system. */
  expected?: string[];
  /** The domains the rate con showed (free mail and the carrier's own left out). */
  found?: string[];
  /** What is wrong; empty when all is well. */
  message: string;
  /** The rate con was read and its domains compared with the system. */
  compared: boolean;
  /** Every check made on a suspected wrong broker, and what each found. */
  audit?: { title: string; status: 'pass' | 'fail' | 'info' | 'skipped'; detail: string }[];
  /** Why the AI did not look at this row (or its page pictures), when it did not. */
  aiSkipped?: string;
  /** What the first reading of the rate con showed, remembered so a person's decision can teach (see pairs.ts). */
  pairSig?: string;
  /** The AI read the billed broker's own name on the rate con, but no email address to compare: worth the deeper look. */
  nameMatches?: boolean;
  /** The AI read a different company as the broker, one the system does not know: worth the deeper look. */
  otherName?: string;
  /** A person confirmed this invoice really was billed to the wrong broker. */
  confirmedWrong?: boolean;
  /** A person looked at it and says it is fine: it no longer counts against the batch. */
  markedOk?: boolean;
  /** The AI took a second look at this mismatch. */
  aiChecked?: boolean;
  /** What the AI based its verdict on, as quoted from the rate con. */
  aiNote?: string;
  /** The BOL check of this invoice (when it was asked for): what was read, and how the BOL compares with the RC. */
  bolReport?: BolReport;
  /** What the check found for the invoice, kept for every invoice (passed or not) so its checklist can be shown. */
  facts?: InvoiceFacts;
}

/** What the documents allowed: a real check, or a reason there was none. */
export type Documents = 'read' | 'no_rate_con' | 'scan' | 'failed';

export function judgeInvoice(input: {
  invoiceNo: string;
  brokerName: string;
  documents: Documents;
  /** The broker check, when the rate confirmation was read. */
  check: BrokerCheck | null;
  /** Why the documents could not be had. */
  reason?: string;
  /** The rate con's load number against the formats learned for the billed broker. */
  load?: LoadJudgement;
}): InvoiceOutcome {
  const outcome = judgeDomains(input);
  const load = input.load;
  // A load number that fits another broker's format and not this one's: billed to the wrong broker or division.
  // The load number the broker was billed is written on the documents: the reader just took another reference (a BOL's, a PO).
  if (load?.status === 'other' && load.billedOnDocs) return outcome;
  if (load?.status === 'other' && outcome.kind !== 'wrong_broker') {
    // Plain digits fit many brokers: red only for a format with its own look, or a broker whose name is related.
    const mine = new Set(nameWords(outcome.broker));
    const related = load.others.some((o) => nameWords(o).some((w) => mine.has(w)));
    const distinctive = load.specific || !/^\d+$/.test(load.number.replace(/^#\s*/, ''));
    // The broker's own domain is on the rate con and the load number is only a count of digits many brokers share: nothing to say.
    if (outcome.level === 'ok' && !distinctive && !related) return outcome;
    return {
      ...outcome,
      level: distinctive || related ? 'error' : 'warning',
      kind: 'wrong_load',
      label: 'Load of another broker',
      message: `Load ${load.number} looks like ${load.others.join(' / ')}, not ${outcome.broker}. ${outcome.broker}'s loads look like ${load.expected.join(', ')}.${load.billed ? ` The billed load ${load.billed} is not written on any page of the documents.` : ''}${outcome.message ? ` ${outcome.message}` : ''}`,
    };
  }
  return outcome;
}

function judgeDomains(input: Parameters<typeof judgeInvoice>[0]): InvoiceOutcome {
  const base = { invoiceNo: input.invoiceNo, broker: input.brokerName.trim(), compared: false };
  if (input.documents === 'failed') {
    return { ...base, level: 'warning', kind: 'failed', label: 'Not downloaded', message: `Documents could not be downloaded${input.reason ? ` (${input.reason})` : ''}` };
  }
  if (input.documents === 'scan') {
    return { ...base, level: 'warning', kind: 'scan', label: 'Scan, not read', message: `The rate con is a scan or has no PDF text, so it was not checked${input.reason ? ` (${input.reason})` : ''}` };
  }
  if (input.documents === 'no_rate_con' || !input.check) {
    return { ...base, level: 'warning', kind: 'no_rate_con', label: 'No rate con', message: 'No rate confirmation was found in the documents' };
  }
  const { status, problems, trusted, domains } = input.check;
  const seen = { compared: true, expected: trusted, found: domains.filter((d) => d.status !== 'free' && d.status !== 'carrier').map((d) => d.domain) };
  // The broker's own domain is on the rate con: other addresses beside it (a misread, a neighbour's) do not matter here.
  const ownDomain = domains.some((d) => d.status === 'verified') && input.check.wrongBroker.length === 0;
  if (status === 'verified' || ownDomain) return { ...base, ...seen, level: 'ok', kind: 'matches', label: 'Matches', message: '' };
  if (status === 'suspect' || status === 'missing') {
    const wrong = input.check.wrongBroker.length > 0;
    return {
      ...base,
      ...seen,
      level: 'error',
      kind: wrong ? 'wrong_broker' : status === 'suspect' ? 'lookalike' : 'not_on_rc',
      label: wrong ? 'Wrong broker?' : status === 'suspect' ? 'Suspect domain' : 'Domain not on RC',
      message: problems.join('. ') || `The rate con does not show ${base.broker}'s email domain`,
    };
  }
  // No approved domain to compare with: the broker is not set up yet.
  const onRc = domains.map((d) => d.domain);
  return {
    ...base,
    ...seen,
    level: 'warning',
    kind: 'not_set_up',
    label: 'Broker not set up',
    message: `Broker not set up: no approved email domain for ${base.broker}${trusted.length ? '' : onRc.length ? `; the RC shows ${onRc.join(', ')}` : ''}`,
  };
}

/** A batch is an error when any invoice is, otherwise a warning when any needs a look. */
export function judgeBatch(all: InvoiceOutcome[]): Level {
  const outcomes = all.filter((o) => !o.markedOk);
  return outcomes.some((o) => o.level === 'error') ? 'error' : outcomes.some((o) => o.level === 'warning') ? 'warning' : 'ok';
}

/** The most problems kept for one batch. */
export const MOST_PROBLEMS = 200;

export interface BatchResult {
  accountId: number;
  accountLabel: string;
  batchNo: number;
  transKey: number;
  day: string;
  status: Level;
  invoices: number;
  /** Invoices whose rate con could actually be compared with the system. */
  compared: number;
  checkAmount: number;
  /** Everything that is not all right, errors first. */
  problems: InvoiceOutcome[];
  /** The BOL check of every invoice it was asked for, whatever its result. */
  bolReports?: BolReport[];
  /** The facts behind every invoice's checklist, whatever its result. Absent on results saved before this existed. */
  checks?: InvoiceFacts[];
  checkedAt?: string;
}

/**
 * A batch's result once some of its invoices were read again. Those invoices' old entries are replaced by what the
 * second reading found; every other invoice keeps what it had, and the batch is judged again from that.
 */
export function withReread(target: BatchResult, rechecked: Set<string>, fresh: InvoiceOutcome[]): BatchResult {
  const rank = (o: InvoiceOutcome) => (o.level === 'error' ? 0 : 1);
  const problems = [...target.problems.filter((p) => !rechecked.has(p.invoiceNo)), ...fresh.filter((o) => o.level !== 'ok')]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MOST_PROBLEMS);
  const before = target.problems.filter((p) => rechecked.has(p.invoiceNo) && p.compared).length;
  // The checklists of the invoices read again are replaced by the new reading's.
  const checks = [...(target.checks ?? []).filter((c) => !rechecked.has(c.invoiceNo)), ...fresh.flatMap((o) => (o.facts ? [o.facts] : []))];
  return {
    ...target,
    problems,
    ...(checks.length ? { checks } : {}),
    status: judgeBatch(problems),
    compared: target.compared - before + fresh.filter((o) => o.compared).length,
  };
}

// ---- the run ----

export interface DayBatch {
  trans_key: number;
  batch_no: number;
  status: string;
  check_amount: number;
  invoice_count: number;
  invoices: { invoice_key: number; invoice_no: string; customer: string; amount: number; /** The load / PO the system has, when the listing carries it. */ po?: string }[];
}

export interface MonitorAccount {
  id: number;
  label: string;
}

export interface MonitorSteps {
  /**
   * The day's purchased batches of one carrier, with the invoices of the PROCESSED ones. `skip` holds the numbers of
   * batches already checked: their invoices are not listed again, which saves the portal a request each.
   */
  batches(account: MonitorAccount, day: string, skip: number[]): Promise<DayBatch[]>;
  /** Check one processed batch. A thrown error is a failure of that batch only. */
  checkBatch(account: MonitorAccount, batch: DayBatch): Promise<InvoiceOutcome[]>;
  save(result: BatchResult): Promise<void>;
}

export interface MonitorOptions {
  /** Batches already checked, as "accountId:batchNo". They are left alone unless `recheck` is set. */
  checked: Set<string>;
  recheck: boolean;
  stopped: () => boolean;
  /** Carriers checked at the same time. One by default. */
  concurrency?: number;
  onAccount?: (account: MonitorAccount, index: number, total: number) => void;
  onReading?: (account: MonitorAccount, batch: DayBatch) => void;
  onWaiting?: (account: MonitorAccount, batch: DayBatch) => void;
  onChecked?: (result: BatchResult) => void;
  onFailure?: (account: MonitorAccount, message: string, batchNo?: number) => void;
}

export interface MonitorSummary {
  carriers: number;
  checked: number;
  waiting: number;
  alreadyChecked: number;
  failed: number;
}

/** The list in a random order (Fisher-Yates), without changing the original. */
export function shuffled<T>(list: T[], random: () => number = Math.random): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export const batchKey = (accountId: number, batchNo: number) => `${accountId}:${batchNo}`;

const reason = (err: unknown) => (err instanceof Error && err.message ? err.message : 'Something went wrong');

/** Go through every carrier's batches for the day, one carrier after another, and check the processed ones. */
export async function runDay(accounts: MonitorAccount[], day: string, steps: MonitorSteps, options: MonitorOptions): Promise<MonitorSummary> {
  const summary: MonitorSummary = { carriers: accounts.length, checked: 0, waiting: 0, alreadyChecked: 0, failed: 0 };
  /** One carrier: list its batches, then check the processed ones. */
  const doAccount = async (account: MonitorAccount, index: number) => {
    options.onAccount?.(account, index, accounts.length);
    let batches: DayBatch[];
    try {
      const prefix = `${account.id}:`;
      const skip = options.recheck ? [] : [...options.checked].filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length)));
      batches = await steps.batches(account, day, skip);
    } catch (err) {
      summary.failed += 1;
      options.onFailure?.(account, reason(err));
      return;
    }
    for (const batch of batches) {
      if (options.stopped()) break;
      if (!isCheckableBatch(batch)) {
        summary.waiting += 1;
        options.onWaiting?.(account, batch);
        continue;
      }
      if (!options.recheck && options.checked.has(batchKey(account.id, batch.batch_no))) {
        summary.alreadyChecked += 1;
        continue;
      }
      try {
        options.onReading?.(account, batch);
        const outcomes = await steps.checkBatch(account, batch);
        const worst = (o: InvoiceOutcome) => (o.level === 'error' ? 0 : o.level === 'warning' ? 1 : 2);
        const result: BatchResult = {
          accountId: account.id,
          accountLabel: account.label,
          batchNo: batch.batch_no,
          transKey: batch.trans_key,
          day,
          status: judgeBatch(outcomes),
          invoices: batch.invoices.length,
          compared: outcomes.filter((o) => o.compared).length,
          checkAmount: batch.check_amount,
          bolReports: outcomes.flatMap((o) => (o.bolReport ? [o.bolReport] : [])),
          checks: outcomes.flatMap((o) => (o.facts ? [o.facts] : [])),
          problems: outcomes
            .filter((o) => o.level !== 'ok')
            .sort((a, b) => worst(a) - worst(b))
            .slice(0, MOST_PROBLEMS)
            .map(({ bolReport: _kept, facts: _facts, ...o }) => o),
        };
        await steps.save(result);
        options.checked.add(batchKey(account.id, batch.batch_no));
        summary.checked += 1;
        options.onChecked?.(result);
      } catch (err) {
        summary.failed += 1;
        options.onFailure?.(account, reason(err), batch.batch_no);
      }
    }
  };
  // Several carriers at a time: mostly they wait on the portal and the AI, so they overlap well.
  let cursor = 0;
  const worker = async () => {
    while (!options.stopped()) {
      const index = cursor;
      cursor += 1;
      if (index >= accounts.length) break;
      await doAccount(accounts[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 1, accounts.length)) }, worker));
  return summary;
}
