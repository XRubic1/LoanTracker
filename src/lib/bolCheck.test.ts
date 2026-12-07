import { describe, expect, it } from 'vitest';
import { bolCandidates, compareBol, mergeRc, quoteOnRc, withBol, type BolPicture, type BolReport } from '@/lib/bolCheck';
import type { PdfPage, Stop } from '@/lib/rateCon';

const page = (n: number, text: string, file = 'doc.pdf'): PdfPage => ({ file, page: n, lines: text.split('\n') });
const stop = (type: Stop['type'], place: string, date?: string): Stop => ({ type, place, zip: '', date });
const RC_TEXT = 'Carrier Rate Confirmation Load 884412 Pickup: Dallas, TX 12/01/2026 Delivery: Miami, FL 12/04/2026 Weight: 42,000 lbs 22 pallets Commodity: paper towels';

describe('which pages may be a BOL', () => {
  const invoice = page(1, 'Invoice #77\nBill To: Acme', '0_invoice.pdf');
  const rc = page(2, 'Carrier Rate Confirmation\nTotal rate $1,500.00\nBroker and carrier agree', 'rc.pdf');
  const bol = page(3, 'BILL OF LADING\nShipper: Acme\nConsignee: Store\nSeal number 4455', 'bol.pdf');
  const scan = page(4, '', 'scan.pdf');
  it('takes BOL wording and pictures, never the rate con or the invoice', () => {
    expect(bolCandidates([invoice, rc, scan, bol])).toEqual([bol, scan]);
    expect(bolCandidates([invoice, rc])).toEqual([]);
  });
  it('takes at most four pictures', () => {
    const many = [invoice, ...Array.from({ length: 7 }, (_, i) => page(i + 2, '', `s${i}.pdf`))];
    expect(bolCandidates(many)).toHaveLength(4);
  });
});

describe('double-checking the rate con with the AI', () => {
  const reader = { stops: [stop('pickup', 'Dallas, TX')], load: '884412' };
  it('fills what the reader missed, and keeps only answers whose words are on the RC', () => {
    const merged = mergeRc(reader, '', {
      pickups: [{ place: 'Dallas, TX', date: '2026-12-01', quote: 'Pickup: Dallas, TX 12/01/2026' }],
      deliveries: [{ place: 'Miami, FL', date: '2026-12-04', quote: 'Delivery: Miami, FL 12/04/2026' }],
      load: { value: '884412', quote: 'Load 884412' },
      weight: { value: 42000, quote: 'Weight: 42,000 lbs' },
      pieces: { value: 30, quote: '30 pallets are not here' },
      commodity: { value: 'paper towels', quote: 'Commodity: paper towels' },
    }, RC_TEXT);
    expect(merged.complete).toBe(true);
    const by = Object.fromEntries(merged.rows.map((r) => [r.field, r]));
    expect(by.Pickup.status).toBe('agree');
    expect(merged.facts.stops.find((s) => s.type === 'pickup')?.date).toBe('2026-12-01');
    expect(by.Delivery.status).toBe('filled');
    expect(by.Weight.used).toBe('42,000 lb');
    expect(by.Pieces.status).toBe('unverified');
    expect(merged.facts.pieces).toBeNull();
    expect(merged.facts.commodity).toBe('paper towels');
  });
  it('keeps both when the reader and the AI disagree, and is incomplete with no delivery at all', () => {
    const merged = mergeRc(reader, '', { pickups: [{ place: 'Houston, TX', quote: 'Pickup: Dallas, TX' }] }, RC_TEXT);
    expect(merged.rows[0].status).toBe('differ');
    expect(merged.facts.stops.filter((s) => s.type === 'pickup')).toHaveLength(2);
    expect(merged.complete).toBe(false);
    expect(mergeRc({ stops: [], load: null }, '', null, RC_TEXT).complete).toBe(false);
  });
  it('checks quotes against the text', () => {
    expect(quoteOnRc('Load 884412', RC_TEXT)).toBe(true);
    expect(quoteOnRc('Load 999999', RC_TEXT)).toBe(false);
    expect(quoteOnRc('', RC_TEXT)).toBe(false);
  });
});

