/**
 * The deeper look at an invoice the Daily check thinks was billed to the wrong broker: several independent checks, each
 * written down with why it passed or failed, and a verdict from all of them. The IO lives in deepCheckRun.ts.
 */
import { editDistance, isFreeMail, isIgnoredDomain, registrableDomain, skeleton } from '@/lib/brokerDomains';
import { nameWords } from '@/lib/brokerAi';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { loadShapes, prefixShape } from '@/lib/loadNumbers';

export type StepStatus = 'pass' | 'fail' | 'info' | 'skipped';

/** One check, what it found, and which way it points. */
export interface AuditStep {
  title: string;
  status: StepStatus;
  /** Why, in a sentence: what was looked at and what it showed. */
  detail: string;
}

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Every email domain the AI listed whose address is really written on the pages. */
export function checkInventory(fields: Record<string, unknown>, pageText: string, ownDomains: string[] = []): string[] {
  const text = squash(pageText);
  const out = new Set<string>();
  for (const e of Array.isArray(fields.emails) ? (fields.emails as { email?: unknown; quote?: unknown }[]) : []) {
    if (typeof e?.email !== 'string' || typeof e.quote !== 'string' || !e.email.includes('@')) continue;
    const quote = squash(e.quote);
    if (quote.length < 5 || !text.includes(quote) || !quote.includes(squash(e.email))) continue;
    const host = e.email.slice(e.email.indexOf('@') + 1).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(host)) continue;
    const domain = registrableDomain(host);
    if (domain && !isFreeMail(domain) && !isIgnoredDomain(domain) && !ownDomains.includes(domain)) out.add(domain);
  }
  return [...out];
}

export interface SequenceFit {
  /** `unknown`: too few paid loads to say. */
  status: 'fits' | 'unlike' | 'unknown';
  detail: string;
}

/** Fewest recent paid invoices that say anything about a broker's load numbers. */
export const FEWEST_PAID = 3;

/**
 * Whether a load number follows the broker's recent paid ones: the same shape, and the same first digits (numbers count
 * upwards, so a month or two on they still start alike). Meaningless for old invoices, so only recent paid ones are given.
 */
export function sequenceFit(load: string, recentPaidLoads: string[], alsoSeen: string[] = []): SequenceFit {
  const paid = recentPaidLoads.map((l) => l.trim()).filter(Boolean);
  // The reader may have taken another reference for the load number: any number on the rate con that follows the paid ones settles it.
  if (load.trim() && paid.length >= FEWEST_PAID) {
    const own = alsoSeen.find((token) => token !== load.trim() && sequenceFit(token, paid).status === 'fits');
    if (own) return { status: 'fits', detail: `Load ${own} on the rate con follows the ${paid.length} paid loads from the last 2 months (${paid.slice(0, 3).join(', ')}).` };
  }
  if (!load.trim()) return { status: 'unknown', detail: 'This invoice has no load number to compare.' };
  if (paid.length < FEWEST_PAID) return { status: 'unknown', detail: `Only ${paid.length} paid invoice${paid.length === 1 ? '' : 's'} from the last 2 months: too few to compare.` };
  const [shape] = loadShapes(load);
  if (!shape) return { status: 'unknown', detail: `Load ${load} is not a plain load number.` };
  const same = paid.filter((p) => loadShapes(p)[0] === shape);
  const prefix = prefixShape(load);
  const alike = prefix ? same.filter((p) => prefixShape(p) === prefix) : same;
  const share = alike.length / paid.length;
  // Plain numbers that count upwards (or wander in a band): inside the recent paid range, give or take 15%, follows them.
  const numbers = same.map((p) => Number(p.replace(/[^0-9]/g, ''))).filter((n) => Number.isFinite(n) && n > 0);
  const value = Number(load.replace(/[^0-9]/g, ''));
  if (/^[0-9]+$/.test(load.trim()) && numbers.length >= FEWEST_PAID && value >= Math.min(...numbers) * 0.85 && value <= Math.max(...numbers) * 1.15) {
    return { status: 'fits', detail: `Load ${load} is in the range of the ${paid.length} paid loads from the last 2 months (${Math.min(...numbers)} to ${Math.max(...numbers)}).` };
  }
  const example = paid.slice(0, 3).join(', ');
  if (share >= 0.6) return { status: 'fits', detail: `Load ${load} follows the ${paid.length} paid loads from the last 2 months (${example}): same format${prefix ? ' and same first digits' : ''}.` };
  return {
    status: 'unlike',
    detail: `Load ${load} is unlike the ${paid.length} paid loads from the last 2 months (${example}): ${same.length === 0 ? 'a different format' : 'the same format, but different first digits'}.`,
  };
}

export interface Verdict {
  level: 'ok' | 'warning' | 'error';
  label: string;
  /** How many checks point each way. */
  against: number;
  support: number;
  summary: string;
}

