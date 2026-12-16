import { getSupabase } from '@/lib/supabase';
import { getAnalysisOwner } from '@/lib/clientAnalysisApi';
import type { ListQuery, ListRow } from '@/lib/agingInvoices';
import type { SummaryContent } from '@/lib/invoiceSummary';

export interface InvoiceCategory {
  id: number;
  name: string;
  isDefault: boolean;
}

export interface AgingListResult {
  /** 'all' for a platform admin (every team's clients), 'team' for everyone else. */
  scope: 'all' | 'team';
  today: string;
  categories: InvoiceCategory[];
  brokers: { key: string; name: string }[];
  accounts: { id: number; label: string }[];
  lastSync: string | null;
  total: number;
  totalBalance: number;
  page: number;
  pages: number;
  rows: ListRow[];
}

export interface SyncResult {
  runId: number;
  processed: number;
  added: number;
  updated: number;
  removed: number;
  noPurchaseDate: number;
  historyWarning: string | null;
}

export interface PortalNote {
  date: string | null;
  note: string;
  response: string;
  by: string;
}

async function errorText(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response })?.context;
  if (!ctx || typeof ctx.clone !== 'function') return null;
  try {
    const body = (await ctx.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

export async function call<T>(body: Record<string, unknown>): Promise<T> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const owner = getAnalysisOwner();
  const { data, error } = await supabase.functions.invoke('aging-invoices', { body: owner ? { ...body, asOwner: owner } : body });
  const payload = data as (T & { error?: string }) | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorText(error)) ?? 'Aging Invoices is not reachable. Deploy the aging-invoices function.');
  return payload as T;
}

export const listAgingInvoices = (query: ListQuery) => call<AgingListResult>({ action: 'list', query });
/** Just the client list in scope (no invoices, categories or summaries read): for looping over clients to sync. */
export interface FullSyncStatus { lastFullSyncAt: string | null; lastFullSyncBy: string | null; ranToday: boolean }
export const loadFullSyncStatus = () => call<FullSyncStatus>({ action: 'full_sync_status' });
export const markFullSyncDone = () => call<FullSyncStatus>({ action: 'full_sync_mark' });

export const listAgingAccounts = () => call<{ scope: 'all' | 'team'; accounts: { id: number; label: string }[] }>({ action: 'accounts' });
export const createCategory = (name: string) => call<{ categories: InvoiceCategory[] }>({ action: 'category_create', name });
export const renameCategory = (categoryId: number, name: string) => call<{ categories: InvoiceCategory[] }>({ action: 'category_rename', categoryId, name });
export const removeCategory = (categoryId: number) => call<{ categories: InvoiceCategory[] }>({ action: 'category_remove', categoryId });
export const setInvoiceCategories = (accountId: number, invoiceKey: number, add: number[], remove: number[]) =>
  call<{ categoryIds: number[] }>({ action: 'set_categories', accountId, invoiceKey, add, remove });
export const loadInvoiceNotes = (accountId: number, invoiceKey: number) => call<{ notes: PortalNote[] }>({ action: 'notes', accountId, invoiceKey });
export const syncAgingAccount = (accountId: number, full = false) => call<{ result: SyncResult }>({ action: 'sync', accountId, full });

export interface SummaryRecord {
  id: number;
  createdAt: string;
  requestedBy: string;
  model: string | null;
  summary: SummaryContent;
}

/** Asks the AI for a summary: only call this from a button the person pressed. */
export const summarizeInvoice = (accountId: number, invoiceKey: number) => call<{ summary: SummaryRecord; reused: boolean }>({ action: 'summarize', accountId, invoiceKey });
export const loadSummaryHistory = (accountId: number, invoiceKey: number) => call<{ summaries: SummaryRecord[] }>({ action: 'summary_history', accountId, invoiceKey });
