import { describe, expect, it } from 'vitest';
import type { BrokerFact, FactStatus } from '@/lib/brokerKnowledge';
import { brokerRows, filterRows, FILTERS } from '@/lib/brokerRows';

// Made-up brokers.
const fact = (broker: string, value: string, status: FactStatus, invoices = 1): BrokerFact => ({
  brokerKey: broker.toLowerCase(),
  brokerName: broker,
  kind: 'domain',
  value,
  status,
  invoices,
  batches: 1,
  example: null,
  reviewedBy: null,
});
const known = ['Zorvex', 'Acme', 'Marlow', 'Quillhaul'].map((name) => ({ key: name.toLowerCase(), name }));
const facts = [
  fact('Zorvex', 'zorvex.com', 'confirmed'),
  fact('Zorvex', 'zorvx.com', 'rejected'),
  fact('Acme', 'acme.com', 'candidate', 2),
  fact('Acme', 'acme-pay.com', 'candidate', 9),
];
const taught = { label: null, inline: false, dx: 0, dy: 0, x: 0, y: 0, page: 1, value: 'marlowfreight.org' };
const rows = brokerRows(known, facts, { marlow: { domain: taught } });
const names = (filter: Parameters<typeof filterRows>[1], search = '') => filterRows(rows, filter, search).map((r) => r.name);

describe('broker lines', () => {
  it('lists each broker once by name, with domains by state', () => {
    expect(rows.map((r) => r.name)).toEqual(['Acme', 'Marlow', 'Quillhaul', 'Zorvex']);
    expect(rows[0].pending.map((f) => f.value)).toEqual(['acme-pay.com', 'acme.com']);
    expect(rows[1].trusted).toEqual(['marlowfreight.org']);
  });

  it('sorts brokers into the lists', () => {
    expect(names('needs')).toEqual(['Acme', 'Quillhaul']);
    expect(names('review')).toEqual(['Acme']);
    expect(names('rejected')).toEqual(['Zorvex']);
    expect(names('approved')).toEqual(['Marlow', 'Zorvex']);
    expect(names('all')).toHaveLength(4);
    expect(FILTERS.map((f) => f.id)).toEqual(['all', 'needs', 'review', 'rejected', 'approved', 'auto']);
  });

  it('lists the brokers whose domain was approved automatically, until a person changes it', () => {
    const withAuto = (status: FactStatus) => brokerRows(known, [...facts, { ...fact('Quillhaul', 'quillhaul.com', status), auto: true }], {});
    const auto = (list: ReturnType<typeof brokerRows>) => filterRows(list, 'auto', '').map((r) => r.name);
    expect(auto(rows)).toEqual([]);
    expect(auto(withAuto('confirmed'))).toEqual(['Quillhaul']);
    expect(auto(withAuto('rejected'))).toEqual([]);
  });

  it('searches names and domains within a list', () => {
    expect(names('all', 'marlowfreight')).toEqual(['Marlow']);
    expect(names('needs', 'quill')).toEqual(['Quillhaul']);
    expect(names('approved', 'quill')).toEqual([]);
  });
});
