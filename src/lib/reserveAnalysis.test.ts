import { describe, expect, it } from 'vitest';
import { analyzeReserve, classifyNotes, parseReserveRows, portalDay } from './reserveAnalysis';

const raw = (over: Record<string, unknown>) => ({
  PaymentBatchNo: 1,
  PaymentDate: '2026-11-10T00:00:00',
  ActivityType: 'Held',
  InvNo: 'INV-1',
  InvoiceKey: 100,
  Name: 'ACME LOGISTICS',
  ReserveAmount: 0,
  ReserveBalance: 0,
  ...over,
});

describe('reading the portal rows', () => {
  it('reads the portal date formats', () => {
    expect(portalDay('/Date(1783382400000)/')).toBe(new Date(1783382400000).toISOString().slice(0, 10));
    expect(portalDay('2026-11-10T00:00:00')).toBe('2026-11-10');
    expect(portalDay('11/10/2026')).toBe('2026-11-10');
    expect(portalDay('Invalid date')).toBe('');
  });

  it('adds the opposite second row the portal counts for a double hold', () => {
    const rows = parseReserveRows([raw({ ReserveAmount: 50, HeldHelp: 'DoubleHeld' })]);
    expect(rows.map((r) => r.amount)).toEqual([50, -50]);
  });

  it('answers nothing for anything that is not a list', () => {
    expect(parseReserveRows(null)).toEqual([]);
    expect(parseReserveRows({ StatusResponse: '0' })).toEqual([]);
  });
});

describe('what took the reserve negative', () => {
  it('has no episode when the balance never drops below zero', () => {
    const a = analyzeReserve(parseReserveRows([raw({ ReserveBalance: 500, ReserveAmount: -100 }), raw({ ReserveAmount: 50 })]));
    expect(a.wentNegative).toBe(false);
    expect(a.episode).toBeNull();
    expect(a.closing).toBe(450);
  });

  it('names the invoices that pushed it below zero, biggest first', () => {
    const rows = parseReserveRows([
      raw({ PaymentDate: '2026-11-01T00:00:00', ReserveBalance: 300, ReserveAmount: 20, InvNo: 'A', InvoiceKey: 1 }),
      raw({ PaymentDate: '2026-11-05T00:00:00', ReserveAmount: -250, ActivityType: 'Chargeback', InvNo: 'B', InvoiceKey: 2 }),
      raw({ PaymentDate: '2026-11-06T00:00:00', ReserveAmount: -120, ActivityType: 'Chargeback', InvNo: 'C', InvoiceKey: 3 }),
      raw({ PaymentDate: '2026-11-07T00:00:00', ReserveAmount: -30, InvNo: 'B', InvoiceKey: 2 }),
    ]);
    const a = analyzeReserve(rows);
    expect(a.opening).toBe(300);
    expect(a.closing).toBe(-80);
    expect(a.episode).toMatchObject({ startedOn: '2026-11-06', endedOn: null, lowest: -80, alreadyNegative: false });
    // B's first -250 (balance 70, still positive) counts: the run-down starts after the last money in (A).
    expect(a.drivers.map((d) => [d.invNo, d.total])).toEqual([
      ['B', -280],
      ['C', -120],
    ]);
  });

  it('only counts what came after the last time the balance was fine', () => {
    const a = analyzeReserve(
      parseReserveRows([
        raw({ ReserveBalance: 100, ReserveAmount: -150, InvNo: 'OLD', InvoiceKey: 9, PaymentDate: '2026-10-20' }),
        raw({ ReserveAmount: 400, InvNo: 'PAY', InvoiceKey: 10, ActivityType: 'Released', PaymentDate: '2026-10-25' }),
        raw({ ReserveAmount: -500, InvNo: 'NEW', InvoiceKey: 11, PaymentDate: '2026-11-20' }),
      ])
    );
    expect(a.closing).toBe(-150);
    expect(a.drivers.map((d) => d.invNo)).toEqual(['NEW']);
    expect(a.episode?.startedOn).toBe('2026-11-20');
  });

  it('says so when the reserve was already negative before the window', () => {
    const a = analyzeReserve(parseReserveRows([raw({ ReserveBalance: -40, ReserveAmount: -10 })]));
    expect(a.episode).toMatchObject({ alreadyNegative: true, endedOn: null });
    expect(a.closing).toBe(-50);
  });

  it('reports when it came back above zero', () => {
    const a = analyzeReserve(
      parseReserveRows([
        raw({ ReserveBalance: 10, ReserveAmount: -60, InvoiceKey: 5, InvNo: 'X', PaymentDate: '2026-11-02' }),
        raw({ ReserveAmount: 100, ActivityType: 'Released', InvoiceKey: 6, InvNo: 'Y', PaymentDate: '2026-11-09' }),
      ])
    );
    expect(a.closing).toBe(50);
    expect(a.episode).toMatchObject({ startedOn: '2026-11-02', endedOn: '2026-11-09', lowest: -50 });
  });
});

describe('reading notes without the AI', () => {
  it('sorts common reasons', () => {
    expect(classifyNotes([])).toBe('no_notes');
    expect(classifyNotes(['Broker says POD missing, will not pay until signed BOL'])).toBe('paperwork');
    expect(classifyNotes(['Broker short paid $200 for detention'])).toBe('short_pay');
    expect(classifyNotes(['Broker filed Chapter 11'])).toBe('bankruptcy');
    expect(classifyNotes(['possible double brokering, carrier did not haul load'])).toBe('fraud');
    expect(classifyNotes(['Duplicate of invoice 1234'])).toBe('duplicate');
    expect(classifyNotes(['called broker, said friday'])).toBe('other');
  });
});
