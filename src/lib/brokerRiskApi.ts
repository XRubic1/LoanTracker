import { call } from '@/lib/agingInvoicesApi';
import type { HistoryRow } from '@/lib/brokerAnalytics';
import type { BrokerStatus } from '@/lib/brokerStatus';
import type { BrokerScore, RiskConfig } from '@/lib/riskScoring';

export interface ConfigReply {
  version: number;
  config: RiskConfig;
  /** Only the team owner may save changes. */
  canManage: boolean;
  versions: { version: number; note: string; createdAt: string; by: string }[];
}

export interface BrokerProfile {
  status: BrokerStatus;
  statusNote: string;
  statusChangedAt: string | null;
  statusChangedBy: string;
  /** The latest saved score and the one before it, for movement. */
  lastSavedScore: number | null;
  previousScore: number | null;
  lastCalculatedAt: string | null;
}

export type ScoredBroker = BrokerScore & { profile: BrokerProfile };

export interface ScoresReply {
  scope: 'all' | 'team';
  today: string;
  version: number;
  canManage: boolean;
  brokers: ScoredBroker[];
  /** Invoices in the broker history that have no purchase date yet (the history needs a refresh). */
  purchaseDateMissing: number;
}

export const loadRiskConfig = () => call<ConfigReply>({ action: 'risk_config' });
export const saveRiskConfig = (config: RiskConfig, note: string) => call<ConfigReply>({ action: 'risk_config_save', config, note });
export const resetRiskConfig = () => call<ConfigReply>({ action: 'risk_config_reset' });
/** Without a broker key the list comes back without each broker's parameter breakdown (it is large); ask for one broker to get it. */
export const loadBrokerScores = (brokerKey?: string) => call<ScoresReply>({ action: 'broker_scores', brokerKey });

export interface HistoryReply {
  today: string;
  rows: HistoryRow[];
  /** Invoices of this broker that have no purchase date yet and are left out. */
  withoutPurchaseDate: number;
}
export const loadBrokerHistory = (brokerKey: string) => call<HistoryReply>({ action: 'broker_history', brokerKey });

export interface ScoreHistoryEntry {
  id: number;
  score: number | null;
  previousScore: number | null;
  classification: string | null;
  coverage: number | null;
  configVersion: number;
  trigger: string;
  calculatedAt: string;
  /** The reasons that were saved with this score. */
  parameters?: BrokerScore['parameters'];
}
export interface StatusHistoryEntry {
  previous: BrokerStatus;
  status: BrokerStatus;
  note: string;
  by: string;
  at: string;
}

/** Recalculates and saves the scores (a history row only where something changed). */
export const recalculateScores = (brokerKey?: string) => call<{ brokers: number; changed: number; version: number; remaining?: number }>({ action: 'risk_recalculate', brokerKey });
export const loadScoreHistory = (brokerKey: string) => call<{ entries: ScoreHistoryEntry[] }>({ action: 'broker_score_history', brokerKey });
export const loadStatusHistory = (brokerKey: string) => call<{ entries: StatusHistoryEntry[] }>({ action: 'broker_status_history', brokerKey });
export const setBrokerStatus = (brokerKey: string, brokerName: string, status: BrokerStatus, note: string) => call<{ unchanged: boolean }>({ action: 'broker_status_set', brokerKey, brokerName, status, note });

export interface RefreshStart {
  token: string;
  accounts: { id: number; label: string }[];
  /** True when each client can first be asked for the broker's total; the list is then every client. */
  quick?: boolean;
}
export const startBrokerRefresh = (brokerKey: string, brokerName?: string) => call<RefreshStart>({ action: 'broker_refresh_start', brokerKey, brokerName, quick: !!brokerName });
/** Whether one client's open total with the broker differs from what is saved. */
export const checkBrokerAccount = (brokerKey: string, brokerName: string, token: string, accountId: number) =>
  call<{ portal: number; saved: number; changed: boolean }>({ action: 'broker_refresh_check', brokerKey, brokerName, token, accountId });
export const refreshBrokerAccount = (brokerKey: string, token: string, accountId: number) =>
  call<{ result: { added: number; updated: number; removed: number; historyWarning: string | null } }>({ action: 'broker_refresh_account', brokerKey, token, accountId });
export const finishBrokerRefresh = (brokerKey: string, token: string, failed: boolean, error?: string) =>
  call<{ recalculated: boolean }>({ action: 'broker_refresh_finish', brokerKey, token, failed, error });

export interface SyncRun {
  id: number;
  client: string;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  processed: number;
  added: number;
  updated: number;
  removed: number;
  noPurchaseDate: number;
  error: string | null;
}
export interface SyncStatus {
  nightlyEnabled: boolean;
  lastSuccess: string | null;
  recent: SyncRun[];
  problems: SyncRun[];
}
export const loadSyncStatus = () => call<SyncStatus>({ action: 'sync_status' });

export interface AuditEntry {
  id: number;
  who: string;
  action: string;
  entityType: string;
  entityId: string | null;
  previous: unknown;
  next: unknown;
  at: string;
}
export const loadAudit = (page: number, entityType: string) => call<{ total: number; pageSize: number; entries: AuditEntry[] }>({ action: 'audit_list', page, entityType });

