import { describe, expect, it } from 'vitest';
import { buildBrokerHub, filledSections, searchHub } from '@/lib/brokerHub';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import type { ScoredBroker } from '@/lib/brokerRiskApi';
import { brokerKey } from '@/lib/brokerSplit';

const key = brokerKey('C.H. Robinson');

const fact = (over: Partial<BrokerFact>): BrokerFact => ({
  brokerKey: key,
  brokerName: 'C.H. ROBINSON',
  kind: 'domain',
  value: 'chrobinson.com',
  status: 'confirmed',
  invoices: 10,
  batches: 3,
  example: null,
  reviewedBy: null,
  ...over,
});

const risk = (over: Partial<ScoredBroker> = {}): ScoredBroker =>
  ({
    brokerKey: key,
    brokerName: 'C.H. ROBINSON',
    score: 82,
    classification: { key: 'low', label: 'Low risk' },
    coverage: 100,
    parameters: [],
    exposure: { agingBalance: 1200, agingCount: 3, volume: 50000, volumeCount: 20 },
    note: null,
    profile: { status: 'active', statusNote: '', statusChangedAt: null, statusChangedBy: '', lastSavedScore: 82, previousScore: 80, lastCalculatedAt: '2026-12-14T10:00:00Z' },
    ...over,
  }) as ScoredBroker;

describe('buildBrokerHub', () => {
  it('puts every source of one broker into one record', () => {
    const [r, ...rest] = buildBrokerHub({
      directory: [{ key, name: 'C.H. Robinson' }],
      system: { [key]: { brokerKey: key, brokerName: 'C.H. ROBINSON', domains: ['chrobinson.com'], emails: ['loaddocs@chrobinson.com'], checkedAt: '2026-12-15T00:00:00Z' } },
      facts: [fact({}), fact({ kind: 'load_format', value: '#########', example: '572989736' })],
      logos: [{ id: 1, brokerKey: key, brokerName: 'C.H. ROBINSON', box: { x: 0, y: 0, w: 1, h: 1 }, signature: '', image: '' }],
      risk: [risk()],
    });
    expect(rest).toHaveLength(0);
    expect(r.name).toBe('C.H. Robinson');
    expect(r.contacts?.emails).toEqual(['loaddocs@chrobinson.com']);
    expect(r.learned.domains).toHaveLength(1);
    expect(r.learned.loadFormats[0].example).toBe('572989736');
    expect(r.learned.logos).toBe(1);
    expect(r.risk).toMatchObject({ score: 82, classification: 'Low risk', agingBalance: 1200, volume: 50000 });
    expect(filledSections(r)).toBe(3); // contacts, learned, risk (no FactorSoft credit in this record)
  });

  it('lists a broker only one source knows, and leaves the other sections empty', () => {
    const [r] = buildBrokerHub({ risk: [risk()] });
    expect(r.contacts).toBeNull();
    expect(r.learned).toEqual({ domains: [], loadFormats: [], logos: 0 });
    expect(filledSections(r)).toBe(1);
  });

  it('still builds when a source could not be read', () => {
    expect(buildBrokerHub({ directory: [{ key, name: 'C.H. Robinson' }] })).toHaveLength(1);
    expect(buildBrokerHub({})).toEqual([]);
  });

  it('shows confirmed domains first, then the busiest', () => {
    const [r] = buildBrokerHub({
      facts: [
        fact({ value: 'b.com', status: 'candidate', invoices: 50 }),
        fact({ value: 'a.com', status: 'confirmed', invoices: 1 }),
        fact({ value: 'c.com', status: 'confirmed', invoices: 9 }),
      ],
    });
    expect(r.learned.domains.map((d) => d.value)).toEqual(['c.com', 'a.com', 'b.com']);
  });

  it('keeps two different brokers apart and sorts by name', () => {
    const rows = buildBrokerHub({ directory: [{ key: brokerKey('Zed Freight'), name: 'Zed Freight' }, { key: brokerKey('Acme Logistics'), name: 'Acme Logistics' }] });
    expect(rows.map((r) => r.name)).toEqual(['Acme Logistics', 'Zed Freight']);
  });
});

describe('one broker under the keys of different sources', () => {
  it('joins Broker Risk, whose key is built on the server in capitals, to the same broker from the other sources', () => {
    const rows = buildBrokerHub({
      directory: [{ key: brokerKey('10-4 GLOBAL LLC'), name: '10-4 GLOBAL LLC' }],
      risk: [risk({ brokerKey: '10 4 GLOBAL', brokerName: '10-4 GLOBAL LLC' })],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].risk?.score).toBe(82);
  });

  it('joins FactorSoft and learned facts the same way', () => {
    const rows = buildBrokerHub({
      directory: [{ key: brokerKey('Acme Logistics, Inc.'), name: 'Acme Logistics, Inc.' }],
      facts: [fact({ brokerKey: 'ACME LOGISTICS', brokerName: 'ACME LOGISTICS INC' })],
      risk: [risk({ brokerKey: 'ACME LOGISTICS', brokerName: 'ACME LOGISTICS' })],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].learned.domains).toHaveLength(1);
    expect(rows[0].risk).not.toBeNull();
  });
});

describe('searchHub', () => {
  const records = buildBrokerHub({
    directory: [{ key, name: 'C.H. Robinson' }, { key: brokerKey('Acme Logistics'), name: 'Acme Logistics' }],
    system: { [key]: { brokerKey: key, brokerName: 'C.H. ROBINSON', domains: ['chrobinson.com'], emails: ['loaddocs@chrobinson.com'], checkedAt: '2026-12-15T00:00:00Z' } },
  });

  it('finds by name, email or domain, and returns all for an empty search', () => {
    expect(searchHub(records, '')).toHaveLength(2);
    expect(searchHub(records, 'acme').map((r) => r.name)).toEqual(['Acme Logistics']);
    expect(searchHub(records, 'loaddocs@').map((r) => r.name)).toEqual(['C.H. Robinson']);
    expect(searchHub(records, 'chrobinson.com').map((r) => r.name)).toEqual(['C.H. Robinson']);
    expect(searchHub(records, 'nobody')).toEqual([]);
  });
});
