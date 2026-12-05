/** The function's invoice search, against a made-up portal. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listCarrierBrokers, searchInvoices, type PortalSession } from '../../supabase/functions/_shared/truPortal';

const session: PortalSession = {
  base: 'https://clients.trufunding.net',
  username: 'USER',
  clientNo: 'USER',
  token: 'secret-token',
  apiKey: 'k',
};

/** The portal sends dates as /Date(milliseconds)/ and the oldest invoice first. */
const row = (key: number, isoDate: string) => ({
  InvoiceKey: key,
  InvoiceNo: String(key),
  DebtorName: 'NOLAN TRANSPORTATION GROUP, LLC',
  InvoiceDate: `/Date(${Date.parse(isoDate)})/`,
  InvoiceAmt: 1000,
  InvoiceBal: 0,
});

function portal(rows: unknown[]) {
  const asked: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    asked.push(JSON.parse(new URL(input).searchParams.get('data') ?? '{}'));
    return Response.json(rows);
  });
  return asked;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('searchInvoices', () => {
  it('searches all years by default, as before', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const asked = portal([]);
    await searchInvoices(session, { invoice: '4600' });
    expect(asked[0]).toMatchObject({ DateFrom: '01/01/2015', DateTo: '12/03/2027', invoice: '4600' });
  });

  it('searches from a year ago through today when asked, like the portal page', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const asked = portal([]);
    await searchInvoices(session, { debtorName: 'NOLAN', lastYear: true });
    expect(asked[0]).toMatchObject({ DateFrom: '12/02/2025', DateTo: '12/02/2026', debtorName: 'NOLAN' });
  });

  it('copes with the leap day', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2028-02-29T10:00:00Z'));
    const asked = portal([]);
    await searchInvoices(session, { debtorName: 'NOLAN', lastYear: true });
    expect(asked[0]).toMatchObject({ DateFrom: '03/01/2027', DateTo: '02/29/2028' });
  });

  it('keeps the newest 100 of a last-year search, not the oldest', async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();
    // 150 invoices, oldest first, as the portal sends them.
    portal(Array.from({ length: 150 }, (_, i) => row(i + 1, day(i))));
    const recent = await searchInvoices(session, { debtorName: 'NOLAN', lastYear: true });
    expect(recent).toHaveLength(100);
    expect(recent[0].invoiceKey).toBe(150);
    expect(recent.at(-1)?.invoiceKey).toBe(51);

    portal(Array.from({ length: 150 }, (_, i) => row(i + 1, day(i))));
    const all = await searchInvoices(session, { debtorName: 'NOLAN' });
    expect(all[0].invoiceKey).toBe(1);
  });
});

describe('listCarrierBrokers', () => {
  it('lists each broker the client billed in the last year, busiest first', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const billed = (key: number, name: string, isoDate: string) => ({ ...row(key, isoDate), DebtorName: name });
    const asked = portal([
      billed(1, 'ACME LOGISTICS LLC', '2026-03-01'),
      billed(2, 'ZED FREIGHT', '2026-04-01'),
      billed(3, 'ACME LOGISTICS LLC', '2026-09-15'),
      billed(4, 'acme logistics llc', '2026-05-01'),
      billed(5, '   ', '2026-05-01'),
    ]);
    const brokers = await listCarrierBrokers(session);
    // No name, no invoice number: only the dates narrow the search, as on the portal's own page.
    expect(asked[0]).toMatchObject({ DateFrom: '12/02/2025', DateTo: '12/02/2026', invoice: '', debtorName: '', PoId: '' });
    expect(brokers).toEqual([
      { name: 'ACME LOGISTICS LLC', invoices: 3, latest: '2026-09-15' },
      { name: 'ZED FREIGHT', invoices: 1, latest: '2026-04-01' },
    ]);
  });

  it('counts every invoice, not just the first 100', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    portal(Array.from({ length: 250 }, (_, i) => row(i + 1, '2026-06-01')));
    expect((await listCarrierBrokers(session))[0].invoices).toBe(250);
  });

  it('asks again per 3-month window when the portal returns its cap of 1000 rows, and merges by invoice key', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const asked: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const q = JSON.parse(new URL(input).searchParams.get('data') ?? '{}') as Record<string, string>;
      asked.push(q);
      const whole = q.DateFrom === '12/02/2025' && q.DateTo === '12/02/2026';
      // The whole year is cut off at the cap; each window has what really lies in it, one invoice shared by two windows.
      if (whole) return Response.json(Array.from({ length: 1000 }, (_, i) => ({ ...row(i + 1, '2026-11-01'), DebtorName: 'CAPPED CO' })));
      const named = (key: number, name: string) => ({ ...row(key, '2026-01-01'), DebtorName: name });
      if (q.DateFrom === '12/02/2025') return Response.json([named(5001, 'ACME'), named(5002, 'ACME')]);
      if (q.DateFrom === '03/02/2026') return Response.json([named(5002, 'ACME'), named(5003, 'ZED')]);
      return Response.json([named(5004, 'ACME')]);
    });
    const brokers = await listCarrierBrokers(session);
    expect(asked.map((q) => [q.DateFrom, q.DateTo])).toEqual([
      ['12/02/2025', '12/02/2026'],
      ['12/02/2025', '03/02/2026'],
      ['03/02/2026', '06/02/2026'],
      ['06/02/2026', '09/02/2026'],
      ['09/02/2026', '12/02/2026'],
    ]);
    expect(brokers).toEqual([
      { name: 'ACME', invoices: 3, latest: '2026-01-01' },
      { name: 'ZED', invoices: 1, latest: '2026-01-01' },
    ]);
  });

  it('does not repeat the search while the list is under the cap', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const asked = portal(Array.from({ length: 999 }, (_, i) => row(i + 1, '2026-06-01')));
    await listCarrierBrokers(session);
    expect(asked).toHaveLength(1);
  });
});

describe('listBatchesOn', () => {
  it('lists the batches posted on the day, with their status, whether or not the range includes its ends', async () => {
    const { listBatchesOn } = await import('../../supabase/functions/_shared/truPortal');
    const asked: Record<string, unknown>[] = [];
    const batch = (no: number, isoDate: string, status: string) => ({
      TransKey: no * 10,
      BatchNo: no,
      PostDate: `/Date(${Date.parse(`${isoDate}T05:00:00Z`)})/`,
      CheckAmt: 3000,
      TransStatus: status,
      NumberOfInvoices: 2,
    });
    vi.stubGlobal('fetch', async (input: string) => {
      asked.push(JSON.parse(new URL(input).searchParams.get('data') ?? '{}'));
      return Response.json([batch(3, '2026-12-10', 'PROCESSED'), batch(1, '2026-12-09', 'PROCESSED'), batch(2, '2026-12-10', ' PENDING '), batch(4, '2026-12-11', 'PROCESSED')]);
    });
    const found = await listBatchesOn(session, '2026-12-10');
    expect(asked[0]).toMatchObject({ DateFrom: '12/09/2026', DateTo: '12/11/2026', callmode: 'SCHEDULE' });
    expect(found.map((b) => [b.batchNo, b.status])).toEqual([
      [2, 'PENDING'],
      [3, 'PROCESSED'],
    ]);
    await expect(listBatchesOn(session, 'tomorrow')).rejects.toThrow('not a date');
  });
});