describe('comparing the BOL with the RC', () => {
  const rc = {
    stops: [stop('pickup', 'Dallas, TX', '2026-12-01'), stop('delivery', 'Miami, FL', '2026-12-04')],
    loads: ['884412'],
    weight: 42000,
    pieces: 22,
    commodity: 'paper towels',
  };
  const good: BolPicture = {
    isBol: true,
    shipper: { name: 'Acme', city: 'Dallas', state: 'TX' },
    consignee: { name: 'Store', city: 'Miami', state: 'FL' },
    shipDate: '2026-12-01',
    deliveryDate: '2026-12-04',
    references: ['PO-884412'],
    weight: 41800,
    pieces: 22,
    commodity: 'Paper towels',
    shipperSigned: true,
    receiverSigned: true,
  };
  it('finds nothing when the two papers agree', () => {
    expect(compareBol(rc, { pictures: [good] })).toEqual({ bols: 1, findings: [] });
  });
  it('warns on another place, date, weight or piece count', () => {
    const bad = { ...good, shipper: { city: 'Houston', state: 'TX' }, consignee: { city: 'Atlanta', state: 'GA' }, shipDate: '2026-11-20', weight: 30000, pieces: 40 };
    const topics = compareBol(rc, { pictures: [bad] }).findings.filter((f) => f.level === 'warning').map((f) => f.topic);
    expect(topics.sort()).toEqual(['date', 'pieces', 'place', 'place', 'weight']);
  });
  it('never calls a missing value a mismatch', () => {
    const bare: BolPicture = { isBol: true, shipper: { city: 'Dallas', state: 'TX' } };
    expect(compareBol({ ...rc, weight: null, pieces: null, commodity: null }, { pictures: [bare] }).findings).toEqual([]);
    expect(compareBol(rc, { pictures: [{ isBol: false }] }).bols).toBe(0);
    expect(compareBol(rc, { pictures: [{ ...good, legible: false }] }).bols).toBe(0);
    expect(compareBol({ ...rc, stops: [] }, { pictures: [good] }).findings).toEqual([]);
  });
  it('treats numbers that do not overlap as a note, and an unsigned BOL as a note', () => {
    const found = compareBol(rc, { pictures: [{ ...good, references: ['ZZ1234'], receiverSigned: false }] }).findings;
    expect(found.map((f) => [f.topic, f.level])).toEqual([['signature', 'note'], ['reference', 'note']]);
  });
  it('matches a BOL to any stop of a multi-stop load', () => {
    const two = { ...rc, stops: [...rc.stops, stop('delivery', 'Atlanta, GA', '2026-12-05')] };
    const atlanta = { ...good, consignee: { city: 'Atlanta', state: 'GA' }, deliveryDate: '2026-12-05' };
    expect(compareBol(two, { pictures: [atlanta] }).findings).toEqual([]);
  });
});

describe('what the BOL check does to the invoice verdict', () => {
  const outcome = { level: 'ok' as const, kind: 'matches', label: 'Matches', message: '', compared: true };
  const report = (status: BolReport['status'], text = 'The BOL weighs 1 lb; the RC says 9 lb.'): BolReport => ({
    invoiceNo: '1',
    broker: 'B',
    status,
    rc: [],
    pictures: [],
    findings: status === 'differs' ? [{ level: 'warning', topic: 'weight', text }] : [],
  });
  it('turns an ok invoice into a warning when the BOL differs', () => {
    const next = withBol(outcome, report('differs'));
    expect(next.level).toBe('warning');
    expect(next.kind).toBe('bol_mismatch');
    expect(next.message).toContain('The BOL weighs 1 lb');
  });
  it('leaves a worse verdict as it is and only adds to its message', () => {
    const worse = { ...outcome, level: 'error' as const, kind: 'wrong_broker', message: 'Wrong broker?' };
    const next = withBol(worse, report('differs'));
    expect(next.level).toBe('error');
    expect(next.kind).toBe('wrong_broker');
    expect(next.message).toContain('Wrong broker?');
    expect(next.message).toContain('BOL differs');
  });
  it('changes nothing when the BOL matches or was not compared', () => {
    expect(withBol(outcome, report('matches'))).toBe(outcome);
    expect(withBol(outcome, report('rc_incomplete'))).toBe(outcome);
  });
});

