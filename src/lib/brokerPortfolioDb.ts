/** The broker portfolio kept in Supabase (see migration 20261218130000_broker_portfolio.sql): contacts, own limit, limit per client. */
import { getSupabase } from '@/lib/supabase';
import { call } from '@/lib/agingInvoicesApi';
import type { BrokerContact, ClientBalance, ClientLimit } from '@/lib/brokerPortfolio';

const SQL_FILE = '20261218130000_broker_portfolio.sql';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

/** The tables are missing until their SQL has been run. */
export const notSetUp = (error: { code?: string; message: string }): boolean =>
  error.code === '42P01' || error.code === 'PGRST205' || /broker_(portfolio|contacts|client_limits).*(not exist|schema cache)|schema cache.*broker_(portfolio|contacts|client_limits)/i.test(error.message);

function explain(error: { code?: string; message: string }): Error {
  if (notSetUp(error)) return new Error(`The broker portfolio is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  if (error.code === '23505') return new Error('This broker already has a main contact.');
  return new Error(error.message);
}

interface ContactRow {
  id: number;
  name: string;
  email: string;
  phone: string;
  title: string;
  is_main: boolean;
  is_cc: boolean;
}
const toContact = (r: ContactRow): BrokerContact => ({ id: r.id, name: r.name, email: r.email, phone: r.phone, title: r.title, isMain: r.is_main, isCc: r.is_cc });

export interface Portfolio {
  ownLimit: number | null;
  contacts: BrokerContact[];
  clientLimits: ClientLimit[];
}

export async function loadPortfolio(brokerKey: string): Promise<Portfolio> {
  const db = client();
  const [own, contacts, limits] = await Promise.all([
    db.from('broker_portfolio').select('own_limit').eq('broker_key', brokerKey).maybeSingle(),
    db.from('broker_contacts').select('id, name, email, phone, title, is_main, is_cc').eq('broker_key', brokerKey).order('id'),
    db.from('broker_client_limits').select('account_id, client_label, limit_amount').eq('broker_key', brokerKey).order('client_label'),
  ]);
  for (const r of [own, contacts, limits]) if (r.error) throw explain(r.error);
  return {
    ownLimit: own.data?.own_limit == null ? null : Number(own.data.own_limit),
    contacts: ((contacts.data ?? []) as ContactRow[]).map(toContact),
    clientLimits: (limits.data ?? []).map((l) => ({ accountId: Number(l.account_id), client: String(l.client_label), limit: Number(l.limit_amount) })),
  };
}

/** `null` clears the limit. */
export async function saveOwnLimit(brokerKey: string, brokerName: string, limit: number | null): Promise<void> {
  const { error } = await client().from('broker_portfolio').upsert({ broker_key: brokerKey, broker_name: brokerName, own_limit: limit }, { onConflict: 'broker_key' });
  if (error) throw explain(error);
}

export type ContactInput = Pick<BrokerContact, 'name' | 'email' | 'phone' | 'title' | 'isCc'>;

export async function saveContact(brokerKey: string, id: number | null, c: ContactInput): Promise<void> {
  const fields = { name: c.name.trim(), email: c.email.trim(), phone: c.phone.trim(), title: c.title.trim() };
  if (!fields.name && !fields.email) throw new Error('A contact needs a name or an email.');
  const db = client();
  // A main contact stays off CC (the database refuses both); making someone main is done with setMainContact.
  const { error } = id == null ? await db.from('broker_contacts').insert({ broker_key: brokerKey, ...fields, is_cc: c.isCc }) : await db.from('broker_contacts').update({ ...fields, is_cc: c.isCc }).eq('id', id).eq('is_main', false);
  if (error) throw explain(error);
}

/** Edits a contact that is the main one (it cannot be on CC). */
export async function saveMainContact(id: number, c: Omit<ContactInput, 'isCc'>): Promise<void> {
  const fields = { name: c.name.trim(), email: c.email.trim(), phone: c.phone.trim(), title: c.title.trim() };
  if (!fields.name && !fields.email) throw new Error('A contact needs a name or an email.');
  const { error } = await client().from('broker_contacts').update(fields).eq('id', id);
  if (error) throw explain(error);
}

export async function removeContact(id: number): Promise<void> {
  const { error } = await client().from('broker_contacts').delete().eq('id', id);
  if (error) throw explain(error);
}

/** The old main contact is cleared and the new one set in one call. */
export async function setMainContact(id: number): Promise<void> {
  const { error } = await client().rpc('broker_set_main_contact', { p_id: id });
  if (error) throw explain(error);
}

export async function setCc(id: number, isCc: boolean): Promise<void> {
  const { error } = await client().from('broker_contacts').update({ is_cc: isCc }).eq('id', id).eq('is_main', false);
  if (error) throw explain(error);
}

export async function saveClientLimit(brokerKey: string, brokerName: string, accountId: number, clientLabel: string, limit: number): Promise<void> {
  // The broker's name is kept for the warning text; an own limit already saved on the same row is left as it is.
  const named = await client().from('broker_portfolio').upsert({ broker_key: brokerKey, broker_name: brokerName }, { onConflict: 'broker_key' });
  if (named.error) throw explain(named.error);
  const { error } = await client().from('broker_client_limits').upsert({ broker_key: brokerKey, account_id: accountId, client_label: clientLabel, limit_amount: limit }, { onConflict: 'broker_key,account_id' });
  if (error) throw explain(error);
}

export async function removeClientLimit(brokerKey: string, accountId: number): Promise<void> {
  const { error } = await client().from('broker_client_limits').delete().eq('broker_key', brokerKey).eq('account_id', accountId);
  if (error) throw explain(error);
}

/** Open balance per client for these brokers, over every team's clients, like the aging table. A client with nothing open has no row. */
export async function loadClientExposure(brokerKeys: string[]): Promise<(ClientBalance & { brokerKey: string; invoices: number })[]> {
  if (!brokerKeys.length) return [];
  const r = await call<{ rows: { brokerKey: string; accountId: number; client: string; balance: number; invoices: number }[] }>({ action: 'broker_client_exposure', brokerKeys });
  return r.rows;
}

export interface LimitSummary {
  /** The name of every broker that has a row, for the warning text. */
  names: Record<string, string>;
  ownLimits: { brokerKey: string; brokerName: string; limit: number }[];
  clientLimits: { brokerKey: string; accountId: number; client: string; limit: number }[];
}

/** Every limit that is set, for the warnings shown app-wide. Two small reads of tables that hold one row per limit. */
export async function loadAllLimits(): Promise<LimitSummary> {
  const db = client();
  const [own, per] = await Promise.all([
    db.from('broker_portfolio').select('broker_key, broker_name, own_limit'),
    db.from('broker_client_limits').select('broker_key, account_id, client_label, limit_amount'),
  ]);
  for (const r of [own, per]) if (r.error) throw explain(r.error);
  return {
    names: Object.fromEntries((own.data ?? []).map((o) => [String(o.broker_key), String(o.broker_name)])),
    ownLimits: (own.data ?? []).filter((o) => o.own_limit != null).map((o) => ({ brokerKey: String(o.broker_key), brokerName: String(o.broker_name), limit: Number(o.own_limit) })),
    clientLimits: (per.data ?? []).map((l) => ({ brokerKey: String(l.broker_key), accountId: Number(l.account_id), client: String(l.client_label), limit: Number(l.limit_amount) })),
  };
}
