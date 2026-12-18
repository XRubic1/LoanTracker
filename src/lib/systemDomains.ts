/**
 * The email domains the portal's broker search holds for each broker, pulled once and kept, so nobody has to save
 * each broker's domain by hand. A rate con that shows none of them is flagged to check the broker.
 */
import { getSupabase } from '@/lib/supabase';
import { isFreeMail } from '@/lib/brokerDomains';
import { parseDomains } from '@/lib/brokerList';
import { brokerKey } from '@/lib/brokerSplit';
import { loadFactorsoftByNames, type FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { lookupBroker, type PortalBatchInvoiceRow, type PortalBroker } from '@/lib/portalUpload';

const TABLE = 'broker_system_domains';
const SQL_FILE = '20261203120000_broker_system_domains.sql';
/** A broker whose search turned up no address is looked up again after this long. */
const RETRY_DAYS = 7;
/** Brokers looked up at the same time: each lookup signs in to the portal. */
const AT_ONCE = 3;

export interface SystemDomains {
  brokerKey: string;
  brokerName: string;
  /** Empty when the portal holds no business address for the broker. */
  domains: string[];
  /** The addresses the portal holds, as written there (lower case). Free mail is kept here, so they can be seen. */
  emails: string[];
  /** When the portal was asked. */
  checkedAt: string;
}

/** The business domains in the portal's email field, which may hold several addresses; free mail is left out. */
export const domainsOfEmail = (email: string): string[] => parseDomains(email).domains.filter((d) => !isFreeMail(d));

/** Every address in the portal's email field. */
export const emailsOfPortal = (email: string): string[] => [
  ...new Set(
    email
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
  ),
];

/** Every address FactorSoft holds for a broker the portal returned: the full record's list, plus the search row's field. */
export const portalEmails = (broker: Pick<PortalBroker, 'email' | 'emails'>): string[] => [...new Set([...(broker.emails ?? []).map((e) => e.toLowerCase()), ...emailsOfPortal(broker.email)])];

/** Whether the portal need not be asked again: it gave domains, or was asked recently and had none. */
export function isPulled(row: SystemDomains | undefined, now = Date.now()): boolean {
  if (!row) return false;
  if (row.domains.length > 0) return true;
  return now - new Date(row.checkedAt).getTime() < RETRY_DAYS * 86_400_000;
}

/** One invoice per broker not yet pulled, in the order met. */
export function brokersToPull(invoices: PortalBatchInvoiceRow[], known: Record<string, SystemDomains>, now = Date.now()): PortalBatchInvoiceRow[] {
  const seen = new Set<string>();
  const out: PortalBatchInvoiceRow[] = [];
  for (const row of invoices) {
    const key = brokerKey(row.customer);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (!isPulled(known[key], now)) out.push(row);
  }
  return out;
}

export interface PullSteps {
  /** The portal's broker for an invoice's customer; null when the search found no exact match. */
  lookup: (row: PortalBatchInvoiceRow) => Promise<PortalBroker | null>;
  save: (rows: SystemDomains[]) => Promise<void>;
  /** Called with each broker as it comes in. */
  found?: (row: SystemDomains) => void;
  stopped?: () => boolean;
}

/** Ask the portal about each broker not yet known, a few at a time, and save what it holds. Returns how many were asked. */
export async function pullSystemDomains(invoices: PortalBatchInvoiceRow[], known: Record<string, SystemDomains>, steps: PullSteps): Promise<number> {
  const todo = brokersToPull(invoices, known);
  let next = 0;
  const worker = async () => {
    while (next < todo.length && !steps.stopped?.()) {
      const invoice = todo[next++];
      let broker: PortalBroker | null;
      try {
        broker = await steps.lookup(invoice);
      } catch {
        // The search failed (a login or network error): nothing is recorded, so it is tried again next time.
        continue;
      }
      const row: SystemDomains = {
        brokerKey: brokerKey(invoice.customer),
        brokerName: invoice.customer.trim(),
        // The full FactorSoft record: every address it holds, not only the one on the search row.
        domains: broker ? domainsOfEmail(portalEmails(broker).join(' ')) : [],
        emails: broker ? portalEmails(broker) : [],
        checkedAt: new Date().toISOString(),
      };
      try {
        await steps.save([row]);
        steps.found?.(row);
      } catch {
        // Not saved: still used for this check, asked again next time.
        steps.found?.(row);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, worker));
  return todo.length;
}

/** The portal lookup for a batch invoice. */
export const portalLookup =
  (accountId: number, fresh = false) =>
  async (row: PortalBatchInvoiceRow): Promise<PortalBroker | null> =>
    (
      await lookupBroker({
        accountId,
        fresh,
        invoice: { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no, debtorName: row.customer, poId: '', amount: row.amount, balance: 0, invoiceDate: null, batchNo: '' },
      })
    ).broker;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  if (error.code === '42P01' || error.code === 'PGRST205' || /broker_system_domains.*(not exist|schema cache)|schema cache.*broker_system_domains/i.test(error.message)) {
    return new Error(`The portal's broker domains are not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

const PAGE = 1000;

export async function loadSystemDomains(): Promise<Record<string, SystemDomains>> {
  const out: Record<string, SystemDomains> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from(TABLE)
      .select('broker_key, broker_name, domains, emails, checked_at')
      .order('broker_key')
      .range(from, from + PAGE - 1);
    if (error) throw explain(error);
    for (const r of (data ?? []) as { broker_key: string; broker_name: string; domains: string[] | null; emails: string[] | null; checked_at: string }[]) {
      out[r.broker_key] = { brokerKey: r.broker_key, brokerName: r.broker_name, domains: r.domains ?? [], emails: r.emails ?? [], checkedAt: r.checked_at };
    }
    if ((data?.length ?? 0) < PAGE) return out;
  }
}

/**
 * The portal's domains with what the shared FactorSoft records hold added: a broker whose full record was read (by MC Check, by
 * the Brokers page or by any team's batch) has all its addresses here without the portal being asked again.
 */
export function withFactorsoft(system: Record<string, SystemDomains>, records: Pick<FactorsoftBroker, 'key' | 'name' | 'emails' | 'fetchedAt'>[]): Record<string, SystemDomains> {
  const out = { ...system };
  for (const f of records) {
    if (!f.emails.length) continue;
    const have = out[f.key];
    const emails = [...new Set([...(have?.emails ?? []), ...f.emails.map((e) => e.toLowerCase())])];
    const domains = [...new Set([...(have?.domains ?? []), ...domainsOfEmail(emails.join(' '))])];
    out[f.key] = { brokerKey: f.key, brokerName: have?.brokerName ?? f.name, domains, emails, checkedAt: have?.checkedAt ?? f.fetchedAt ?? new Date().toISOString() };
  }
  return out;
}

/** The saved portal domains of these brokers only. */
export async function loadSystemDomainsFor(names: string[]): Promise<Record<string, SystemDomains>> {
  const keys = [...new Set(names.map((n) => brokerKey(n)).filter(Boolean))];
  const out: Record<string, SystemDomains> = {};
  for (let at = 0; at < keys.length; at += 50) {
    const { data, error } = await client()
      .from(TABLE)
      .select('broker_key, broker_name, domains, emails, checked_at')
      .in('broker_key', keys.slice(at, at + 50));
    if (error) throw explain(error);
    for (const r of (data ?? []) as { broker_key: string; broker_name: string; domains: string[] | null; emails: string[] | null; checked_at: string }[]) {
      out[r.broker_key] = { brokerKey: r.broker_key, brokerName: r.broker_name, domains: r.domains ?? [], emails: r.emails ?? [], checkedAt: r.checked_at };
    }
  }
  return out;
}

/** The domains and addresses known for each of these brokers: the portal's, plus every shared FactorSoft record. A missing FactorSoft table does not stop the batch check. */
export async function loadBrokerEmails(names: string[]): Promise<Record<string, SystemDomains>> {
  const [system, records] = await Promise.all([loadSystemDomainsFor(names), loadFactorsoftByNames(names).catch(() => [] as FactorsoftBroker[])]);
  return withFactorsoft(system, records);
}

export async function saveSystemDomains(rows: SystemDomains[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await client()
    .from(TABLE)
    .upsert(
      rows.map((r) => ({ broker_key: r.brokerKey, broker_name: r.brokerName, domains: r.domains, emails: r.emails, checked_at: r.checkedAt })),
      { onConflict: 'broker_key' }
    );
  if (error) throw explain(error);
}