describe('a BOL of the leg before the pickup', () => {
  const rc = {
    stops: [stop('pickup', 'Gary, IN', '2026-12-04'), stop('delivery', 'Jeffersonville, IN', '2026-12-06')],
    loads: ['8061895'],
    refs: ['326326156', '157431'],
    weight: 35060,
    pieces: 1,
    commodity: 'steel coils',
  };
  const mill: BolPicture = {
    isBol: true,
    shipper: { name: 'Mill Steel Company', city: 'Grand Rapids', state: 'MI' },
    consignee: { name: 'Chicago Steel', city: 'Gary', state: 'IN' },
    shipDate: '2026-12-04',
    references: ['157431', 'MLLC-20261204'],
    weight: 35060,
    pieces: 1,
    commodity: 'Steel',
  };
  it('is a note, not a warning, when its consignee is the RC pickup', () => {
    const { findings } = compareBol(rc, { pictures: [mill] });
    expect(findings.filter((f) => f.level === 'warning')).toEqual([]);
    expect(findings[0].text).toContain('leg before this haul');
  });
  it('is only a note when a place differs but the BOL carries the RC number', () => {
    const odd = { ...mill, consignee: { city: 'Toledo', state: 'OH' } };
    const { findings } = compareBol(rc, { pictures: [odd] });
    expect(findings.filter((f) => f.level === 'warning')).toEqual([]);
    expect(findings.some((f) => f.topic === 'place' && f.text.includes('probably this load'))).toBe(true);
  });
  it('is still a warning when the BOL has none of the RC numbers', () => {
    const other = { ...mill, references: ['ZZ99999'], consignee: { city: 'Toledo', state: 'OH' } };
    expect(compareBol(rc, { pictures: [other] }).findings.some((f) => f.level === 'warning' && f.topic === 'place')).toBe(true);
  });
});

describe('packets with several BOLs and estimated weights', () => {
  const rc = {
    stops: [stop('pickup', 'Romeoville, IL', '2026-12-01'), stop('delivery', 'Phoenix, AZ', '2026-12-04')],
    loads: ['5551'],
    weight: 43560,
    pieces: 72,
    commodity: 'tile',
  };
  const a: BolPicture = {
    isBol: true,
    shipper: { city: 'Romeoville', state: 'IL' },
    consignee: { city: 'Phoenix', state: 'AZ' },
    weight: 8908.69,
    pieces: 17,
  };
  const b: BolPicture = { isBol: true, shipper: { city: 'Phoenix', state: 'AZ' }, consignee: { city: 'Phoenix', state: 'AZ' }, weight: 34651.4, pieces: 55 };
  it('compares the RC totals with the sum of the BOLs', () => {
    expect(compareBol(rc, { pictures: [a, b] }).findings).toEqual([]);
  });
  it('still flags a sum that does not add up', () => {
    const topics = compareBol(rc, { pictures: [a, { ...b, weight: 12000, pieces: 20 }] }).findings.map((f) => [f.topic, f.level]);
    expect(topics).toEqual([['weight', 'note'], ['pieces', 'note']]);
  });
  it('allows an RC weight estimate that is lighter, but not a BOL much heavier', () => {
    const one = { ...rc, stops: rc.stops, weight: 30000, pieces: null };
    const lighter = { ...a, shipper: rc.stops[0] && { city: 'Romeoville', state: 'IL' }, weight: 25300 };
    expect(compareBol(one, { pictures: [lighter] }).findings).toEqual([]);
    expect(compareBol(one, { pictures: [{ ...lighter, weight: 36000 }] }).findings.map((f) => f.topic)).toEqual(['weight']);
  });
  it('makes a neighbouring town a note when the weight agrees', () => {
    const one = { ...rc, weight: 8900, pieces: 17 };
    const near = { ...a, consignee: { city: 'Tempe', state: 'AZ' } };
    const found = compareBol(one, { pictures: [near] }).findings;
    expect(found.map((f) => [f.topic, f.level])).toEqual([['place', 'note']]);
  });
});