/** The checks' own readings of what they found, for `decide`. */
export interface Evidence {
  /** The AI found the system's domain for this broker on the rate con: the reader missed it. */
  aiFoundSystemDomain: boolean;
  /** The AI read the rate con and found no domain of the billed broker either. */
  aiFoundNone: boolean;
  sequence: SequenceFit['status'];
  /** The domains on paid rate cons of this broker, against this one's. */
  paidDomains: 'same' | 'different' | 'unknown';
  /** The saved logo of the billed broker: found on the rate con, absent, or none saved. */
  logo: 'found' | 'absent' | 'none';
  /** The system holds no domain for the billed broker: the first reading had nothing to compare with, so it is no evidence. */
  systemEmpty?: boolean;
  /** The AI read a different company as the broker. */
  otherName?: boolean;
  /** This client's own history with the broker: dealt with before and paid, only a few invoices, or never before. */
  relationship?: 'established' | 'thin' | 'new' | 'unknown';
  /** How many times invoices billed to this broker were confirmed to be the wrong broker, at any client. */
  markedWrong?: number;
  /** A similar broker whose approved domain is on this rate con. */
  similarOnRc?: boolean;
  /** The AI read the billed broker's own name on the rate con (the rate con has no email address to compare). */
  nameMatches?: boolean;
}

export interface Relationship {
  status: 'established' | 'thin' | 'new';
  detail: string;
}

/** What this client's other invoices to the broker say: a broker billed again and again and paid is probably the right one. */
export function relationship(counts: { paid: number; open: number; older: number }, broker: string): Relationship {
  const paid = counts.paid + counts.older;
  const total = paid + counts.open;
  if (total === 0) return { status: 'new', detail: `This client has no other invoice to ${broker} in the last year: the first time it bills this broker, so it may be a mistake.` };
  if (paid >= 3) return { status: 'established', detail: `This client has billed ${broker} before: ${paid} other invoices were paid${counts.open ? `, ${counts.open} are still open` : ''}.` };
  if (paid === 0) return { status: 'new', detail: `This client has ${total} other invoice${total === 1 ? '' : 's'} to ${broker} in the last year, but none has been paid yet.` };
  return { status: 'thin', detail: `Only ${total} other invoice${total === 1 ? '' : 's'} to ${broker} in the last year (${paid} paid): too few to be sure this client really works with this broker.` };
}

/** Brokers whose names are alike: sharing a word that names the company, or the same letters give or take two. */
export function similarBrokers(known: { key: string; name: string }[], targets: string[], excludeKeys: string[]): { key: string; name: string }[] {
  const out: { key: string; name: string }[] = [];
  for (const k of known) {
    if (excludeKeys.includes(k.key) || out.some((o) => o.key === k.key)) continue;
    const mine = nameWords(k.name);
    const alike = targets.some((t) => {
      const theirs = nameWords(t);
      if (mine.length === 0 || theirs.length === 0) return false;
      const shared = mine.filter((w) => theirs.includes(w)).length;
      if (shared >= 1 && shared / Math.max(mine.length, theirs.length) >= 0.5) return true;
      const a = skeleton(mine.join(''));
      const b = skeleton(theirs.join(''));
      return Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 2;
    });
    if (alike) out.push(k);
    if (out.length >= 4) break;
  }
  return out;
}

/** The verdict from every check. A rate con the reader missed a domain on is cleared; wrong needs several checks to agree. */
export function decide(e: Evidence): Verdict {
  if (e.aiFoundSystemDomain) {
    return { level: 'ok', label: 'Matches (AI found the domain)', against: 0, support: 1, summary: 'The first reading missed the broker’s domain; the AI found it on the rate con.' };
  }
  const against =
    (e.aiFoundNone ? 1 : 0) +
    (e.sequence === 'unlike' ? 1 : 0) +
    (e.paidDomains === 'different' ? 1 : 0) +
    (e.logo === 'absent' ? 1 : 0) +
    (e.systemEmpty ? 0 : 1) + // the first reading
    (e.otherName ? 1 : 0) + // the AI's different name
    (e.relationship === 'new' || e.relationship === 'thin' ? 1 : 0) + // never, or hardly ever, billed to this broker before
    ((e.markedWrong ?? 0) >= 2 ? 1 : 0) + // this broker has been the wrong one before
    (e.similarOnRc ? 1 : 0); // a similar broker's own domain is on this rate con
  // The same domains on this broker's own paid rate cons is the strongest sign: that is what its rate cons look like.
  const support = (e.sequence === 'fits' ? 1 : 0) + (e.paidDomains === 'same' ? 2 : 0) + (e.logo === 'found' ? 1 : 0) + (e.relationship === 'established' ? 1 : 0) + (e.nameMatches ? 2 : 0);
  // The broker's own name is on the rate con and nothing contradicts it: several checks agree, so it is settled.
  if (e.nameMatches && support >= 4 && against <= 1) {
    return { level: 'ok', label: 'Matches (name, load, history)', against, support, summary: 'The rate con names this broker, and its load number, paid history and logo agree.' };
  }
  if (e.nameMatches && against >= support) {
    return { level: 'warning', label: 'Name matches, not confirmed', against, support, summary: 'The rate con names this broker, but the other checks do not settle it: look at it.' };
  }
  if (support >= 2 && against <= support + 1) {
    return { level: 'warning', label: 'Probably fine', against, support, summary: `The domain did not match the system, but the other checks agree with the billed broker (its paid rate cons look the same, or its load and logo fit).` };
  }
  if (against >= 3 && support === 0) {
    return { level: 'error', label: `Wrong broker (${against} checks agree)`, against, support, summary: `${against} independent checks point to a different broker.` };
  }
  return { level: 'error', label: 'Wrong broker? (not confirmed)', against, support, summary: `${against} check${against === 1 ? '' : 's'} against, ${support} for: look at it.` };
}

