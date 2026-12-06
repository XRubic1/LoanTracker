/**
 * What has been learned about each broker (its domains and what its load numbers look like), and how a rate
 * confirmation is checked against it.
 *
 * The rule that matters: documents only ever add candidates. A domain or format counts as the broker's own
 * only after a person confirmed it (here, or by teaching it on the Batches page), because a fraudulent rate
 * confirmation would otherwise teach its own address.
 */
import type { BillingCheck, ReadPage, Reading, RuleBook } from '@/lib/batchReading';
import { companyMentioned, sameCompany, valuePages } from '@/lib/rateCon';
import { brokerKey, ruleDomains } from '@/lib/rateConRules';
import {
  cleanHost,
  editDistance,
  findPageDomains,
  hasUnusualCharacters,
  isFreeMail,
  isIgnoredDomain,
  registrableDomain,
  resemblance,
  type FoundDomain,
} from '@/lib/brokerDomains';

export type FactKind = 'domain' | 'load_format';
/**
 * `candidate`: seen in documents, not reviewed. `confirmed`: a person says it is the broker's. `rejected`: a
 * person says it is wrong or fraudulent. `ignored`: harmless but not the broker's, such as a tracking service.
 */
export type FactStatus = 'candidate' | 'confirmed' | 'rejected' | 'ignored';

export interface BrokerFact {
  brokerKey: string;
  brokerName: string;
  kind: FactKind;
  value: string;
  status: FactStatus;
  /** How many invoices, in how many batches, it was seen on. */
  invoices: number;
  batches: number;
  /** One load number that has this format. */
  example: string | null;
  reviewedBy: string | null;
  /** Confirmed by the automatic rule, not by a person (see autoConfirm.ts). A person can still reject it. */
  auto?: boolean;
}

/** Something one invoice showed. It carries no status: a sighting can never confirm anything. */
export interface Sighting {
  brokerKey: string;
  brokerName: string;
  kind: FactKind;
  value: string;
  example: string | null;
}

export const sameFact = (a: Pick<BrokerFact, 'brokerKey' | 'kind' | 'value'>, b: Pick<BrokerFact, 'brokerKey' | 'kind' | 'value'>) =>
  a.brokerKey === b.brokerKey && a.kind === b.kind && a.value === b.value;

// ---- load numbers ----

/**
 * What a load number looks like: leading letters as they are, `#` for each digit, `@` for any later letter,
 * the rest as written. Null for text that is not one plain number.
 */
