import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = new Map<string, { value: unknown; savedAt: number }>();
vi.mock('@/lib/hubCache', () => ({
  readCache: async (k: string) => cache.get(k) ?? null,
  writeCache: async (k: string, value: unknown) => void cache.set(k, { value, savedAt: Date.now() }),
}));
vi.mock('@/lib/brokerList', () => ({ loadBrokerList: async () => [] }));
vi.mock('@/lib/brokerKnowledgeDb', () => ({ loadFacts: async () => [] }));
vi.mock('@/lib/brokerLogosDb', () => ({ loadLogos: async () => [] }));
vi.mock('@/lib/systemDomains', () => ({ loadSystemDomains: async () => ({}) }));
vi.mock('@/lib/brokerFactorsoft', () => ({ loadFactorsoftBrokers: async () => [] }));
const pages = vi.fn(async ({ page }: { page: number }) => ({ total: 2500, pageSize: 100, brokers: Array.from({ length: 100 }, (_, i) => ({ brokerKey: `${page}-${i}` })) }));
vi.mock('@/lib/brokerRiskApi', () => ({
  loadAllTeamsBrokers: (q: { page: number }) => pages(q),
  loadBrokerList: async () => ({ total: 0, pageSize: 50, brokers: [] }),
  loadBrokerOpenBalances: async () => ({ brokers: [] }),
}));

/** The sizes the risk list took on screen, in order. */
async function watch(store: typeof import('@/lib/brokerHubStore'), run: () => Promise<void>) {
  const sizes: number[] = [];
  const stop = store.subscribeHub(() => {
    const n = store.hubState().sources.risk?.length;
    if (n !== undefined && n !== sizes[sizes.length - 1]) sizes.push(n);
  });
  await run();
  stop();
  return sizes;
}

describe('brokerHubStore', () => {
  beforeEach(() => {
    vi.resetModules();
    cache.clear();
    pages.mockClear();
  });

  it('fills a first load in batches, and reads once however often it is asked', async () => {
    const store = await import('@/lib/brokerHubStore');
    const sizes = await watch(store, async () => {
      const first = store.loadHub('a');
      expect(store.loadHub('a')).toBe(first);
      await first;
    });
    expect(sizes).toEqual([100, 1100, 2100, 2500]);
    expect(pages).toHaveBeenCalledTimes(25);
    await store.loadHub('a');
    expect(pages).toHaveBeenCalledTimes(25);
    expect(store.hubState()).toMatchObject({ loading: false, complete: true });
  });

  it('shows a saved list and asks the server for nothing', async () => {
    const saved = Array.from({ length: 2000 }, () => ({}));
    cache.set('hub:a:risk', { value: saved, savedAt: 1 });
    cache.set('hub:a:directory', { value: [], savedAt: 1 });
    const store = await import('@/lib/brokerHubStore');
    await store.loadHub('a');
    expect(pages).not.toHaveBeenCalled();
    expect(store.hubState()).toMatchObject({ loading: false, complete: true });
    expect(store.hubState().sources.risk).toHaveLength(2000);
  });

  it('keeps a saved list whole while it is read again on request', async () => {
    const saved = Array.from({ length: 2000 }, () => ({}));
    cache.set('hub:a:risk', { value: saved, savedAt: 1 });
    cache.set('hub:a:directory', { value: [], savedAt: 1 });
    const store = await import('@/lib/brokerHubStore');
    expect(await watch(store, () => store.loadHub('a', true))).toEqual([2000, 2500]);
  });

  it('shows saved open balances before they are read again', async () => {
    cache.set('hub:a:balances', { value: new Map([['acme', { balance: 5, invoices: 1 }]]), savedAt: 1 });
    const store = await import('@/lib/brokerHubStore');
    let first: number | undefined;
    const stop = store.subscribeHub(() => {
      if (store.hubState().balancesReady) first ??= store.hubState().balances.get('acme')?.balance;
    });
    await store.loadHub('a');
    stop();
    expect(first).toBe(5);
  });

  it('drops what was still on its way for another account', async () => {
    const store = await import('@/lib/brokerHubStore');
    const a = store.loadHub('a');
    const b = store.loadHub('b');
    await Promise.all([a, b]);
    expect(store.hubState().user).toBe('b');
    expect([...cache.keys()].filter((k) => k.startsWith('hub:a:'))).toEqual([]);
  });
});