/** Every check in words, for and against, and what would settle the rest: the last line of the breakdown. */
export function matchSummary(e: Evidence, verdict: Verdict): AuditStep {
  const stands: string[] = [];
  const against: string[] = [];
  const missing: string[] = [];
  if (e.aiFoundSystemDomain) stands.push('the system’s domain is on the rate con (the AI found it)');
  if (e.nameMatches) stands.push('the rate con names this broker');
  if (e.sequence === 'fits') stands.push('the load number follows its paid invoices');
  else if (e.sequence === 'unlike') against.push('the load number is unlike its paid invoices');
  else missing.push('too few paid invoices to compare the load number');
  if (e.paidDomains === 'same') stands.push('the rate con shows the same domains as its paid rate cons');
  else if (e.paidDomains === 'different') against.push('the rate con shows other domains than its paid rate cons');
  else if (!e.aiFoundSystemDomain) missing.push('no domain on the rate con to compare');
  if (e.logo === 'found') stands.push('its logo is on the rate con');
  else if (e.logo === 'absent') against.push('its saved logo is not on the rate con');
  else missing.push('no logo saved for this broker');
  if (e.relationship === 'established') stands.push('this client has billed it many times before');
  else if (e.relationship === 'thin' || e.relationship === 'new') against.push('this client has billed it only a few times, or never');
  if ((e.markedWrong ?? 0) >= 2) against.push(`it was confirmed wrong ${e.markedWrong} times before`);
  if (e.similarOnRc) against.push('a similar broker’s domain is on this rate con');
  if (e.aiFoundNone) against.push('the AI found none of the system’s domains on the rate con');
  const matched = verdict.level === 'ok';
  return {
    title: 'Result: is it the billed broker?',
    status: matched ? 'pass' : verdict.level === 'error' ? 'fail' : 'info',
    detail: `${matched ? 'Matched.' : 'Not matched.'} ${stands.length ? `For: ${stands.join('; ')}. ` : ''}${against.length ? `Against: ${against.join('; ')}. ` : ''}${!matched && missing.length ? `Could not check: ${missing.join('; ')}. ` : ''}${!matched ? 'A person decides.' : ''}`.trim(),
  };
}

/** The outcome carrying the deeper look: its verdict and every step. */
export function withDeepCheck(outcome: InvoiceOutcome, steps: AuditStep[], verdict: Verdict): InvoiceOutcome {
  return {
    ...outcome,
    level: verdict.level,
    kind: verdict.level === 'ok' ? 'matches' : outcome.kind,
    label: verdict.label,
    compared: verdict.level === 'ok' ? true : outcome.compared,
    message: verdict.level === 'ok' ? '' : `${verdict.summary} ${outcome.message}`.trim(),
    audit: steps,
  };
}

/**
 * The steps of an ordinary flagged row, written from what was saved with it, so every row can say why: older rows
 * and ones that did not go through the deeper look included.
 */
export function basicAudit(o: InvoiceOutcome): AuditStep[] {
  if (o.audit?.length) return o.audit;
  const steps: AuditStep[] = [];
  const found = o.found?.length ? o.found.join(', ') : 'none';
  const expected = o.expected?.length ? o.expected.join(', ') : 'none';
  switch (o.kind) {
    case 'scan':
      steps.push({ title: '1. Reading the rate con', status: 'fail', detail: `${o.message} Nothing could be compared, so this is not a wrong-broker verdict either way.` });
      break;
    case 'failed':
    case 'no_rate_con':
      steps.push({ title: '1. Getting the rate con', status: 'fail', detail: o.message });
      break;
    case 'not_set_up':
      steps.push({ title: '1. Domain on the rate con against the system', status: 'skipped', detail: `The system holds no approved domain for ${o.broker}, so there is nothing to compare with. The rate con shows: ${found}.` });
      break;
    default:
      steps.push({ title: '1. Domain on the rate con against the system', status: o.level === 'ok' ? 'pass' : 'fail', detail: `The system holds ${expected}; the rate con shows ${found}.${o.message ? ` ${o.message}` : ''}` });
  }
  if (o.kind === 'wrong_load') steps.push({ title: '2. Load number against the brokers’ formats', status: 'fail', detail: o.message });
  steps.push(
    o.aiChecked
      ? { title: `${steps.length + 1}. AI second look`, status: 'info', detail: o.aiNote ?? 'The AI looked at the rate con and could not settle it either way.' }
      : { title: `${steps.length + 1}. AI second look`, status: 'skipped', detail: o.aiSkipped ? `Not made: ${o.aiSkipped}` : 'Not made on this row.' }
  );
  return steps;
}
