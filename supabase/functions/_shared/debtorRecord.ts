/**
 * A broker (debtor) as FactorSoft holds it: the portal's `getdebtorinfo` row, read into plain fields.
 * Shared by the portal code and the MC credit lookup so every place that shows a broker reads it the same way.
 * No imports: it must run in the browser, in the edge functions and in tests.
 */

export interface DebtorRecord {
  debtorKey: number;
  name: string;
  addr1: string;
  /** City, state and zip, or empty. */
  addr2: string;
  /** Every address FactorSoft holds, lower case, without repeats. */
  emails: string[];
  /** Credit limit for the broker across all clients; 0 when none is set. */
  creditLimit: number;
  /**
   * The no-buy reason (e.g. "NO BUY") the signed-in CLIENT has for this broker. It belongs to one client's aging row,
   * not to the broker, so it is never kept or shared between carriers.
   */
  clientNoBuy: string;
  warning: string;
  /** The broker rules the office keeps, with any logins removed. */
  notes: string;
  /** The five FactorSoft buckets (1-15, 16-30, 31-45, 46-60, 61+ days) of the signed-in client only. */
  clientAging: number[];
}

/** FactorSoft fills the second address line with markers like `*******RV WEB********`. */
const isMarker = (text: string) => /\*{3,}/.test(text);

/** Every address in a FactorSoft email field, which may hold several separated by commas, semicolons or spaces. */
export function emailList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join(' ') : String(value ?? '');
  return [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
    ),
  ];
}

/**
 * Broker notes often carry the office's own web-portal logins. The notes are shown to people who must not see
 * them, so a line that holds a username, password, login or PIN is dropped.
 */
export function stripLogins(notes: string): string {
  return notes
    .split(/\r?\n/)
    .filter((line) => !/\b(user\s*name|username|password|passcode|pass\s*word|pin|login|log-in|credentials?)\b/i.test(line))
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const text = (value: unknown): string => String(value ?? '').trim();

/** The first row of a `getdebtorinfo` answer; null when FactorSoft has no such broker. */
export function readDebtorRecord(data: unknown): DebtorRecord | null {
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row !== 'object') return null;
  const addr2 = [text(row.City), text(row.State), text(row.ZipCode)].filter(Boolean).join(', ');
  const addr1 = text(row.Addr1);
  const marker = text(row.Addr2);
  return {
    debtorKey: num(row.DebtorKey),
    name: text(row.Name) || text(row.DebtorName),
    addr1: isMarker(addr1) ? '' : addr1,
    // The marker line is not an address; city, state and zip are.
    addr2: isMarker(marker) && !addr2 ? '' : addr2,
    emails: emailList(row.Email),
    creditLimit: num(row.TotalCreditLimit),
    clientNoBuy: text(row.AgeNoBuyDesc),
    warning: text(row.Warning),
    notes: stripLogins(String(row.Notes ?? '')),
    clientAging: [row.Amt0, row.Amt1, row.Amt2, row.Amt3, row.Amt4].map(num),
  };
}

/**
 * What is kept after the first carrier of a run reads a broker in full. The rest of the run's carriers reuse it and
 * only ask FactorSoft for their own aging. It is the same for every carrier: nothing in it belongs to one client.
 */
export interface StoredBroker {
  debtorKey: number;
  emails: string[];
  creditLimit: number;
  warning: string;
  notes: string;
  fetchedAt: string;
}

/** A run reads a broker once; a record this young belongs to the same run. */
export const RECORD_FRESH_MS = 20 * 60 * 60 * 1000;

export const isRecordFresh = (stored: Pick<StoredBroker, 'fetchedAt'> | null | undefined, now = Date.now()): boolean => {
  if (!stored) return false;
  const at = Date.parse(stored.fetchedAt);
  return Number.isFinite(at) && now - at >= 0 && now - at < RECORD_FRESH_MS;
};

export const storedFrom = (record: DebtorRecord, fetchedAt = new Date().toISOString()): StoredBroker => ({
  debtorKey: record.debtorKey,
  emails: record.emails,
  creditLimit: record.creditLimit,
  warning: record.warning,
  notes: record.notes,
  fetchedAt,
});

/** A portal-search broker completed from the kept record. */
export function withStored<T extends { email: string }>(broker: T, stored: StoredBroker) {
  const emails = mergeEmails(broker.email, stored.emails);
  return {
    ...broker,
    email: emails.join(', '),
    emails,
    creditLimit: stored.creditLimit,
    warning: stored.warning,
    notes: stored.notes,
  };
}

