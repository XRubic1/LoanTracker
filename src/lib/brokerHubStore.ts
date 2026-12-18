/**
 * What the Brokers page shows, read and kept outside the page: the read starts after sign-in, carries on while other
 * tabs are open, and is never restarted by coming back. The browser's saved copy (hubCache) shows first and is replaced
 * source by source; with no copy, the risk list appears a batch at a time.
 */
import { loadAllTeamsBrokers, loadBrokerList as loadTeamBrokers, loadBrokerOpenBalances, type ListReply, type ScoredBroker } from '@/lib/brokerRiskApi';
import { loadBrokerList } from '@/lib/brokerList';
import { loadFacts } from '@/lib/brokerKnowledgeDb';
import { loadLogos } from '@/lib/brokerLogosDb';
import { loadSystemDomains } from '@/lib/systemDomains';
import { loadFactorsoftBrokers } from '@/lib/brokerFactorsoft';
import { readCache, writeCache } from '@/lib/hubCache';
import { invoiceKeyOf } from '@/lib/invoiceKey';
import { HUB_SOURCE_NAMES, type HubSource, type HubSources } from '@/lib/brokerHub';

/** Data younger than this is used as it is; older data still shows at once while it is read again. */
const KEEP_FOR_MS = 5 * 60_000;
/** The all-teams list comes a page at a time; this many pages are read, the busiest first. */
const RISK_PAGES = 50;
const RISK_AT_ONCE = 5;
/** A first load adds at least this many brokers to the screen at a time, however small the server's pages are. */
const BATCH = 1000;

export type Balances = Map<string, { balance: number; invoices: number }>;

export interface HubState {
  user: string;
  sources: HubSources;
  failed: Partial<Record<HubSource, string>>;
  /** Sources whose read has finished. */
  fresh: HubSource[];
  balances: Balances;
  balancesReady: boolean;
  scope: 'all' | 'team';
  loading: boolean;
  /** A whole list is on screen (saved or read earlier), so a read in progress only updates it. */
  complete: boolean;
  /** When the copy kept in this browser was saved, until the fresh read replaces it. */
  savedAt: number | null;
}

export const emptyHub = (user: string): HubState => ({ user, sources: {}, failed: {}, fresh: [], balances: new Map(), balancesReady: false, scope: 'all', loading: false, complete: false, savedAt: null });

let state = emptyHub('');
let readAt = 0;
let running: Promise<void> | null = null;
const listeners = new Set<() => void>();

