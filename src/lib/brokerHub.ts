/**
 * The Brokers page: one record per broker, put together from what the app already keeps in separate places.
 * Stage one reads only. Nothing here fetches or saves; the page loads each source and hands it over, and a source
 * that could not be read is simply missing from the records (the page says which).
 */
import type { BrokerFact } from '@/lib/brokerKnowledge';
import type { KnownBroker } from '@/lib/brokerList';
import type { SystemDomains } from '@/lib/systemDomains';
import type { BrokerLogo } from '@/lib/logoMatch';
import type { ScoredBroker } from '@/lib/brokerRiskApi';
import type { FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { brokerKey } from '@/lib/brokerSplit';

export type HubSource = 'directory' | 'system' | 'factorsoft' | 'facts' | 'logos' | 'risk';

export const HUB_SOURCE_NAMES: Record<HubSource, string> = {
  directory: 'Broker list',
  system: 'Portal contacts',
  factorsoft: 'FactorSoft',
  facts: 'Learned from invoices',
  logos: 'Logos',
  risk: 'Broker Risk',
};

export interface BrokerHubRecord {
  key: string;
  name: string;
  /** Emails and domains the portal (FactorSoft) holds for the broker. */
  contacts: {
    emails: string[];
    domains: string[];
    /** When the portal was asked; null when it never was. */
    checkedAt: string | null;
  } | null;
  /** The broker as FactorSoft holds it: identity, every email, credit limit, credit rating, notes. */
  factorsoft: FactorsoftBroker | null;
  /** Domains and load-number formats learned from the broker's invoices. */
  learned: {
    domains: { value: string; status: BrokerFact['status']; invoices: number }[];
    loadFormats: { value: string; status: BrokerFact['status']; example: string | null; invoices: number }[];
    logos: number;
  };
  risk: {
    /** The key Broker Risk files the broker under (the refresh asks for it). */
    brokerKey: string;
    score: number | null;
    classification: string | null;
    status: string;
    agingBalance: number;
    agingCount: number;
    volume: number;
    calculatedAt: string | null;
  } | null;
}

export interface HubSources {
  directory?: KnownBroker[];
  system?: Record<string, SystemDomains>;
  factorsoft?: FactorsoftBroker[];
  facts?: BrokerFact[];
  logos?: BrokerLogo[];
  risk?: ScoredBroker[];
}

const blank = (key: string, name: string): BrokerHubRecord => ({
  key,
  name,
  contacts: null,
  factorsoft: null,
  learned: { domains: [], loadFormats: [], logos: 0 },
  risk: null,
});

/** Every broker any source knows, once, under one key; the first spelling met is kept as its name. */
export function buildBrokerHub(sources: HubSources): BrokerHubRecord[] {
  const found = new Map<string, BrokerHubRecord>();
  const get = (sourceKey: string, name: string): BrokerHubRecord | null => {
    // Every source files a broker under its own key (Broker Risk's is built on the server, in capitals, and drops
    // parentheses and COMPANY), so two sources meet only when the key is made again from the name with the app's rule.
    const key = brokerKey(name) || sourceKey;
    if (!key) return null;
    let record = found.get(key);
    if (!record) {
      record = blank(key, name.trim() || key);
      found.set(key, record);
    }
    return record;
  };

  for (const b of sources.directory ?? []) get(b.key, b.name);

  for (const s of Object.values(sources.system ?? {})) {
    const record = get(s.brokerKey, s.brokerName);
    if (record) record.contacts = { emails: s.emails, domains: s.domains, checkedAt: s.checkedAt };
  }

  for (const f of sources.factorsoft ?? []) {
    const record = get(f.key, f.name);
    // Two FactorSoft brokers can share a name; the one read last is shown.
    if (record && (!record.factorsoft || (f.fetchedAt ?? f.creditFetchedAt ?? '') > (record.factorsoft.fetchedAt ?? record.factorsoft.creditFetchedAt ?? ''))) record.factorsoft = f;
  }

  for (const f of sources.facts ?? []) {
    const record = get(f.brokerKey, f.brokerName);
    if (!record) continue;
    if (f.kind === 'domain') record.learned.domains.push({ value: f.value, status: f.status, invoices: f.invoices });
    else record.learned.loadFormats.push({ value: f.value, status: f.status, example: f.example, invoices: f.invoices });
  }

  for (const l of sources.logos ?? []) {
    const record = get(l.brokerKey, l.brokerName);
    if (record) record.learned.logos += 1;
  }

  for (const r of sources.risk ?? []) {
    const record = get(r.brokerKey, r.brokerName);
    if (!record) continue;
    record.risk = {
      brokerKey: r.brokerKey,
      score: r.score,
      classification: r.classification?.label ?? null,
      status: r.profile.status,
      agingBalance: r.exposure.agingBalance,
      agingCount: r.exposure.agingCount,
      volume: r.exposure.volume,
      calculatedAt: r.profile.lastCalculatedAt,
    };
  }

  const rank = (s: BrokerHubRecord['learned']['domains'][number]['status']) => ({ confirmed: 0, candidate: 1, ignored: 2, rejected: 3 })[s];
  for (const record of found.values()) {
    record.learned.domains.sort((a, b) => rank(a.status) - rank(b.status) || b.invoices - a.invoices || a.value.localeCompare(b.value));
    record.learned.loadFormats.sort((a, b) => rank(a.status) - rank(b.status) || b.invoices - a.invoices || a.value.localeCompare(b.value));
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Records whose name, an email or a domain contains the search text (case and spacing ignored). */
export function searchHub(records: BrokerHubRecord[], text: string): BrokerHubRecord[] {
  const q = text.trim().toLowerCase();
  if (!q) return records;
  const key = brokerKey(text);
  return records.filter(
    (r) =>
      r.name.toLowerCase().includes(q) ||
      (key !== '' && r.key.includes(key)) ||
      (r.contacts?.emails ?? []).some((e) => e.includes(q)) ||
      (r.factorsoft?.emails ?? []).some((e) => e.includes(q)) ||
      (r.factorsoft !== null && r.factorsoft.mc !== '' && r.factorsoft.mc === text.replace(/^mc\s*/i, '').replace(/\D/g, '')) ||
      (r.contacts?.domains ?? []).some((d) => d.includes(q)) ||
      r.learned.domains.some((d) => d.value.toLowerCase().includes(q))
  );
}

/** How many of the four sections (contacts, learned, risk, credit) hold anything for the broker. */
export const filledSections = (r: BrokerHubRecord): number =>
  [r.contacts || r.factorsoft, r.learned.domains.length + r.learned.loadFormats.length > 0 || r.learned.logos > 0 || null, r.risk, r.factorsoft?.credit].filter(Boolean).length;
