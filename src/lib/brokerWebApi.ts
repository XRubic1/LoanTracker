/** The broker-web function: saved website logins and the lookups the worker makes on those websites. */
import { getSupabase } from '@/lib/supabase';
import type { WebLogin, WebLookup } from '@/lib/brokerWeb';

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('broker-web', { body });
  const payload = data as (T & { error?: string }) | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error('Broker websites are not reachable. Deploy the broker-web function.');
  return payload as T;
}

export const listWebLogins = () => call<{ logins: WebLogin[] }>({ action: 'logins' }).then((r) => r.logins);

export const saveWebLogin = (input: { brokerKey: string; brokerName: string; url: string; /** Optional: one load's page, with {load} for its number. */ loadUrl: string; username: string; /** Empty keeps the saved one. */ password: string }) =>
  call<{ ok: true }>({ action: 'login_save', ...input });

export const deleteWebLogin = (brokerKey: string) => call<{ ok: true }>({ action: 'login_delete', brokerKey });

export const requestWebLookup = (input: { brokerKey: string; brokerName: string; loadNumber: string; invoiceNo: string; billed: number; again?: boolean }) =>
  call<{ id: number; queued: boolean }>({ action: 'lookup_request', ...input });

export const loadWebLookups = (items: { brokerKey: string; loadNumber: string }[]) => call<{ lookups: WebLookup[] }>({ action: 'lookups', items }).then((r) => r.lookups);