/** What the portal's broker search ("MC Check") holds for one broker. Every field may be missing. */
export interface SearchRow {
  DebtorKey?: string | number;
  MC?: string;
  DotNumber?: string;
  company?: string;
  addr1?: string;
  city?: string;
  st?: string;
  phone1?: string;
  phone2?: string;
  email?: string | string[];
  CredRate?: string;
  CreditScore?: string | number;
  Paydex?: string | number;
  DbRate?: string;
  NoBuyDesc?: string;
  Warning?: string;
  CredNote?: string;
  RateDate?: string;
  CredExpireDate?: string;
  CalcDaysToPay1?: string | number;
  CalcDaysToPay2?: string | number;
  CalcDaysToPay3?: string | number;
  CalcInvCount1?: string | number;
  CalcInvCount2?: string | number;
  CalcInvCount3?: string | number;
}

/** The credit figures of a search row, as kept and shown. Nothing in them belongs to one client. */
export interface BrokerCredit {
  rating: string;
  score: number | null;
  paydex: number | null;
  dbRate: string;
  /** Average days to pay over all invoices, the last 90 days and the last 60. */
  daysToPay: [number | null, number | null, number | null];
  /** Invoices behind those averages, in the same order. */
  invoices: [number | null, number | null, number | null];
  /** The no-buy reason that holds for the broker itself (the search row's, not one client's). */
  noBuy: string;
  note: string;
  rateDate: string;
  expires: string;
}

const numOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export const creditOf = (row: SearchRow): BrokerCredit => ({
  rating: text(row.CredRate),
  score: numOrNull(row.CreditScore),
  paydex: numOrNull(row.Paydex),
  dbRate: text(row.DbRate),
  daysToPay: [numOrNull(row.CalcDaysToPay1), numOrNull(row.CalcDaysToPay2), numOrNull(row.CalcDaysToPay3)],
  invoices: [numOrNull(row.CalcInvCount1), numOrNull(row.CalcInvCount2), numOrNull(row.CalcInvCount3)],
  noBuy: text(row.NoBuyDesc),
  note: text(row.CredNote),
  rateDate: text(row.RateDate),
  expires: text(row.CredExpireDate),
});

/** A row of `broker_factorsoft`: one broker as FactorSoft holds it. `record` is the full `getdebtorinfo` answer, when read. */
export function brokerRowFrom(row: SearchRow, record: DebtorRecord | null | undefined, now = new Date().toISOString()) {
  const debtorKey = numOrNull(row.DebtorKey) ?? 0;
  const emails = mergeEmails(row.email, record?.emails);
  return {
    debtor_key: debtorKey,
    broker_name: text(row.company),
    mc: text(row.MC).replace(/\D/g, ''),
    dot: text(row.DotNumber).replace(/^0+/, ''),
    address: text(row.addr1),
    city: text(row.city),
    state: text(row.st),
    phones: [text(row.phone1), text(row.phone2)].filter(Boolean),
    credit: creditOf(row),
    credit_fetched_at: now,
    // The full record's parts are left out when it could not be read, so an earlier read is not blanked.
    ...(record
      ? { emails, credit_limit: record.creditLimit, warning: record.warning || text(row.Warning), notes: record.notes, fetched_at: now }
      : { emails }),
  };
}

/** The addresses of both sources, the broker search's first, without repeats. */
export function mergeEmails(...lists: (string | string[] | null | undefined)[]): string[] {
  return [...new Set(lists.flatMap((l) => emailList(l)))];
}

/** A broker's name for comparing: case, punctuation and spacing ignored. "INC" or "LLC" still count: they are other companies. */
export const nameForm = (name: string): string => name.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

export const sameBrokerName = (a: string, b: string): boolean => nameForm(a) !== '' && nameForm(a) === nameForm(b);

/**
 * The search row that is this broker: the one with a FactorSoft key our invoices already carry (most billed first),
 * else the only broker of exactly that name. Never a guess between two that share the name.
 */
export function pickBrokerRow(rows: SearchRow[], name: string, billedKeys: number[]): SearchRow | 'missing' | 'ambiguous' {
  for (const key of billedKeys) {
    const billed = rows.find((r) => Number(r.DebtorKey) === key);
    if (billed) return billed;
  }
  const same = rows.filter((r) => r.DebtorKey && sameBrokerName(String(r.company ?? ''), name));
  const keys = new Set(same.map((r) => String(r.DebtorKey)));
  return keys.size === 0 ? 'missing' : keys.size > 1 ? 'ambiguous' : same[0];
}