export interface ListQuery {
  page: number;
  search: string;
  classification: string;
  status: string;
  sort: 'score' | 'balance' | 'volume' | 'name' | 'invoices';
  dir: 'asc' | 'desc';
  exposureOnly: boolean;
}
export interface ListReply {
  scope: 'all' | 'team';
  canManage: boolean;
  today: string;
  /** Brokers matching the filters, and all saved brokers. */
  total: number;
  all: number;
  pageSize: number;
  /** When the saved scores were last calculated (null = never). */
  calculatedAt: string | null;
  /** How many clients (carriers) the scores were built from, and when the portal was last read for them. */
  clients: number;
  lastReadAt: string | null;
  /** Every client the scores are built from, with when its portal was last read (null = never). */
  clientReads: { id: number; label: string; lastReadAt: string | null }[];
  version: number | null;
  purchaseDateMissing: number;
  brokers: ScoredBroker[];
}
/** One page of the saved scores, filtered and sorted by the database. Fast: it reads no invoices. */
export const loadBrokerList = (q: ListQuery) => call<ListReply>({ action: 'broker_list', ...q, pageSize: 50 });
/** Every broker across every team, the same for everyone (the Brokers page). It carries no client or team names. */
export interface BrokerAging {
  brackets: string[];
  clients: { client: string; brackets: number[]; total: number; invoices: number }[];
  totals: number[];
  total: number;
  invoices: number;
}
/** One broker's open balance in every client of every team, split into aging brackets. */
export const loadBrokerAging = (brokerName: string, brokerKey?: string) => call<BrokerAging>({ action: 'broker_aging_all', brokerName, brokerKey });
/** Why one broker scores what it does, over all teams, with no client names. */
export interface BrokerWhy {
  score: number | null;
  classification: string | null;
  parameters: BrokerScore['parameters'];
}
/** Works the score out now from the invoices held; with `save` it is kept for the all-teams list. A broker with no key yet is found by its name. */
export const loadBrokerWhy = (brokerKey: string | undefined, brokerName: string, save = false) => call<BrokerWhy>({ action: 'broker_why', brokerKey, brokerName, save });
/** Every broker's open balance over all clients of all teams. */
export const loadBrokerOpenBalances = () => call<{ brokers: { name: string; balance: number; invoices: number }[] }>({ action: 'broker_open_balances' });
export const loadAllTeamsBrokers = (q: Pick<ListQuery, 'page' | 'search' | 'sort' | 'dir'>) => call<ListReply>({ action: 'broker_list_all', ...q, pageSize: 1000 });

export interface AdminRunsRun { id: number; client: string; team: string; trigger: string; startedAt: string; finishedAt: string | null; status: string; read: number; added: number; updated: number; removed: number; noPurchaseDate: number; error: string | null }
export interface AdminRunsReply {
  nightlyEnabled: boolean;
  cron: { id: number; name: string; schedule: string; active: boolean; lastStart: string | null; lastEnd: string | null; lastStatus: string | null; lastMessage: string | null; runs24h: number; failed24h: number }[] | null;
  cronError: string | null;
  pooled: { clients: number; neverSynced: number; agingInvoices: number; historyInvoices: number; missingPurchaseDate: number; brokersScored: number };
  days: { day: string; auto: number; manual: number; ok: number; failed: number; read: number; added: number; updated: number; removed: number }[];
  total: number;
  pageSize: number;
  runs: AdminRunsRun[];
}
export interface HourlyInvoice { invoiceKey: number; invoiceNo: string; broker: string; kind: 'paid' | 'balance' | 'unchanged' | 'not_open' | 'not_found' | 'skipped'; before: number | null; after: number | null; paidDate: string | null; chargeback: boolean }
export interface HourlyRun {
  id: number; client: string; team: string; startedAt: string; finishedAt: string | null; status: string;
  reportRows: number; invoicesMoved: number; reread: number; paid: number; balanceChanged: number; unchanged: number; notOpen: number;
  batchesListed: number; newBatches: number; firstCheck: boolean; synced: boolean; syncRead: number; syncAdded: number; syncUpdated: number; syncRemoved: number;
  error: string | null; invoices: HourlyInvoice[]; newBatchNos: number[];
}
export interface HourlyRunsReply { hourlyEnabled: boolean; last24: { checks: number; failed: number; paid: number; balanceChanged: number; synced: number }; total: number; pageSize: number; runs: HourlyRun[] }
export const loadHourlyRuns = (page: number, status: string, onlyChanges: boolean) => call<HourlyRunsReply>({ action: 'admin_hourly_runs', page, status, onlyChanges });
export const loadAdminRuns = (page: number, trigger: string, status: string) => call<AdminRunsReply>({ action: 'admin_runs', page, trigger, status });

/** The shared "Recalculate all" job. */
export interface RecalcStatus {
  canStart: boolean;
  running: boolean;
  phase: 'clients' | 'scores' | 'factorsoft';
  done: number;
  total: number;
  failed: number;
  brokersLeft: number | null;
  startedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** The newest saved all-teams score, for before anyone has run it. */
  scoresAt: string | null;
}
export const loadRecalcStatus = () => call<RecalcStatus>({ action: 'recalc_status' });
export const startRecalcAll = () => call<RecalcStatus>({ action: 'recalc_start' });
