/** Invoice review decisions and batch claims, kept in Supabase (see migration 20261211130000_batch_invoice_reviews.sql). */
import { getSupabase } from '@/lib/supabase';
import type { InvoiceReview, ReviewStatus } from '@/lib/invoiceReviews';

const SQL_FILE = '20261211130000_batch_invoice_reviews.sql';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  if (error.code === '42P01' || error.code === 'PGRST205' || /invoice_reviews|batch_review_claims/.test(error.message) && /not exist|schema cache/i.test(error.message)) {
    return new Error(`Holds and notes are not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

type Row = { account_id: number; trans_key: number; invoice_key: number; status: ReviewStatus; note: string; reviewed_by: string | null; updated_at: string };
const toReview = (r: Row): InvoiceReview => ({ invoiceKey: r.invoice_key, transKey: r.trans_key, status: r.status, note: r.note, by: r.reviewed_by ?? '', at: r.updated_at });

/** Every decision saved for these batches of an account, by invoice. */
export async function loadReviews(accountId: number, transKeys: number[]): Promise<Map<number, InvoiceReview>> {
  const out = new Map<number, InvoiceReview>();
  if (transKeys.length === 0) return out;
  const { data, error } = await client().from('invoice_reviews').select('account_id, trans_key, invoice_key, status, note, reviewed_by, updated_at').eq('account_id', accountId).in('trans_key', transKeys);
  if (error) throw explain(error);
  for (const r of (data ?? []) as Row[]) out.set(r.invoice_key, toReview(r));
  return out;
}

/** Save one invoice's decision. Only that invoice's row changes, so nobody else's work is overwritten. */
export async function saveReview(input: { accountId: number; transKey: number; invoiceKey: number; status: ReviewStatus; note: string }): Promise<void> {
  const { error } = await client()
    .from('invoice_reviews')
    .upsert({ account_id: input.accountId, trans_key: input.transKey, invoice_key: input.invoiceKey, status: input.status, note: input.note }, { onConflict: 'account_id,invoice_key' });
  if (error) throw explain(error);
}

export async function clearReview(accountId: number, invoiceKey: number): Promise<void> {
  const { error } = await client().from('invoice_reviews').delete().eq('account_id', accountId).eq('invoice_key', invoiceKey);
  if (error) throw explain(error);
}

export interface BatchClaim {
  transKey: number;
  email: string;
  at: string;
}

export async function loadClaims(accountId: number, transKeys: number[]): Promise<Map<number, BatchClaim>> {
  const out = new Map<number, BatchClaim>();
  if (transKeys.length === 0) return out;
  const { data, error } = await client().from('batch_review_claims').select('trans_key, user_email, updated_at').eq('account_id', accountId).in('trans_key', transKeys);
  if (error) throw explain(error);
  for (const r of (data ?? []) as { trans_key: number; user_email: string | null; updated_at: string }[]) out.set(r.trans_key, { transKey: r.trans_key, email: r.user_email ?? '', at: r.updated_at });
  return out;
}

/** Say "I am on this batch" (the server stamps the email and time); repeated while the window is open. */
export async function touchClaim(accountId: number, transKey: number): Promise<void> {
  const { error } = await client().from('batch_review_claims').upsert({ account_id: accountId, trans_key: transKey }, { onConflict: 'account_id,trans_key' });
  if (error) throw explain(error);
}

/** The client's email address(es), as saved on the Clients tab. */
export async function loadClientEmail(clientId: number): Promise<string> {
  const { data } = await client().from('clients').select('email').eq('id', clientId).maybeSingle();
  return (data as { email: string | null } | null)?.email ?? '';
}
