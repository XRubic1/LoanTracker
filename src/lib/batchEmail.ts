/** Opening the emails of Review batches in Outlook: the address line, the team's CC and the load numbers. */
import { getSupabase } from '@/lib/supabase';
import { searchPortalInvoices } from '@/lib/portalUpload';

/** A "mailto:" link. Addresses are comma separated; an empty CC is left out. */
export function mailtoLink(to: string[], subject: string, cc: string[] = []): string {
  const inTo = new Set(to.map((a) => a.toLowerCase()));
  const copy = cc.filter((a) => !inTo.has(a.toLowerCase()));
  const list = (a: string[]) => a.map((x) => encodeURIComponent(x).replace(/%40/g, '@')).join(',');
  return `mailto:${list(to)}?${copy.length ? `cc=${list(copy)}&` : ''}subject=${encodeURIComponent(subject)}`;
}

/** The signed-in person's teammates. Empty when the list cannot be read, so the email still opens. */
export async function loadTeamEmails(): Promise<string[]> {
  const supabase = getSupabase();
  if (!supabase) return [];
  const { data, error } = await supabase.rpc('my_team_emails');
  if (error) return [];
  return ((data ?? []) as { email: string | null }[]).map((r) => r.email ?? '').filter(Boolean);
}

const found = new Map<string, string>();

/** Every row with its load number: the ones the batch does not have are looked up in the portal. */
export async function withLoadNumbers<T extends { invoiceNo: string; load: string }>(accountId: number, rows: T[]): Promise<T[]> {
  return await Promise.all(
    rows.map(async (row) => {
      if (row.load) return row;
      const key = `${accountId}:${row.invoiceNo}`;
      let load = found.get(key) ?? '';
      if (!load) {
        load = await searchPortalInvoices({ accountId, invoice: row.invoiceNo })
          .then(({ invoices }) => invoices.find((i) => i.invoiceNo === row.invoiceNo)?.poId?.trim() ?? '')
          .catch(() => '');
        if (load) found.set(key, load);
      }
      return { ...row, load };
    })
  );
}

/** Put a letter on the clipboard as a rich table, with plain text as the fallback. */
export async function copyRich(html: string, text: string): Promise<void> {
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    return;
  }
  await navigator.clipboard.writeText(text);
}