export const hubState = () => state;
export function subscribeHub(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function set(patch: Partial<HubState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function updateHubSources(change: (sources: HubSources) => HubSources) {
  set({ sources: change(state.sources) });
}

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const names = Object.keys(HUB_SOURCE_NAMES) as HubSource[];

const allTeamsPage = (page: number) => loadAllTeamsBrokers({ page, search: '', sort: 'volume', dir: 'desc' });
const teamPage = (page: number) => loadTeamBrokers({ page, search: '', classification: '', status: '', sort: 'volume', dir: 'desc', exposureOnly: false });

/**
 * The risk figures of every broker. They come from the all-teams scores; until those have been calculated and saved
 * (by a platform admin or the collections team) the signed-in user's own team figures are shown instead, and the page says so.
 * The first page says how many there are; the rest are asked for a few at a time instead of one after another.
 */
async function loadAllRisk(current: () => boolean, onBatch: (brokers: ScoredBroker[], scope: 'all' | 'team') => void) {
  let riskPage: (page: number) => Promise<ListReply> = allTeamsPage;
  let first = await riskPage(0);
  let scope: 'all' | 'team' = 'all';
  if (first.total === 0) {
    riskPage = teamPage;
    first = await riskPage(0);
    scope = 'team';
  }
  const pages = Math.min(RISK_PAGES, Math.ceil(first.total / Math.max(1, first.pageSize)));
  const rest: ScoredBroker[][] = new Array(Math.max(0, pages - 1)).fill([]);
  const all = () => [...first.brokers, ...rest.flat()];
  onBatch(first.brokers, scope);
  let shown = first.brokers.length;
  let have = shown;
  let next = 1;
  await Promise.all(
    Array.from({ length: Math.max(0, Math.min(RISK_AT_ONCE, pages - 1)) }, async () => {
      while (next < pages && current()) {
        const page = next++;
        rest[page - 1] = (await riskPage(page)).brokers;
        have += rest[page - 1].length;
        if (have - shown >= BATCH) {
          shown = have;
          onBatch(all(), scope);
        }
      }
    })
  );
  return { brokers: all(), scope };
}

async function openBalances(): Promise<Balances> {
  const map: Balances = new Map();
  for (const b of (await loadBrokerOpenBalances()).brokers) {
    const k = invoiceKeyOf(b.name);
    const was = map.get(k);
    map.set(k, { balance: (was?.balance ?? 0) + b.balance, invoices: (was?.invoices ?? 0) + b.invoices });
  }
  return map;
}

async function read(user: string, force: boolean): Promise<void> {
  // Another account signing in replaces the state; what is still on its way for the last one is dropped.
  const current = () => state.user === user;
  const key = (name: string) => `hub:${user}:${name}`;
  set({ loading: true, failed: {}, fresh: [] });

  if (!state.complete) {
    const [balances, ...saved] = await Promise.all([readCache<Balances>(key('balances')), ...names.map((n) => readCache<unknown>(key(n)))]);
    if (!current()) return;
    const sources: Record<string, unknown> = {};
    names.forEach((n, i) => {
      if (saved[i]) sources[n] = saved[i]!.value;
    });
    const times = saved.flatMap((s) => (s ? [s.savedAt] : []));
    set({
      sources: sources as HubSources,
      // Only a copy with both lists of names counts as whole: less would still fill in row by row.
      complete: 'directory' in sources && 'risk' in sources,
      savedAt: times.length ? Math.min(...times) : null,
      ...(balances ? { balances: balances.value, balancesReady: true } : {}),
    });
  }

  // Opening the page shows the saved copy and asks the server for nothing. Only a first visit with no copy reads everything,
  // and the Refresh button reads it again on request.
  if (!force && state.complete) {
    readAt = Date.now();
    set({ loading: false });
    return;
  }

  const put = (name: HubSource, value: unknown) => set({ sources: { ...state.sources, [name]: value } });
  const readers: Record<HubSource, () => Promise<unknown>> = {
    directory: loadBrokerList,
    system: loadSystemDomains,
    factorsoft: loadFactorsoftBrokers,
    facts: loadFacts,
    logos: loadLogos,
    risk: async () => {
      const found = await loadAllRisk(current, (brokers, scope) => {
        // A whole list already on screen is not cut back to the first batch: it is replaced once, at the end.
        if (!current() || state.complete) return;
        set({ scope });
        put('risk', brokers);
      });
      if (current()) set({ scope: found.scope });
      return found.brokers;
    },
  };

  await Promise.all([
    ...names.map(async (name) => {
      try {
        let value: unknown;
        try {
          value = await readers[name]();
        } catch (first) {
          // The learned facts are the largest table; asked again once the others are done it usually answers.
          if (name !== 'facts') throw first;
          await new Promise((r) => setTimeout(r, 3000));
          value = await readers[name]();
        }
        if (!current()) return;
        put(name, value);
        set({ fresh: [...state.fresh, name] });
        void writeCache(key(name), value);
      } catch (e) {
        if (current()) set({ failed: { ...state.failed, [name]: errText(e) } });
      }
    }),
    openBalances().then(
      (balances) => {
        if (!current()) return;
        set({ balances, balancesReady: true });
        void writeCache(key('balances'), balances);
      },
      () => {
        if (current()) set({ balancesReady: true });
      }
    ),
  ]);
  if (!current()) return;
  // With a failure the data is left stale, so the next visit reads again.
  readAt = Object.keys(state.failed).length ? 0 : Date.now();
  set({ loading: false, complete: 'directory' in state.sources && 'risk' in state.sources, savedAt: null });
}

/** Starts reading for this account, unless a read is already going or what is held is recent. */
export function loadHub(user: string, force = false): Promise<void> {
  if (state.user !== user) {
    state = emptyHub(user);
    readAt = 0;
    running = null;
  }
  if (running) return running;
  if (!force && Date.now() - readAt < KEEP_FOR_MS) return Promise.resolve();
  const run: Promise<void> = read(user, force).finally(() => {
    if (running === run) running = null;
  });
  running = run;
  return run;
}

/** After a broker is read again: the FactorSoft records and the open balances are loaded anew. */
export async function reloadHubFigures(): Promise<void> {
  const { user } = state;
  // A read in progress may have asked before the change, so it is let finish first.
  await running;
  await Promise.all([
    loadFactorsoftBrokers().then(
      (value) => {
        if (state.user === user) updateHubSources((s) => ({ ...s, factorsoft: value }));
      },
      (e) => {
        if (state.user === user) set({ failed: { ...state.failed, factorsoft: errText(e) } });
      }
    ),
    openBalances().then(
      (balances) => {
        if (state.user === user) set({ balances, balancesReady: true });
      },
      () => undefined
    ),
  ]);
}
