/**
 * Broker portfolio, the pure part: contacts (one main, any number on CC), the team's own credit limit and the limit per client,
 * and the warnings raised when a balance goes over a limit.
 */
export interface BrokerContact {
  id: number;
  name: string;
  email: string;
  phone: string;
  title: string;
  isMain: boolean;
  isCc: boolean;
}

/** One main contact at most: the first one marked wins, and a main contact is never also on CC. Main first, then CC, then the rest by name. */
export function normalizeContacts(contacts: BrokerContact[]): BrokerContact[] {
  let mainSeen = false;
  const fixed = contacts.map((c) => {
    const main = c.isMain && !mainSeen;
    if (main) mainSeen = true;
    return { ...c, isMain: main, isCc: main ? false : c.isCc };
  });
  const rank = (c: BrokerContact) => (c.isMain ? 0 : c.isCc ? 1 : 2);
  return fixed.sort((a, b) => rank(a) - rank(b) || (a.name || a.email).localeCompare(b.name || b.email));
}

export const mainContact = (contacts: BrokerContact[]): BrokerContact | null => normalizeContacts(contacts).find((c) => c.isMain) ?? null;
export const ccContacts = (contacts: BrokerContact[]): BrokerContact[] => normalizeContacts(contacts).filter((c) => c.isCc);

/** A dollar amount typed by a person. Empty means "no limit" (null); anything that is not a plain non-negative amount is undefined. */
export function parseLimit(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$\s*/, '').replace(/,/g, '');
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  return Number(t);
}

/** Over its limit. A limit that is not set (null, or 0) never warns. */
export const isOver = (balance: number, limit: number | null | undefined): boolean => limit != null && limit > 0 && balance > limit + 0.005;

export interface ClientLimit {
  accountId: number;
  client: string;
  limit: number;
}
export interface ClientBalance {
  accountId: number;
  client: string;
  balance: number;
}
export interface LimitWarning {
  brokerKey: string;
  kind: 'client' | 'own';
  /** Shown as it is, for example "Acme Freight went over the limit with Fast Trucking: $1,500 open, limit $1,000". */
  text: string;
  balance: number;
  limit: number;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Every limit of one broker that its balances are over. The client warnings come first, the biggest overshoot first. */
export function limitWarnings(input: {
  brokerKey: string;
  brokerName: string;
  ownLimit: number | null;
  /** The broker's open balance over all clients; null while it is unknown (no warning is raised on a guess). */
  ownBalance: number | null;
  clientLimits: ClientLimit[];
  balances: ClientBalance[];
}): LimitWarning[] {
  const out: LimitWarning[] = [];
  const owed = new Map(input.balances.map((b) => [b.accountId, b.balance]));
  const clients = input.clientLimits
    .map((l) => ({ l, balance: owed.get(l.accountId) ?? 0 }))
    .filter((x) => isOver(x.balance, x.l.limit))
    .sort((a, b) => b.balance - b.l.limit - (a.balance - a.l.limit));
  for (const { l, balance } of clients) {
    out.push({ brokerKey: input.brokerKey, kind: 'client', text: `${input.brokerName} went over the limit with ${l.client}: ${usd(balance)} open, limit ${usd(l.limit)}`, balance, limit: l.limit });
  }
  if (input.ownBalance != null && isOver(input.ownBalance, input.ownLimit)) {
    out.push({ brokerKey: input.brokerKey, kind: 'own', text: `${input.brokerName} went over your credit limit: ${usd(input.ownBalance)} open, limit ${usd(input.ownLimit!)}`, balance: input.ownBalance, limit: input.ownLimit! });
  }
  return out;
}

export interface EditContact {
  name: string;
  email: string;
}

/** What is wrong with a portfolio edit, in plain words, or null when it can be saved. */
export function validateEdit(input: { ownText: string; clientTexts: { client: string; text: string }[]; contacts: EditContact[] }): string | null {
  if (parseLimit(input.ownText) === undefined) return 'Your credit limit must be a plain amount, for example 25000.';
  for (const c of input.clientTexts) {
    const v = parseLimit(c.text);
    if (v == null) return `Type a limit for ${c.client}, as a plain amount, or remove the row.`;
  }
  const bad = input.contacts.findIndex((c) => !c.name.trim() && !c.email.trim());
  if (bad >= 0) return `Contact ${bad + 1} needs a name or an email, or remove it.`;
  const mail = input.contacts.find((c) => c.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()));
  if (mail) return `"${mail.email.trim()}" is not an email address.`;
  return null;
}

/** How much of a limit is used: the percent (capped at 100 for the bar, `over` for more), or null when there is no limit to measure against. */
export function usage(balance: number, limit: number | null | undefined): { pct: number; bar: number; over: boolean } | null {
  if (limit == null || !(limit > 0)) return null;
  const pct = Math.round((balance / limit) * 100);
  return { pct, bar: Math.min(100, Math.max(0, pct)), over: isOver(balance, limit) };
}
