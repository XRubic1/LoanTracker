/** The broker portfolio kept in Supabase (see migration 20261218130000_broker_portfolio.sql): contacts, own limit, limit per client. */
import { getSupabase } from '@/lib/supabase';
import { call } from '@/lib/agingInvoicesApi';
import type { BrokerContact, ClientBalance, ClientLimit } from '@/lib/brokerPortfolio';
import type { BrokerClaim } from '@/lib/brokerClaims';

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
  /** Claims this broker has against clients, open and resolved. */
  claims: BrokerClaim[];
}

interface ClaimRow {
  id: number;
  broker_key: string;
  broker_name: string;
  client_id: number;
  client_name: string;
  amount: number | string | null;
  account_on_hold: boolean;
  resolved: boolean;
  note: string;
  claim_date: string;
  updated_by: string | null;
}
const CLAIM_COLUMNS = 'id, broker_key, broker_name, client_id, client_name, amount, account_on_hold, resolved, note, claim_date, updated_by';
const toClaim = (r: ClaimRow): BrokerClaim => ({ id: r.id, brokerKey: r.broker_key, brokerName: r.broker_name, clientId: Number(r.client_id), clientName: r.client_name, amount: r.amount == null ? null : Number(r.amount), accountOnHold: r.account_on_hold, resolved: r.resolved, note: r.note, claimDate: r.claim_date, updatedBy: r.updated_by ?? undefined });

