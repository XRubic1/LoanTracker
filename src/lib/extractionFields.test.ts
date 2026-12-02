import { describe, expect, it } from 'vitest';
import type { Reading } from '@/lib/batchReading';
import type { RateCon } from '@/lib/rateCon';
import {
  extractionOf,
  fieldStats,
  incompleteRows,
  missingRows,
  replaceRows,
  rerunRows,
  rowId,
  summariseRows,
  type ExtractionRecord,
} from '@/lib/extractionRate';
import { rerunExtractions } from '@/lib/extractionRerun';
import { KEPT_DATA, PROFILE_TABLES } from '@/lib/profileData';

const who = { accountId: 1, invoiceKey: 10, brokerKey: 'quillhaul', brokerName: 'Quillhaul Inc', invoiceNo: 'INV-1', clientName: 'Test Carrier' };
const reading = (rateCon: Partial<RateCon>): Reading =>
  ({ rateCon: { pages: [], amount: null, amountLine: null, carrier: null, load: null, broker: null, stops: [], domains: [], ...rateCon } }) as unknown as Reading;
const record = (key: number, over: Partial<ExtractionRecord> = {}): ExtractionRecord => ({
  ...extractionOf({ ...who, invoiceKey: key }, null),
  readAt: '2026-12-01T10:00:00Z',
  ...over,
});
const full = (key: number): ExtractionRecord => ({
  ...record(key),
  ...extractionOf(
    { ...who, invoiceKey: key },
    reading({
      amount: 900,
      load: 'L1',
      broker: 'Quillhaul',
      carrier: 'Test Carrier',
      domains: [{ domain: 'quillhaul.example', free: false, carrier: false }],
      stops: [
        { type: 'pickup', place: 'Springfield, ST', zip: '', date: '2026-12-01', time: '08:00', refs: [{ label: 'PO', value: 'A1234' }] },
        { type: 'delivery', place: 'Shelbyville, ST', zip: '', date: '2026-12-02', time: '09:00', refs: [{ label: 'PO', value: 'B1234' }] },
      ],
    })
  ),
});

describe('extractionOf details', () => {
  it('records dates, times and references only when every stop of the kind has them', () => {
    const row = extractionOf(
      who,
      reading({
        stops: [
          { type: 'pickup', place: 'A, ST', zip: '', date: '2026-12-01', time: '08:00' },
          { type: 'pickup', place: 'B, ST', zip: '', date: '2026-12-01' },
          { type: 'delivery', place: 'C, ST', zip: '', refs: [{ label: 'PO', value: 'Z9999' }] },
        ],
      })
    );
    expect(row).toMatchObject({ pickupDate: true, pickupTime: false, pickupRef: false, deliveryDate: false, deliveryRef: true, detailed: true });
  });
});

describe('field rates', () => {
  it('counts every field over the rate cons and lists the ones missing it', () => {
    const rows = [full(1), full(2), record(3)];
    const stats = fieldStats(rows);
    expect(stats.find((s) => s.key === 'amount')).toMatchObject({ total: 3, extracted: 2, rate: 67 });
    expect(stats.find((s) => s.key === 'deliveryTime')).toMatchObject({ total: 3, extracted: 2 });
    expect(missingRows(rows, 'load').map((r) => r.invoiceKey)).toEqual([3]);
  });

  it('judges the extra fields only on rows that recorded them', () => {
    const old = { ...record(4), detailed: false };
    const rows = [full(1), old];
    expect(fieldStats(rows).find((s) => s.key === 'pickupDate')).toMatchObject({ total: 1, extracted: 1, rate: 100 });
    expect(missingRows(rows, 'pickupDate')).toEqual([]);
    // But it is worth reading again, and so is anything it never got.
    expect(rerunRows(rows, 'pickupDate').map((r) => r.invoiceKey)).toEqual([4]);
    expect(incompleteRows([full(1), old]).map((r) => r.invoiceKey)).toEqual([4]);
  });

  it('has no rate when there is nothing to judge', () => {
    expect(fieldStats([]).every((s) => s.rate === null)).toBe(true);
  });

  it('puts new readings in place of old ones and keeps what names the invoice', () => {
    const rows = [record(1, { invoiceNo: 'OLD' }), full(2)];
    const next = replaceRows(rows, new Map([[rowId(rows[0]!), { ...full(1), invoiceNo: '' }]]));
    expect(next[0]).toMatchObject({ amount: true, invoiceNo: 'OLD', readAt: '2026-12-01T10:00:00Z' });
    expect(next[1]).toBe(rows[1]);
    expect(summariseRows(next).total).toMatchObject({ invoices: 2, complete: 2 });
  });
});

describe('rerunExtractions', () => {
  const rows = [1, 2, 3, 4, 5, 6, 7].map((k) => record(k));

  it('reads each chosen rate con once, three at a time, and saves each', async () => {
    let active = 0;
    let most = 0;
    const saved: number[] = [];
    const result = await rerunExtractions([...rows, rows[0]!], {
      stopped: () => false,
      read: async (r) => {
        active += 1;
        most = Math.max(most, active);
        await new Promise((res) => setTimeout(res, 5));
        active -= 1;
        return r.invoiceKey === 5 ? null : full(r.invoiceKey);
      },
      save: async (r) => void saved.push(r.invoiceKey),
    });
    expect(most).toBe(3);
    expect(result).toMatchObject({ total: 7, done: 7, failed: 1, stopped: false });
    expect(saved.sort()).toEqual([1, 2, 3, 4, 6, 7]);
    expect(result.fresh.size).toBe(6);
  });

  it('starts no new invoice after stop, and finishes the ones under way', async () => {
    let stop = false;
    let started = 0;
    const result = await rerunExtractions(rows, {
      stopped: () => stop,
      read: async (r) => {
        started += 1;
        if (started === 3) stop = true;
        await new Promise((res) => setTimeout(res, 5));
        return full(r.invoiceKey);
      },
      save: async () => {},
    });
    expect(started).toBe(3);
    expect(result).toMatchObject({ done: 3, stopped: true });
  });

  it('ends when saving fails, with the reason', async () => {
    const result = await rerunExtractions(rows, {
      stopped: () => false,
      read: async (r) => full(r.invoiceKey),
      save: async () => {
        throw new Error('run the SQL file x');
      },
    });
    expect(result.error).toContain('run the SQL file');
    expect(result.done).toBeLessThan(7);
  });
});

describe('profile data', () => {
  it('never lists learned data among what is cleared', () => {
    const cleared = PROFILE_TABLES.map((t) => t.table);
    for (const learned of [
      'rate_con_rules',
      'broker_facts',
      'broker_sightings',
      'broker_learned_batches',
      'broker_directory',
      'broker_invoice_reads',
      'broker_logos',
      'carrier_invoice_pages',
      'ignored_domains',
    ]) {
      expect(cleared).not.toContain(learned);
      expect(KEPT_DATA.join(' ')).toContain(learned);
    }
    expect(cleared.every((t) => /^rate_con_(extractions|page_stats|phrases|positions|layouts)$/.test(t))).toBe(true);
  });
});