export function loadShape(load: string): string | null {
  const text = load.trim().toUpperCase().replace(/^#\s*/, '');
  if (text.length > 30 || /\s/.test(text) || (text.match(/\d/g)?.length ?? 0) < 3) return null;
  const prefix = /^[A-Z]*/.exec(text)![0];
  return prefix + text.slice(prefix.length).replace(/\d/g, '#').replace(/[A-Z]/g, '@');
}

export function fitsShape(load: string, shape: string): boolean {
  const pattern = [...shape.trim().toUpperCase()]
    .map((c) => (c === '#' ? '\\d' : c === '@' ? '[A-Z]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${pattern}$`).test(load.trim().toUpperCase().replace(/^#\s*/, ''));
}

/** A format in words, such as "T then 8 digits". */
export function describeShape(shape: string): string {
  return (shape.match(/#+|@+|[^#@]+/g) ?? [])
    .map((part) => {
      const many = part.length === 1 ? '' : 's';
      if (part[0] === '#') return `${part.length} digit${many}`;
      if (part[0] === '@') return `${part.length} letter${many}`;
      return `“${part}”`;
    })
    .join(', ');
}

/** A format someone typed, tidied. Null when it asks for no digits. */
export function cleanShape(raw: string): string | null {
  const shape = raw.trim().toUpperCase();
  return shape.includes('#') && shape.length <= 30 && !/\s/.test(shape) ? shape : null;
}

export interface LoadCheck {
  /** `unknown`: no format has been confirmed for this broker. */
  status: 'fits' | 'misfit' | 'unknown';
  number: string;
  /** The confirmed formats. */
  expected: string[];
}

/** The billed load number (or, without one, the rate con's) against the broker's formats. */
export function checkLoad(portalLoad: string, rateConLoad: string | null, facts: BrokerFact[]): LoadCheck {
  const number = portalLoad.trim() || (rateConLoad ?? '').trim();
  const formats = facts.filter((f) => f.kind === 'load_format');
  const expected = formats.filter((f) => f.status === 'confirmed').map((f) => f.value);
  if (!number) return { status: 'unknown', number, expected };
  if (expected.some((shape) => fitsShape(number, shape))) return { status: 'fits', number, expected };
  const rejected = formats.some((f) => f.status === 'rejected' && fitsShape(number, f.value));
  return { status: expected.length || rejected ? 'misfit' : 'unknown', number, expected };
}

// ---- domains ----

export type DomainStatus =
  | 'verified'
  | 'lookalike'
  | 'rejected'
  | 'unusual'
  | 'doubtful'
  | 'other-broker'
  | 'free'
  | 'carrier'
  | 'ignored'
  | 'unverified';

/** The verdicts that mean "stop and look". */
export const SUSPECT: DomainStatus[] = ['lookalike', 'rejected', 'unusual'];

export interface DomainVerdict {
  domain: string;
  status: DomainStatus;
  /** Why, or whom it belongs to. */
  detail?: string;
}

export interface DomainContext {
  brokerName: string;
  carrierName: string;
  /** Every broker's facts: an imitation of any known domain counts. */
  facts: BrokerFact[];
  /** Domains taught as this broker's on the Batches page. */
  taught: string[];
  /** Domains the portal's broker search holds for this broker. Counted among `taught`, named apart for what is said. */
  system?: string[];
}

const asDomain = (value: string) => registrableDomain(cleanHost(value) ?? value.trim().toLowerCase());

/** The domains that count as this broker's: confirmed, or taught and not since rejected. */
export function trustedDomains(brokerName: string, facts: BrokerFact[], taught: string[]): string[] {
  const key = brokerKey(brokerName);
  const mine = facts.filter((f) => f.kind === 'domain' && f.brokerKey === key);
  const confirmed = mine.filter((f) => f.status === 'confirmed').map((f) => f.value);
  const overruled = new Set(facts.filter((f) => f.kind === 'domain' && f.status === 'rejected').map((f) => f.value));
  const settled = new Set(mine.filter((f) => f.status !== 'candidate').map((f) => f.value));
  const fromTeaching = taught.map(asDomain).filter((d) => !overruled.has(d) && !settled.has(d) && !isFreeMail(d));
  return [...new Set([...confirmed, ...fromTeaching])];
}

/** A word of the broker's name that the domain spells almost, but not quite. */
function misspeltName(brokerName: string, domain: string): string | null {
  const label = domain.split('.')[0].replace(/-/g, '');
  const words = brokerKey(brokerName)
    .split(' ')
    .filter((w) => w.length >= 6 && !/^(logistics|transport|transportation|trucking|freight|express|carriers?|brokerage|services|solutions|worldwide)$/.test(w));
  return words.find((w) => !label.includes(w) && editDistance(label, w) === 1) ?? null;
}

export function judgeDomain(found: FoundDomain, context: DomainContext): DomainVerdict {
  const { brokerName, carrierName, facts, taught } = context;
  const { domain } = found;
  const key = brokerKey(brokerName);
  const domains = facts.filter((f) => f.kind === 'domain');
  const mine = domains.filter((f) => f.brokerKey === key);
  const confirmed = mine.filter((f) => f.status === 'confirmed').map((f) => f.value);
  const own = mine.find((f) => f.value === domain);
  const verdict = (status: DomainStatus, detail?: string): DomainVerdict => ({ domain, status, detail });
  /** The first of these domains this one imitates. */
  const imitates = (known: string[], closely: boolean): DomainVerdict | null => {
    for (const real of known) {
      const why = resemblance(found, real, closely);
      if (why) return verdict('lookalike', `Looks like ${real}: ${why}`);
    }
    return null;
  };

  if (own?.status === 'confirmed') {
    return imitates(confirmed.filter((real) => found.hosts.some((h) => `.${h}.`.includes(`.${real}.`))), true) ?? verdict('verified');
  }
  if (own?.status === 'rejected') return verdict('rejected', 'Rejected for this broker');
  const rejected = domains.find((f) => f.value === domain && f.status === 'rejected');
  if (rejected) return verdict('rejected', `Rejected for ${rejected.brokerName}`);
  if (found.hosts.some(hasUnusualCharacters)) {
    const like = imitates([...confirmed, ...taught.map(asDomain)], true);
    return verdict('unusual', `Has unusual characters${like ? `. ${like.detail}` : ''}`);
  }
  // Confirmed domains come before taught ones, so teaching an imitation does not clear it.
  const ofConfirmed = imitates(confirmed, true);
  if (ofConfirmed) return ofConfirmed;
  const trusted = trustedDomains(brokerName, facts, taught);
  if (trusted.includes(domain)) {
    const system = context.system ?? [];
    const taughtHere = taught.map(asDomain).filter((d) => !system.includes(d));
    return verdict('verified', system.includes(domain) && !taughtHere.includes(domain) ? 'Matches the portal’s broker search' : 'Taught on this page');
  }
  const others = domains.filter((f) => f.brokerKey !== key && f.status === 'confirmed');
  const owner = others.find((f) => f.value === domain);
  if (owner) return verdict('other-broker', `Confirmed for ${owner.brokerName}`);
  const imitation = imitates(trusted, true) ?? imitates(others.map((f) => f.value), false);
  if (imitation) return imitation;
  if (isFreeMail(domain)) return verdict('free', 'Free email, anyone can open one');
  if (!companyMentioned(brokerName, [], [{ domain, free: false, carrier: false }]) && companyMentioned(carrierName, [], [{ domain, free: false, carrier: false }])) {
    return verdict('carrier');
  }
  if (own?.status === 'ignored') return verdict('ignored', 'Marked as not the broker’s');
  if (trusted.length === 0) {
    // Nothing confirmed yet: point at a spelling that is rare beside a much more usual one.
    const usual = mine.find((f) => f.value !== domain && f.invoices >= 3 && f.invoices >= 3 * Math.max(own?.invoices ?? 0, 1) && resemblance(found, f.value, true));
    if (usual) return verdict('doubtful', `Close to ${usual.value}, seen on ${usual.invoices} invoices (neither is confirmed)`);
    const word = misspeltName(brokerName, domain);
    if (word) return verdict('doubtful', `Spelled unlike “${word}” in the broker’s name`);
  }
  return verdict('unverified', 'Not confirmed as this broker’s');
}

/** Why a fact in the review list deserves a second look, if it does. */
export function domainWarning(fact: BrokerFact, facts: BrokerFact[]): string | null {
  const found = { domain: fact.value, hosts: [fact.value] };
  const verdict = judgeDomain(found, {
    brokerName: fact.brokerName,
    carrierName: '',
    // As if this one had not been reviewed yet.
    facts: facts.map((f) => (sameFact(f, fact) ? { ...f, status: 'candidate' as const } : f)),
    taught: [],
  });
  return SUSPECT.includes(verdict.status) || verdict.status === 'doubtful' || verdict.status === 'other-broker'
    ? (verdict.detail ?? null)
    : null;
}

// ---- one invoice ----

export interface BrokerCheck {
  brokerKey: string;
  /**
   * `suspect`: an imitated or rejected domain. `missing`: none of the broker's known domains is there.
   * `doubtful`: a possible misspelling, with nothing confirmed to settle it.
   */
  status: 'verified' | 'unverified' | 'doubtful' | 'missing' | 'suspect';
  domains: DomainVerdict[];
  trusted: string[];
  /** What counts against the invoice. */
  problems: string[];
  /** The "wrong broker?" messages among `problems`: a rate con domain that belongs to another broker. */
  wrongBroker: string[];
  load: LoadCheck;
}

/** "A", "A and B", "A, B and C". */
const listOf = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * Rate con domains that a person confirmed for other brokers, as warnings that the invoice may be billed to the
 * wrong one. Stays quiet when the billed broker's own trusted domain is also on the rate con, and when the
 * owner is the billed broker itself or the same company under another spelling.
 */
function wrongBrokerWarnings(brokerName: string, domains: DomainVerdict[], trusted: string[], facts: BrokerFact[]): string[] {
  const key = brokerKey(brokerName);
  if (domains.some((d) => d.status === 'verified' && trusted.includes(d.domain))) return [];
  const warnings: string[] = [];
  for (const { domain, status } of domains) {
    if (status !== 'other-broker') continue;
    const owners = facts.filter((f) => f.kind === 'domain' && f.status === 'confirmed' && f.value === domain);
    if (owners.some((f) => f.brokerKey === key || sameCompany(f.brokerName, brokerName))) continue;
    const names = [...new Set(owners.map((f) => f.brokerName))];
    if (names.length === 0) continue;
    warnings.push(`Wrong broker? The rate con shows ${domain}, which belongs to ${listOf(names)}; this invoice is billed to ${brokerName.trim()}`);
  }
  return warnings;
}

export function checkBroker(input: {
  pages: ReadPage[];
  brokerName: string;
  carrierName: string;
  portalLoad: string;
  rateConLoad: string | null;
  facts: BrokerFact[];
  rules: RuleBook;
  /** The domains the portal's broker search holds for this broker: a reference, so nobody has to save each one. */
  system?: string[];
  /** The carrier's own email domains (from its client record): on every one of its rate cons, and not the broker's. */
  ownDomains?: string[];
}): BrokerCheck {
  const { pages, brokerName, carrierName, facts } = input;
  const key = brokerKey(brokerName);
  // A domain ignored everywhere (a payment service) says nothing about the broker, even when the portal holds it.
  const system = (input.system ?? []).filter((d) => !isIgnoredDomain(d));
  const taught = [...ruleDomains(input.rules[key]?.domain), ...system];
  const own = new Set((input.ownDomains ?? []).map((d) => d.toLowerCase()));
  const domains = findPageDomains(valuePages(pages)).filter((found) => !own.has(found.domain)).map((found) => judgeDomain(found, { brokerName, carrierName, facts, taught, system }));
  const trusted = trustedDomains(brokerName, facts, taught);
  const suspects = domains.filter((d) => SUSPECT.includes(d.status));
  const wrongBroker = wrongBrokerWarnings(brokerName, domains, trusted, facts);
  const problems = [...suspects.map((d) => `Email domain: ${d.domain}. ${d.detail}`), ...wrongBroker];
  const verified = domains.some((d) => d.status === 'verified');
  if (!verified && trusted.length) {
    const onRc = domains.filter((d) => !isFreeMail(d.domain)).map((d) => d.domain);
    problems.push(
      trusted.every((d) => system.includes(d))
        ? `Check that this is the right broker: the portal lists ${trusted.join(', ')} for ${brokerName.trim()}, but the RC shows ${onRc.length ? onRc.join(', ') : 'no email domain'}`
        : `Email domain: ${trusted.join(', ')} is not on the RC`
    );
  }
  return {
    brokerKey: key,
    status: suspects.length || wrongBroker.length
      ? 'suspect'
      : verified
        ? 'verified'
        : trusted.length
          ? 'missing'
          : domains.some((d) => d.status === 'doubtful')
            ? 'doubtful'
            : 'unverified',
    domains,
    trusted,
    problems,
    wrongBroker,
    load: checkLoad(input.portalLoad, input.rateConLoad, facts.filter((f) => f.brokerKey === key)),
  };
}

/** The reading without the older domain check, which `checkBroker` replaces. */
export const withoutDomainCheck = (reading: Reading): Reading => ({ ...reading, brokerDomains: null });

/** The billing check with the broker check counted in. */
export function withBrokerCheck(billing: BillingCheck, broker: BrokerCheck): BillingCheck {
  const problems = [...billing.problems, ...broker.problems];
  const doubt = billing.unverified.length > 0 || broker.load.status === 'misfit' || broker.status === 'doubtful';
  return { ...billing, problems, status: problems.length ? 'mismatch' : doubt ? 'unverified' : 'match' };
}

/** Whether a domain is the carrier's own, going by their names. */
export function isCarriersDomain(domain: string, brokerName: string, carrierName: string): boolean {
  const one = [{ domain, free: false, carrier: false }];
  return !companyMentioned(brokerName, [], one) && companyMentioned(carrierName, [], one);
}

/**
 * What one invoice's documents show about its broker. A load number is learned only when the portal's number
 * is also on the rate confirmation.
 */
export function sightingsFrom(input: {
  pages: ReadPage[];
  brokerName: string;
  carrierName: string;
  portalLoad: string;
  reading: Reading | null;
  /** The carrier's own email domains, which say nothing about the broker. */
  ownDomains?: string[];
}): Sighting[] {
  const { brokerName, carrierName, reading } = input;
  const key = brokerKey(brokerName);
  if (!key) return [];
  const base = { brokerKey: key, brokerName: brokerName.trim().slice(0, 200) };
  const own = new Set((input.ownDomains ?? []).map((d) => d.toLowerCase()));
  const out: Sighting[] = findPageDomains(valuePages(input.pages))
    .filter(({ domain }) => !isFreeMail(domain) && domain.length <= 200 && !own.has(domain) && !isCarriersDomain(domain, brokerName, carrierName))
    .map(({ domain }) => ({ ...base, kind: 'domain' as const, value: domain, example: null }));
  const load = input.portalLoad.trim();
  const shape = reading?.loadOk ? loadShape(load) : null;
  if (shape) out.push({ ...base, kind: 'load_format', value: shape, example: load.toUpperCase() });
  return out;
}
