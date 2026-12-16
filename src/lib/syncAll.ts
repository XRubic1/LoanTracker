/**
 * Reads every client's portal (aging invoices + 12-month payment history with purchase dates), then recalculates and
 * saves the broker risk scores. For a platform admin this covers the clients of every team. No AI tokens are used.
 */
import { listAgingAccounts, markFullSyncDone, syncAgingAccount } from '@/lib/agingInvoicesApi';
export { loadFullSyncStatus, type FullSyncStatus } from '@/lib/agingInvoicesApi';
import { recalculateScores } from '@/lib/brokerRiskApi';

export interface SyncAllProgress {
  done: number;
  total: number;
  failed: number;
  label: string;
  phase: 'clients' | 'scores';
}
export interface SyncAllResult {
  clients: number;
  failed: number;
  firstError: string;
  agingFound: number;
  noPurchaseDate: number;
  historyWarnings: number;
  brokersScored: number;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export async function syncAllAgingAndRisk(onProgress: (p: SyncAllProgress) => void, full = false): Promise<SyncAllResult> {
  const { accounts } = await listAgingAccounts();
  const out: SyncAllResult = { clients: accounts.length, failed: 0, firstError: '', agingFound: 0, noPurchaseDate: 0, historyWarnings: 0, brokersScored: 0 };
  let cursor = 0;
  let done = 0;
  onProgress({ done, total: accounts.length, failed: 0, label: '', phase: 'clients' });
  // Three clients at a time: the portal is read live, so a long list takes a while.
  await Promise.all(
    Array.from({ length: Math.min(3, accounts.length) }, async () => {
      while (cursor < accounts.length) {
        const a = accounts[cursor++];
        try {
          const r = (await syncAgingAccount(a.id, full)).result;
          out.agingFound += r.added + r.updated;
          out.noPurchaseDate += r.noPurchaseDate;
          if (r.historyWarning) out.historyWarnings += 1;
        } catch (e) {
          out.failed += 1;
          out.firstError ||= `${a.label}: ${errText(e)}`;
        }
        done += 1;
        onProgress({ done, total: accounts.length, failed: out.failed, label: a.label, phase: 'clients' });
      }
    })
  );
  onProgress({ done, total: accounts.length, failed: out.failed, label: '', phase: 'scores' });
  out.brokersScored = (await recalculateScores()).brokers;
  await markFullSyncDone().catch(() => undefined);
  return out;
}