export async function loadPortfolio(brokerKey: string): Promise<Portfolio> {
  const db = client();
  const [own, contacts, limits, claims] = await Promise.all([
    db.from('broker_portfolio').select('own_limit').eq('broker_key', brokerKey).maybeSingle(),
    db.from('broker_contacts').select('id, name, email, phone, title, is_main, is_cc').eq('broker_key', brokerKey).order('id'),
    db.from('broker_client_limits').select('account_id, client_label, limit_amount').eq('broker_key', brokerKey).order('client_label'),
    db.from('broker_claims').select(CLAIM_COLUMNS).eq('broker_key', brokerKey).order('id'),
  ]);
  for (const r of [own, contacts, limits]) if (r.error) throw explain(r.error);
  // Claims have their own SQL file: until it has been run the portfolio still opens, with no claims.
  if (claims.error && !/broker_claims|PGRST205|42P01/.test(`${claims.error.code} ${claims.error.message}`)) throw explain(claims.error);
  return {
    ownLimit: own.data?.own_limit == null ? null : Number(own.data.own_limit),
    contacts: ((contacts.data ?? []) as ContactRow[]).map(toContact),
    clientLimits: (limits.data ?? []).map((l) => ({ accountId: Number(l.account_id), client: String(l.client_label), limit: Number(l.limit_amount) })),
    claims: claims.error ? [] : ((claims.data ?? []) as ClaimRow[]).map(toClaim),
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

export interface PortfolioEdit {
  ownLimit: number | null;
  clientLimits: ClientLimit[];
  /** `id` is null for a new contact. At most one is main; a main contact is not on CC. */
  contacts: (ContactInput & { id: number | null; isMain: boolean })[];
  claims: BrokerClaim[];
}

/**
 * Saves everything the edit window changed, comparing with what was loaded: the own limit, the client limits (added, changed,
 * removed) and the contacts. It runs in steps, so a failure part-way leaves the earlier steps saved; the window then reads again.
 */
export async function applyPortfolioEdit(brokerKey: string, brokerName: string, before: Portfolio, edit: PortfolioEdit): Promise<void> {
  const db = client();
  if (edit.ownLimit !== before.ownLimit || edit.clientLimits.length > 0) {
    const named = await db.from('broker_portfolio').upsert(edit.ownLimit !== before.ownLimit ? { broker_key: brokerKey, broker_name: brokerName, own_limit: edit.ownLimit } : { broker_key: brokerKey, broker_name: brokerName }, { onConflict: 'broker_key' });
    if (named.error) throw explain(named.error);
  }
  const keepLimits = new Set(edit.clientLimits.map((l) => l.accountId));
  const dropLimits = before.clientLimits.filter((l) => !keepLimits.has(l.accountId)).map((l) => l.accountId);
  if (dropLimits.length) {
    const { error } = await db.from('broker_client_limits').delete().eq('broker_key', brokerKey).in('account_id', dropLimits);
    if (error) throw explain(error);
  }
  const changedLimits = edit.clientLimits.filter((l) => before.clientLimits.find((b) => b.accountId === l.accountId)?.limit !== l.limit);
  if (changedLimits.length) {
    const { error } = await db.from('broker_client_limits').upsert(changedLimits.map((l) => ({ broker_key: brokerKey, account_id: l.accountId, client_label: l.client, limit_amount: l.limit })), { onConflict: 'broker_key,account_id' });
    if (error) throw explain(error);
  }

  const keepClaims = new Set(edit.claims.map((c) => c.id).filter((id): id is number => id != null));
  const dropClaims = before.claims.filter((c) => c.id != null && !keepClaims.has(c.id)).map((c) => c.id as number);
  if (dropClaims.length) {
    const { error } = await db.from('broker_claims').delete().in('id', dropClaims);
    if (error) throw explain(error);
  }
  for (const c of edit.claims) {
    const fields = { broker_key: brokerKey, broker_name: brokerName, client_id: c.clientId, client_name: c.clientName, amount: c.amount, account_on_hold: c.accountOnHold, resolved: c.resolved, note: c.note.trim() };
    const { error } = c.id == null ? await db.from('broker_claims').insert(fields) : await db.from('broker_claims').update(fields).eq('id', c.id);
    if (error) throw explain(error);
  }

  const keepContacts = new Set(edit.contacts.map((c) => c.id).filter((id): id is number => id != null));
  const dropContacts = before.contacts.filter((c) => !keepContacts.has(c.id)).map((c) => c.id);
  if (dropContacts.length) {
    const { error } = await db.from('broker_contacts').delete().in('id', dropContacts);
    if (error) throw explain(error);
  }
  // Nobody is main while the rows are written, so the one-main rule is never in the way; the chosen one is set last.
  const cleared = await db.from('broker_contacts').update({ is_main: false }).eq('broker_key', brokerKey).eq('is_main', true);
  if (cleared.error) throw explain(cleared.error);
  let mainId: number | null = null;
  for (const c of edit.contacts) {
    const fields = { name: c.name.trim(), email: c.email.trim(), phone: c.phone.trim(), title: c.title.trim(), is_cc: c.isMain ? false : c.isCc };
    if (c.id == null) {
      const { data, error } = await db.from('broker_contacts').insert({ broker_key: brokerKey, ...fields }).select('id').single();
      if (error) throw explain(error);
      if (c.isMain) mainId = Number(data.id);
    } else {
      const { error } = await db.from('broker_contacts').update(fields).eq('id', c.id);
      if (error) throw explain(error);
      if (c.isMain) mainId = c.id;
    }
  }
  if (mainId != null) await setMainContact(mainId);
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

/** The clients of the signed-in team, to pick from when a claim is set (the clients table's own rules limit it to the team). */
export async function loadClientChoices(): Promise<{ id: number; name: string }[]> {
  const { data, error } = await client().from('clients').select('id, name').order('name').limit(2000);
  if (error) throw new Error(error.message);
  return (data ?? []).map((c) => ({ id: Number(c.id), name: String(c.name) }));
}

/** Every claim that is not resolved, for the worksheet. One small read of a table that holds a row per claim; null when the SQL has not been run. */
export async function loadOpenClaims(): Promise<BrokerClaim[] | null> {
  const { data, error } = await client().from('broker_claims').select(CLAIM_COLUMNS).eq('resolved', false).limit(2000);
  if (error) return null;
  return ((data ?? []) as ClaimRow[]).map(toClaim);
}
